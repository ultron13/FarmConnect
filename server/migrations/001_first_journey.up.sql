-- Three roles; see server/src/migrate.ts.
--   {{owner}}      owns the tables. Nothing signs in as it.
--   {{app}}        is what the application signs in as. Policies hold it back.
--   {{functions}}  owns the few functions that must see past a policy. Nothing
--                  signs in as it, so those functions are the only way to it.
SET ROLE {{owner}};
CREATE SCHEMA farmconnect;
SET search_path = farmconnect;
GRANT USAGE ON SCHEMA farmconnect TO {{app}}, {{functions}};

-- Who is asking. Set for one transaction at a time by server/src/db.ts.
CREATE FUNCTION me() RETURNS uuid LANGUAGE sql STABLE
  RETURN nullif(current_setting('app.person_id', true), '')::uuid;

-- People ------------------------------------------------------------------

CREATE TABLE people (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  role text NOT NULL CHECK (role IN ('customer', 'farmer', 'staff')),
  created_at timestamptz NOT NULL
);

CREATE FUNCTION is_staff() RETURNS boolean LANGUAGE sql STABLE
  SET search_path = farmconnect, pg_temp
  AS $$ SELECT EXISTS (SELECT 1 FROM people WHERE id = me() AND role = 'staff') $$;

-- What anybody may see of a seller. No address is kept in the mock.
CREATE TABLE sellers (
  person_id uuid PRIMARY KEY REFERENCES people,
  farm_name text NOT NULL,
  suburb text NOT NULL,
  vat_registered boolean NOT NULL,
  created_at timestamptz NOT NULL
);

CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  person_id uuid NOT NULL REFERENCES people,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE pickup_points (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  address text NOT NULL,
  created_at timestamptz NOT NULL
);

-- What is for sale ----------------------------------------------------------

CREATE TABLE products (
  id uuid PRIMARY KEY,
  seller_id uuid NOT NULL REFERENCES sellers,
  request_key text NOT NULL,
  request_hash text NOT NULL,
  name text NOT NULL,
  -- Whole raw produce and hen's eggs only. Anything else needs a check first.
  category text NOT NULL CHECK (category IN ('vegetables', 'fruit', 'hen_eggs')),
  unit text NOT NULL,
  price_cents bigint NOT NULL CHECK (price_cents > 0),
  available integer NOT NULL CHECK (available >= 0),
  harvested_on date NOT NULL,
  sell_until date NOT NULL CHECK (sell_until >= harvested_on),
  listed boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL,
  UNIQUE (seller_id, request_key)
);
CREATE INDEX products_listed ON products (created_at DESC) WHERE listed;

-- Orders --------------------------------------------------------------------

CREATE TABLE orders (
  id uuid PRIMARY KEY,
  buyer_id uuid NOT NULL REFERENCES people,
  request_key text NOT NULL,
  request_hash text NOT NULL,
  pickup_point_id uuid NOT NULL REFERENCES pickup_points,
  total_cents bigint NOT NULL CHECK (total_cents > 0),
  created_at timestamptz NOT NULL,
  UNIQUE (buyer_id, request_key),
  UNIQUE (id, buyer_id)
);

-- One part for each seller. It lives its own life; see server/src/states.ts.
CREATE TABLE order_parts (
  id uuid PRIMARY KEY,
  order_id uuid NOT NULL,
  buyer_id uuid NOT NULL,
  seller_id uuid NOT NULL REFERENCES sellers,
  state text NOT NULL CHECK (state IN ('awaiting_payment', 'paid', 'accepted', 'ready',
    'fulfilled', 'disputed', 'completed', 'cancelled', 'expired')),
  total_cents bigint NOT NULL CHECK (total_cents > 0),
  commission_cents bigint NOT NULL CHECK (commission_cents BETWEEN 0 AND total_cents),
  remind_at timestamptz,
  reminded_at timestamptz,
  deadline_at timestamptz,
  handover_at timestamptz,
  code_tries integer NOT NULL DEFAULT 0,
  code_locked_until timestamptz,
  created_at timestamptz NOT NULL,
  -- No unfinished part without a deadline: every order ends.
  CHECK ((state IN ('completed', 'cancelled', 'expired')) = (deadline_at IS NULL)),
  FOREIGN KEY (order_id, buyer_id) REFERENCES orders (id, buyer_id),
  UNIQUE (order_id, seller_id),
  UNIQUE (id, buyer_id, seller_id)
);
CREATE INDEX order_parts_buyer ON order_parts (buyer_id);
CREATE INDEX order_parts_seller ON order_parts (seller_id);
CREATE INDEX order_parts_due ON order_parts (least(remind_at, deadline_at));

-- A line keeps its own copy of what was sold, at what price and harvested when.
CREATE TABLE order_lines (
  id uuid PRIMARY KEY,
  part_id uuid NOT NULL,
  buyer_id uuid NOT NULL,
  seller_id uuid NOT NULL,
  product_id uuid NOT NULL REFERENCES products,
  name text NOT NULL,
  unit text NOT NULL,
  price_cents bigint NOT NULL CHECK (price_cents > 0),
  quantity integer NOT NULL CHECK (quantity > 0),
  total_cents bigint NOT NULL,
  vat_treatment text NOT NULL CHECK (vat_treatment IN ('seller_not_registered', 'zero_rated')),
  harvested_on date NOT NULL,
  created_at timestamptz NOT NULL,
  CHECK (total_cents = price_cents * quantity),
  FOREIGN KEY (part_id, buyer_id, seller_id) REFERENCES order_parts (id, buyer_id, seller_id),
  UNIQUE (part_id, product_id)
);
CREATE INDEX order_lines_product ON order_lines (product_id, harvested_on);

-- The buyer's proof. The seller cannot read it, only try it.
CREATE TABLE collection_codes (
  part_id uuid PRIMARY KEY REFERENCES order_parts,
  buyer_id uuid NOT NULL REFERENCES people,
  code text NOT NULL CHECK (code ~ '^[0-9]{6}$'),
  created_at timestamptz NOT NULL
);

CREATE TABLE order_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  part_id uuid NOT NULL REFERENCES order_parts,
  from_state text,
  to_state text NOT NULL,
  by_kind text NOT NULL CHECK (by_kind IN ('buyer', 'seller', 'staff', 'system')),
  reason text NOT NULL,
  created_at timestamptz NOT NULL
);
CREATE INDEX order_history_part ON order_history (part_id);

CREATE TABLE stock_movements (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  product_id uuid NOT NULL REFERENCES products,
  line_id uuid REFERENCES order_lines,
  kind text NOT NULL CHECK (kind IN ('listed', 'corrected', 'reserved', 'returned')),
  quantity integer NOT NULL,
  reason text,
  created_at timestamptz NOT NULL,
  CHECK ((kind IN ('reserved', 'returned')) = (line_id IS NOT NULL)),
  -- Taken once and given back once, whatever happens twice.
  UNIQUE (line_id, kind)
);
CREATE INDEX stock_movements_product ON stock_movements (product_id);

CREATE TABLE disputes (
  part_id uuid PRIMARY KEY REFERENCES order_parts,
  reason text NOT NULL,
  decided_by uuid REFERENCES people,
  outcome text CHECK (outcome IN ('refund_buyer', 'pay_seller')),
  decision_reason text,
  decided_at timestamptz,
  created_at timestamptz NOT NULL,
  CHECK ((outcome IS NULL) = (decided_at IS NULL))
);

-- Money ---------------------------------------------------------------------

CREATE TABLE payments (
  id uuid PRIMARY KEY,
  order_id uuid NOT NULL,
  buyer_id uuid NOT NULL,
  amount_cents bigint NOT NULL CHECK (amount_cents > 0),
  currency text NOT NULL CHECK (currency = 'ZAR'),
  -- held: the provider tells of another amount, so a person has to look.
  state text NOT NULL CHECK (state IN ('waiting', 'failed', 'paid', 'held')),
  -- True for the one payment that paid for the order. Any other is refunded.
  used boolean NOT NULL DEFAULT false CHECK (NOT used OR state = 'paid'),
  asked_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL,
  FOREIGN KEY (order_id, buyer_id) REFERENCES orders (id, buyer_id)
);
CREATE UNIQUE INDEX payments_one_waiting ON payments (order_id) WHERE state = 'waiting';
CREATE UNIQUE INDEX payments_one_used ON payments (order_id) WHERE used;

CREATE TABLE payment_messages (
  event_id text PRIMARY KEY,
  payment_id uuid NOT NULL REFERENCES payments,
  buyer_id uuid NOT NULL REFERENCES people,
  kind text NOT NULL,
  amount_cents bigint NOT NULL,
  currency text NOT NULL,
  state text NOT NULL CHECK (state IN ('received', 'finished', 'held')),
  held_reason text,
  created_at timestamptz NOT NULL
);

CREATE TABLE refunds (
  id uuid PRIMARY KEY,
  payment_id uuid NOT NULL REFERENCES payments,
  order_id uuid NOT NULL REFERENCES orders,
  buyer_id uuid NOT NULL REFERENCES people,
  part_id uuid UNIQUE REFERENCES order_parts,
  amount_cents bigint NOT NULL CHECK (amount_cents > 0),
  state text NOT NULL CHECK (state IN ('requested', 'sent', 'stuck')),
  tries integer NOT NULL DEFAULT 0,
  next_try_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL
);
-- A payment that bought nothing goes back whole, once.
CREATE UNIQUE INDEX refunds_whole_payment ON refunds (payment_id) WHERE part_id IS NULL;

CREATE TABLE payouts (
  id uuid PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES orders,
  part_id uuid NOT NULL UNIQUE REFERENCES order_parts,
  seller_id uuid NOT NULL REFERENCES sellers,
  amount_cents bigint NOT NULL CHECK (amount_cents > 0),
  state text NOT NULL CHECK (state IN ('requested', 'sent', 'stuck')),
  tries integer NOT NULL DEFAULT 0,
  next_try_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL
);
CREATE INDEX payouts_seller ON payouts (seller_id);

-- Double entry: the lines of one entry add up to zero. Nobody may change one.
CREATE TABLE ledger_entries (
  id uuid PRIMARY KEY,
  event_key text NOT NULL UNIQUE,
  kind text NOT NULL,
  order_id uuid NOT NULL REFERENCES orders,
  created_at timestamptz NOT NULL
);
CREATE INDEX ledger_entries_order ON ledger_entries (order_id);

CREATE TABLE ledger_lines (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  entry_id uuid NOT NULL REFERENCES ledger_entries,
  account text NOT NULL CHECK (account IN
    ('provider', 'provider_fee', 'held', 'refund_owed', 'seller_owed', 'commission')),
  seller_id uuid REFERENCES sellers,
  amount_cents bigint NOT NULL CHECK (amount_cents <> 0),
  created_at timestamptz NOT NULL,
  CHECK ((account = 'seller_owed') = (seller_id IS NOT NULL))
);
CREATE INDEX ledger_lines_entry ON ledger_lines (entry_id);

-- Telling people, and keeping watch ------------------------------------------

-- Stands in for SMS: a key for a sentence, never the sentence.
CREATE TABLE notices (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  person_id uuid NOT NULL REFERENCES people,
  part_id uuid NOT NULL REFERENCES order_parts,
  notice_key text NOT NULL,
  created_at timestamptz NOT NULL
);
CREATE INDEX notices_person ON notices (person_id, id DESC);

CREATE TABLE audit_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  person_id uuid REFERENCES people,
  kind text NOT NULL,
  detail text NOT NULL,
  created_at timestamptz NOT NULL
);

-- The demo can skip ahead, so that deadlines can be seen passing.
CREATE TABLE demo_clock (
  only_row boolean PRIMARY KEY DEFAULT true CHECK (only_row),
  ahead_seconds bigint NOT NULL CHECK (ahead_seconds >= 0)
);
INSERT INTO demo_clock (ahead_seconds) VALUES (0);

-- Who may see and do what ----------------------------------------------------

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['people', 'sellers', 'sessions', 'products', 'orders', 'order_parts',
    'order_lines', 'collection_codes', 'order_history', 'stock_movements', 'disputes', 'payments',
    'payment_messages', 'refunds', 'payouts', 'ledger_entries', 'ledger_lines', 'notices',
    'audit_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;

GRANT SELECT ON people, sellers, pickup_points, products, orders, order_parts, order_lines,
  collection_codes, order_history, stock_movements, disputes, payments, payment_messages, refunds,
  payouts, ledger_entries, ledger_lines, notices, audit_events, demo_clock TO {{app}};
-- No UPDATE or DELETE on history, stock movements, ledger, notices or audit.
GRANT INSERT ON products, orders, order_parts, order_lines, order_history,
  stock_movements, disputes, payments, payment_messages, refunds, payouts, ledger_entries,
  ledger_lines, notices, audit_events TO {{app}};
GRANT UPDATE (available, listed) ON products TO {{app}};
GRANT UPDATE (state, remind_at, reminded_at, deadline_at, handover_at, code_tries, code_locked_until)
  ON order_parts TO {{app}};
GRANT UPDATE (decided_by, outcome, decision_reason, decided_at) ON disputes TO {{app}};
GRANT UPDATE (state, used, asked_at) ON payments TO {{app}};
GRANT UPDATE (state, held_reason) ON payment_messages TO {{app}};
GRANT UPDATE (state, tries, next_try_at) ON refunds, payouts TO {{app}};
GRANT UPDATE (ahead_seconds) ON demo_clock TO {{app}};

CREATE POLICY own ON people FOR SELECT TO {{app}} USING (id = me());
CREATE POLICY everybody ON sellers FOR SELECT TO {{app}} USING (true);

CREATE POLICY see ON products FOR SELECT TO {{app}} USING (listed OR seller_id = me());
CREATE POLICY add ON products FOR INSERT TO {{app}} WITH CHECK (seller_id = me());
CREATE POLICY change ON products FOR UPDATE TO {{app}}
  USING (seller_id = me()) WITH CHECK (seller_id = me());

CREATE POLICY see ON orders FOR SELECT TO {{app}} USING (buyer_id = me() OR is_staff());
CREATE POLICY add ON orders FOR INSERT TO {{app}} WITH CHECK (buyer_id = me());

CREATE POLICY see ON order_parts FOR SELECT TO {{app}}
  USING (me() IN (buyer_id, seller_id) OR is_staff());
CREATE POLICY add ON order_parts FOR INSERT TO {{app}} WITH CHECK (buyer_id = me());
CREATE POLICY change ON order_parts FOR UPDATE TO {{app}}
  USING (me() IN (buyer_id, seller_id) OR is_staff())
  WITH CHECK (me() IN (buyer_id, seller_id) OR is_staff());

CREATE POLICY see ON order_lines FOR SELECT TO {{app}}
  USING (me() IN (buyer_id, seller_id) OR is_staff());
CREATE POLICY add ON order_lines FOR INSERT TO {{app}} WITH CHECK (buyer_id = me());

CREATE POLICY own ON collection_codes FOR SELECT TO {{app}} USING (buyer_id = me());

-- "Exists in order_parts" means: is a part that the person asking may see.
CREATE POLICY see ON order_history FOR SELECT TO {{app}}
  USING (EXISTS (SELECT 1 FROM order_parts p WHERE p.id = part_id));
CREATE POLICY add ON order_history FOR INSERT TO {{app}}
  WITH CHECK (EXISTS (SELECT 1 FROM order_parts p WHERE p.id = part_id));
CREATE POLICY see ON disputes FOR SELECT TO {{app}}
  USING (EXISTS (SELECT 1 FROM order_parts p WHERE p.id = part_id));
CREATE POLICY add ON disputes FOR INSERT TO {{app}}
  WITH CHECK (EXISTS (SELECT 1 FROM order_parts p WHERE p.id = part_id));
CREATE POLICY change ON disputes FOR UPDATE TO {{app}}
  USING (EXISTS (SELECT 1 FROM order_parts p WHERE p.id = part_id))
  WITH CHECK (EXISTS (SELECT 1 FROM order_parts p WHERE p.id = part_id));

CREATE POLICY own ON stock_movements FOR SELECT TO {{app}}
  USING (EXISTS (SELECT 1 FROM products p WHERE p.id = product_id AND p.seller_id = me()));
CREATE POLICY add ON stock_movements FOR INSERT TO {{app}}
  WITH CHECK (kind IN ('listed', 'corrected')
    AND EXISTS (SELECT 1 FROM products p WHERE p.id = product_id AND p.seller_id = me()));

CREATE POLICY see ON payments FOR SELECT TO {{app}} USING (buyer_id = me() OR is_staff());
CREATE POLICY add ON payments FOR INSERT TO {{app}} WITH CHECK (buyer_id = me());
CREATE POLICY change ON payments FOR UPDATE TO {{app}}
  USING (buyer_id = me()) WITH CHECK (buyer_id = me());
CREATE POLICY see ON payment_messages FOR SELECT TO {{app}} USING (buyer_id = me() OR is_staff());
CREATE POLICY add ON payment_messages FOR INSERT TO {{app}} WITH CHECK (buyer_id = me());
CREATE POLICY change ON payment_messages FOR UPDATE TO {{app}}
  USING (buyer_id = me()) WITH CHECK (buyer_id = me());

CREATE POLICY see ON refunds FOR SELECT TO {{app}}
  USING (buyer_id = me() OR is_staff()
    OR EXISTS (SELECT 1 FROM order_parts p WHERE p.id = part_id));
CREATE POLICY add ON refunds FOR INSERT TO {{app}}
  WITH CHECK ((part_id IS NULL AND buyer_id = me())
    OR EXISTS (SELECT 1 FROM order_parts p
               WHERE p.id = part_id AND p.buyer_id = refunds.buyer_id AND p.total_cents = amount_cents));
CREATE POLICY change ON refunds FOR UPDATE TO {{app}}
  USING (buyer_id = me()) WITH CHECK (buyer_id = me());

CREATE POLICY see ON payouts FOR SELECT TO {{app}} USING (seller_id = me() OR is_staff());
CREATE POLICY add ON payouts FOR INSERT TO {{app}}
  WITH CHECK (EXISTS (SELECT 1 FROM order_parts p
    WHERE p.id = part_id AND p.seller_id = payouts.seller_id
      AND p.total_cents - p.commission_cents = amount_cents));
CREATE POLICY change ON payouts FOR UPDATE TO {{app}}
  USING (seller_id = me()) WITH CHECK (seller_id = me());

CREATE POLICY see ON ledger_entries FOR SELECT TO {{app}}
  USING (EXISTS (SELECT 1 FROM order_parts p WHERE p.order_id = ledger_entries.order_id));
CREATE POLICY add ON ledger_entries FOR INSERT TO {{app}}
  WITH CHECK (EXISTS (SELECT 1 FROM order_parts p WHERE p.order_id = ledger_entries.order_id));
CREATE POLICY see ON ledger_lines FOR SELECT TO {{app}} USING (seller_id = me() OR is_staff());
CREATE POLICY add ON ledger_lines FOR INSERT TO {{app}}
  WITH CHECK (EXISTS (SELECT 1 FROM ledger_entries e WHERE e.id = entry_id));

CREATE POLICY own ON notices FOR SELECT TO {{app}} USING (person_id = me());
CREATE POLICY add ON notices FOR INSERT TO {{app}}
  WITH CHECK (EXISTS (SELECT 1 FROM order_parts p
    WHERE p.id = part_id AND person_id IN (p.buyer_id, p.seller_id)));

CREATE POLICY staff ON audit_events FOR SELECT TO {{app}} USING (is_staff());
CREATE POLICY add ON audit_events FOR INSERT TO {{app}}
  WITH CHECK (person_id IS NOT DISTINCT FROM me());

-- The few things that must see past a policy ----------------------------------

GRANT SELECT ON people, sessions, products, order_parts, order_lines, collection_codes, payments,
  payment_messages, refunds, payouts, ledger_lines TO {{functions}};
GRANT INSERT, DELETE ON sessions TO {{functions}};
GRANT INSERT ON stock_movements, collection_codes TO {{functions}};
GRANT SELECT ON stock_movements TO {{functions}};
GRANT UPDATE (available, listed) ON products TO {{functions}};
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['people', 'sessions', 'products', 'order_parts', 'order_lines',
    'collection_codes', 'payments', 'payment_messages', 'refunds', 'payouts', 'ledger_lines',
    'stock_movements'] LOOP
    EXECUTE format('CREATE POLICY functions ON %I FOR ALL TO {{functions}} USING (true) WITH CHECK (true)', t);
  END LOOP;
END $$;

CREATE FUNCTION demo_people() RETURNS TABLE (id uuid, name text, role text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = farmconnect, pg_temp
  AS $$ SELECT id, name, role FROM people ORDER BY role, name $$;

CREATE FUNCTION open_session(p_hash text, p_person uuid, p_hours integer) RETURNS void
  LANGUAGE sql SECURITY DEFINER SET search_path = farmconnect, pg_temp
  AS $$
    DELETE FROM sessions WHERE expires_at < now();
    INSERT INTO sessions (token_hash, person_id, expires_at)
      VALUES (p_hash, p_person, now() + make_interval(hours => p_hours));
  $$;

CREATE FUNCTION session_person(p_hash text) RETURNS TABLE (id uuid, name text, role text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = farmconnect, pg_temp
  AS $$ SELECT p.id, p.name, p.role FROM sessions s JOIN people p ON p.id = s.person_id
        WHERE s.token_hash = p_hash AND s.expires_at > now() $$;

CREATE FUNCTION close_session(p_hash text) RETURNS void
  LANGUAGE sql SECURITY DEFINER SET search_path = farmconnect, pg_temp
  AS $$ DELETE FROM sessions WHERE token_hash = p_hash $$;

-- Takes the stock for one line, in one conditional change. False: not enough.
CREATE FUNCTION take_stock(p_line uuid, p_today date, p_now timestamptz) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = farmconnect, pg_temp AS $$
DECLARE l order_lines;
BEGIN
  SELECT * INTO l FROM order_lines WHERE id = p_line AND buyer_id = me();
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO stock_movements (product_id, line_id, kind, quantity, created_at)
    VALUES (l.product_id, l.id, 'reserved', -l.quantity, p_now);
  UPDATE products SET available = available - l.quantity
    WHERE id = l.product_id AND listed AND sell_until >= p_today AND available >= l.quantity;
  RETURN FOUND;
END $$;

-- Gives back the stock of a part that ended before the handover. Once only.
CREATE FUNCTION return_stock(p_part uuid, p_pause boolean, p_now timestamptz) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = farmconnect, pg_temp AS $$
DECLARE l order_lines;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM order_parts WHERE id = p_part AND handover_at IS NULL
      AND state IN ('cancelled', 'expired') AND me() IN (buyer_id, seller_id)) THEN
    RAISE EXCEPTION 'stock of this part cannot be returned';
  END IF;
  FOR l IN SELECT * FROM order_lines WHERE part_id = p_part ORDER BY product_id LOOP
    INSERT INTO stock_movements (product_id, line_id, kind, quantity, created_at)
      VALUES (l.product_id, l.id, 'returned', l.quantity, p_now) ON CONFLICT DO NOTHING;
    IF FOUND THEN
      UPDATE products SET available = available + l.quantity, listed = listed AND NOT p_pause
        WHERE id = l.product_id;
    END IF;
  END LOOP;
END $$;

-- The seller's acceptance makes the code, and only the buyer can read it.
CREATE FUNCTION make_code(p_part uuid, p_code text, p_now timestamptz) RETURNS void
  LANGUAGE sql SECURITY DEFINER SET search_path = farmconnect, pg_temp
  AS $$ INSERT INTO collection_codes (part_id, buyer_id, code, created_at)
        SELECT id, buyer_id, p_code, p_now FROM order_parts
        WHERE id = p_part AND seller_id = me() AND state = 'accepted' $$;

CREATE FUNCTION code_is_right(p_part uuid, p_code text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = farmconnect, pg_temp
  AS $$ SELECT EXISTS (SELECT 1 FROM collection_codes c JOIN order_parts p ON p.id = c.part_id
        WHERE p.id = p_part AND p.seller_id = me() AND c.code = p_code) $$;

-- Whose payment a message is about.
CREATE FUNCTION payment_buyer(p_payment uuid) RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = farmconnect, pg_temp
  AS $$ SELECT buyer_id FROM payments WHERE id = p_payment $$;

-- The payment behind a part, for whoever has a part in it.
CREATE FUNCTION payment_of_part(p_part uuid) RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = farmconnect, pg_temp
  AS $$ SELECT y.id FROM order_parts p JOIN payments y ON y.order_id = p.order_id AND y.used
        WHERE p.id = p_part AND (me() IN (p.buyer_id, p.seller_id) OR is_staff()) $$;

-- What a job should look at, and as whom. It says nothing else.
CREATE FUNCTION work_to_do(p_now timestamptz) RETURNS TABLE (kind text, id text, person_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = farmconnect, pg_temp AS $$
  (SELECT 'message', event_id, buyer_id FROM payment_messages
     WHERE state = 'received' ORDER BY created_at LIMIT 50)
  UNION ALL
  (SELECT 'payment', id::text, buyer_id FROM payments
     WHERE state = 'waiting' AND asked_at <= p_now - interval '1 minute' ORDER BY asked_at LIMIT 50)
  UNION ALL
  (SELECT 'part', id::text, buyer_id FROM order_parts
     WHERE least(remind_at, deadline_at) <= p_now ORDER BY least(remind_at, deadline_at) LIMIT 50)
  UNION ALL
  (SELECT 'refund', id::text, buyer_id FROM refunds
     WHERE state = 'requested' AND next_try_at <= p_now ORDER BY next_try_at LIMIT 50)
  UNION ALL
  (SELECT 'payout', id::text, seller_id FROM payouts
     WHERE state = 'requested' AND next_try_at <= p_now ORDER BY next_try_at LIMIT 50)
$$;

-- Looks at every line of the entry, also those the writer may not read.
CREATE FUNCTION entry_must_balance() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = farmconnect, pg_temp AS $$
DECLARE entry uuid; total numeric; lines integer;
BEGIN
  entry := CASE TG_TABLE_NAME WHEN 'ledger_entries' THEN to_jsonb(NEW)->>'id'
                              ELSE to_jsonb(NEW)->>'entry_id' END;
  SELECT coalesce(sum(amount_cents), 0), count(*) INTO total, lines
    FROM ledger_lines WHERE entry_id = entry;
  IF total <> 0 OR lines < 2 THEN
    RAISE EXCEPTION 'ledger entry % does not balance: % cents in % lines', entry, total, lines;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER balance AFTER INSERT ON ledger_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION entry_must_balance();
CREATE CONSTRAINT TRIGGER balance AFTER INSERT ON ledger_lines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION entry_must_balance();

REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA farmconnect FROM PUBLIC;
GRANT EXECUTE ON FUNCTION me(), is_staff() TO {{app}}, {{functions}};
GRANT EXECUTE ON FUNCTION demo_people(), open_session(text, uuid, integer), session_person(text),
  close_session(text), take_stock(uuid, date, timestamptz), return_stock(uuid, boolean, timestamptz),
  make_code(uuid, text, timestamptz), code_is_right(uuid, text), payment_buyer(uuid), payment_of_part(uuid), work_to_do(timestamptz)
  TO {{app}};

RESET ROLE;
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['demo_people()', 'open_session(text, uuid, integer)',
    'session_person(text)', 'close_session(text)', 'take_stock(uuid, date, timestamptz)',
    'return_stock(uuid, boolean, timestamptz)', 'make_code(uuid, text, timestamptz)',
    'code_is_right(uuid, text)', 'payment_buyer(uuid)',
    'payment_of_part(uuid)', 'work_to_do(timestamptz)', 'entry_must_balance()'] LOOP
    EXECUTE format('ALTER FUNCTION farmconnect.%s OWNER TO {{functions}}', f);
  END LOOP;
END $$;

-- The pretend payment provider. It stands for another company's computer, so
-- nothing above refers to it, and only server/src/provider.ts reads it.
CREATE SCHEMA pretend_provider AUTHORIZATION {{owner}};
SET ROLE {{owner}};
CREATE TABLE pretend_provider.payments (
  id uuid PRIMARY KEY,
  amount_cents bigint NOT NULL,
  currency text NOT NULL,
  state text NOT NULL CHECK (state IN ('waiting', 'failed', 'paid')),
  fee_cents bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE pretend_provider.transfers (
  request_key text PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('refund', 'payout')),
  amount_cents bigint NOT NULL CHECK (amount_cents > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT USAGE ON SCHEMA pretend_provider TO {{app}};
GRANT SELECT, INSERT ON ALL TABLES IN SCHEMA pretend_provider TO {{app}};
GRANT UPDATE (state, fee_cents) ON pretend_provider.payments TO {{app}};
RESET ROLE;
