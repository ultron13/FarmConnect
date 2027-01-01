import { useState } from "react";
import type { PartView, PayoutView, ProductView } from "../../shared/api";
import { ask, Refused, useDo, usePages } from "./ask";
import { Field, Lists, Part, Press, Problem, Shown } from "./parts";
import { centsOf, onDay, rand, t } from "./words";

export function Parts() {
  return <Lists<PartView> path="parts" empty="parts.empty">{(part, changed) =>
    <article className="order" key={part.id}><Part part={part} as="seller" changed={changed} /></article>}</Lists>;
}

export function Payouts() {
  const payouts = usePages<PayoutView>("my/payouts");
  return <Shown from={payouts} empty="payouts.empty">{(items) => <ul className="lines card">{items.map((payout) =>
    <li key={payout.id}><span>{t("payouts.of", { number: payout.orderNumber })}<small>{t(`payout.${payout.state}`)}</small></span>
      <span className="money">{rand(payout.amountCents)}</span></li>)}</ul>}</Shown>;
}

export function Produce({ today }: { today: string }) {
  const products = usePages<ProductView>("my/products");
  return <>
    <NewProduct today={today} listed={products.reload} />
    <Shown from={products} empty="produce.empty">{(items) => <ul className="crates">{items.map((product) =>
      <Stock key={product.id} product={product} changed={products.reload} />)}</ul>}</Shown>
  </>;
}

const inDays = (date: string, days: number) => new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);

function NewProduct({ today, listed }: { today: string; listed(): Promise<void> }) {
  const blank = () => ({
    name: "", category: "vegetables", unit: "", price: "", available: "", harvestedOn: "", sellUntil: "",
    key: crypto.randomUUID(),
  });
  const [form, setForm] = useState(blank);
  const [open, setOpen] = useState(false);
  const [wrongPrice, setWrongPrice] = useState(false);
  const { busy, problem, run } = useDo();
  // Until somebody chooses a day, it follows the calendar.
  const harvestedOn = form.harvestedOn || today, sellUntil = form.sellUntil || inDays(today, 7);
  // Another listing is another key. The same one sent again is not.
  const change = (name: string) => (event: { target: { value: string } }) =>
    setForm({ ...form, [name]: event.target.value, key: crypto.randomUUID() });

  return <details className="card" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>{t("produce.new")}</summary>
    <form className="grid" onSubmit={(event) => {
      event.preventDefault();
      const { price, key, available, ...rest } = { ...form, harvestedOn, sellUntil };
      const priceCents = centsOf(price);
      setWrongPrice(priceCents === null || priceCents < 100);
      if (priceCents === null || priceCents < 100) return;
      void run(async () => {
        await ask("my/products", { ...rest, priceCents, available: Number(available) }, key);
        setForm(blank());
        setOpen(false);
        await listed();
      });
    }}>
      <Field label={t("produce.name")} value={form.name} onChange={change("name")} maxLength={80} required />
      <div className="field"><label htmlFor="category">{t("produce.category")}</label>
        <select id="category" value={form.category} onChange={change("category")}>
          {(["vegetables", "fruit", "hen_eggs"] as const).map((one) => <option key={one} value={one}>{t(`category.${one}`)}</option>)}
        </select><small>{t("produce.only")}</small></div>
      <Field label={t("produce.unit")} value={form.unit} onChange={change("unit")} maxLength={40} required />
      <Field label={t("produce.price")} value={form.price} onChange={change("price")} inputMode="decimal" required
        aria-invalid={wrongPrice} {...(wrongPrice && { hint: t("produce.price.wrong") })} />
      <Field label={t("produce.available")} value={form.available} onChange={change("available")} type="number" min={0} max={100000} step={1} required />
      <Field label={t("produce.harvested")} value={harvestedOn} onChange={change("harvestedOn")} type="date" max={today} required />
      <Field label={t("produce.until")} value={sellUntil} onChange={change("sellUntil")} type="date" min={today} required />
      <Problem text={problem} />
      <Press busy={busy} className="main">{t("produce.list")}</Press>
    </form>
  </details>;
}

function Stock({ product, changed }: { product: ProductView; changed(): Promise<void> }) {
  // What the farmer saw when they began to type, so that a sale meanwhile is
  // not overwritten. The key makes the same count sent again do nothing.
  const [edit, setEdit] = useState<{ count: string; version: number; key: string }>();
  const { busy, problem, run } = useDo();
  const save = () => run(async () => {
    try {
      await ask(`my/products/${product.id}/stock`,
        { version: edit!.version, available: Number(edit!.count), reason: t("stock.reason") }, edit!.key);
      setEdit(undefined);
    } catch (error) {
      if (error instanceof Refused && error.code === "stock_changed") setEdit(undefined);
      throw error;
    } finally {
      await changed();
    }
  });
  const list = () => run(async () => {
    try { await ask(`my/products/${product.id}/listing`, { listed: !product.listed }); } finally { await changed(); }
  });
  return <li className={`crate ${product.listed ? "" : "paused"}`}>
    <div className="label"><h2>{product.name}</h2><p>{product.listed ? t("market.left", { count: product.available }) : t("stock.paused")}</p></div>
    <p className="price"><strong>{rand(product.priceCents)}</strong> {product.unit}</p>
    <p className="quiet">{t("produce.until")} {onDay(product.sellUntil)}</p>
    <form onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <Field label={t("stock.count", { name: product.name })} type="number" min={0} max={100000} step={1} required
        value={edit?.count ?? String(product.available)}
        onChange={(event) => setEdit({ count: event.target.value, version: edit?.version ?? product.version, key: crypto.randomUUID() })} />
      <Press busy={busy} disabled={edit === undefined}>{t("stock.save")}</Press>
    </form>
    <Press busy={busy} onClick={list}>{t(product.listed ? "stock.pause" : "stock.resume")}</Press>
    <Problem text={problem} />
  </li>;
}
