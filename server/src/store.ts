import type { Row, Tx } from "./db.js";
import type { Page, State } from "../../shared/api.js";
import { AppError } from "./errors.js";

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

/** Where a list went on: after this moment and this id. */
export interface Cursor { at: Date; id: string }
const CURSOR = /^(\d{13})_([0-9a-f-]{36})$/;

export function cursorOf(text: string | undefined): Cursor | null {
  if (text === undefined) return null;
  const [, at, id] = text.match(CURSOR) ?? [];
  if (!at || !id) throw new AppError("not_understood", 400);
  return { at: new Date(Number(at)), id };
}

const SIZE = 50;
/** One page, in the order of `column` and id. `sql` ends in its conditions. */
export async function page<T extends Row>(
  tx: Tx, sql: string, values: unknown[], column: string, way: "first" | "last", after: Cursor | null,
): Promise<Page<T>> {
  const [beyond, order] = way === "first" ? [">", "ASC"] : ["<", "DESC"];
  const [table, name] = column.split(".");
  const n = values.length;
  const rows = await tx.rows<T>(
    `${sql} AND ($${n + 1}::timestamptz IS NULL OR (${column}, ${table}.id) ${beyond} ($${n + 1}, $${n + 2}::uuid))
     ORDER BY ${column} ${order}, ${table}.id ${order} LIMIT ${SIZE + 1}`, [...values, after?.at ?? null, after?.id ?? null]);
  const items = rows.slice(0, SIZE);
  const last = items.at(-1);
  return { items, next: rows.length > SIZE && last ? `${last[name!].getTime()}_${last.id}` : null };
}

/** One page of a list with a number of its own, the newest first. */
export async function pageByLine<T extends Row>(
  tx: Tx, sql: string, values: unknown[], line: string, after: number | null, size = SIZE,
): Promise<Page<T>> {
  const n = values.length;
  const rows = await tx.rows<T>(
    `${sql} AND ($${n + 1}::bigint IS NULL OR ${line} < $${n + 1}) ORDER BY ${line} DESC LIMIT ${size + 1}`, [...values, after]);
  const name = line.split(".")[1]!;
  return { items: rows.slice(0, size), next: rows.length > size ? String(rows[size - 1]![name]) : null };
}

/** What a stranger may see: for sale, in stock or not, and not past its date. */
export const productsForSale = (tx: Tx, today: string, after: Cursor | null) =>
  page(tx, `${PRODUCT} WHERE p.listed AND p.sell_until >= $1`, [today], "p.created_at", "last", after);

export const productsOf = (tx: Tx, sellerId: string, after: Cursor | null) =>
  page(tx, `${PRODUCT} WHERE p.seller_id = $1`, [sellerId], "p.created_at", "last", after);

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
    onHold: new Set((await tx.rows("SELECT * FROM parts_on_hold($1) AS id", ids)).map((row) => row.id as string)),
    refunds: group(await tx.rows("SELECT part_id, state, tries FROM refunds WHERE part_id = ANY($1)", ids)),
    disputes: group(await tx.rows(
      "SELECT d.*, a.answer FROM disputes d LEFT JOIN dispute_answers a USING (part_id) WHERE part_id = ANY($1)", ids)),
  };
}

/** A message that no change brings: the jobs remind somebody. */
export const remind = (tx: Tx, personId: string, partId: string, key: string, at: Date) =>
  tx.rows("INSERT INTO notices (person_id, part_id, notice_key, created_at) VALUES ($1, $2, $3, $4)",
    [personId, partId, key, at]);

/** Audit events that wait until staff say that they have looked. */
export const ALERTS = ["message_for_unknown_payment", "message_with_wrong_amount"];

export const audit = (tx: Tx, kind: string, detail: string, at: Date) =>
  tx.rows("INSERT INTO audit_events (person_id, kind, detail, created_at) VALUES ($1, $2, $3, $4)",
    [tx.personId, kind, detail, at]);
