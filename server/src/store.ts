import type { Row, Tx } from "./db.js";
import type { State } from "../../shared/api.js";

// Every query on products, orders and their parts.

/** What buyer, farmer and staff all call the order. */
export const numberOf = (id: string): string => id.slice(0, 8).toUpperCase();

export interface PartRow extends Row {
  id: string; order_id: string; buyer_id: string; seller_id: string; state: State;
  total_cents: number; commission_cents: number; remind_at: Date | null; reminded_at: Date | null;
  deadline_at: Date | null; handover_at: Date | null; code_tries: number; code_locked_until: Date | null;
}

const PRODUCT = `SELECT p.*, s.farm_name, s.suburb, s.vat_registered
  FROM products p JOIN sellers s ON s.person_id = p.seller_id`;

/** What a stranger may see: for sale, in stock or not, and not past its date. */
export const productsForSale = (tx: Tx, today: string) =>
  tx.rows(`${PRODUCT} WHERE p.listed AND p.sell_until >= $1 ORDER BY p.created_at DESC, p.id LIMIT 100`, [today]);

export const productsOf = (tx: Tx, sellerId: string) =>
  tx.rows(`${PRODUCT} WHERE p.seller_id = $1 ORDER BY p.created_at DESC, p.id LIMIT 100`, [sellerId]);

export const productsById = (tx: Tx, ids: string[]) =>
  tx.rows(`${PRODUCT} WHERE p.id = ANY($1)`, [ids]);

/** The same key from the same person, one after the other. */
export const oneAtATime = (tx: Tx, key: string) =>
  tx.rows("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`${tx.personId}:${key}`]);

export const partById = (tx: Tx, id: string, lock = false) =>
  tx.one<PartRow>(`SELECT * FROM order_parts WHERE id = $1 ${lock ? "FOR UPDATE" : ""}`, [id]);

export const partsOfOrder = (tx: Tx, orderId: string, lock = false) =>
  tx.rows<PartRow>(`SELECT * FROM order_parts WHERE order_id = $1 ORDER BY id ${lock ? "FOR UPDATE" : ""}`, [orderId]);

/** Everything around some parts, as far as the person asking may see it. */
export async function around(tx: Tx, parts: PartRow[]) {
  const ids = [parts.map((part) => part.id)];
  const group = (rows: Row[]) => Map.groupBy(rows, (row) => row.part_id as string);
  return {
    farms: new Map((await tx.rows(
      "SELECT person_id, farm_name FROM sellers WHERE person_id = ANY($1)", [parts.map((part) => part.seller_id)],
    )).map((row) => [row.person_id as string, row.farm_name as string])),
    lines: group(await tx.rows("SELECT * FROM order_lines WHERE part_id = ANY($1) ORDER BY name, id", ids)),
    history: group(await tx.rows("SELECT * FROM order_history WHERE part_id = ANY($1) ORDER BY id", ids)),
    codes: group(await tx.rows("SELECT * FROM collection_codes WHERE part_id = ANY($1)", ids)),
    refunds: group(await tx.rows("SELECT part_id, state FROM refunds WHERE part_id = ANY($1)", ids)),
    disputes: group(await tx.rows("SELECT * FROM disputes WHERE part_id = ANY($1)", ids)),
  };
}

export const notify = (tx: Tx, personId: string, partId: string, key: string, at: Date) =>
  tx.rows("INSERT INTO notices (person_id, part_id, notice_key, created_at) VALUES ($1, $2, $3, $4)",
    [personId, partId, key, at]);

export const audit = (tx: Tx, kind: string, detail: string, at: Date) =>
  tx.rows("INSERT INTO audit_events (person_id, kind, detail, created_at) VALUES ($1, $2, $3, $4)",
    [tx.personId, kind, detail, at]);

export const addHistory = (
  tx: Tx, partId: string, from: State | null, to: State, by: string, reason: string, at: Date,
) => tx.rows(
  `INSERT INTO order_history (part_id, from_state, to_state, by_kind, reason, created_at)
   VALUES ($1, $2, $3, $4, $5, $6)`, [partId, from, to, by, reason, at]);
