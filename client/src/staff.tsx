import type { MoneyCheck, PartView } from "../../shared/api";
import { sentence, useAsk } from "./ask";
import { Part, Problem, Shown } from "./parts";
import { atTime, known, rand, t, type Key } from "./words";

const name = (group: string, key: string): string => {
  const full = `${group}.${key}`;
  return known(full) ? t(full as Key) : key;
};

export function Disputes() {
  const disputes = useAsk<PartView[]>("disputes");
  return <Shown from={disputes} empty="disputes.empty">{(items) => items.map((part) =>
    <article className="order" key={part.id}><Part part={part} as="staff" changed={disputes.reload} /></article>)}</Shown>;
}

export function Money() {
  const { data, error } = useAsk<MoneyCheck>("money");
  if (!data) return error === undefined ? <p className="empty">{t("loading")}</p> : <Problem text={sentence(error)} />;
  const good = data.ledgerBalances && data.matchesProvider;
  return <>
    {good ? <p className="note good">{t("money.good")}</p> : <div role="alert">
      {!data.ledgerBalances && <p className="problem">{t("money.ledger.bad")}</p>}
      {!data.matchesProvider && <p className="problem">{t("money.provider.bad", { cents: rand(data.providerCents) })}</p>}
    </div>}
    {data.needsAttention.length > 0 && <section className="card"><h2>{t("money.attention")}</h2>
      <ul>{data.needsAttention.map((kind, i) => <li key={i}>{name("attention", kind)}</li>)}</ul></section>}
    {data.accounts.length === 0 ? <p className="empty">{t("money.empty")}</p> : <>
      <section className="card"><h2>{t("money.accounts")}</h2><p className="quiet">{t("money.explain")}</p><Amounts rows={data.accounts} /></section>
      <section className="card"><h2>{t("money.entries")}</h2>{data.entries.map((entry) => <div key={entry.id} className="entry">
        <h3>{name("entry", entry.kind)} <small>{atTime(entry.at)}</small></h3><Amounts rows={entry.lines} /></div>)}</section>
    </>}
  </>;
}

const Amounts = ({ rows }: { rows: { account: string; cents: number }[] }) => <ul className="lines">{rows.map((row, i) =>
  <li key={i}><span>{name("account", row.account)}</span><span className="money">{rand(row.cents)}</span></li>)}</ul>;
