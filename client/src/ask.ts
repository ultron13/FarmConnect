import { useCallback, useEffect, useRef, useState } from "react";
import { known, t } from "./words";

/** Carries a code that words.ts has a sentence for. */
export class Refused extends Error {
  constructor(readonly code: string) { super(code); }
}
export const sentence = (error: unknown): string => {
  const key = `error.${error instanceof Refused ? error.code : "went_wrong"}`;
  return t(known(key) ? key : "error.went_wrong");
};

export async function ask<T>(path: string, body?: unknown, key?: string): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api/${path}`, body === undefined ? {} : {
      method: "POST", body: JSON.stringify(body),
      headers: { "content-type": "application/json", ...(key && { "idempotency-key": key }) },
    });
  } catch {
    throw new Refused("no_connection");
  }
  const text = await response.text().catch(() => "");
  const answer = text ? JSON.parse(text) : undefined;
  if (!response.ok) throw new Refused(answer?.code ?? "went_wrong");
  return answer as T;
}

export interface Loaded<T> { data: T | undefined; error: unknown; reload(): Promise<void> }

/** Reads something, and looks again every few seconds while the page is seen. */
export function useAsk<T>(path: string): Loaded<T> {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<unknown>();
  const turn = useRef(0);
  const reload = useCallback(async () => {
    const mine = ++turn.current;
    try {
      const answer = await ask<T>(path);
      if (mine === turn.current) { setData(answer); setError(undefined); }
    } catch (problem) {
      if (mine === turn.current) setError(problem);
    }
  }, [path]);
  useEffect(() => {
    void reload();
    const timer = setInterval(() => { if (!document.hidden) void reload(); }, 4000);
    return () => { clearInterval(timer); turn.current++; };
  }, [reload]);
  return { data, error, reload };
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
