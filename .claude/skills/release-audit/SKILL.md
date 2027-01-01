---
name: release-audit
description: "Independently audit the whole of FarmConnect and say whether it is ready: money, access, orders, food and privacy law, growth, operations and usability. Use before a release or go-live, or when asked for a full audit, design review, code review or production-readiness review. It reports and fixes nothing; to fix, use improvement-loop."
---

# Auditing FarmConnect

One question: **can farmers and buyers trust this with their money, food and homes, and if not, what stops it?** Ten findings that are real are worth more than a hundred that might be.

Whoever built it should not audit it. Start in a fresh session, or give the work to somebody who did not write it.

## Design or product?

- **No code yet:** audit the documents. Follow each journey on paper and ask what a dishonest user, a lost message or a second click would do. Findings can be *Traced* at most, and the verdict is about the design only.
- **Code exists:** run it. Reading alone is not an audit.

## Rules

- **Change nothing in the product**, and commit, push and open nothing. Work in a separate clone and record the commit.
- **The repository is public.** Write in a folder named audit *beside* the clone, never inside it. A weakness in a running system goes to the owner privately.
- **Only local systems and a provider's test mode.** No real payments, no real people's data, no production.
- **Never print a secret or an ID number.** Give its place and its kind.
- **Invent nothing**: no line numbers, results, laws or capacity figures. "Not checked" is a good answer.

Do not stop to ask between areas. Stop for what could destroy data, cost money or reach outside this machine.

## Steps

1. **Read the claims** in `CLAUDE.md`, `README.md` and any documents. They are to be tested, not believed.
2. **Set aside what is known.** A gap the documents admit is listed once, and is a finding only if it is worse than they say.
3. **Go through [the areas](areas.md) in order.** Save findings and coverage after each. Short of time, cut from the bottom and say so.
4. **Only then compare with [earlier findings](findings.md)**, so that you do not see merely what others saw. The same cause keeps its number. Test again what is marked Changed.
5. **Try to disprove each finding** before writing it down: another layer, a constraint, a test. Ask somebody else to try to refute every Critical and High.
6. **Write [the report](report.md).** Open every line it cites, and check that the verdict follows from the findings.
7. **Answer** with the verdict, each Critical and High in a line, what changed since last time, and what was not checked.

Propose the new lines for the findings list, and for the list at the end of the areas when a kind of fault is found twice. Adding them is a separate change, made with the owner's agreement.
