import { useCallback, useEffect, useRef, useState } from "react";
import type { Page } from "../../shared/api";
import { known, t } from "./words";

/** Carries a code that words.ts has a sentence for. */
export class Refused extends Error {
  constructor(readonly code: string) { super(code); }
}
export const sentence = (error: unknown): string => {
  const key = `error.${error instanceof Refused ? error.code : "went_wrong"}`;
  return t(known(key) ? key : "error.went_wrong");
};

/** Longer than any slow phone needs, and shorter than for ever. */
const PATIENCE = 30_000;

export async function ask<T>(path: string, body?: unknown, key?: string): Promise<T> {
  let response: Response, text: string;
  try {
    response = await fetch(`/api/${path}`, {
      signal: AbortSignal.timeout(PATIENCE),
      ...(body !== undefined && {
        method: "POST", body: JSON.stringify(body),
        headers: { "content-type": "application/json", ...(key && { "idempotency-key": key }) },
      }),
    });
    text = await response.text();
  } catch {
    throw new Refused("no_connection");
  }
  let answer: unknown;
  try { answer = text ? JSON.parse(text) : undefined; } catch { throw new Refused("went_wrong"); }
  if (!response.ok) throw new Refused((answer as { code?: string } | undefined)?.code ?? "went_wrong");
  return answer as T;
}

export interface Loaded<T> { data: T | undefined; error: unknown; reload(): Promise<void>; more?: (() => void) | undefined }

/** Reads something, and looks again every few seconds while the page is seen. */
export function useLoaded<T>(load: () => Promise<T>): Loaded<T> {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<unknown>();
  const turn = useRef(0);
  const underWay = useRef(0);
  // After somebody did something: what was asked before that is out of date.
  const reload = useCallback(async () => {
    const mine = ++turn.current;
    underWay.current = mine;
    try {
      const answer = await load();
      if (mine === turn.current) { setData(answer); setError(undefined); }
    } catch (problem) {
      if (mine === turn.current) setError(problem);
    } finally {
      if (mine === underWay.current) underWay.current = 0;
    }
  }, [load]);
  useEffect(() => {
    void reload();
    // On a slow connection an answer takes longer than this. Let it arrive.
    const timer = setInterval(() => { if (!document.hidden && !underWay.current) void reload(); }, 4000);
    return () => { clearInterval(timer); turn.current++; };
  }, [reload]);
  return { data, error, reload };
}

export const useAsk = <T>(path: string): Loaded<T> => useLoaded(useCallback(() => ask<T>(path), [path]));

/** A list in pages. `more` is there while the server has more. */
export function usePages<T>(path: string): Loaded<T[]> {
  const [pages, setPages] = useState(1);
  const { data, ...rest } = useLoaded(useCallback(async () => {
    const items: T[] = [];
    let next: string | null = "";
    for (let page = 0; page < pages && next !== null; page++) {
      const answer: Page<T> = await ask(next ? `${path}${path.includes("?") ? "&" : "?"}after=${next}` : path);
      items.push(...answer.items);
      next = answer.next;
    }
    return { items, more: next !== null };
  }, [path, pages]));
  return { ...rest, data: data?.items, more: data?.more ? () => setPages((n) => n + 1) : undefined };
}

/** One press at a time, and what became of it. */
export function useDo(): { busy: boolean; problem: string | undefined; run(work: () => Promise<unknown>): Promise<void> } {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const now = useRef(false);
  const run = useCallback(async (work: () => Promise<unknown>) => {
    if (now.current) return;
    now.current = true;
    setBusy(true);
    setProblem(undefined);
    try { await work(); } catch (error) { setProblem(sentence(error)); } finally { now.current = false; setBusy(false); }
  }, []);
  return { busy, problem, run };
}

/** Where a screen reader goes on when the whole page changed. */
export const focusMain = (): void => { setTimeout(() => document.getElementById("main")?.focus()); };

/**
 * A button that disappears takes the keyboard's place with it. Names the ids
 * that may take over; the first one that can be used gets the focus.
 */
export function useFocusNext(): (...ids: string[]) => void {
  const wanted = useRef<string[]>([]);
  useEffect(() => {
    for (const id of wanted.current) {
      const element = document.getElementById(id);
      if (!element || element.matches(":disabled")) continue;
      element.focus();
      wanted.current = [];
      return;
    }
  });
  return (...ids) => { wanted.current = ids; };
}
