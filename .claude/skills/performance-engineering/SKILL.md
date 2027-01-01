---
name: performance-engineering
description: "Measure or improve FarmConnect's speed and capacity: page weight on slow phones, search, checkout at a peak, slow queries, load tests, or checking a performance or capacity claim."
---

# Proving it is fast enough

Two different questions: is it quick for *one person on a bad connection*, and does it hold when *everybody orders at once*?

## One person

- Measure on a slow-3G profile and a cheap phone's processor, first visit and second. A laptop on fibre says nothing.
- Agree a budget with the owner before building, for the home, product and checkout pages: kilobytes downloaded and seconds until it can be used. CI fails above it.
- Report data in megabytes for a whole purchase, because that is what the user pays for.
- A score from a tool is a hint. Say which page, which profile, how many runs, and the middle value.

## Everybody at once

- Write the peak down first, with its source: orders a minute on the busiest morning, sellers, products, photos. An assumption is called one.
- **Load only what we own.** Never a payment, SMS or map provider: replace them with a stand-in that is as slow as they really are. Never production without the owner's agreement.
- Use a realistic amount of data. A query over fifty products tells nothing about fifty thousand.
- Include the awkward case: hundreds of buyers for one popular product. That waits on one row.
- Send new users at a rate. A fixed number of users stops asking while the system stalls, and hides it.
- Check that the results are *right* afterwards: nothing oversold, no double charge, the ledger balances. Fast and wrong is a failure.
- Report the 95th and 99th percentile and the errors, never only the average, and never an average of percentiles.

## Improving

1. Measure, and find the one thing that limits it. Guesses are usually wrong.
2. Change one thing. Measure again in the same way.
3. Prefer, in this order: do less, fix the query or index, do it later in the background, remember the answer, add a machine.
4. Remember an answer only with a rule for when it is out of date. Stock and prices are checked again at checkout, whatever the page showed.

No figure is published without the script that measured it, the amount of data, the machine and the date.
