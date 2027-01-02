# Where to look

In this order, and deepest in 1 to 4. While there is no code, answer each question from the design, and list what it leaves unsaid.

## 1. Is the money right?

Follow one rand from the buyer to the farmer's bank: price, VAT, commission, payment, split, refund, payout and report.

- Work out a small order by hand, with two sellers and one refund. Does every screen, invoice, ledger entry and payout agree to the cent?
- Can a caller influence a price, discount, fee, point or credit limit?
- Send a payment message twice, late, out of order, forged, and for the wrong amount or order.
- What happens to a refund or chargeback after the seller has been paid?
- Does the daily comparison with the provider find a payment that only one side knows about?

## 2. Can somebody reach what is not theirs?

- List every route with its required role and how it is limited to its owner. Report any without a test for a refusal.
- With the application's filters ignored, does the database alone keep customers and organisations apart?
- Can somebody grant themselves a role, approve their own order or raise their own limit?
- Check the other ways in: file links, exports, webhooks, background jobs, live updates, support tools, password reset.
- Can a stranger learn a seller's home, phone or ID from a listing, photo, map, error or repeated distance searches?

## 3. Does every order end properly?

- Draw the states **from the code**. For each: what moves it on, what ends it if nobody acts, and can two people move it at once?
- Let two buyers race for the last item. Exactly one may win, and the other is not charged.
- Stop the application, database and provider connection in turn, at each step of a checkout.
- What happens to an order nobody accepts, collects or confirms?

## 4. Is the food safe and the law followed?

Use `sa-compliance`. Check its sources again if their date has passed.

- Can a forbidden or unchecked product be listed, edited into being one, or sold without the certificate it needs?
- Can a batch be traced from farm to buyer, and every buyer told of a recall?
- What personal information is kept, why, for how long, and does deleting it work?
- Is VAT decided by product and seller, and marketing sent only to those who agreed?

## 5. What breaks first as it grows?

Do not claim a capacity you did not measure.

- For search, checkout, notifications and payouts: what does the work grow with? Name the first limit.
- Look for missing indexes, a query for each row, and anything that grows for ever.
- Propose the smallest test that would settle each open question.

## 6. Can somebody run it?

- Install, upgrade, roll back, back up and restore, from the documents alone.
- Does a migration work while the old version still runs?
- Would somebody be told of failed payments, stuck orders or a full disk, and know what to do?
- Check workflow permissions, pinned actions, lockfiles, licences and secrets in the whole history.

## 7. Can people use it?

- Buy and sell on a small phone, on a slow connection, and with the connection lost halfway.
- Use a keyboard and a screen reader. Read it in each language that is offered.
- Look for dead ends, hidden costs, and errors that do not say what to do.

## Faults to search for every time

- **Something exists but nothing is wired to it**: a field nothing sets, an event nothing sends.
- **A test that passes for the wrong reason.** Break the code in your clone, see the right test fail, and put it back.
- **Marked done, but not built.**
- **Trusting what the caller says about itself**: role, owner, price, "verified".
- **Doing something twice** because a message or click was repeated.
- **Waiting for another company's server while holding a database connection.**
- **Something that grows without a limit.**
- **A law, rate or body from another country.**
- **A deadline that only tells somebody**, and ends nothing.
- **A message marked as seen before its work is done.**
- **A state that says "a person has to look"**, with nothing for that person to press.
- **An alarm that stops something**, and that nobody can end.
- **A test that tidies away the evidence** before it looks.
- **A test that checks an empty table**, or checks the code with the code's own check.
