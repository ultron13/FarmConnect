---
name: order-lifecycle
description: "Design or change how a FarmConnect order, subscription or group order moves from basket to finished: states, stock reservation, seller acceptance, pickup, delivery, cancellation, expiry, no-shows or background jobs."
---

# Orders

One checkout makes one order with a **part for each seller**. Each part lives its own life, because one farmer may be ready while another has lost the crop.

## States of a part

Agreed for the mock. The code is `server/src/states.ts`, and the database has the same list in `part_moves` and refuses anything else. A program changes only the state. The database then does all that belongs to it in the same moment: deadline, history, messages, code, stock, refund and payout (`part_was_moved` in `server/migrations/003_second_audit.up.sql`). Change this table in the same commit.

| State | Goes on when | If that never happens |
| --- | --- | --- |
| Awaiting payment | The provider confirms payment | The provider is asked once more. Then it expires, and the stock goes back |
| Paid | The seller accepts | Cancelled and refunded; the seller is reminded first |
| Accepted | The seller marks it ready | The buyer is told and may cancel. At a last deadline it is cancelled and refunded by itself |
| Ready | Collected or delivered, with proof | The no-show rule below |
| Fulfilled | The time to report a problem passes | Completes by itself |
| Disputed | Somebody decides | Halfway it is urgent for staff, and the farmer is reminded to answer. At a last deadline the default decision applies by itself |
| Completed, Cancelled, Expired | These are ends | |

Payment and refund are recorded beside the state, not as states. "Cancelled" does not mean that the refund has arrived, and the page says which. A refund that fails is tried for ever, and staff see it.

**No-show and default decision**, agreed by the owner for the mock. An attorney looks before real use:

- The seller is not there, or has nothing to give: cancelled, with a full refund.
- The buyer does not come, after a reminder and 24 hours: completed, and the seller is paid, because the food was kept for them.
- Each says that the other was missing: disputed.
- A dispute nobody decides in 7 days: the buyer is refunded, unless there is proof of the handover.
- **Both sides are heard.** The farmer answers once, and both can read it. The buyer's code still works after a report. It proves the handover, and staff still decide.
- **Cancelling is free until the seller accepts**, for 3 paid orders in 30 days, because FarmConnect pays the provider's fee each time. The buyer reads this before paying. What counts is the fee: also cancelling first and paying all the same. An unpaid order does not count, nor does one that the seller is late with.
- **Two unpaid orders at a time** for each buyer, because each keeps food off the market. Somebody who orders one after another can still do that.
- **The bank takes the payment back before the handover:** the seller is told to keep the food, and staff may cancel. The payment page closes when an order ends, so that nobody pays for nothing.

**Cash** is not in the mock. If the owner allows it later, it has another beginning: Reserved, Accepted, Ready, then Fulfilled when both confirm the handover and the amount. Nothing waits for a provider, each step has a deadline, and it is for public pickup points only.

## What must stay true

- **Every unfinished state has a last deadline that ends it**, stored with the order, and a job that looks for those that passed. Telling somebody is not an ending. The lengths are the owner's to decide.
- **Only listed changes are possible**, in one place in the code. It checks who asks and what the state is *now*, in the same statement that changes it.
- **Two at once:** exactly one wins. Cancel against accept, expire against paid, collected against refunded.
- **Doing it again is not an error.** Cancelling a cancelled order answers with the order as it is.
- **Each change writes history**: from, to, who, when, why. Messages to people are saved in the same transaction and sent afterwards.

## Stock

- Reserve when checkout starts, for a limited time, in one conditional change that cannot go below zero. Looking in the basket reserves nothing.
- Give it back exactly once, on expiry or cancellation before the handover.
- The seller's own count changes too: they sell at the gate as well. Let them correct it, record why, and show who is affected if it no longer covers the orders.
- Fresh food has a harvest or use-by date. What is past it cannot be sold.

## Handover

- Proof is a code that the buyer shows, or a photo or signature. The code works once, and works when the phone has no signal.
- A short or damaged crate is recorded at the handover, and leads to a partial refund.
- A group order does not charge anybody until it reaches its number, or refunds all of them if it fails. A subscription makes an ordinary order each time, tells the buyer before charging, and can be stopped.

## Jobs

A job may run twice, stop halfway, or start late. It takes a small batch, locks what it takes, and is safe to repeat. One that fails waits its turn, and does not hold back the others. Somebody is told when none has run: in the mock that is the staff page and `/api/health/ready`, and nobody is woken.
