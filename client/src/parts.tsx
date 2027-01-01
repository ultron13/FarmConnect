import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { PartView } from "../../shared/api";
import { ask, sentence, useDo, useFocusNext, usePages, type Loaded } from "./ask";
import { atTime, known, onDay, rand, t, type Key } from "./words";

export function Problem({ text }: { text: string | undefined }) {
  return <div role="alert">{text && <p className="problem">{text}</p>}</div>;
}

/** Loading, failed, empty or there: every list shows all four. */
export function Shown<T>({ from, empty, children }: { from: Loaded<T[]>; empty: Key; children(items: T[]): ReactNode }) {
  if (from.data) {
    return <>
      {from.error !== undefined && <Problem text={sentence(from.error)} />}
      {from.data.length ? children(from.data) : <p className="empty">{t(empty)}</p>}
      {from.more && <button onClick={from.more}>{t("more")}</button>}
    </>;
  }
  if (from.error === undefined) return <p className="empty">{t("loading")}</p>;
  return <><Problem text={sentence(from.error)} /><button onClick={() => void from.reload()}>{t("retry")}</button></>;
}

/** What still goes on, and below it what has ended. */
export function Lists<T>({ path, empty, children }: { path: string; empty: Key; children(item: T, changed: () => Promise<void>): ReactNode }) {
  const open = usePages<T>(`${path}?show=open`);
  const done = usePages<T>(`${path}?show=done`);
  const changed = async () => { await Promise.all([open.reload(), done.reload()]); };
  const some = Boolean(done.data?.length);
  return <>
    <Shown from={open} empty={some ? "open.empty" : empty}>{(items) => items.map((item) => children(item, changed))}</Shown>
    {(some || (!done.data && done.error !== undefined)) && <section className="done" aria-label={t("done")}>
      <h2>{t("done")}</h2>
      <Shown from={done} empty={empty}>{(items) => items.map((item) => children(item, changed))}</Shown></section>}
  </>;
}

/** Stays in place while it works, so that a keyboard does not lose it. `useDo` stops a second press. */
export function Press({ busy, children, ...rest }: { busy: boolean } & React.ComponentProps<"button">) {
  return <button {...rest} aria-disabled={busy || undefined}>{busy ? t("working") : children}</button>;
}

export function Field({ label, hint, ...input }: { label: string; hint?: string } & React.ComponentProps<"input">) {
  const id = useId();
  return <div className="field">
    <label htmlFor={id}>{label}</label>
    <input id={id} aria-describedby={hint ? `${id}-hint` : undefined} {...input} />
    {hint && <small id={`${id}-hint`}>{hint}</small>}
  </div>;
}

export function Story({ label, ...area }: { label: string } & React.ComponentProps<"textarea">) {
  const id = useId();
  return <div className="field"><label htmlFor={id}>{label}</label><textarea id={id} maxLength={500} required {...area} /></div>;
}

/** One farmer's part of an order, for whoever looks at it. */
export function Part({ part, as, changed, rule }: {
  part: PartView; as: "buyer" | "seller" | "staff"; changed(): Promise<void>; rule?: string;
}) {
  const next = `next.${as}.${part.state}`;
  const stamp = useRef<HTMLElement>(null);
  const acted = useRef(false);
  // Say what became of it, to eyes and ears: the button that was pressed is gone.
  const now = `${part.state} ${part.handedOver} ${part.dispute?.answer ?? ""}`;
  useEffect(() => {
    if (acted.current) stamp.current?.focus();
    acted.current = false;
  }, [now]);
  // It went to the other list.
  useEffect(() => () => { if (acted.current) document.getElementById("main")?.focus(); }, []);

  return <section className={`part state-${part.state}`} aria-label={`${part.farmName}, ${t(`state.${part.state}`)}`}>
    <header>
      <h3>{as === "buyer" ? part.farmName : t("order.number", { number: part.number })}</h3>
      <strong className="stamp" tabIndex={-1} ref={stamp}>{t(`state.${part.state}`)}</strong>
    </header>
    {as === "staff" && part.dispute?.urgent && <p className="problem">{t("dispute.urgent")}</p>}
    <ul className="lines">
      {part.lines.map((line) => <li key={line.name + line.unit + line.priceCents + line.harvestedOn}>
        <span>{line.quantity} × {line.name}, {line.unit}<small>{t("market.harvested", { date: onDay(line.harvestedOn) })}</small></span>
        <span className="money">{rand(line.totalCents)}</span>
      </li>)}
    </ul>
    {part.commissionCents !== undefined && <p className="quiet">
      {t(as === "seller" ? "parts.share" : "parts.share.staff", { share: rand(part.totalCents - part.commissionCents), commission: rand(part.commissionCents) })}
    </p>}
    {part.code && <div className="code"><span>{t("code")}</span><output>{part.code}</output><small>{t("code.why")}</small></div>}
    {part.deadlineAt && known(next) && <p>{t(next, {
      time: atTime(part.deadlineAt), default: t(part.handedOver ? "default.pay" : "default.refund"),
    })}</p>}
    {part.dispute && <>
      <p className="quiet">{t("dispute.said", { reason: part.dispute.reason })}</p>
      <p className="quiet">{part.dispute.answer ? t("dispute.answered", { answer: part.dispute.answer }) : t("dispute.no.answer")}</p>
      {part.handedOver && <p className="quiet">{t("dispute.proved")}</p>}
      {part.dispute.decisionReason && <p className="quiet">{t("dispute.decided", { reason: part.dispute.decisionReason })}</p>}
    </>}
    {as === "buyer" && part.refund && <p className="note">{t(`refund.${part.refund}`, { total: rand(part.totalCents) })}</p>}
    {rule && <p className="quiet">{rule}</p>}
    <Actions part={part} changed={async () => { acted.current = true; await changed(); }} />
    <details>
      <summary>{t("history")}</summary>
      <ol className="history">{part.history.map((step, i) =>
        <li key={i}>{step.reason === "handover_proved" ? t("dispute.proved") : t(`state.${step.to}`)} <small>{atTime(step.at)}</small></li>)}</ol>
    </details>
  </section>;
}

function Actions({ part, changed }: { part: PartView; changed(): Promise<void> }) {
  const { busy, problem, run } = useDo();
  const [open, setOpen] = useState<"cancel" | "report">();
  const [code, setCode] = useState("");
  const [text, setText] = useState("");
  const id = useId();
  const focusNext = useFocusNext();
  const send = (path: string, body: object = {}) => run(async () => {
    try {
      await ask(path, body);
    } catch (error) {
      await changed();
      throw error;
    }
    setOpen(undefined);
    setText("");
    setCode("");
    await changed();
  });
  const may = (action: PartView["actions"][number]) => part.actions.includes(action);
  const show = (which: "cancel" | "report") => { setOpen(which); focusNext(`${id}-${which}-open`); };
  const back = () => { setOpen(undefined); focusNext(`${id}-${open}`); };
  const story = { value: text, onChange: (event: { target: { value: string } }) => setText(event.target.value) };

  return <div className="actions">
    {may("accept") && <Press busy={busy} className="main" onClick={() => send(`parts/${part.id}/accept`)}>{t("do.accept")}</Press>}
    {may("ready") && <Press busy={busy} className="main" onClick={() => send(`parts/${part.id}/ready`)}>{t("do.ready")}</Press>}
    {may("collect") && <form onSubmit={(event) => { event.preventDefault(); void send(`parts/${part.id}/collect`, { code }); }}>
      <Field label={t("do.collect")} value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, ""))}
        inputMode="numeric" autoComplete="off" maxLength={6} pattern="\d{6}" required
        {...(part.state === "disputed" && { hint: t("do.collect.proof") })} />
      <Press busy={busy} className="main">{t(part.state === "disputed" ? "do.collect.prove" : "do.collect.send")}</Press>
    </form>}
    {may("answer") && <form onSubmit={(event) => { event.preventDefault(); void send(`parts/${part.id}/answer`, { answer: text }); }}>
      <Story label={t("do.answer.why")} {...story} />
      <Press busy={busy} className="main">{t("do.answer.send")}</Press>
    </form>}
    {may("decide") && <form onSubmit={(event) => {
      event.preventDefault();
      const outcome = ((event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value;
      void send(`disputes/${part.id}/decide`, { outcome, reason: text });
    }}>
      <Story label={t("do.decide.why")} {...story} />
      <Press busy={busy} value="refund_buyer">{t("do.decide.refund_buyer")}</Press>
      <Press busy={busy} value="pay_seller">{t("do.decide.pay_seller")}</Press>
    </form>}
    {may("report") && (open === "report"
      ? <form onSubmit={(event) => { event.preventDefault(); void send(`parts/${part.id}/report`, { reason: text }); }}>
          <Story label={t("do.report.why")} {...story} autoFocus />
          <Press busy={busy} className="main">{t("do.report.send")}</Press>
          <button type="button" onClick={back}>{t("do.back")}</button>
        </form>
      : <button id={`${id}-report`} onClick={() => show("report")}>{t("do.report")}</button>)}
    {may("cancel") && (open === "cancel"
      ? <div className="ask"><p id={`${id}-cancel-open`} tabIndex={-1}>{t("do.cancel.ask")}</p>
          <Press busy={busy} className="danger" onClick={() => send(`parts/${part.id}/cancel`)}>{t("do.cancel.sure")}</Press>
          <button onClick={back}>{t("do.back")}</button></div>
      : <button id={`${id}-cancel`} onClick={() => show("cancel")}>{t("do.cancel")}</button>)}
    <Problem text={problem} />
  </div>;
}
