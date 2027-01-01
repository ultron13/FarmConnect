# Findings so far

One line for each finding, so that a number keeps its meaning. Three reviews on 1 January 2027 made these: a design review (FC-001 to FC-011), an independent audit of commit `11fbec1` (to FC-033), and an independent audit of the mock at `1f4bae4` (the rest), which also tested the earlier ones again. New findings carry on from the highest number.

Only weaknesses in documents belong here. One in a **running system** goes to the owner privately, and appears here after it is fixed.

- **Open**: nothing answers it yet.
- **Rule only**: a skill or `CLAUDE.md` says what to do, but `README.md` still describes the fault.
- **Changed**: corrected by whoever did the work. Not yet tested again by somebody else.
- **Closed**: a later audit tested it again and agreed. "For the mock" means that real use brings the question back.

| No. | Severity | Finding | Status |
| --- | --- | --- | --- |
| FC-001 | Critical | Whoever registers chooses their own role | Closed for the mock. README unchanged |
| FC-002 | Critical | A payment message is not verified | Closed for the mock. README unchanged |
| FC-003 | Critical | The caller sends amounts, prices and loyalty claims | Closed for the mock. README unchanged |
| FC-004 | Critical | The caller names the organisation and approver, and credit is set on the organisation itself | Rule only |
| FC-005 | Critical | A private seller's home can be found | Rule only |
| FC-006 | High | No order lines, split by seller, refunds, payouts or ledger | Closed for the mock |
| FC-007 | High | No order states, stock reservation or protection from repeats | Closed for the mock |
| FC-008 | Medium | The payment request may carry card details | Closed for the mock |
| FC-009 | Medium | Bidders are told their ranking | Rule only |
| FC-010 | Medium | Reviewers declare their own purchase verified | Rule only |
| FC-011 | Medium | SMS as the second step, and a refresh token in the response | Rule only |
| FC-012 | Critical | Risky home-made food can be sold without a food-safety check | Partly changed: other categories, and names such as milk, meat and mushrooms, are refused. That stops a mistake, not a lie |
| FC-013 | High | No batch or harvest day is kept, so buyers cannot be warned | Half: each sold line keeps its harvest day. There is no recall |
| FC-014 | High | Six order, payment and delivery routes name no role or owner | Closed for the mock |
| FC-015 | High | Wallet, escrow and 30-day credit, with nobody named to hold or fund the money | Closed for the mock |
| FC-016 | Medium | Sensitive personal information has no limits | Rule only; how long to keep it is open |
| FC-017 | Medium | Legal promises without support | Rule only |
| FC-018 | Medium | Couriers with the lightest checks receive home addresses | Rule only |
| FC-019 | Medium | Small sales may earn nothing after the cost of a payment | Open. By the mock's invented fee nothing is earned below about R14.30 |
| FC-020 | Medium | The README states plans as facts and never mentions the rules | Open: a notice was added, and the text is unchanged |
| FC-021 | Medium | The payment steps could lose a real payment | Closed |
| FC-022 | Medium | Two order states had no ending, and the no-show rule was missing | Closed for the mock; its leftover is FC-057 |
| FC-023 | Medium | Cash was allowed without a way through | Closed for the mock: no cash |
| FC-024 | Medium | Paying and cancelling revealed a home address | Closed in the rules; no code to test yet |
| FC-025 | Medium | The exemption for unprocessed crops was missing | Changed; needs an attorney or health inspector |
| FC-026 | Low | Two legal rows rested on weak sources | Changed |
| FC-027 | Medium | The checker passed mistakes it was said to catch | Closed |
| FC-028 | Low | The checker's tests did not notice it being switched off | Closed |
| FC-029 | Low | The checker refused some things that are right | Closed |
| FC-030 | Medium | Nobody could find what earlier findings were | Closed: this page |
| FC-031 | Low | Small contradictions between skills | Changed |
| FC-032 | Low | The workflow did not set the Node version | Closed |
| FC-033 | Low | The licence text is incomplete, and there is no licence file | Open |
| FC-034 | High | The whole server stopped when a database connection broke during a request | Changed: it answers "try again", and starts again after any crash |
| FC-035 | High | A refund, payout or payment that got stuck stayed stuck for ever | Changed: tried for ever, more slowly, and staff have a way out for each |
| FC-036 | Medium | A buyer who paid in time could lose the order | Changed: the provider is asked before an order ends, with 30 minutes of grace |
| FC-037 | Medium | The database let each side write the other's facts | Changed: it checks each change, writes the ledger itself, and the jobs have a user of their own |
| FC-038 | Medium | The tests did not notice most broken safety rules | Changed: see `testing` |
| FC-039 | Medium | On a slow connection the pages never loaded | Changed |
| FC-040 | Medium | Something no longer for sale could not leave the basket | Changed |
| FC-041 | Medium | An order was made, and the page said nothing when payment could not open | Changed |
| FC-042 | Low | One lost answer about the price blocked the basket | Changed |
| FC-043 | Medium | In a dispute only the buyer was heard, and the right code was refused | Changed; rule agreed for the mock only |
| FC-044 | Medium | Fifty failing jobs held back all later ones | Changed |
| FC-045 | Medium | Long lists were cut off without a word | Changed: pages, and the most urgent first |
| FC-046 | Medium | Nobody was told when the provider took a payment back | Changed: payments for that order wait, and staff decide |
| FC-047 | Low | Cancelling and ordering the same crates at once could fail | Changed: done again by itself |
| FC-048 | Medium | Each cancelled order cost FarmConnect the payment fee, without limit | Changed: a limit, agreed for the mock only |
| FC-049 | Low | The money page raised an alarm during ordinary payments | Changed: each movement is compared, and not the total |
| FC-050 | Low | A farmer was told about an order they never saw | Changed |
| FC-051 | Low | Cancelling a late order twice gave an error | Changed |
| FC-052 | Low | A stock correction sent twice could add crates that do not exist | Changed: a key and a version |
| FC-053 | Low | Odd names and dates were accepted, or caused a server error | Changed; the longest times on sale are guesses |
| FC-054 | Low | A second window showed the wrong demo time | Changed |
| FC-055 | Low | Somebody using a keyboard lost their place after most actions | Changed; not tried with a screen reader |
| FC-056 | Low | Some lookups read whole tables | Changed: indexes. The measurement was not repeated |
| FC-057 | Low | The documents promised things that were not built | Changed: built, or listed in `docs/mock.md` |
