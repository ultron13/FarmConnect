import { useEffect, useState } from "react";
import type { Cancels, OrderView, ProductView, Quote } from "../../shared/api";
import { ask, Refused, sentence, useDo, useFocusNext, usePages } from "./ask";
import { Lists, Part, Press, Problem, Shown } from "./parts";
import { onDay, rand, t } from "./words";

/** The key goes with what is in the basket, and outlives a lost connection. */
interface Item { productId: string; quantity: number; name: string }
interface Basket { person: string; key: string; items: Item[] }
const KEPT = "basket";
const wanted = (items: Item[]) => items.map(({ productId, quantity }) => ({ productId, quantity }));

/** Kept for one person: whoever is next in this window begins with an empty one. */
function useBasket(person: string): [Basket, (items: Item[]) => void] {
  const [basket, setBasket] = useState<Basket>(() => {
    const empty = { person, key: "", items: [] };
    try {
      const kept = JSON.parse(sessionStorage.getItem(KEPT) ?? "") as Basket;
      return kept.person === person ? kept : empty;
    } catch { return empty; }
  });
  return [basket, (items) => {
    const next = { person, key: crypto.randomUUID(), items };
    try { sessionStorage.setItem(KEPT, JSON.stringify(next)); } catch { /* It then lives as long as the page. */ }
    setBasket(next);
  }];
}

const goToPay = async (orderId: string) => {
  const { paymentId } = await ask<{ paymentId: string }>(`orders/${orderId}/pay`, {});
  location.assign(`/pretend-pay/${paymentId}`);
};

/** Said before paying, and again before cancelling. */
const cancelRule = ({ left, most, days }: Cancels) =>
  t(left > 0 ? "cancel.rule" : "cancel.none", { left, most, days });

/** `ordered` shows My orders, with what went wrong after the order was made. */
export function Market({ person, ordered }: { person: string; ordered(problem?: string): void }) {
  const products = usePages<ProductView>("products");
  const [basket, setBasket] = useBasket(person);
  const { busy, problem, run } = useDo();
  const [quote, setQuote] = useState<Quote>();
  const [quoteProblem, setQuoteProblem] = useState<string>();
  const [tries, setTries] = useState(0);
  const focusNext = useFocusNext();

  useEffect(() => {
    let current = true;
    setQuote(undefined);
    setQuoteProblem(undefined);
    if (basket.items.length) {
      ask<Quote>("quote", { items: wanted(basket.items) }).then(
        (answer) => { if (current) setQuote(answer); },
        (error) => { if (current) setQuoteProblem(sentence(error)); });
    }
    return () => { current = false; };
  }, [basket, tries]);

  const quantityOf = (id: string) => basket.items.find((item) => item.productId === id)?.quantity ?? 0;
  const put = (productId: string, name: string, quantity: number) => {
    const others = basket.items.filter((item) => item.productId !== productId);
    const now = basket.items.map((item) => (item.productId === productId ? { ...item, quantity } : item));
    setBasket(quantity === 0 ? others : quantityOf(productId) ? now : [...now, { productId, quantity, name }]);
    if (quantity === 0) focusNext(`add-${productId}`, "basket", "main");
    else if (!quantityOf(productId)) focusNext(`more-${productId}`, `less-${productId}`);
  };
  const order = () => run(async () => {
    let made: OrderView;
    try {
      made = await ask<OrderView>("orders", { items: wanted(basket.items), expectedTotalCents: quote!.totalCents }, basket.key);
    } catch (error) {
      // Show the new price. Not after a lost answer: the order may be there, and
      // pressing again with the same key has to stay possible.
      if (error instanceof Refused && error.code !== "no_connection") setTries((n) => n + 1);
      await products.reload();
      throw error;
    }
    setBasket([]);
    // So that Back from the payment page comes to the order.
    history.replaceState(null, "", "/#orders");
    try { await goToPay(made.id); } catch (error) { ordered(sentence(error)); }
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
            ? <button id={`add-${product.id}`} className="main" disabled={!product.available} aria-label={t("market.add.named", { name: product.name })}
                onClick={() => put(product.id, product.name, 1)}>{t("market.add")}</button>
            : <div className="stepper">
                <button id={`less-${product.id}`} aria-label={t("basket.less", { name: product.name })}
                  onClick={() => put(product.id, product.name, quantity - 1)}>−</button>
                <output aria-live="polite">{quantity}</output>
                <button id={`more-${product.id}`} aria-label={t("basket.more", { name: product.name })} disabled={quantity >= product.available}
                  onClick={() => put(product.id, product.name, quantity + 1)}>+</button>
              </div>}
        </li>;
      })}</ul>}</Shown>
    {basket.items.length > 0 && <section className="basket" aria-label={t("basket")}>
      <h2 id="basket" tabIndex={-1}>{t("basket")}</h2>
      <ul className="lines">{basket.items.map((item) => {
        const line = quote?.lines.find((one) => one.productId === item.productId);
        return <li key={item.productId}><span>{item.quantity} × {item.name}</span><span className="money">{line && rand(line.totalCents)}</span>
          <button className="small" aria-label={t("basket.remove.named", { name: item.name })}
            onClick={() => put(item.productId, item.name, 0)}>{t("basket.remove")}</button></li>;
      })}</ul>
      <p className="quiet">{t("basket.note")} {quote && cancelRule(quote.cancels)}</p>
      <Problem text={problem ?? quoteProblem} />
      {quoteProblem && <button onClick={() => setTries((n) => n + 1)}>{t("basket.again")}</button>}
      {!quoteProblem && <Press busy={busy} className="main" disabled={!quote} onClick={order}>
        {quote ? t("basket.order", { total: rand(quote.totalCents) }) : t("loading")}</Press>}
    </section>}
  </>;
}

export function MyOrders() {
  return <Lists<OrderView> path="orders" empty="orders.empty">{(order, changed) =>
    <OneOrder key={order.id} order={order} changed={changed} />}</Lists>;
}

function OneOrder({ order, changed }: { order: OrderView; changed(): Promise<void> }) {
  const { busy, problem, run } = useDo();
  const payable = order.parts.every((part) => part.state === "awaiting_payment");
  const coming = order.parts.some((part) => ["paid", "accepted", "ready"].includes(part.state));
  return <article className="order">
    <header><h2>{t("order.number", { number: order.number })}</h2><span className="money">{rand(order.totalCents)}</span></header>
    {coming && <p>{t("order.collect.at", { name: order.pickupPoint.name, address: order.pickupPoint.address })}</p>}
    {order.extraRefund && <p className="note">{t(`order.extra.${order.extraRefund}`)}</p>}
    {order.payment === "held" && <p className="problem">{t("payment.held")}</p>}
    {payable && order.payment === "failed" && <p className="problem">{t("payment.failed")}</p>}
    {payable && order.payment === "waiting" && <p className="note">{t("payment.waiting")}</p>}
    {payable && order.payment !== "held" &&
      <Press busy={busy} className="main" onClick={() => run(() => goToPay(order.id))}>{t("order.pay", { total: rand(order.totalCents) })}</Press>}
    <Problem text={problem} />
    {order.parts.map((part) => <Part key={part.id} part={part} as="buyer" changed={changed}
      {...(part.state === "paid" && order.cancels && { rule: cancelRule(order.cancels) })} />)}
  </article>;
}
