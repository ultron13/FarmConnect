import { useEffect, useState } from "react";
import type { OrderView, ProductView, Quote } from "../../shared/api";
import { ask, sentence, useAsk, useDo } from "./ask";
import { Part, Press, Problem, Shown } from "./parts";
import { onDay, rand, t } from "./words";

/** The key goes with what is in the basket, and outlives a lost connection. */
interface Basket { key: string; items: { productId: string; quantity: number }[] }
const EMPTY: Basket = { key: "", items: [] };
const KEPT = "basket";

function useBasket(): [Basket, (items: Basket["items"]) => void] {
  const [basket, setBasket] = useState<Basket>(() => {
    try { return JSON.parse(sessionStorage.getItem(KEPT) ?? "") as Basket; } catch { return EMPTY; }
  });
  return [basket, (items) => {
    const next = { key: crypto.randomUUID(), items };
    try { sessionStorage.setItem(KEPT, JSON.stringify(next)); } catch { /* It then lives as long as the page. */ }
    setBasket(next);
  }];
}

const goToPay = async (orderId: string) => {
  const { paymentId } = await ask<{ paymentId: string }>(`orders/${orderId}/pay`, {});
  location.assign(`/pretend-pay/${paymentId}`);
};

export function Market({ ordered }: { ordered(): void }) {
  const products = useAsk<ProductView[]>("products");
  const [basket, setBasket] = useBasket();
  const { busy, problem, run } = useDo();
  const [quote, setQuote] = useState<Quote>();
  const [quoteProblem, setQuoteProblem] = useState<string>();

  useEffect(() => {
    let current = true;
    setQuote(undefined);
    setQuoteProblem(undefined);
    if (basket.items.length) {
      ask<Quote>("quote", { items: basket.items }).then(
        (answer) => { if (current) setQuote(answer); },
        (error) => { if (current) setQuoteProblem(sentence(error)); });
    }
    return () => { current = false; };
  }, [basket]);

  const quantityOf = (id: string) => basket.items.find((item) => item.productId === id)?.quantity ?? 0;
  const put = (id: string, quantity: number) => setBasket([
    ...basket.items.filter((item) => item.productId !== id), ...(quantity > 0 ? [{ productId: id, quantity }] : []),
  ]);
  const order = () => run(async () => {
    try {
      const made = await ask<OrderView>("orders", { items: basket.items, expectedTotalCents: quote!.totalCents }, basket.key);
      setBasket([]);
      ordered();
      await goToPay(made.id);
    } finally {
      await products.reload();
    }
  });

  return <>
    <Shown from={products} empty="market.empty">{(items) => <ul className="crates">
      {items.map((product) => {
        const quantity = quantityOf(product.id);
        return <li key={product.id} className="crate">
          <div className="label"><h2>{product.name}</h2><p>{t("market.from", { farm: product.farmName, suburb: product.suburb })}</p></div>
          <p className="price"><strong>{rand(product.priceCents)}</strong> {product.unit}</p>
          <p className="quiet">{t("market.harvested", { date: onDay(product.harvestedOn) })} · {product.available
            ? t("market.left", { count: product.available }) : t("market.none")}</p>
          {quantity === 0
            ? <button className="main" disabled={!product.available} aria-label={t("market.add.named", { name: product.name })}
                onClick={() => put(product.id, 1)}>{t("market.add")}</button>
            : <div className="stepper">
                <button aria-label={t("basket.less", { name: product.name })} onClick={() => put(product.id, quantity - 1)}>−</button>
                <output aria-live="polite">{quantity}</output>
                <button aria-label={t("basket.more", { name: product.name })} disabled={quantity >= product.available}
                  onClick={() => put(product.id, quantity + 1)}>+</button>
              </div>}
        </li>;
      })}</ul>}</Shown>
    {basket.items.length > 0 && <section className="basket" aria-label={t("basket")}>
      <h2>{t("basket")}</h2>
      <ul className="lines">{basket.items.map((item) => {
        const product = products.data?.find((one) => one.id === item.productId);
        const line = quote?.lines.find((one) => one.productId === item.productId);
        return <li key={item.productId}><span>{item.quantity} × {product?.name ?? "…"}</span><span className="money">{line && rand(line.totalCents)}</span></li>;
      })}</ul>
      <p className="quiet">{t("basket.note")}</p>
      <Problem text={problem ?? quoteProblem} />
      <Press busy={busy} className="main" disabled={!quote} onClick={order}>
        {quote ? t("basket.order", { total: rand(quote.totalCents) }) : t("loading")}</Press>
    </section>}
  </>;
}

export function MyOrders() {
  const orders = useAsk<OrderView[]>("orders");
  return <Shown from={orders} empty="orders.empty">{(items) => items.map((order) =>
    <OneOrder key={order.id} order={order} changed={orders.reload} />)}</Shown>;
}

function OneOrder({ order, changed }: { order: OrderView; changed(): Promise<void> }) {
  const { busy, problem, run } = useDo();
  const payable = order.parts.every((part) => part.state === "awaiting_payment");
  const coming = order.parts.some((part) => ["paid", "accepted", "ready"].includes(part.state));
  return <article className="order">
    <header><h2>{t("order.number", { number: order.number })}</h2><span className="money">{rand(order.totalCents)}</span></header>
    {coming && <p>{t("order.collect.at", { name: order.pickupPoint.name, address: order.pickupPoint.address })}</p>}
    {order.extraRefund && <p className="note">{t(`order.late.${order.extraRefund}`)}</p>}
    {payable && order.payment === "failed" && <p className="problem">{t("payment.failed")}</p>}
    {payable && order.payment === "waiting" && <p className="note">{t("payment.waiting")}</p>}
    {payable && <Press busy={busy} className="main" onClick={() => run(() => goToPay(order.id))}>{t("order.pay", { total: rand(order.totalCents) })}</Press>}
    <Problem text={problem} />
    {order.parts.map((part) => <Part key={part.id} part={part} as="buyer" changed={changed} />)}
  </article>;
}
