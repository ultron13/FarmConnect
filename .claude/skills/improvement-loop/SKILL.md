---
name: improvement-loop
description: "Run a continuous improvement loop on FarmConnect: review, pick the most important problem, fix it, prove it, commit, repeat. Use when asked to harden, improve, fix audit findings, or prepare for go-live."
---

# Improving in a loop

Each pass does one thing completely.

1. **Look.** Read the latest audit, open issues, the last CI run, and the code or design itself. Run the product if there is one.
2. **Rank** by harm:
   1. Money that is wrong, access to somebody else's data, a revealed home, unsafe food
   2. Orders that never end, or data that is lost
   3. A first purchase or first listing that fails
   4. Missing features
   5. Polish
3. **Prove it is real**, with a failing test or a command. For a design, write the exact steps by which it goes wrong. Reviewers, human or not, are sometimes wrong.
4. **Fix the cause**, in the place that owns it, following that area's skill.
5. **Verify** with the narrowest test, then the whole suite.
6. **Commit** with a message saying what was wrong and what is true now.
7. **Update** documents and skills in the same commit if they are now out of date.

Stop when what remains needs the owner: money, legal terms, a provider, a hosting choice, the scope of a release. List those plainly.

Work on a branch. CI is green before anything is merged, and the owner merges. Report what was verified, what was not, and what is still wrong. A permission that is refused is an answer: leave that part, carry on with the rest, and ask.
