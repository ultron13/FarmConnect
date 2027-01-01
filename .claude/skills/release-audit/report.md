# Findings and the report

## A finding

Give each an honest status:

- **Reproduced**: you made it happen, and you give the command or test and its output.
- **Traced**: you followed the whole path in the code or design, but did not run it.
- **Suspected**: something is missing from the chain. These go in a separate list with what would settle them, and never count towards the verdict.

| Severity | Means |
| --- | --- |
| Critical | Money lost or taken wrongly, one person reaching another's data, a private home revealed, or unsafe food sold, in ordinary use or by an ordinary user |
| High | The same but needing unusual conditions, or an order or system that does not recover by itself |
| Medium | A real fault with a workaround or limited reach |
| Low | Minor; worth fixing when nearby |

Do not raise a severity to be noticed. If an area is sound, say so and how you know.

```
### FC-012  <what goes wrong, in one sentence>
Severity / Status / Effort (S under a day, M up to a week, L more)
Where:     path:line, at the audited commit
What happens:  the trigger, and what the person sees
Evidence:  the text or code, or the command and its output
Cause:     why it is possible
Fix:       the smallest change that removes the cause
Test:      the test that fails today and would pass after the fix
```

One cause is one finding, however many places it shows up in. A finding keeps its number for good. FC-001 to FC-011 were used by the design review of 1 January 2027; new ones carry on from the highest.

## The report

One file, REPORT.md, in the audit folder, that somebody can act on without having watched the work. It names the commit and the date.

1. **Verdict**, on one page. Answer separately for: a trial with invented data; a pilot with a few real sellers and real money; open to the public. For each: ready, ready with conditions, or not ready, and the findings that decide it.
2. **Fix before go-live**: a short ordered list with effort, and what depends on what.
3. **Findings**, most severe first. After an earlier audit, begin with a table of its findings: fixed and tested again, still there, or back.
4. **Suspected**, with what would settle each.
5. **By area**: what is sound, what is weak, and how you know.
6. **Known gaps** the documents admit, and which of them block go-live.
7. **For the attorney or accountant**: questions an audit cannot answer.
8. **Coverage**: what you ran, what you only read, what you did not look at, and why.
