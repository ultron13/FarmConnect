---
name: order-lifecycle
description: "Design or change how a FarmConnect order, subscription or group order moves from basket to finished: states, stock reservation, seller acceptance, pickup, delivery, cancellation, expiry, no-shows or background jobs."
---

# Orders

One checkout makes one order with a **part for each seller**. Each part lives its own life, because one farmer may be ready while another has lost the crop.

## States of a part

Proposed. Change this table in the same commit as the code.

| State | Goes on when | If that never happens |
| --- | --- | --- |
| Awaiting payment | The provider confirms payment | Expires, and the stock goes back |
| Paid | The seller accepts | Cancelled and refunded; the seller is reminded first |
| Accepted | The seller marks it ready | The buyer is told and may cancel for a refund |
| Ready | Collected or delivered, with proof | The no-show rule applies |
| Fulfilled | The time to report a problem passes | Completes by itself |
| Disputed | Somebody decides | Goes to a senior person |
| Completed, Cancelled, Expired | These are ends | |

Payment and refund are recorded beside the state, not as states. "Cancelled" does not mean that the refund has arrived, and the page says which.

## What must stay true

- **Every unfinished state has a deadline**, stored with the order, and a job that looks for those that passed. The lengths are the owner's to decide.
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

A job may run twice, stop halfway, or start late. It takes a small batch, locks what it takes, and is safe to repeat. Somebody is told when it has not run.
