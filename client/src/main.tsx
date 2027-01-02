import { StrictMode, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { Me, NoticeView, Person, PretendPayment } from "../../shared/api";
import { ask, focusMain, Refused, sentence, useAsk, useDo, usePages } from "./ask";
import { Market, MyOrders } from "./buyer";
import { Press, Problem, Shown } from "./parts";
import { Parts, Payouts, Produce } from "./seller";
import { Disputes, HowMany, Money, Problems, System } from "./staff";
import { atTime, known, rand, t, type Key } from "./words";
import "./style.css";

function App() {
  const payment = location.pathname.match(/^\/pretend-pay\/([0-9a-f-]{36})$/)?.[1];
  return payment ? <PretendPay id={payment} /> : <FarmConnect />;
}

const Banner = ({ children }: { children?: ReactNode }) =>
  <div className="banner" role="note"><strong>{t("demo.banner")}</strong>{children}</div>;

function FarmConnect() {
  const [me, setMe] = useState<Me | null>();
  const [error, setError] = useState<unknown>();
  const load = useCallback(async () => {
    try { setMe(await ask<Me>("me")); setError(undefined); } catch (problem) {
      if (problem instanceof Refused && problem.code === "sign_in_first") setMe(null); else setError(problem);
    }
  }, []);
  useEffect(() => {
    void load();
    // The demo's time may be moved in another window, and a session ends.
    let waiting = false;
    const timer = setInterval(() => {
      if (document.hidden || waiting) return;
      waiting = true;
      void load().finally(() => { waiting = false; });
    }, 4000);
    return () => clearInterval(timer);
  }, [load]);

  if (me === undefined) return <><Banner /><main>{error === undefined ? <p className="empty">{t("loading")}</p>
    : <><Problem text={sentence(error)} /><button onClick={() => void load()}>{t("retry")}</button></>}</main></>;
  if (me === null) return <><Banner /><Choose chosen={load} /></>;
  return <SignedIn key={me.id} me={me} changed={load} left={() => setMe(null)} />;
}

function Choose({ chosen }: { chosen(): Promise<void> }) {
  const people = useAsk<Person[]>("demo/people");
  const { busy, problem, run } = useDo();
  return <main id="main" tabIndex={-1} className="choose">
    <h1>FarmConnect</h1>
    <h2>{t("demo.who")}</h2>
    <p>{t("demo.who.why")}</p>
    <Problem text={problem} />
    <Shown from={people} empty="loading">{(items) => <ul>{items.map((person) => <li key={person.id}>
      <button aria-disabled={busy || undefined} onClick={() => run(async () => { await ask("demo/sign-in", { personId: person.id }); await chosen(); focusMain(); })}>
        <strong>{person.name}</strong><span>{t(`role.${person.role}`)}</span></button></li>)}</ul>}</Shown>
  </main>;
}

const TABS = {
  customer: ["tab.market", "tab.orders", "tab.messages"],
  farmer: ["tab.parts", "tab.produce", "tab.payouts", "tab.messages"],
  staff: ["tab.disputes", "tab.problems", "tab.money", "tab.system"],
} as const satisfies Record<string, readonly Key[]>;

function SignedIn({ me, changed, left }: { me: Me; changed(): Promise<void>; left(): void }) {
  const tabs: readonly Key[] = TABS[me.role];
  const [tab, setTab] = useState<Key>(() => {
    const wanted = `tab.${location.hash.slice(1)}` as Key;
    return tabs.includes(wanted) ? wanted : tabs[0]!;
  });
  const [round, setRound] = useState(0);
  const { busy, problem, run } = useDo();
  const [trouble, setTrouble] = useState<string>();
  const show = (next: Key) => { setTab(next); setTrouble(undefined); history.replaceState(null, "", `/#${next.slice(4)}`); };
  const skip = (hours: number) => run(async () => { await ask("demo/skip", { hours }); await changed(); setRound((n) => n + 1); });
  const leave = () => run(async () => {
    await ask("demo/sign-out", {});
    sessionStorage.clear();
    history.replaceState(null, "", "/");
    left();
    focusMain();
  });

  return <>
    <Banner>
      <span>{t("demo.time", { time: atTime(me.now) })}</span>
      <details><summary>{t("demo.skip")}</summary><div className="skips">
        {([1, 12, 24, 168] as const).map((hours) =>
          <button key={hours} aria-disabled={busy || undefined} onClick={() => skip(hours)}>{t(`demo.skip.${hours}`)}</button>)}</div></details>
    </Banner>
    <header className="top"><h1>FarmConnect</h1>
      <div><span>{me.name}</span><button onClick={leave} aria-disabled={busy || undefined}>{t("demo.change")}</button></div></header>
    <nav>{tabs.map((one) => <button key={one} aria-current={one === tab ? "page" : undefined} onClick={() => show(one)}>{t(one)}{one === "tab.problems" && <HowMany />}</button>)}</nav>
    <main id="main" tabIndex={-1} key={round}>
      <Problem text={problem ?? trouble} />
      {tab === "tab.market" && <Market person={me.id} ordered={(why) => { show("tab.orders"); setTrouble(why); }} />}
      {tab === "tab.orders" && <MyOrders />}
      {tab === "tab.parts" && <Parts />}
      {tab === "tab.produce" && <Produce today={new Date(Date.parse(me.now) + 2 * 3_600_000).toISOString().slice(0, 10)} />}
      {tab === "tab.payouts" && <Payouts />}
      {tab === "tab.disputes" && <Disputes />}
      {tab === "tab.problems" && <Problems />}
      {tab === "tab.money" && <Money />}
      {tab === "tab.system" && <System />}
      {tab === "tab.messages" && <Messages />}
    </main>
  </>;
}

function Messages() {
  const notices = usePages<NoticeView>("notices");
  return <><p className="quiet">{t("messages.why")}</p>
    <Shown from={notices} empty="messages.empty">{(items) => <ul className="lines card">{items.map((notice) => {
      const key = `notice.${notice.key}`;
      return <li key={notice.id}><span>{known(key) ? t(key) : notice.key}<small>{t("payouts.of", { number: notice.orderNumber })} · {atTime(notice.at)}</small></span></li>;
    })}</ul>}</Shown></>;
}

/** Another company's page, made to look like one. */
function PretendPay({ id }: { id: string }) {
  const payment = useAsk<PretendPayment>(`pretend-provider/payments/${id}`);
  const { busy, problem, run } = useDo();
  const became = useRef<HTMLParagraphElement>(null);
  const finish = (how: string) => run(async () => {
    await ask(`pretend-provider/payments/${id}`, { how });
    await payment.reload();
    // The button is gone. What became of it takes its place.
    setTimeout(() => became.current?.focus());
  });
  const { data } = payment;
  const bank = data?.state === "paid" ? "take_back" : "give_again";
  return <div className="pretend"><Banner /><main>
    <h1>{t("pretend.title")}</h1>
    <p>{t("pretend.why")}</p>
    {!data ? (payment.error === undefined ? <p>{t("loading")}</p> : <Problem text={sentence(payment.error)} />) : <>
      <p className="amount"><span>{t("pretend.amount")}</span><strong>{rand(data.amountCents)}</strong></p>
      <div role="status">{data.state !== "waiting" && <p className="note" tabIndex={-1} ref={became}>{t(`pretend.${data.state}`)}</p>}</div>
      {data.state === "waiting" && <>
        <Press busy={busy} className="main" onClick={() => finish("pay")}>{t("pretend.pay")}</Press>
        <details><summary>{t("pretend.more")}</summary>
          {(["decline", "pay_twice_told", "pay_not_told", "pay_less"] as const).map((how) =>
            <Press key={how} busy={busy} onClick={() => finish(how)}>{t(`pretend.${how}`)}</Press>)}</details></>}
      {(data.state === "paid" || data.state === "reversed") && <details><summary>{t("pretend.more")}</summary>
        <Press busy={busy} onClick={() => finish(bank)}>{t(`pretend.${bank}`)}</Press></details>}
      <Problem text={problem} />
    </>}
    <a className="button" href="/#orders">{t("pretend.back")}</a>
  </main></div>;
}

createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
