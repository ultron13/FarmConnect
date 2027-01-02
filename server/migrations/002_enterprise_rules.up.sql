-- After the audit of 1 January 2027 (FC-034 to FC-057). Until now a policy said
-- whose row it is. Now the database also says which change each side may make.
--
--   {{app}}     answers people. It can do only what that person may do.
--   {{worker}}  does what no person does: believes the payment provider, ends
--               what is late, sends money. It still works as the row's owner.
-- Neither can write the ledger. The database writes it, from the rows that the
-- money is about, so that the two cannot disagree.
SET ROLE {{owner}};
SET search_path = farmconnect;
GRANT USAGE ON SCHEMA farmconnect TO {{worker}};

-- New columns and tables -------------------------------------------------------

ALTER TABLE products ADD COLUMN version integer NOT NULL DEFAULT 1;

-- What the provider really took, its fee, and what became of it.
ALTER TABLE payments
  ADD COLUMN received_cents bigint CHECK (received_cents > 0),
  ADD COLUMN fee_cents bigint NOT NULL DEFAULT 0 CHECK (fee_cents >= 0),
  ADD COLUMN paid_at timestamptz,
  ADD COLUMN hold_ends_at timestamptz,
  -- open: the bank took the money back, and staff have to say what now.
  ADD COLUMN reversal text CHECK (reversal IN ('open', 'loss', 'restored'));
-- The policies hide old rows even from the tables' owner, so the administrator does this.
RESET ROLE;
UPDATE payments p SET received_cents = amount_cents, paid_at = created_at, fee_cents = coalesce(
  (SELECT l.amount_cents FROM ledger_entries e JOIN ledger_lines l ON l.entry_id = e.id
   WHERE e.event_key = 'paid:' || p.id AND l.account = 'provider_fee'), 0) WHERE state = 'paid';
UPDATE payments SET hold_ends_at = created_at WHERE state = 'held';
-- A payment begun beside a held one: only one may be open. If its money comes
-- after all, the comparison with the provider finds it and gives it back.
UPDATE payments y SET state = 'failed' WHERE state = 'waiting'
  AND EXISTS (SELECT 1 FROM payments h WHERE h.order_id = y.order_id AND h.state = 'held');
SET ROLE {{owner}};
ALTER TABLE payments
  ADD CHECK (state <> 'paid' OR (received_cents IS NOT NULL AND paid_at IS NOT NULL)),
  ADD CHECK (NOT used OR received_cents = amount_cents),
  ADD UNIQUE (id, order_id, buyer_id);
-- A payment for the same order has to be settled before another may begin.
DROP INDEX payments_one_waiting;
CREATE UNIQUE INDEX payments_one_open ON payments (order_id) WHERE state IN ('waiting', 'held');

-- Nothing is given up any more: a transfer that fails is tried for ever, more
-- slowly, and staff see it from the fifth time on.
RESET ROLE;
UPDATE refunds SET state = 'requested' WHERE state = 'stuck';
UPDATE payouts SET state = 'requested' WHERE state = 'stuck';
SET ROLE {{owner}};
ALTER TABLE refunds DROP CONSTRAINT refunds_state_check, ADD COLUMN sent_at timestamptz,
  ADD CONSTRAINT refunds_state_check CHECK (state IN ('requested', 'sent', 'not_needed')),
  ADD FOREIGN KEY (payment_id, order_id, buyer_id) REFERENCES payments (id, order_id, buyer_id);
ALTER TABLE payouts DROP CONSTRAINT payouts_state_check, ADD COLUMN sent_at timestamptz,
  ADD CONSTRAINT payouts_state_check CHECK (state IN ('requested', 'sent'));
RESET ROLE;
UPDATE refunds SET sent_at = created_at WHERE state = 'sent';
UPDATE payouts SET sent_at = created_at WHERE state = 'sent';
SET ROLE {{owner}};

ALTER TABLE ledger_lines DROP CONSTRAINT ledger_lines_account_check,
  ADD CONSTRAINT ledger_lines_account_check CHECK (account IN ('provider', 'provider_fee', 'held',
    'refund_owed', 'seller_owed', 'commission', 'chargeback'));

-- The farmer's side of a dispute.
CREATE TABLE dispute_answers (
  part_id uuid PRIMARY KEY REFERENCES disputes,
  seller_id uuid NOT NULL REFERENCES sellers,
  answer text NOT NULL,
  created_at timestamptz NOT NULL
);

-- A request that changes something and has no row of its own to hold its key.
CREATE TABLE done_requests (
  person_id uuid NOT NULL REFERENCES people,
  request_key text NOT NULL,
  request_hash text NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (person_id, request_key)
);

-- Work that failed waits its turn, so that it cannot hold back the rest.
CREATE TABLE work_retries (
  kind text NOT NULL,
  id text NOT NULL,
  tries integer NOT NULL CHECK (tries > 0),
  next_at timestamptz NOT NULL,
  PRIMARY KEY (kind, id)
);

-- Our money against the provider's own list, once a day.
CREATE TABLE reconciliations (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  compared integer NOT NULL,
  under_way integer NOT NULL,
  differences jsonb NOT NULL CHECK (jsonb_typeof(differences) = 'array'),
  created_at timestamptz NOT NULL
);

-- Somebody looked at an alert, and says what they did.
CREATE TABLE alerts_seen (
  event_id bigint PRIMARY KEY REFERENCES audit_events,
  person_id uuid NOT NULL REFERENCES people,
  note text NOT NULL,
  created_at timestamptz NOT NULL
);

ALTER TABLE notices ADD CHECK (notice_key ~ '^[a-z_]+\.(buyer|seller)$');

-- Found without reading whole tables ----------------------------------------------

DROP INDEX order_parts_due;
CREATE INDEX order_parts_due ON order_parts (least(remind_at, deadline_at)) WHERE deadline_at IS NOT NULL;
CREATE INDEX order_parts_seller_open ON order_parts (seller_id, deadline_at, id) WHERE deadline_at IS NOT NULL;
CREATE INDEX order_parts_seller_done ON order_parts (seller_id, created_at, id) WHERE deadline_at IS NULL;
DROP INDEX order_parts_seller;
CREATE INDEX orders_buyer ON orders (buyer_id, created_at, id);
CREATE INDEX payments_order ON payments (order_id);
CREATE INDEX payments_asked ON payments (asked_at) WHERE state = 'waiting';
CREATE INDEX payments_held ON payments (hold_ends_at) WHERE state = 'held';
CREATE INDEX payments_reversed ON payments (id) WHERE reversal = 'open';
CREATE INDEX payment_messages_open ON payment_messages (created_at) WHERE state = 'received';
CREATE INDEX payment_messages_payment ON payment_messages (payment_id) WHERE state = 'received';
CREATE INDEX refunds_open ON refunds (next_try_at) WHERE state = 'requested';
CREATE INDEX refunds_order ON refunds (order_id);
CREATE INDEX payouts_open ON payouts (next_try_at) WHERE state = 'requested';
CREATE INDEX order_history_cancelled ON order_history (created_at) WHERE reason = 'buyer_cancelled';
CREATE INDEX audit_events_kind ON audit_events (kind, id);

-- Which change, and by whom -------------------------------------------------------

-- The same list as server/src/states.ts. A test compares them.
CREATE TABLE part_moves (
  name text NOT NULL,
  from_state text NOT NULL,
  to_state text NOT NULL,
  by_kind text NOT NULL,
  PRIMARY KEY (name, from_state, by_kind)
);
INSERT INTO part_moves (name, from_state, to_state, by_kind) VALUES
  ('payment_confirmed', 'awaiting_payment', 'paid', 'system'),
  ('not_paid_in_time', 'awaiting_payment', 'expired', 'system'),
  ('buyer_cancelled', 'awaiting_payment', 'cancelled', 'buyer'),
  ('buyer_cancelled', 'paid', 'cancelled', 'buyer'),
  ('buyer_gave_up', 'accepted', 'cancelled', 'buyer'),
  ('seller_cancelled', 'paid', 'cancelled', 'seller'),
  ('seller_cancelled', 'accepted', 'cancelled', 'seller'),
  ('seller_cancelled', 'ready', 'cancelled', 'seller'),
  ('seller_accepted', 'paid', 'accepted', 'seller'),
  ('seller_did_not_accept', 'paid', 'cancelled', 'system'),
  ('seller_ready', 'accepted', 'ready', 'seller'),
  ('seller_was_not_ready', 'accepted', 'cancelled', 'system'),
  ('collected', 'ready', 'fulfilled', 'seller'),
  ('buyer_did_not_collect', 'ready', 'completed', 'system'),
  ('buyer_reported', 'ready', 'disputed', 'buyer'),
  ('buyer_reported', 'fulfilled', 'disputed', 'buyer'),
  ('nothing_reported', 'fulfilled', 'completed', 'system'),
  ('decided_for_buyer', 'disputed', 'cancelled', 'staff'),
  ('decided_for_buyer', 'disputed', 'cancelled', 'system'),
  ('decided_for_seller', 'disputed', 'completed', 'staff'),
  ('decided_for_seller', 'disputed', 'completed', 'system');

CREATE FUNCTION part_may_change() RETURNS trigger
  LANGUAGE plpgsql SET search_path = farmconnect, pg_temp AS $$
DECLARE who text;
BEGIN
  -- Only `try_code` runs as this role, and it only counts and proves.
  IF current_user = '{{functions:text}}' THEN
    IF NEW.state <> OLD.state THEN RAISE EXCEPTION 'a code does not change the state'; END IF;
    RETURN NEW;
  END IF;
  who := CASE WHEN current_user = '{{worker:text}}' THEN 'system'
              WHEN OLD.seller_id = me() THEN 'seller'
              WHEN OLD.buyer_id = me() THEN 'buyer'
              WHEN is_staff() THEN 'staff' END;
  IF NEW.state = OLD.state THEN
    IF who IS DISTINCT FROM 'system' THEN RAISE EXCEPTION 'only the jobs move a deadline'; END IF;
    RETURN NEW;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM part_moves
      WHERE from_state = OLD.state AND to_state = NEW.state AND by_kind = who) THEN
    RAISE EXCEPTION 'a % may not move a part from % to %', coalesce(who, 'stranger'), OLD.state, NEW.state;
  END IF;
  IF NEW.state = 'fulfilled' AND NEW.handover_at IS NULL THEN
    RAISE EXCEPTION 'no handover without the code';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER may_change BEFORE UPDATE ON order_parts FOR EACH ROW EXECUTE FUNCTION part_may_change();

CREATE FUNCTION payment_may_change() RETURNS trigger
  LANGUAGE plpgsql SET search_path = farmconnect, pg_temp AS $$
DECLARE worker boolean := current_user = '{{worker:text}}';
BEGIN
  IF NEW.state <> OLD.state AND NOT (CASE
      -- Only what talks to the provider says whether money came.
      WHEN OLD.state IN ('waiting', 'failed') THEN worker AND NEW.state IN ('paid', 'failed', 'held')
      -- Given back whole, by staff or when the hold ends. It never buys anything.
      WHEN OLD.state = 'held' AND NEW.state = 'paid' THEN NOT NEW.used AND (worker OR is_staff())
      -- Not rand, so settled with the provider outside the system.
      WHEN OLD.state = 'held' AND NEW.state = 'failed' THEN OLD.received_cents IS NULL AND is_staff()
      ELSE false END) THEN
    RAISE EXCEPTION 'a payment may not go from % to % here', OLD.state, NEW.state;
  END IF;
  IF NEW.reversal IS DISTINCT FROM OLD.reversal AND NOT (CASE
      WHEN OLD.reversal IS NULL THEN worker AND NEW.reversal = 'open' AND OLD.state = 'paid'
      WHEN OLD.reversal = 'open' THEN is_staff() AND NOT worker AND NEW.reversal IN ('loss', 'restored')
      ELSE false END) THEN
    RAISE EXCEPTION 'a reversal may not go from % to % here', OLD.reversal, NEW.reversal;
  END IF;
  IF OLD.state IN ('paid', 'held') AND (NEW.received_cents, NEW.fee_cents, NEW.used)
      IS DISTINCT FROM (OLD.received_cents, OLD.fee_cents, OLD.used) THEN
    RAISE EXCEPTION 'what was received does not change';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER may_change BEFORE UPDATE ON payments FOR EACH ROW EXECUTE FUNCTION payment_may_change();

CREATE FUNCTION count_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.version := OLD.version + 1;
  RETURN NEW;
END $$;
CREATE TRIGGER version BEFORE UPDATE ON products FOR EACH ROW EXECUTE FUNCTION count_version();

-- What has to be true of the facts, whoever writes them ----------------------------

CREATE FUNCTION order_must_add_up() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = farmconnect, pg_temp AS $$
DECLARE p order_parts; wrong boolean;
BEGIN
  SELECT * INTO p FROM order_parts
    WHERE id = CASE TG_TABLE_NAME WHEN 'order_lines' THEN (to_jsonb(NEW)->>'part_id')::uuid
                                  ELSE (to_jsonb(NEW)->>'id')::uuid END;
  SELECT coalesce(sum(l.total_cents), 0) <> p.total_cents
      OR bool_or(l.price_cents <> r.price_cents OR r.seller_id <> l.seller_id)
      OR bool_or(NOT EXISTS (SELECT 1 FROM stock_movements m
           WHERE m.line_id = l.id AND m.kind = 'reserved' AND m.quantity = -l.quantity))
    INTO wrong FROM order_lines l JOIN products r ON r.id = l.product_id WHERE l.part_id = p.id;
  IF coalesce(wrong, true) OR (SELECT sum(total_cents) FROM order_parts WHERE order_id = p.order_id)
      <> (SELECT total_cents FROM orders WHERE id = p.order_id) THEN
    RAISE EXCEPTION 'order % does not add up', p.order_id;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER adds_up AFTER INSERT ON order_parts
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION order_must_add_up();
CREATE CONSTRAINT TRIGGER adds_up AFTER INSERT ON order_lines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION order_must_add_up();

CREATE FUNCTION stock_must_add_up() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = farmconnect, pg_temp AS $$
DECLARE product uuid;
BEGIN
  product := (to_jsonb(NEW)->>CASE TG_TABLE_NAME WHEN 'products' THEN 'id' ELSE 'product_id' END)::uuid;
  IF (SELECT available FROM products WHERE id = product)
      <> (SELECT coalesce(sum(quantity), 0) FROM stock_movements WHERE product_id = product) THEN
    RAISE EXCEPTION 'stock of % does not match its movements', product;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER adds_up AFTER INSERT OR UPDATE OF available ON products
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION stock_must_add_up();
CREATE CONSTRAINT TRIGGER adds_up AFTER INSERT ON stock_movements
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION stock_must_add_up();

CREATE FUNCTION refund_must_be_due() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = farmconnect, pg_temp AS $$
DECLARE y payments;
BEGIN
  SELECT * INTO y FROM payments WHERE id = NEW.payment_id FOR UPDATE;
  IF NEW.state <> 'requested' OR y.state <> 'paid' OR NOT (CASE
      WHEN NEW.part_id IS NULL THEN NOT y.used AND NEW.amount_cents = y.received_cents
      ELSE y.used AND EXISTS (SELECT 1 FROM order_parts p WHERE p.id = NEW.part_id AND p.state = 'cancelled'
             AND p.order_id = NEW.order_id AND p.total_cents = NEW.amount_cents) END)
      OR (SELECT coalesce(sum(amount_cents), 0) FROM refunds WHERE payment_id = y.id) + NEW.amount_cents > y.received_cents THEN
    RAISE EXCEPTION 'this refund is not due';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER must_be_due BEFORE INSERT ON refunds FOR EACH ROW EXECUTE FUNCTION refund_must_be_due();

CREATE FUNCTION payout_must_be_due() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = farmconnect, pg_temp AS $$
BEGIN
  IF NEW.state <> 'requested' OR NOT EXISTS (SELECT 1 FROM order_parts p WHERE p.id = NEW.part_id
      AND p.state = 'completed' AND p.order_id = NEW.order_id AND p.seller_id = NEW.seller_id
      AND p.total_cents - p.commission_cents = NEW.amount_cents) THEN
    RAISE EXCEPTION 'this payout is not due';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER must_be_due BEFORE INSERT ON payouts FOR EACH ROW EXECUTE FUNCTION payout_must_be_due();

-- The ledger writes itself ----------------------------------------------------------

-- Plus: we are owed it. Minus: we owe it, or earned it.
--   provider      what the payment provider still holds for this marketplace
--   provider_fee  what the provider kept for its work
--   held          paid by a buyer, and the order has not ended yet
--   refund_owed   going back to a buyer
--   seller_owed   going to a farmer
--   commission    what FarmConnect earned
--   chargeback    taken back by a buyer's bank, and not settled: a loss until it is
CREATE FUNCTION post(p_kind text, p_about uuid, p_order uuid, p_at timestamptz,
                     p_accounts text[], p_cents bigint[], p_seller uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = farmconnect, pg_temp AS $$
DECLARE entry uuid := gen_random_uuid();
BEGIN
  INSERT INTO ledger_entries (id, event_key, kind, order_id, created_at)
    VALUES (entry, p_kind || ':' || p_about, p_kind, p_order, p_at);
  INSERT INTO ledger_lines (entry_id, account, seller_id, amount_cents, created_at)
    SELECT entry, a, CASE WHEN a = 'seller_owed' THEN p_seller END, c, p_at
    FROM unnest(p_accounts, p_cents) WITH ORDINALITY AS x (a, c, n) WHERE c <> 0 ORDER BY n;
END $$;

CREATE FUNCTION post_payment() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = farmconnect, pg_temp AS $$
DECLARE parts bigint[];
BEGIN
  IF NEW.state = 'paid' AND OLD.state <> 'paid' THEN
    SELECT array_agg(-total_cents ORDER BY id) INTO parts FROM order_parts WHERE order_id = NEW.order_id;
    IF NOT NEW.used THEN parts := ARRAY[-NEW.received_cents]; END IF;
    PERFORM post('paid', NEW.id, NEW.order_id, NEW.paid_at,
      ARRAY['provider', 'provider_fee'] || array_fill('held'::text, ARRAY[cardinality(parts)]),
      ARRAY[NEW.received_cents - NEW.fee_cents, NEW.fee_cents] || parts, NULL);
  END IF;
  IF NEW.reversal = 'open' AND OLD.reversal IS DISTINCT FROM 'open' THEN
    PERFORM post('reversed', NEW.id, NEW.order_id, NEW.asked_at,
      ARRAY['chargeback', 'provider'], ARRAY[NEW.received_cents, -NEW.received_cents], NULL);
  ELSIF NEW.reversal = 'restored' AND OLD.reversal = 'open' THEN
    PERFORM post('restored', NEW.id, NEW.order_id, NEW.asked_at,
      ARRAY['provider', 'chargeback'], ARRAY[NEW.received_cents, -NEW.received_cents], NULL);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER post AFTER UPDATE ON payments FOR EACH ROW EXECUTE FUNCTION post_payment();

CREATE FUNCTION post_refund() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = farmconnect, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM post('refund_requested', NEW.id, NEW.order_id, NEW.created_at,
      ARRAY['held', 'refund_owed'], ARRAY[NEW.amount_cents, -NEW.amount_cents], NULL);
  ELSIF NEW.state = 'sent' AND OLD.state = 'requested' THEN
    PERFORM post('refund_sent', NEW.id, NEW.order_id, NEW.sent_at,
      ARRAY['refund_owed', 'provider'], ARRAY[NEW.amount_cents, -NEW.amount_cents], NULL);
  ELSIF NEW.state = 'not_needed' AND OLD.state = 'requested' THEN
    PERFORM post('refund_not_needed', NEW.id, NEW.order_id, NEW.sent_at,
      ARRAY['refund_owed', 'chargeback'], ARRAY[NEW.amount_cents, -NEW.amount_cents], NULL);
  ELSIF NEW.state <> OLD.state THEN
    RAISE EXCEPTION 'a refund may not go from % to %', OLD.state, NEW.state;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER post AFTER INSERT OR UPDATE ON refunds FOR EACH ROW EXECUTE FUNCTION post_refund();

CREATE FUNCTION post_payout() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = farmconnect, pg_temp AS $$
DECLARE p order_parts;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT * INTO p FROM order_parts WHERE id = NEW.part_id;
    PERFORM post('settled', NEW.id, NEW.order_id, NEW.created_at, ARRAY['held', 'seller_owed', 'commission'],
      ARRAY[p.total_cents, -NEW.amount_cents, -p.commission_cents], NEW.seller_id);
  ELSIF NEW.state = 'sent' AND OLD.state = 'requested' THEN
    PERFORM post('payout_sent', NEW.id, NEW.order_id, NEW.sent_at,
      ARRAY['seller_owed', 'provider'], ARRAY[NEW.amount_cents, -NEW.amount_cents], NEW.seller_id);
  ELSIF NEW.state <> OLD.state THEN
    RAISE EXCEPTION 'a payout may not go from % to %', OLD.state, NEW.state;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER post AFTER INSERT OR UPDATE ON payouts FOR EACH ROW EXECUTE FUNCTION post_payout();

-- Functions ---------------------------------------------------------------------------

-- These belong to the functions' own role, so the administrator takes them away.
RESET ROLE;
DROP FUNCTION code_is_right(uuid, text), work_to_do(timestamptz);
SET ROLE {{owner}};

-- One try of the buyer's code, by the farmer: right, wrong, or locked after too many.
CREATE FUNCTION try_code(p_part uuid, p_code text, p_now timestamptz, p_most integer, p_wait interval) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = farmconnect, pg_temp AS $$
DECLARE p order_parts;
BEGIN
  SELECT * INTO p FROM order_parts WHERE id = p_part AND seller_id = me() FOR UPDATE;
  IF NOT FOUND OR p.state NOT IN ('ready', 'disputed') THEN RETURN 'not_now'; END IF;
  IF p.handover_at IS NOT NULL THEN RETURN 'again'; END IF;
  IF p.code_locked_until > p_now THEN RETURN 'locked'; END IF;
  IF EXISTS (SELECT 1 FROM collection_codes WHERE part_id = p_part AND code = p_code) THEN
    UPDATE order_parts SET handover_at = p_now, code_tries = 0, code_locked_until = NULL WHERE id = p_part;
    RETURN 'right';
  END IF;
  IF p.code_tries + 1 >= p_most THEN
    UPDATE order_parts SET code_tries = 0, code_locked_until = p_now + p_wait WHERE id = p_part;
    RETURN 'locks';
  END IF;
  UPDATE order_parts SET code_tries = code_tries + 1 WHERE id = p_part;
  RETURN 'wrong';
END $$;

-- How many paid orders this person cancelled before the farmer accepted.
CREATE FUNCTION my_cancelled_orders(p_since timestamptz, p_except uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = farmconnect, pg_temp
  AS $$ SELECT count(DISTINCT p.order_id)::int FROM order_history h JOIN order_parts p ON p.id = h.part_id
        WHERE h.reason = 'buyer_cancelled' AND h.from_state = 'paid' AND h.created_at > p_since
          AND p.buyer_id = me() AND p.order_id IS DISTINCT FROM p_except $$;

-- What a job should look at, and as whom. It says nothing else.
CREATE FUNCTION work_to_do(p_now timestamptz) RETURNS TABLE (kind text, id text, person_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = farmconnect, pg_temp AS $$
  (SELECT 'message', m.event_id, m.buyer_id FROM payment_messages m
     WHERE m.state = 'received' AND NOT EXISTS (SELECT 1 FROM work_retries r
       WHERE r.kind = 'message' AND r.id = m.event_id AND r.next_at > p_now)
     ORDER BY m.created_at LIMIT 50)
  UNION ALL
  (SELECT 'payment', y.id::text, y.buyer_id FROM payments y
     WHERE y.state = 'waiting' AND y.asked_at <= p_now - interval '1 minute' AND NOT EXISTS (SELECT 1 FROM work_retries r
       WHERE r.kind = 'payment' AND r.id = y.id::text AND r.next_at > p_now)
     ORDER BY y.asked_at LIMIT 50)
  UNION ALL
  (SELECT 'held', y.id::text, y.buyer_id FROM payments y
     WHERE y.state = 'held' AND y.received_cents IS NOT NULL AND y.hold_ends_at <= p_now AND NOT EXISTS (SELECT 1 FROM work_retries r
       WHERE r.kind = 'held' AND r.id = y.id::text AND r.next_at > p_now)
     ORDER BY y.hold_ends_at LIMIT 50)
  UNION ALL
  (SELECT 'part', p.id::text, p.buyer_id FROM order_parts p
     WHERE p.deadline_at IS NOT NULL AND least(p.remind_at, p.deadline_at) <= p_now AND NOT EXISTS (SELECT 1 FROM work_retries r
       WHERE r.kind = 'part' AND r.id = p.id::text AND r.next_at > p_now)
     ORDER BY least(p.remind_at, p.deadline_at) LIMIT 50)
  UNION ALL
  -- While the bank has the money back, nothing goes out for that order.
  (SELECT 'refund', f.id::text, f.buyer_id FROM refunds f
     WHERE f.state = 'requested' AND f.next_try_at <= p_now
       AND NOT EXISTS (SELECT 1 FROM payments y WHERE y.id = f.payment_id AND y.reversal = 'open')
     ORDER BY f.next_try_at LIMIT 50)
  UNION ALL
  -- And no farmer is paid while our money and the provider's disagree.
  (SELECT 'payout', o.id::text, o.seller_id FROM payouts o
     WHERE o.state = 'requested' AND o.next_try_at <= p_now
       AND NOT EXISTS (SELECT 1 FROM payments y WHERE y.order_id = o.order_id AND y.used AND y.reversal = 'open')
       AND coalesce((SELECT jsonb_array_length(c.differences) = 0 FROM reconciliations c ORDER BY c.id DESC LIMIT 1), true)
     ORDER BY o.next_try_at LIMIT 50)
$$;

-- Every movement at the provider that we know of. `settled`: we have booked it.
CREATE FUNCTION our_money() RETURNS TABLE (id text, kind text, cents bigint, settled boolean)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = farmconnect, pg_temp AS $$
  SELECT id::text, 'payment', received_cents - fee_cents, state = 'paid' FROM payments WHERE state <> 'failed'
  UNION ALL
  SELECT id::text, 'reversal', -received_cents, true FROM payments WHERE reversal IN ('open', 'loss')
  UNION ALL
  SELECT id::text, 'refund', -amount_cents, state = 'sent' FROM refunds WHERE state <> 'not_needed'
  UNION ALL
  SELECT id::text, 'payout', -amount_cents, state = 'sent' FROM payouts
$$;

-- Money that waits for a person. Empty for everybody but staff.
CREATE FUNCTION money_problems(p_tries integer) RETURNS TABLE (kind text, id text, order_id uuid, cents bigint, since timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = farmconnect, pg_temp AS $$
  SELECT x.* FROM (
    SELECT 'refund_late', id::text, order_id, amount_cents, created_at FROM refunds WHERE state = 'requested' AND tries >= p_tries
    UNION ALL
    SELECT 'payout_late', id::text, order_id, amount_cents, created_at FROM payouts WHERE state = 'requested' AND tries >= p_tries
    UNION ALL
    SELECT CASE WHEN received_cents IS NULL THEN 'payment_other_currency' ELSE 'payment_held' END,
      id::text, order_id, received_cents, asked_at FROM payments WHERE state = 'held'
    UNION ALL
    SELECT 'payment_reversed', id::text, order_id, received_cents, asked_at FROM payments WHERE reversal = 'open'
  ) AS x (kind, id, order_id, cents, since) WHERE is_staff() ORDER BY since LIMIT 200
$$;

-- Who may see and do what ---------------------------------------------------------------

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['dispute_answers', 'done_requests', 'work_retries', 'reconciliations', 'alerts_seen', 'part_moves'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;
CREATE POLICY everybody ON part_moves FOR SELECT TO {{app}}, {{worker}} USING (true);
GRANT SELECT ON part_moves TO {{app}}, {{worker}};

-- The application gives up what belongs to the jobs or to the database.
REVOKE INSERT ON payment_messages, ledger_entries, ledger_lines FROM {{app}};
REVOKE UPDATE (handover_at, code_tries, code_locked_until, reminded_at) ON order_parts FROM {{app}};
REVOKE UPDATE (state, used, asked_at) ON payments FROM {{app}};
REVOKE UPDATE (state, held_reason) ON payment_messages FROM {{app}};
REVOKE UPDATE (state, tries, next_try_at) ON refunds, payouts FROM {{app}};
DROP POLICY add ON ledger_entries;
DROP POLICY add ON ledger_lines;

-- Reading: the jobs see what the row's owner sees.
ALTER POLICY own ON people TO {{app}}, {{worker}};
ALTER POLICY see ON orders TO {{app}}, {{worker}};
ALTER POLICY see ON order_parts TO {{app}}, {{worker}};
ALTER POLICY see ON order_lines TO {{app}}, {{worker}};
ALTER POLICY see ON order_history TO {{app}}, {{worker}};
ALTER POLICY see ON disputes TO {{app}}, {{worker}};
ALTER POLICY see ON payments TO {{app}}, {{worker}};
ALTER POLICY see ON payment_messages TO {{app}}, {{worker}};
ALTER POLICY see ON refunds TO {{app}}, {{worker}};
ALTER POLICY see ON payouts TO {{app}}, {{worker}};
GRANT SELECT ON people, orders, order_parts, order_lines, order_history, disputes, payments,
  payment_messages, refunds, payouts, dispute_answers, work_retries, reconciliations TO {{worker}};
GRANT SELECT ON dispute_answers, done_requests, reconciliations, alerts_seen TO {{app}};

-- Orders: a part begins unpaid, and changes only as `part_may_change` allows.
ALTER POLICY add ON order_parts WITH CHECK (buyer_id = me() AND state = 'awaiting_payment'
  AND handover_at IS NULL AND code_tries = 0 AND code_locked_until IS NULL);
ALTER POLICY change ON order_parts TO {{app}}, {{worker}};
GRANT UPDATE (state, remind_at, reminded_at, deadline_at) ON order_parts TO {{worker}};

-- History says who it really was, and where the part really is.
DROP POLICY add ON order_history;
CREATE POLICY add ON order_history FOR INSERT TO {{app}}
  WITH CHECK (EXISTS (SELECT 1 FROM order_parts p WHERE p.id = part_id AND p.state = to_state
    AND CASE by_kind WHEN 'buyer' THEN p.buyer_id = me() WHEN 'seller' THEN p.seller_id = me()
                     WHEN 'staff' THEN is_staff() ELSE false END));
CREATE POLICY add_system ON order_history FOR INSERT TO {{worker}}
  WITH CHECK (by_kind = 'system' AND EXISTS (SELECT 1 FROM order_parts p WHERE p.id = part_id AND p.state = to_state));
GRANT INSERT ON order_history, notices, audit_events, refunds, payouts, payment_messages, work_retries, reconciliations TO {{worker}};

-- Disputes: the buyer opens one, the farmer answers, and staff decide in their own name.
DROP POLICY add ON disputes;
DROP POLICY change ON disputes;
CREATE POLICY open ON disputes FOR INSERT TO {{app}}
  WITH CHECK (outcome IS NULL AND decided_by IS NULL AND decision_reason IS NULL
    AND EXISTS (SELECT 1 FROM order_parts p WHERE p.id = part_id AND p.buyer_id = me() AND p.state = 'disputed'));
CREATE POLICY decide ON disputes FOR UPDATE TO {{app}}
  USING (is_staff() AND outcome IS NULL) WITH CHECK (is_staff() AND decided_by = me() AND decision_reason IS NOT NULL);
CREATE POLICY end_late ON disputes FOR UPDATE TO {{worker}}
  USING (outcome IS NULL AND EXISTS (SELECT 1 FROM order_parts p WHERE p.id = part_id))
  WITH CHECK (decided_by IS NULL AND decision_reason IS NULL);
GRANT UPDATE (outcome, decided_at) ON disputes TO {{worker}};
CREATE POLICY see ON dispute_answers FOR SELECT TO {{app}}, {{worker}}
  USING (EXISTS (SELECT 1 FROM order_parts p WHERE p.id = part_id));
CREATE POLICY answer ON dispute_answers FOR INSERT TO {{app}}
  WITH CHECK (seller_id = me() AND EXISTS (SELECT 1 FROM order_parts p
    WHERE p.id = part_id AND p.seller_id = me() AND p.state = 'disputed'));
GRANT INSERT ON dispute_answers TO {{app}};

-- Payments: the buyer begins one for the order's own amount. The rest is the jobs'.
ALTER POLICY add ON payments WITH CHECK (buyer_id = me() AND state = 'waiting' AND NOT used
  AND received_cents IS NULL AND reversal IS NULL
  AND EXISTS (SELECT 1 FROM orders o WHERE o.id = order_id AND o.total_cents = amount_cents));
DROP POLICY change ON payments;
CREATE POLICY believe ON payments FOR UPDATE TO {{worker}} USING (buyer_id = me()) WITH CHECK (buyer_id = me());
CREATE POLICY settle ON payments FOR UPDATE TO {{app}}
  USING (is_staff() AND (state = 'held' OR reversal = 'open')) WITH CHECK (is_staff());
GRANT UPDATE (state, used, asked_at, received_cents, fee_cents, paid_at, hold_ends_at, reversal) ON payments TO {{worker}};
GRANT UPDATE (state, paid_at, reversal) ON payments TO {{app}};

DROP POLICY add ON payment_messages;
DROP POLICY change ON payment_messages;
CREATE POLICY add ON payment_messages FOR INSERT TO {{worker}} WITH CHECK (buyer_id = me());
CREATE POLICY change ON payment_messages FOR UPDATE TO {{worker}} USING (buyer_id = me()) WITH CHECK (buyer_id = me());
GRANT UPDATE (state) ON payment_messages TO {{worker}};

-- Refunds and payouts: `must_be_due` checks the facts, and these who may ask.
DROP POLICY add ON refunds;
DROP POLICY change ON refunds;
CREATE POLICY add ON refunds FOR INSERT TO {{app}}
  WITH CHECK (is_staff() OR EXISTS (SELECT 1 FROM order_parts p WHERE p.id = part_id AND me() IN (p.buyer_id, p.seller_id)));
CREATE POLICY add_system ON refunds FOR INSERT TO {{worker}} WITH CHECK (buyer_id = me());
CREATE POLICY send ON refunds FOR UPDATE TO {{worker}} USING (buyer_id = me()) WITH CHECK (buyer_id = me());
CREATE POLICY again ON refunds FOR UPDATE TO {{app}}
  USING (is_staff() AND state = 'requested') WITH CHECK (is_staff() AND state = 'requested');
DROP POLICY add ON payouts;
DROP POLICY change ON payouts;
CREATE POLICY add ON payouts FOR INSERT TO {{app}} WITH CHECK (is_staff());
CREATE POLICY add_system ON payouts FOR INSERT TO {{worker}}
  WITH CHECK (EXISTS (SELECT 1 FROM order_parts p WHERE p.id = part_id));
CREATE POLICY send ON payouts FOR UPDATE TO {{worker}} USING (seller_id = me()) WITH CHECK (seller_id = me());
CREATE POLICY again ON payouts FOR UPDATE TO {{app}}
  USING (is_staff() AND state = 'requested') WITH CHECK (is_staff() AND state = 'requested');
GRANT UPDATE (state, tries, next_try_at, sent_at) ON refunds, payouts TO {{worker}};
GRANT UPDATE (next_try_at) ON refunds, payouts TO {{app}};

ALTER POLICY add ON notices TO {{app}}, {{worker}};
ALTER POLICY add ON audit_events TO {{app}}, {{worker}};

CREATE POLICY own ON done_requests FOR SELECT TO {{app}} USING (person_id = me());
CREATE POLICY add ON done_requests FOR INSERT TO {{app}} WITH CHECK (person_id = me());
GRANT INSERT ON done_requests TO {{app}};
CREATE POLICY jobs ON work_retries FOR ALL TO {{worker}} USING (true) WITH CHECK (true);
GRANT UPDATE, DELETE ON work_retries TO {{worker}};
CREATE POLICY jobs ON reconciliations FOR ALL TO {{worker}} USING (true) WITH CHECK (true);
CREATE POLICY staff ON reconciliations FOR SELECT TO {{app}} USING (is_staff());
CREATE POLICY staff ON alerts_seen FOR SELECT TO {{app}} USING (is_staff());
CREATE POLICY add ON alerts_seen FOR INSERT TO {{app}} WITH CHECK (is_staff() AND person_id = me());
GRANT INSERT ON alerts_seen TO {{app}};

-- The functions' own role.
GRANT SELECT ON orders, order_history, ledger_entries, reconciliations, work_retries TO {{functions}};
GRANT INSERT ON ledger_entries, ledger_lines TO {{functions}};
-- FOR UPDATE asks for a right to change. It changes no payment.
GRANT UPDATE (asked_at) ON payments TO {{functions}};
GRANT UPDATE (handover_at, code_tries, code_locked_until) ON order_parts TO {{functions}};
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['orders', 'order_history', 'ledger_entries', 'reconciliations', 'work_retries'] LOOP
    EXECUTE format('CREATE POLICY functions ON %I FOR ALL TO {{functions}} USING (true) WITH CHECK (true)', t);
  END LOOP;
END $$;

RESET ROLE;
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['try_code(uuid, text, timestamptz, integer, interval)', 'my_cancelled_orders(timestamptz, uuid)',
    'work_to_do(timestamptz)', 'our_money()', 'money_problems(integer)', 'order_must_add_up()', 'stock_must_add_up()', 'refund_must_be_due()',
    'payout_must_be_due()', 'post(text, uuid, uuid, timestamptz, text[], bigint[], uuid)', 'post_payment()',
    'post_refund()', 'post_payout()'] LOOP
    EXECUTE format('ALTER FUNCTION farmconnect.%s OWNER TO {{functions}}', f);
  END LOOP;
END $$;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA farmconnect FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION payment_buyer(uuid) FROM {{app}};
GRANT EXECUTE ON FUNCTION try_code(uuid, text, timestamptz, integer, interval),
  my_cancelled_orders(timestamptz, uuid), money_problems(integer) TO {{app}};
GRANT EXECUTE ON FUNCTION me(), is_staff(), work_to_do(timestamptz), our_money(), payment_buyer(uuid),
  payment_of_part(uuid), return_stock(uuid, boolean, timestamptz) TO {{worker}};

-- The pretend provider can now take a payment back, as a bank does.
SET ROLE {{owner}};
ALTER TABLE pretend_provider.payments DROP CONSTRAINT payments_state_check,
  ADD CONSTRAINT payments_state_check CHECK (state IN ('waiting', 'failed', 'paid', 'reversed'));
GRANT UPDATE (amount_cents) ON pretend_provider.payments TO {{app}};
RESET ROLE;
