-- After the audit of 2 January 2027 (FC-058 to FC-073). Step 002 checked what a
-- person wrote. Now a person only changes the state of a part, and the database
-- does the rest in the same moment: the deadline, the history, the messages,
-- the code, the stock, the refund and the payout. None can be left out or made up.
SET ROLE {{owner}};
SET search_path = farmconnect;

-- Settings that the database needs for that. Written by server/src/setup.ts.
CREATE TABLE settings (
  only_row boolean PRIMARY KEY DEFAULT true CHECK (only_row),
  commission_basis_points integer NOT NULL CHECK (commission_basis_points BETWEEN 0 AND 9999),
  pay_hours numeric NOT NULL CHECK (pay_hours > 0),
  accept_hours numeric NOT NULL CHECK (accept_hours > 0),
  ready_hours numeric NOT NULL CHECK (ready_hours > 0),
  collect_hours numeric NOT NULL CHECK (collect_hours > 0),
  no_show_hours numeric NOT NULL CHECK (no_show_hours > 0),
  report_hours numeric NOT NULL CHECK (report_hours > 0),
  dispute_hours numeric NOT NULL CHECK (dispute_hours > 0)
);
INSERT INTO settings VALUES (true, 1000, 0.25, 24, 48, 24, 24, 24, 168);
ALTER TABLE settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE settings FORCE ROW LEVEL SECURITY;
CREATE POLICY everybody ON settings FOR SELECT TO {{app}}, {{worker}}, {{functions}} USING (true);
GRANT SELECT ON settings TO {{app}}, {{worker}}, {{functions}};
GRANT SELECT ON demo_clock TO {{worker}}, {{functions}};

-- The demo's time, as server/src/clock.ts has it. In whole milliseconds, as
-- JavaScript keeps it: the lists go on from a time that it read.
CREATE FUNCTION time_here() RETURNS timestamptz LANGUAGE sql STABLE
  SET search_path = farmconnect, pg_temp
  AS $$ SELECT date_trunc('milliseconds', now()) + ahead_seconds * interval '1 second' FROM demo_clock $$;

-- New columns ------------------------------------------------------------------------

-- Which change made the part what it is now. Written by `part_may_change` alone.
ALTER TABLE order_parts ADD COLUMN moved_why text, ADD COLUMN moved_by text, ADD COLUMN moved_at timestamptz;

ALTER TABLE payments
  -- How often the bank took it back. It may do so more than once.
  ADD COLUMN reversals integer NOT NULL DEFAULT 0 CHECK (reversals >= 0),
  -- When the reversal last changed.
  ADD COLUMN reversal_at timestamptz,
  -- Staff settled it with the provider, because it was not in rand.
  ADD COLUMN outside_at timestamptz;
RESET ROLE;
UPDATE payments SET reversals = 1, reversal_at = asked_at WHERE reversal IS NOT NULL;
UPDATE payments SET outside_at = asked_at WHERE state = 'failed' AND hold_ends_at IS NOT NULL;
SET ROLE {{owner}};
ALTER TABLE payments ADD CHECK (reversal IS NULL OR (reversals > 0 AND reversal_at IS NOT NULL));

-- Some entries belong to no order, and a list needs an order of its own.
ALTER TABLE ledger_entries ALTER COLUMN order_id DROP NOT NULL,
  ADD COLUMN line bigint GENERATED ALWAYS AS IDENTITY UNIQUE;
ALTER POLICY see ON ledger_entries
  USING (is_staff() OR EXISTS (SELECT 1 FROM order_parts p WHERE p.order_id = ledger_entries.order_id));
ALTER TABLE ledger_lines DROP CONSTRAINT ledger_lines_account_check,
  ADD CONSTRAINT ledger_lines_account_check CHECK (account IN ('provider', 'provider_fee', 'held',
    'refund_owed', 'seller_owed', 'commission', 'chargeback', 'difference'));

-- A difference with the provider that staff looked into and accepted. From then
-- on our side counts it, so a change later is a difference again.
CREATE TABLE differences_explained (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  what text NOT NULL CHECK (what IN ('payment', 'reversal', 'refund', 'payout')),
  ref text NOT NULL,
  cents bigint NOT NULL CHECK (cents <> 0),
  person_id uuid NOT NULL REFERENCES people,
  note text NOT NULL,
  created_at timestamptz NOT NULL
);
CREATE INDEX order_parts_unpaid ON order_parts (buyer_id, order_id) WHERE state = 'awaiting_payment';

-- Which change, by whom, and who hears of it -------------------------------------------

ALTER TABLE part_moves ADD COLUMN tells text[] NOT NULL DEFAULT '{}' CHECK (tells <@ ARRAY['buyer', 'seller']);
RESET ROLE;
INSERT INTO part_moves (name, from_state, to_state, by_kind) VALUES
  -- The farmer let them wait, so this one is free.
  ('buyer_gave_up', 'paid', 'cancelled', 'buyer'),
  -- The bank took the payment back, and staff stop what was not handed over.
  ('payment_taken_back', 'paid', 'cancelled', 'staff'),
  ('payment_taken_back', 'accepted', 'cancelled', 'staff'),
  ('payment_taken_back', 'ready', 'cancelled', 'staff');
UPDATE part_moves SET tells = CASE
  WHEN name = 'nothing_reported' THEN '{}'
  WHEN name IN ('not_paid_in_time', 'seller_cancelled', 'seller_accepted', 'seller_ready', 'collected') THEN '{buyer}'::text[]
  WHEN name IN ('buyer_cancelled', 'buyer_gave_up') THEN '{seller}'
  ELSE '{buyer,seller}' END;
SET ROLE {{owner}};

-- When somebody is reminded, and when the part ends by itself.
CREATE FUNCTION set_deadline(p order_parts) RETURNS order_parts
  LANGUAGE plpgsql STABLE SET search_path = farmconnect, pg_temp AS $$
DECLARE s settings; remind numeric; ends numeric;
BEGIN
  SELECT * INTO STRICT s FROM settings;
  CASE p.state
    WHEN 'awaiting_payment' THEN ends := s.pay_hours;
    WHEN 'paid' THEN remind := s.accept_hours / 2; ends := s.accept_hours;
    WHEN 'accepted' THEN remind := s.ready_hours / 2; ends := s.ready_hours;
    -- The hours to the no-show run from the reminder; see server/src/worker.ts.
    WHEN 'ready' THEN remind := s.collect_hours; ends := s.collect_hours + s.no_show_hours;
    WHEN 'fulfilled' THEN ends := s.report_hours;
    -- Halfway, the farmer is reminded to answer and staff see it as urgent.
    WHEN 'disputed' THEN remind := s.dispute_hours / 2; ends := s.dispute_hours;
    ELSE NULL;
  END CASE;
  p.remind_at := time_here() + remind * interval '1 hour';
  p.deadline_at := time_here() + ends * interval '1 hour';
  p.reminded_at := NULL;
  RETURN p;
END $$;

CREATE FUNCTION part_may_begin() RETURNS trigger
  LANGUAGE plpgsql SET search_path = farmconnect, pg_temp AS $$
BEGIN
  -- Half a cent goes up, as in server/src/money.ts.
  IF NEW.commission_cents <> (SELECT div(NEW.total_cents::numeric * commission_basis_points + 5000, 10000) FROM settings) THEN
    RAISE EXCEPTION 'this commission does not add up';
  END IF;
  NEW := set_deadline(NEW);
  NEW.moved_why := 'ordered';
  NEW.moved_by := 'buyer';
  NEW.moved_at := time_here();
  RETURN NEW;
END $$;
CREATE TRIGGER may_begin BEFORE INSERT ON order_parts FOR EACH ROW EXECUTE FUNCTION part_may_begin();

CREATE OR REPLACE FUNCTION part_may_change() RETURNS trigger
  LANGUAGE plpgsql SET search_path = farmconnect, pg_temp AS $$
DECLARE who text; why text; late boolean;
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
  late := OLD.reminded_at IS NOT NULL OR coalesce(OLD.remind_at <= time_here(), false);
  SELECT name INTO why FROM part_moves
    WHERE from_state = OLD.state AND to_state = NEW.state AND by_kind = who AND (name <> 'buyer_gave_up' OR late)
    ORDER BY name = 'buyer_gave_up' DESC LIMIT 1;
  IF why IS NULL THEN
    RAISE EXCEPTION 'a % may not move a part from % to %', coalesce(who, 'stranger'), OLD.state, NEW.state;
  END IF;
  IF NEW.state = 'fulfilled' AND NEW.handover_at IS NULL THEN
    RAISE EXCEPTION 'no handover without the code';
  END IF;
  IF NEW.state = 'paid' AND NOT EXISTS (SELECT 1 FROM payments WHERE order_id = NEW.order_id AND used) THEN
    RAISE EXCEPTION 'not paid without a payment';
  END IF;
  IF why = 'payment_taken_back' AND NOT EXISTS
      (SELECT 1 FROM payments WHERE order_id = NEW.order_id AND used AND reversal = 'open') THEN
    RAISE EXCEPTION 'staff may not stop an order that was paid';
  END IF;
  NEW := set_deadline(NEW);
  NEW.moved_why := why;
  NEW.moved_by := who;
  NEW.moved_at := time_here();
  RETURN NEW;
END $$;

-- Everything that belongs to a change, done with it.
CREATE FUNCTION part_was_moved() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = farmconnect, pg_temp AS $$
DECLARE was text; paid boolean; l order_lines; y uuid;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.state = OLD.state THEN RETURN NULL; END IF;
    was := OLD.state;
  END IF;
  INSERT INTO order_history (part_id, from_state, to_state, by_kind, reason, created_at)
    VALUES (NEW.id, was, NEW.state, NEW.moved_by, NEW.moved_why, NEW.moved_at);
  IF was IS NULL THEN RETURN NULL; END IF;
  paid := was <> 'awaiting_payment';

  -- An order that was never paid was never the farmer's business.
  INSERT INTO notices (person_id, part_id, notice_key, created_at)
    SELECT CASE who WHEN 'buyer' THEN NEW.buyer_id ELSE NEW.seller_id END, NEW.id, NEW.moved_why || '.' || who, NEW.moved_at
    FROM part_moves m, unnest(m.tells) AS who
    WHERE m.name = NEW.moved_why AND m.from_state = was AND m.by_kind = NEW.moved_by
      AND (who = 'buyer' OR paid OR NEW.state = 'paid');

  IF NEW.state = 'accepted' THEN
    -- 48 random bits of a random uuid. Only the buyer can read the code.
    INSERT INTO collection_codes (part_id, buyer_id, code, created_at) VALUES (NEW.id, NEW.buyer_id,
      lpad((('x' || right(gen_random_uuid()::text, 12))::bit(48)::bigint % 1000000)::text, 6, '0'), NEW.moved_at);
  END IF;
  -- Food that was kept ready until somebody complained is not sold again.
  IF NEW.state IN ('cancelled', 'expired') AND was <> 'disputed' AND NEW.handover_at IS NULL THEN
    FOR l IN SELECT * FROM order_lines WHERE part_id = NEW.id ORDER BY product_id LOOP
      INSERT INTO stock_movements (product_id, line_id, kind, quantity, created_at)
        VALUES (l.product_id, l.id, 'returned', l.quantity, NEW.moved_at);
      -- A farmer who could not deliver looks at the listing before it goes on.
      UPDATE products SET available = available + l.quantity, listed = listed AND NEW.moved_why <> 'seller_cancelled'
        WHERE id = l.product_id;
    END LOOP;
  END IF;
  IF NEW.state = 'cancelled' AND paid THEN
    SELECT id INTO STRICT y FROM payments WHERE order_id = NEW.order_id AND used;
    INSERT INTO refunds (id, payment_id, order_id, buyer_id, part_id, amount_cents, state, next_try_at, created_at)
      VALUES (gen_random_uuid(), y, NEW.order_id, NEW.buyer_id, NEW.id, NEW.total_cents, 'requested', NEW.moved_at, NEW.moved_at);
  ELSIF NEW.state = 'completed' THEN
    INSERT INTO payouts (id, order_id, part_id, seller_id, amount_cents, state, next_try_at, created_at)
      VALUES (gen_random_uuid(), NEW.order_id, NEW.id, NEW.seller_id, NEW.total_cents - NEW.commission_cents,
        'requested', NEW.moved_at, NEW.moved_at);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER was_moved AFTER INSERT OR UPDATE OF state ON order_parts FOR EACH ROW EXECUTE FUNCTION part_was_moved();

-- A report has its reason, and an end has its decision.
CREATE FUNCTION dispute_must_be_whole() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = farmconnect, pg_temp AS $$
DECLARE d disputes;
BEGIN
  SELECT * INTO d FROM disputes WHERE part_id = NEW.id;
  IF NOT FOUND THEN RAISE EXCEPTION 'a report does not add up without its reason'; END IF;
  IF (SELECT state FROM order_parts WHERE id = NEW.id) <> 'disputed'
      AND d.outcome IS DISTINCT FROM (SELECT CASE state WHEN 'completed' THEN 'pay_seller' ELSE 'refund_buyer' END
                                      FROM order_parts WHERE id = NEW.id) THEN
    RAISE EXCEPTION 'the end of a dispute does not add up without its decision';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER dispute_whole AFTER UPDATE ON order_parts DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.state <> OLD.state AND 'disputed' IN (OLD.state, NEW.state)) EXECUTE FUNCTION dispute_must_be_whole();

-- A line says what was really sold, and not only for what price.
CREATE FUNCTION line_must_be_true() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = farmconnect, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM products r JOIN sellers s ON s.person_id = r.seller_id WHERE r.id = NEW.product_id
      AND (r.name, r.unit, r.harvested_on) = (NEW.name, NEW.unit, NEW.harvested_on)
      AND NEW.vat_treatment = CASE WHEN s.vat_registered THEN 'zero_rated' ELSE 'seller_not_registered' END) THEN
    RAISE EXCEPTION 'a line of this order does not add up';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER must_be_true BEFORE INSERT ON order_lines FOR EACH ROW EXECUTE FUNCTION line_must_be_true();

-- Payments ---------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION payment_may_change() RETURNS trigger
  LANGUAGE plpgsql SET search_path = farmconnect, pg_temp AS $$
DECLARE worker boolean := current_user = '{{worker:text}}';
BEGIN
  IF NEW.state <> OLD.state AND NOT (CASE
      -- Only what talks to the provider says whether money came.
      WHEN OLD.state IN ('waiting', 'failed') THEN worker AND OLD.outside_at IS NULL AND NEW.state IN ('paid', 'failed', 'held')
      -- Given back whole, by staff or when the hold ends. It never buys anything.
      WHEN OLD.state = 'held' AND NEW.state = 'paid' THEN NOT NEW.used AND (worker OR is_staff())
      -- Not rand, so settled with the provider outside the system.
      WHEN OLD.state = 'held' AND NEW.state = 'failed' THEN OLD.received_cents IS NULL AND NEW.outside_at IS NOT NULL AND is_staff()
      ELSE false END) THEN
    RAISE EXCEPTION 'a payment may not go from % to % here', OLD.state, NEW.state;
  END IF;
  IF NEW.outside_at IS DISTINCT FROM OLD.outside_at AND NOT (OLD.state = 'held' AND NEW.state = 'failed') THEN
    RAISE EXCEPTION 'a payment may not be settled outside here';
  END IF;
  IF NEW.reversal IS DISTINCT FROM OLD.reversal AND NOT coalesce(CASE
      -- The provider says so, and it may happen again.
      WHEN NEW.reversal = 'open' THEN worker AND NEW.state = 'paid' AND OLD.reversal IS DISTINCT FROM 'loss'
      -- Staff give it up. Where nothing is left to decide, the jobs do.
      WHEN OLD.reversal = 'open' AND NEW.reversal = 'loss' THEN (is_staff() AND NOT worker) OR (worker AND (NOT NEW.used
        OR NOT EXISTS (SELECT 1 FROM order_parts p WHERE p.order_id = NEW.order_id AND p.state <> 'cancelled')))
      WHEN NEW.reversal = 'restored' THEN worker AND OLD.reversal IN ('open', 'loss')
      ELSE false END, false) THEN
    RAISE EXCEPTION 'a reversal may not go from % to % here', OLD.reversal, NEW.reversal;
  END IF;
  IF NEW.reversals <> OLD.reversals + (CASE WHEN NEW.reversal = 'open' AND OLD.reversal IS DISTINCT FROM 'open' THEN 1 ELSE 0 END) THEN
    RAISE EXCEPTION 'a reversal may not be counted like this';
  END IF;
  IF OLD.state IN ('paid', 'held') AND OLD.received_cents IS NOT NULL AND (NEW.received_cents, NEW.fee_cents, NEW.used)
      IS DISTINCT FROM (OLD.received_cents, OLD.fee_cents, OLD.used) THEN
    RAISE EXCEPTION 'what was received does not change';
  END IF;
  RETURN NEW;
END $$;

-- The functions' own role owns these, so the administrator replaces them.
RESET ROLE;
DROP FUNCTION make_code(uuid, text, timestamptz), return_stock(uuid, boolean, timestamptz), payment_of_part(uuid),
  take_stock(uuid, date, timestamptz), work_to_do(timestamptz), our_money(), money_problems(integer), my_cancelled_orders(timestamptz, uuid);

-- A second time of the same thing has a number, and the first keeps its old key.
CREATE FUNCTION key_of(p_kind text, p_about uuid, p_round integer) RETURNS text LANGUAGE sql IMMUTABLE
  AS $$ SELECT p_kind || ':' || p_about || CASE WHEN p_round > 1 THEN ':' || p_round ELSE '' END $$;
DROP TRIGGER post ON payments;
DROP TRIGGER post ON refunds;
DROP TRIGGER post ON payouts;
DROP FUNCTION post_payment(), post_refund(), post_payout(), post(text, uuid, uuid, timestamptz, text[], bigint[], uuid);

--   difference    a difference with the provider that staff accepted
CREATE FUNCTION post(p_kind text, p_about uuid, p_round integer, p_order uuid, p_at timestamptz,
                     p_accounts text[], p_cents bigint[], p_seller uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = farmconnect, pg_temp AS $$
DECLARE entry uuid := gen_random_uuid();
BEGIN
  INSERT INTO ledger_entries (id, event_key, kind, order_id, created_at)
    VALUES (entry, key_of(p_kind, p_about, p_round), p_kind, p_order, p_at);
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
    PERFORM post('paid', NEW.id, 1, NEW.order_id, NEW.paid_at,
      ARRAY['provider', 'provider_fee'] || array_fill('held'::text, ARRAY[cardinality(parts)]),
      ARRAY[NEW.received_cents - NEW.fee_cents, NEW.fee_cents] || parts, NULL);
    -- It bought nothing, so it goes back whole.
    IF NOT NEW.used THEN
      INSERT INTO refunds (id, payment_id, order_id, buyer_id, amount_cents, state, next_try_at, created_at)
        VALUES (gen_random_uuid(), NEW.id, NEW.order_id, NEW.buyer_id, NEW.received_cents, 'requested', NEW.paid_at, NEW.paid_at);
    END IF;
  END IF;
  IF NEW.reversal IS NOT DISTINCT FROM OLD.reversal THEN RETURN NULL; END IF;
  IF NEW.reversal = 'open' THEN
    PERFORM post('reversed', NEW.id, NEW.reversals, NEW.order_id, NEW.reversal_at,
      ARRAY['chargeback', 'provider'], ARRAY[NEW.received_cents, -NEW.received_cents], NULL);
  ELSIF NEW.reversal = 'restored' THEN
    PERFORM post('restored', NEW.id, NEW.reversals, NEW.order_id, NEW.reversal_at,
      ARRAY['provider', 'chargeback'], ARRAY[NEW.received_cents, -NEW.received_cents], NULL);
    -- The bank has the buyer's money no longer, and nor does the buyer.
    UPDATE refunds SET state = 'requested', next_try_at = NEW.reversal_at, sent_at = NULL
      WHERE payment_id = NEW.id AND state = 'not_needed';
  END IF;
  -- A farmer who still has the food is told to wait, and when to go on.
  IF NEW.used AND NEW.reversal IN ('open', 'restored') THEN
    INSERT INTO notices (person_id, part_id, notice_key, created_at)
      SELECT seller_id, id, CASE NEW.reversal WHEN 'open' THEN 'payment_on_hold.seller' ELSE 'payment_is_back.seller' END, NEW.reversal_at
      FROM order_parts WHERE order_id = NEW.order_id AND state IN ('paid', 'accepted', 'ready');
  END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION post_refund() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = farmconnect, pg_temp AS $$
DECLARE round integer;
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM post('refund_requested', NEW.id, 1, NEW.order_id, NEW.created_at,
      ARRAY['held', 'refund_owed'], ARRAY[NEW.amount_cents, -NEW.amount_cents], NULL);
    RETURN NULL;
  END IF;
  IF NEW.state = OLD.state THEN RETURN NULL; END IF;
  SELECT reversals INTO round FROM payments WHERE id = NEW.payment_id;
  CASE OLD.state || ' ' || NEW.state
    WHEN 'requested sent' THEN PERFORM post('refund_sent', NEW.id, 1, NEW.order_id, NEW.sent_at,
      ARRAY['refund_owed', 'provider'], ARRAY[NEW.amount_cents, -NEW.amount_cents], NULL);
    WHEN 'requested not_needed' THEN PERFORM post('refund_not_needed', NEW.id, round, NEW.order_id, NEW.sent_at,
      ARRAY['refund_owed', 'chargeback'], ARRAY[NEW.amount_cents, -NEW.amount_cents], NULL);
    WHEN 'not_needed requested' THEN PERFORM post('refund_needed_again', NEW.id, round, NEW.order_id, NEW.next_try_at,
      ARRAY['chargeback', 'refund_owed'], ARRAY[NEW.amount_cents, -NEW.amount_cents], NULL);
    -- It had gone out all the same: the answer of an earlier try was lost.
    WHEN 'not_needed sent' THEN PERFORM post('refund_sent', NEW.id, 1, NEW.order_id, NEW.sent_at,
      ARRAY['chargeback', 'provider'], ARRAY[NEW.amount_cents, -NEW.amount_cents], NULL);
    ELSE RAISE EXCEPTION 'a refund may not go from % to %', OLD.state, NEW.state;
  END CASE;
  RETURN NULL;
END $$;

CREATE FUNCTION post_payout() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = farmconnect, pg_temp AS $$
DECLARE p order_parts;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT * INTO p FROM order_parts WHERE id = NEW.part_id;
    PERFORM post('settled', NEW.id, 1, NEW.order_id, NEW.created_at, ARRAY['held', 'seller_owed', 'commission'],
      ARRAY[p.total_cents, -NEW.amount_cents, -p.commission_cents], NEW.seller_id);
  ELSIF NEW.state = 'sent' AND OLD.state = 'requested' THEN
    PERFORM post('payout_sent', NEW.id, 1, NEW.order_id, NEW.sent_at,
      ARRAY['seller_owed', 'provider'], ARRAY[NEW.amount_cents, -NEW.amount_cents], NEW.seller_id);
  ELSIF NEW.state <> OLD.state THEN
    RAISE EXCEPTION 'a payout may not go from % to %', OLD.state, NEW.state;
  END IF;
  RETURN NULL;
END $$;

-- Only what the last comparison found, and for that amount.
CREATE FUNCTION post_difference() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = farmconnect, pg_temp AS $$
DECLARE d jsonb;
BEGIN
  SELECT x INTO d FROM (SELECT differences FROM reconciliations ORDER BY id DESC LIMIT 1) c, jsonb_array_elements(c.differences) x
    WHERE x->>'what' = NEW.what AND x->>'id' = NEW.ref
      AND coalesce((x->>'theirs')::bigint, 0) - coalesce((x->>'ours')::bigint, 0) = NEW.cents;
  IF d IS NULL THEN RAISE EXCEPTION 'this difference does not add up with the last comparison'; END IF;
  PERFORM post('difference', NEW.id, 1, (d->>'orderId')::uuid, NEW.created_at,
    ARRAY['provider', 'difference'], ARRAY[NEW.cents, -NEW.cents], NULL);
  RETURN NULL;
END $$;

-- Functions ---------------------------------------------------------------------------------

-- Takes the stock for one line, in one conditional change. False: not enough.
CREATE FUNCTION take_stock(p_line uuid) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = farmconnect, pg_temp AS $$
DECLARE l order_lines;
BEGIN
  SELECT * INTO l FROM order_lines WHERE id = p_line AND buyer_id = me();
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO stock_movements (product_id, line_id, kind, quantity, created_at)
    VALUES (l.product_id, l.id, 'reserved', -l.quantity, time_here());
  UPDATE products SET available = available - l.quantity
    WHERE id = l.product_id AND listed AND available >= l.quantity
      AND sell_until >= (time_here() AT TIME ZONE 'Africa/Johannesburg')::date;
  RETURN FOUND;
END $$;

-- Before several parts of an order give back their stock: everybody locks
-- products in the same order, so nobody waits for somebody who waits for them.
CREATE FUNCTION lock_stock(p_order uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = farmconnect, pg_temp AS $$
BEGIN
  PERFORM 1 FROM products WHERE id IN (SELECT l.product_id FROM order_lines l JOIN order_parts p ON p.id = l.part_id
    WHERE p.order_id = p_order AND (p.buyer_id = me() OR is_staff())) ORDER BY id FOR NO KEY UPDATE;
END $$;

CREATE OR REPLACE FUNCTION try_code(p_part uuid, p_code text, p_now timestamptz, p_most integer, p_wait interval) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = farmconnect, pg_temp AS $$
DECLARE p order_parts;
BEGIN
  SELECT * INTO p FROM order_parts WHERE id = p_part AND seller_id = me() FOR UPDATE;
  IF NOT FOUND OR p.state NOT IN ('ready', 'disputed') THEN RETURN 'not_now'; END IF;
  IF p.handover_at IS NOT NULL THEN RETURN 'again'; END IF;
  IF p.code_locked_until > p_now THEN RETURN 'locked'; END IF;
  IF EXISTS (SELECT 1 FROM collection_codes WHERE part_id = p_part AND code = p_code) THEN
    UPDATE order_parts SET handover_at = p_now, code_tries = 0, code_locked_until = NULL WHERE id = p_part;
    IF p.state = 'disputed' THEN
      INSERT INTO order_history (part_id, from_state, to_state, by_kind, reason, created_at)
        VALUES (p_part, 'disputed', 'disputed', 'seller', 'handover_proved', p_now);
    END IF;
    RETURN 'right';
  END IF;
  IF p.code_tries + 1 >= p_most THEN
    UPDATE order_parts SET code_tries = 0, code_locked_until = p_now + p_wait WHERE id = p_part;
    RETURN 'locks';
  END IF;
  UPDATE order_parts SET code_tries = code_tries + 1 WHERE id = p_part;
  RETURN 'wrong';
END $$;

-- How many orders cost a payment fee because this person cancelled: after
-- paying, or before and then paying all the same.
CREATE FUNCTION my_cancelled_orders(p_since timestamptz, p_except uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = farmconnect, pg_temp
  AS $$ SELECT count(DISTINCT p.order_id)::int FROM order_history h JOIN order_parts p ON p.id = h.part_id
        WHERE h.reason = 'buyer_cancelled' AND h.created_at > p_since
          AND p.buyer_id = me() AND p.order_id IS DISTINCT FROM p_except
          AND (h.from_state = 'paid' OR EXISTS (SELECT 1 FROM payments y
            WHERE y.order_id = p.order_id AND y.state = 'paid' AND NOT y.used AND y.paid_at >= h.created_at)) $$;

-- Which of these parts wait because the bank took the payment back.
CREATE FUNCTION parts_on_hold(p_parts uuid[]) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = farmconnect, pg_temp
  AS $$ SELECT p.id FROM order_parts p JOIN payments y ON y.order_id = p.order_id AND y.used AND y.reversal = 'open'
        WHERE p.id = ANY(p_parts) AND (me() IN (p.buyer_id, p.seller_id) OR is_staff()) $$;

-- Nothing goes out for an order while the bank has its money back. And no
-- farmer is paid for an order that our list and the provider's disagree about,
-- or for any while the provider has something that belongs to no order of ours.
CREATE FUNCTION must_wait(p_kind text, p_order uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = farmconnect, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM payments y WHERE y.order_id = p_order AND y.reversal = 'open')
    OR (p_kind = 'payout' AND EXISTS (
      SELECT 1 FROM (SELECT differences FROM reconciliations ORDER BY id DESC LIMIT 1) c, jsonb_array_elements(c.differences) d
      WHERE d->>'orderId' IS NULL OR d->>'orderId' = p_order::text)) $$;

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
  (SELECT 'refund', f.id::text, f.buyer_id FROM refunds f
     WHERE f.state = 'requested' AND f.next_try_at <= p_now AND NOT must_wait('refund', f.order_id)
     ORDER BY f.next_try_at LIMIT 50)
  UNION ALL
  (SELECT 'payout', o.id::text, o.seller_id FROM payouts o
     WHERE o.state = 'requested' AND o.next_try_at <= p_now AND NOT must_wait('payout', o.order_id)
     ORDER BY o.next_try_at LIMIT 50)
$$;

-- Every movement in rand at the provider that we know of, and what staff
-- explained. `settled`: booked, and since `at`.
CREATE FUNCTION our_money() RETURNS TABLE (id text, kind text, cents bigint, settled boolean, at timestamptz, order_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = farmconnect, pg_temp AS $$
  SELECT x.id, x.kind, sum(x.cents)::bigint, bool_and(x.settled), max(x.at), (array_agg(x.order_id) FILTER (WHERE x.order_id IS NOT NULL))[1]
  FROM (
    SELECT id::text, 'payment', received_cents - fee_cents, state = 'paid', paid_at, order_id FROM payments WHERE state <> 'failed'
    UNION ALL
    SELECT id::text, 'reversal', -received_cents, true, reversal_at, order_id FROM payments WHERE reversal IN ('open', 'loss')
    UNION ALL
    SELECT id::text, 'refund', -amount_cents, state = 'sent', sent_at, order_id FROM refunds WHERE state <> 'not_needed'
    UNION ALL
    SELECT id::text, 'payout', -amount_cents, state = 'sent', sent_at, order_id FROM payouts
    UNION ALL
    SELECT ref, what, cents, true, created_at, NULL FROM differences_explained
  ) AS x (id, kind, cents, settled, at, order_id) GROUP BY x.kind, x.id
$$;

-- Whose movement this is, if it is one of ours at all.
CREATE FUNCTION movement_of(p_kind text, p_id uuid) RETURNS TABLE (person_id uuid, order_id uuid, cents bigint, state text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = farmconnect, pg_temp AS $$
  SELECT buyer_id, order_id, received_cents, state FROM payments WHERE id = p_id AND p_kind IN ('payment', 'reversal')
  UNION ALL
  SELECT buyer_id, order_id, -amount_cents, state FROM refunds WHERE id = p_id AND p_kind = 'refund'
  UNION ALL
  SELECT seller_id, order_id, -amount_cents, state FROM payouts WHERE id = p_id AND p_kind = 'payout' $$;

-- Money that waits for a person. Empty for everybody but staff.
CREATE FUNCTION money_problems(p_tries integer, p_now timestamptz)
  RETURNS TABLE (kind text, id text, order_id uuid, cents bigint, since timestamptz, may_cancel boolean, total bigint)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = farmconnect, pg_temp AS $$
  SELECT x.*, count(*) OVER () FROM (
    SELECT 'refund_late', id::text, order_id, amount_cents, created_at, false FROM refunds WHERE state = 'requested' AND tries >= p_tries
    UNION ALL
    SELECT 'payout_late', id::text, order_id, amount_cents, created_at, false FROM payouts WHERE state = 'requested' AND tries >= p_tries
    UNION ALL
    SELECT CASE WHEN received_cents IS NULL THEN 'payment_other_currency' ELSE 'payment_held' END,
      id::text, order_id, received_cents, asked_at, false FROM payments WHERE state = 'held'
    UNION ALL
    SELECT 'payment_reversed', y.id::text, y.order_id, y.received_cents, y.reversal_at, EXISTS (SELECT 1 FROM order_parts p
      WHERE p.order_id = y.order_id AND y.used AND p.state IN ('paid', 'accepted', 'ready')) FROM payments y WHERE y.reversal = 'open'
    UNION ALL
    SELECT CASE WHEN d->>'orderId' IS NULL THEN 'difference_unknown' ELSE 'difference' END,
      (d->>'what') || ':' || (d->>'id'), (d->>'orderId')::uuid,
      coalesce((d->>'theirs')::bigint, 0) - coalesce((d->>'ours')::bigint, 0), c.created_at, false
    FROM (SELECT * FROM reconciliations ORDER BY reconciliations.id DESC LIMIT 1) c, jsonb_array_elements(c.differences) d
    UNION ALL
    SELECT 'not_compared', 'comparison', NULL, NULL, last, false
    FROM (SELECT coalesce((SELECT max(created_at) FROM reconciliations), (SELECT min(created_at) FROM payments)) AS last) l
    WHERE last <= p_now - interval '48 hours'
  ) AS x (kind, id, order_id, cents, since, may_cancel) WHERE is_staff() ORDER BY since LIMIT 100
$$;

-- What the whole ledger adds up to. Asks once who is asking, and not per line.
CREATE FUNCTION ledger_accounts() RETURNS TABLE (account text, cents bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = farmconnect, pg_temp AS $$
BEGIN
  IF NOT is_staff() THEN RETURN; END IF;
  RETURN QUERY SELECT l.account, sum(l.amount_cents)::bigint FROM ledger_lines l GROUP BY l.account ORDER BY l.account;
END $$;

-- Names beside what staff read in the audit trail.
CREATE FUNCTION names_of(p_people uuid[]) RETURNS TABLE (id uuid, name text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = farmconnect, pg_temp
  AS $$ SELECT id, name FROM people WHERE id = ANY(p_people) AND is_staff() $$;

-- Who may do what -----------------------------------------------------------------------------

SET ROLE {{owner}};
ALTER TABLE differences_explained ENABLE ROW LEVEL SECURITY;
ALTER TABLE differences_explained FORCE ROW LEVEL SECURITY;
CREATE POLICY staff ON differences_explained FOR SELECT TO {{app}} USING (is_staff());
CREATE POLICY add ON differences_explained FOR INSERT TO {{app}} WITH CHECK (is_staff() AND person_id = me());
GRANT SELECT, INSERT ON differences_explained TO {{app}};

-- What the database now writes itself, nobody else may.
REVOKE INSERT ON order_history, notices, refunds, payouts FROM {{app}};
REVOKE INSERT ON order_history, refunds, payouts FROM {{worker}};
REVOKE UPDATE (remind_at, deadline_at) ON order_parts FROM {{app}};
DROP POLICY add ON order_history;
DROP POLICY add_system ON order_history;
DROP POLICY add ON refunds;
DROP POLICY add_system ON refunds;
DROP POLICY add ON payouts;
DROP POLICY add_system ON payouts;
-- The jobs remind, and that is the one message that no change brings.
ALTER POLICY add ON notices TO {{worker}} WITH CHECK (notice_key LIKE 'reminder\_%' AND EXISTS (SELECT 1 FROM order_parts p
  WHERE p.id = part_id AND person_id IN (p.buyer_id, p.seller_id) AND notice_key LIKE 'reminder\_' || p.state || '.%'));
-- Nobody writes a staff decision, or an alert for staff, who is not that.
DROP POLICY add ON audit_events;
CREATE POLICY add ON audit_events FOR INSERT TO {{app}} WITH CHECK (person_id IS NOT DISTINCT FROM me()
  AND (kind IN ('role_refused', 'code_locked') OR (kind LIKE 'staff\_%' AND is_staff())));
CREATE POLICY add_system ON audit_events FOR INSERT TO {{worker}}
  WITH CHECK (person_id IS NOT DISTINCT FROM me() AND kind LIKE 'message\_%');
GRANT UPDATE (reversals, reversal_at) ON payments TO {{worker}};
GRANT UPDATE (reversal_at, outside_at) ON payments TO {{app}};

GRANT INSERT ON order_history, notices, refunds, payouts TO {{functions}};
GRANT SELECT ON disputes, part_moves, differences_explained, sellers TO {{functions}};
GRANT UPDATE (state, next_try_at, sent_at) ON refunds TO {{functions}};
ALTER POLICY everybody ON part_moves TO {{app}}, {{worker}}, {{functions}};
ALTER POLICY everybody ON sellers TO {{app}}, {{functions}};
CREATE POLICY functions ON notices FOR ALL TO {{functions}} USING (true) WITH CHECK (true);
CREATE POLICY functions ON disputes FOR SELECT TO {{functions}} USING (true);
CREATE POLICY functions ON differences_explained FOR SELECT TO {{functions}} USING (true);

RESET ROLE;
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['key_of(text, uuid, integer)', 'post(text, uuid, integer, uuid, timestamptz, text[], bigint[], uuid)', 'post_payment()',
    'post_refund()', 'post_payout()', 'post_difference()', 'part_was_moved()', 'dispute_must_be_whole()', 'line_must_be_true()',
    'take_stock(uuid)', 'lock_stock(uuid)', 'my_cancelled_orders(timestamptz, uuid)', 'parts_on_hold(uuid[])', 'must_wait(text, uuid)',
    'work_to_do(timestamptz)', 'our_money()', 'movement_of(text, uuid)', 'money_problems(integer, timestamptz)',
    'ledger_accounts()', 'names_of(uuid[])'] LOOP
    EXECUTE format('ALTER FUNCTION farmconnect.%s OWNER TO {{functions}}', f);
  END LOOP;
END $$;
CREATE TRIGGER post AFTER UPDATE ON payments FOR EACH ROW EXECUTE FUNCTION post_payment();
CREATE TRIGGER post AFTER INSERT OR UPDATE ON refunds FOR EACH ROW EXECUTE FUNCTION post_refund();
CREATE TRIGGER post AFTER INSERT OR UPDATE ON payouts FOR EACH ROW EXECUTE FUNCTION post_payout();
CREATE TRIGGER post AFTER INSERT ON differences_explained FOR EACH ROW EXECUTE FUNCTION post_difference();
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA farmconnect FROM PUBLIC;
GRANT EXECUTE ON FUNCTION time_here(), set_deadline(order_parts) TO {{app}}, {{worker}}, {{functions}};
GRANT EXECUTE ON FUNCTION take_stock(uuid), lock_stock(uuid), my_cancelled_orders(timestamptz, uuid), parts_on_hold(uuid[]),
  money_problems(integer, timestamptz), ledger_accounts(), names_of(uuid[]) TO {{app}};
GRANT EXECUTE ON FUNCTION work_to_do(timestamptz), our_money(), movement_of(text, uuid), must_wait(text, uuid) TO {{worker}};

-- The pretend provider closes a payment when we ask it to. What it holds in
-- another currency is not part of its list in rand.
RESET search_path;
