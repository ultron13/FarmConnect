import { useId, useState, type ReactNode } from "react";
import type { PartView } from "../../shared/api";
import { ask, sentence, useDo, type Loaded } from "./ask";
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
    </>;
  }
  if (from.error === undefined) return <p className="empty">{t("loading")}</p>;
  return <><Problem text={sentence(from.error)} /><button onClick={() => void from.reload()}>{t("retry")}</button></>;
}

export function Press({ busy, children, ...rest }: { busy: boolean } & React.ComponentProps<"button">) {
  return <button {...rest} disabled={busy || rest.disabled}>{busy ? t("working") : children}</button>;
}

export function Field({ label, hint, ...input }: { label: string; hint?: string } & React.ComponentProps<"input">) {
  const id = useId();
  return <div className="field">
    <label htmlFor={id}>{label}</label>
    <input id={id} aria-describedby={hint ? `${id}-hint` : undefined} {...input} />
    {hint && <small id={`${id}-hint`}>{hint}</small>}
  </div>;
}

/** One farmer's part of an order, for whoever looks at it. */
export function Part({ part, as, changed }: { part: PartView; as: "buyer" | "seller" | "staff"; changed(): Promise<void> }) {
  const next = `next.${as}.${part.state}`;
  return <section className={`part state-${part.state}`} aria-label={`${part.farmName}, ${t(`state.${part.state}`)}`}>
    <header>
      <h3>{as === "buyer" ? part.farmName : t("order.number", { number: part.number })}</h3>
      <strong className="stamp">{t(`state.${part.state}`)}</strong>
    </header>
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
    {part.dispute && <p className="quiet">{t("dispute.said", { reason: part.dispute.reason })}</p>}
    {part.dispute?.decisionReason && <p className="quiet">{t("dispute.decided", { reason: part.dispute.decisionReason })}</p>}
    {as === "buyer" && part.refund && <p className="note">{t(`refund.${part.refund}`, { total: rand(part.totalCents) })}</p>}
    <Actions part={part} changed={changed} />
    <details>
      <summary>{t("history")}</summary>
      <ol className="history">{part.history.map((step, i) =>
        <li key={i}>{t(`state.${step.to}`)} <small>{atTime(step.at)}</small></li>)}</ol>
    </details>
  </section>;
}

function Actions({ part, changed }: { part: PartView; changed(): Promise<void> }) {
  const { busy, problem, run } = useDo();
  const [open, setOpen] = useState<"cancel" | "report">();
  const [text, setText] = useState("");
  const send = (path: string, body: object = {}) => run(async () => {
    try {
      await ask(path, body);
      setOpen(undefined);
      setText("");
    } finally {
      await changed();
    }
  });
  const may = (action: PartView["actions"][number]) => part.actions.includes(action);
  const id = useId();

  return <div className="actions">
    {may("accept") && <Press busy={busy} className="main" onClick={() => send(`parts/${part.id}/accept`)}>{t("do.accept")}</Press>}
    {may("ready") && <Press busy={busy} className="main" onClick={() => send(`parts/${part.id}/ready`)}>{t("do.ready")}</Press>}
    {may("collect") && <form onSubmit={(event) => { event.preventDefault(); void send(`parts/${part.id}/collect`, { code: text }); }}>
      <Field label={t("do.collect")} value={text} onChange={(event) => setText(event.target.value.replace(/\D/g, ""))}
        inputMode="numeric" autoComplete="off" maxLength={6} pattern="\d{6}" required />
      <Press busy={busy} className="main">{t("do.collect.send")}</Press>
    </form>}
    {may("decide") && <form onSubmit={(event) => {
      event.preventDefault();
      const outcome = ((event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value;
      void send(`disputes/${part.id}/decide`, { outcome, reason: text });
    }}>
      <div className="field"><label htmlFor={id}>{t("do.decide.why")}</label>
        <textarea id={id} value={text} onChange={(event) => setText(event.target.value)} maxLength={500} required /></div>
      <Press busy={busy} value="refund_buyer">{t("do.decide.refund_buyer")}</Press>
      <Press busy={busy} value="pay_seller">{t("do.decide.pay_seller")}</Press>
    </form>}
    {may("report") && (open === "report"
      ? <form onSubmit={(event) => { event.preventDefault(); void send(`parts/${part.id}/report`, { reason: text }); }}>
          <div className="field"><label htmlFor={id}>{t("do.report.why")}</label>
            <textarea id={id} value={text} onChange={(event) => setText(event.target.value)} maxLength={500} required autoFocus /></div>
          <Press busy={busy} className="main">{t("do.report.send")}</Press>
          <button type="button" onClick={() => setOpen(undefined)}>{t("do.back")}</button>
        </form>
      : <button onClick={() => setOpen("report")}>{t("do.report")}</button>)}
    {may("cancel") && (open === "cancel"
      ? <div className="ask"><p>{t("do.cancel.ask")}</p>
          <Press busy={busy} className="danger" onClick={() => send(`parts/${part.id}/cancel`)}>{t("do.cancel.sure")}</Press>
          <button onClick={() => setOpen(undefined)}>{t("do.back")}</button></div>
      : <button onClick={() => setOpen("cancel")}>{t("do.cancel")}</button>)}
    <Problem text={problem} />
  </div>;
}
