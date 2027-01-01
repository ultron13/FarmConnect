# Findings so far

One line for each finding, so that a number keeps its meaning. Two reviews on 1 January 2027 made these: a design review (FC-001 to FC-011), and an independent audit of commit `11fbec1` (the rest). New findings carry on from the highest number.

Only weaknesses in documents belong here. One in a **running system** goes to the owner privately, and appears here after it is fixed.

- **Open**: nothing answers it yet.
- **Rule only**: a skill or `CLAUDE.md` says what to do, but `README.md` still describes the fault.
- **Changed**: corrected by whoever did the work. Not yet tested again by somebody else.
- **Closed**: a later audit tested it again and agreed.

| No. | Severity | Finding | Status |
| --- | --- | --- | --- |
| FC-001 | Critical | Whoever registers chooses their own role | Rule only |
| FC-002 | Critical | A payment message is not verified | Rule only |
| FC-003 | Critical | The caller sends amounts, prices and loyalty claims | Rule only |
| FC-004 | Critical | The caller names the organisation and approver, and credit is set on the organisation itself | Rule only |
| FC-005 | Critical | A private seller's home can be found | Rule only |
| FC-006 | High | No order lines, split by seller, refunds, payouts or ledger | Rule only |
| FC-007 | High | No order states, stock reservation or protection from repeats | Rule only |
| FC-008 | Medium | The payment request may carry card details | Rule only |
| FC-009 | Medium | Bidders are told their ranking | Rule only |
| FC-010 | Medium | Reviewers declare their own purchase verified | Rule only |
| FC-011 | Medium | SMS as the second step, and a refresh token in the response | Rule only |
| FC-012 | Critical | Risky home-made food can be sold without a food-safety check | Rule only |
| FC-013 | High | No batch or harvest day is kept, so buyers cannot be warned | Rule only |
| FC-014 | High | Six order, payment and delivery routes name no role or owner | Rule only |
| FC-015 | High | Wallet, escrow and 30-day credit, with nobody named to hold or fund the money | Rule only |
| FC-016 | Medium | Sensitive personal information has no limits | Rule only; how long to keep it is open |
| FC-017 | Medium | Legal promises without support | Rule only |
| FC-018 | Medium | Couriers with the lightest checks receive home addresses | Rule only |
| FC-019 | Medium | Small sales may earn nothing after the cost of a payment | Open |
| FC-020 | Medium | The README states plans as facts and never mentions the rules | Notice added; the text is unchanged |
| FC-021 | Medium | The payment steps could lose a real payment | Changed |
| FC-022 | Medium | Two order states had no ending, and the no-show rule was missing | Changed; the owner decides the rule |
| FC-023 | Medium | Cash was allowed without a way through | Changed; the owner decides on cash |
| FC-024 | Medium | Paying and cancelling revealed a home address | Changed |
| FC-025 | Medium | The exemption for unprocessed crops was missing | Changed; needs an attorney or health inspector |
| FC-026 | Low | Two legal rows rested on weak sources | Changed |
| FC-027 | Medium | The checker passed mistakes it was said to catch | Changed |
| FC-028 | Low | The checker's tests did not notice it being switched off | Changed |
| FC-029 | Low | The checker refused some things that are right | Changed |
| FC-030 | Medium | Nobody could find what earlier findings were | Changed: this page |
| FC-031 | Low | Small contradictions between skills | Changed |
| FC-032 | Low | The workflow did not set the Node version | Changed |
| FC-033 | Low | The licence text is incomplete, and there is no licence file | Open |
