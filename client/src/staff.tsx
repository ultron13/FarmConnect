import { useCallback, useState } from "react";
import type { AuditView, Entry, Health, MoneyCheck, PartView, Problem as Waiting, ProblemAction } from "../../shared/api";
import { ask, sentence, useAsk, useDo, useLoaded, usePages } from "./ask";
import { Lists, Part, Press, Problem, Shown, Story } from "./parts";
import { atTime, known, rand, t, type Key } from "./words";

const name = (group: string, key: string): string => {
  const full = `${group}.${key}`;
  return known(full) ? t(full as Key) : key;
};

export function Disputes() {
  return <Lists<PartView> path="disputes" empty="disputes.empty">{(part, changed) =>
    <article className="order" key={part.id}><Part part={part} as="staff" changed={changed} /></article>}</Lists>;
}

/** How many things wait, beside the name of the tab. */
export function HowMany() {
  const { data } = useAsk<Waiting[]>("problems");
  return data?.length ? <> ({data.length})</> : null;
}

/** Everything about money that waits for a person, each with its way out. */
export function Problems() {
  const problems = useAsk<Waiting[]>("problems");
  return <Shown from={problems} empty="problems.empty">{(items) => items.map((one) =>
    <OneProblem key={one.kind + one.id} one={one} changed={problems.reload} />)}</Shown>;
}

function OneProblem({ one, changed }: { one: Waiting; changed(): Promise<void> }) {
  const { busy, problem, run } = useDo();
  const [reason, setReason] = useState("");
  return <article className="order">
    <header><h2>{one.orderNumber ? t("order.number", { number: one.orderNumber }) : t("problem")}</h2>
      {one.cents !== null && <span className="money">{rand(one.cents)}</span>}</header>
    <p>{name("problem", one.kind)}</p>
    <p className="quiet">{t("problem.since", { time: atTime(one.since) })}</p>
    <form className="actions" onSubmit={(event) => {
      event.preventDefault();
      const action = ((event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value as ProblemAction;
      void run(async () => {
        try { await ask(`problems/${one.id}`, { action, reason }); } finally { await changed(); }
        document.getElementById("main")?.focus();
      });
    }}>
      <Story label={t("problem.reason")} value={reason} onChange={(event) => setReason(event.target.value)} />
      {one.actions.map((action) => <Press key={action} busy={busy} value={action}>{t(`problem.do.${action}`)}</Press>)}
      <Problem text={problem} />
    </form>
  </article>;
}

export function Money() {
  const money = useAsk<MoneyCheck>("money");
  const entries = usePages<Entry>("money/entries");
  const { busy, problem, run } = useDo();
  const { data, error } = money;
  if (!data) return error === undefined ? <p className="empty">{t("loading")}</p> : <Problem text={sentence(error)} />;
  const last = data.lastCheck;
  const agreed = last !== null && last.differences.length === 0;
  return <>
    {data.ledgerBalances && agreed && <p className="note good">{t("money.good")}</p>}
    <div role="alert">
      {!data.ledgerBalances && <p className="problem">{t("money.ledger.bad")}</p>}
      {last && !agreed && <p className="problem">{t("money.provider.bad")}</p>}
    </div>
    <section className="card"><h2>{t("money.check")}</h2>
      <p>{last ? t("money.checked", { time: atTime(last.at), count: last.compared, underWay: last.underWay }) : t("money.never")}</p>
      {last && !agreed && <ul className="lines">{last.differences.map((row) => <li key={row.what + row.id}>
        <span>{name("movement", row.what)}<small>{row.id}</small></span>
        <span>{t("money.difference", { ours: row.ours === null ? t("money.nothing") : rand(row.ours), theirs: row.theirs === null ? t("money.nothing") : rand(row.theirs) })}</span></li>)}</ul>}
      <Press busy={busy} onClick={() => run(async () => { await ask("money/check", {}); await money.reload(); })}>{t("money.check.now")}</Press>
      <Problem text={problem} /></section>
    {data.accounts.length === 0 ? <p className="empty">{t("money.empty")}</p> : <>
      <section className="card"><h2>{t("money.accounts")}</h2><p className="quiet">{t("money.explain")}</p><Amounts rows={data.accounts} /></section>
      <section className="card"><h2>{t("money.entries")}</h2><Shown from={entries} empty="money.empty">{(items) => items.map((entry) =>
        <div key={entry.id} className="entry">
          <h3>{name("entry", entry.kind)} <small>{t("order.number", { number: entry.orderNumber })} · {atTime(entry.at)}</small></h3>
          <Amounts rows={entry.lines} /></div>)}</Shown></section>
    </>}
  </>;
}

const Amounts = ({ rows }: { rows: { account: string; cents: number }[] }) => <ul className="lines">{rows.map((row, i) =>
  <li key={i}><span>{name("account", row.account)}</span><span className="money">{rand(row.cents)}</span></li>)}</ul>;

/** Is it running, and who did what. */
export function System() {
  // This answer also counts when it says "not well", with status 503.
  const health = useLoaded<Health>(useCallback(async () => (await fetch("/api/health/ready")).json(), []));
  const trail = usePages<AuditView>("audit");
  return <>
    <section className="card"><h2>{t("system.health")}</h2>
      {health.data ? (["database", "jobs"] as const).map((part) => <p key={part} className={health.data![part] ? "" : "problem"}>
        {t(`system.${part}.${health.data![part] ? "good" : "bad"}`)}</p>)
        : health.error === undefined ? <p>{t("loading")}</p> : <Problem text={sentence(health.error)} />}</section>
    <section className="card"><h2>{t("system.audit")}</h2><p className="quiet">{t("system.audit.why")}</p>
      <Shown from={trail} empty="system.audit.empty">{(items) => <ul className="lines">{items.map((event) =>
        <li key={event.id}><span>{name("audit", event.kind)}<small>{event.detail}</small></span><small>{atTime(event.at)}</small></li>)}</ul>}</Shown></section>
  </>;
}
