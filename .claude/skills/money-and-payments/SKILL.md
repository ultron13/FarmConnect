---
name: money-and-payments
description: "Design or change anything in FarmConnect that moves or counts money: prices, commission, VAT, checkout, payment provider messages, cash, refunds, chargebacks, seller payouts, ledger, invoices or reconciliation."
---

# Money

A farmer plans a season around what this says they are owed. It has to be right to the cent, and explainable.

The code: `server/src/payments.ts`, and `server/src/provider.ts` for what lies outside. The database writes the ledger, refunds and payouts itself, in `server/migrations/003_second_audit.up.sql`. `server/migrations/002_enterprise_rules.up.sql` says what each account means. No program may write them.

## What must stay true

- **Whole cents, never floating point.** Round once, by a written rule. Parts are made so that they add up to the whole: the last cent goes somewhere on purpose.
- **Double entry, append-only.** Each event adds lines that total zero: buyer, seller, commission, VAT, provider's fee, delivery. Balances are worked out from the lines.
- **The server sets every amount**, from its own prices at the moment of ordering, and keeps them on the order.
- **We hold no customer money.** A registered provider collects, splits and pays out. A wallet, escrow or credit needs legal advice first; see `sa-compliance`.
- **No card details reach us**, our logs or our support staff.

## A payment message

1. Check the signature on the exact bytes received, and refuse an old one.
2. Save it as *received*, known by the payment **and** the event: "pending" and "paid" are two messages about one payment. Then answer the provider.
3. Find our payment, and compare amount, currency and order. A mismatch is held and somebody is told.
4. Ask the provider for the status. The buyer's browser returning to a "success" page proves nothing.
5. Write the ledger lines, the order's change and *finished* on the message in one transaction. The database allows the lines for one event only once.

**Skip a repeated message only if it is finished.** One that was received and then interrupted is worked on again, by the repeat or by a job that looks for such messages.

Messages arrive late, twice, out of order, or never. So also ask about payments that have been waiting, and never move a paid one backwards.

## The awkward cases

- **Paid after the order expired, or paid twice:** refund, or confirm if stock is still there. Never leave it unexplained.
- **We asked and got no answer:** it may have worked. Ask again with the same key before trying anew.
- **Sold by weight:** the crate weighs less than ordered. Say beforehand how the difference is charged or returned, and never charge more than was agreed.
- **The provider took another amount:** it pays for nothing and goes back whole, by staff or by itself after 48 hours. The buyer is told, and cannot pay that order again.
- **The bank takes a payment back,** and it may do that more than once, or after staff gave it up: ask the provider just before each transfer, because the message may be late or lost. Nothing more goes out for that order until staff say that it was restored, which the provider has to confirm, or that it is lost. A farmer who did the work is still paid, and the loss is in the ledger.
- **A transfer fails:** try it for ever with the same key, more and more slowly. Staff see it from the fifth time on, and can hurry it.
- **Several sellers in one order:** each part is fulfilled, refunded and paid by itself, and delivery and discounts are shared by a written rule.
- **Refund:** never more than was paid, in total, and it says who bears the commission and fee. In the mock FarmConnect bears the fee, which is why cancelling has a limit; see `order-lifecycle`. After a payout, the seller owes it: agree the rule with sellers beforehand.
- **Cash at pickup:** not before the owner agrees to it. It has its own way through `order-lifecycle`. We never have that money: record the sale and the commission owed.
- **A changed bank account:** see `security-review` before paying anything into it.

## VAT

Decide it for each line, from the product and the seller, not as one rate on the total. Sellers who are not registered charge none, much unprocessed food is zero-rated, and our commission is a separate supply of our own. `sa-compliance` has the sources; an accountant confirms the rules before the first invoice.

## Every day

Compare our ledger with the provider's settlement report: each payment, refund, fee and payout. Compare one by one: two mistakes can hide each other in a total. What is still on its way is not a difference. Ask the provider about every other one first, because most are a lost message. What then remains stops the payouts that it concerns, or all of them if it belongs to no order of ours. **Whatever stops something has to be on somebody's list, with a way to end it.** When staff accept a difference, the ledger gets an entry. A report that did not run is an alert too.
