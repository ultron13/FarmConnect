---
name: maintain-skills
description: "Keep the skills in .claude/skills current. Use after changing architecture, commands, rules or conventions, when a skill turns out to be wrong, or when the same lesson has been learned twice."
---

# Keeping skills current

A skill that is wrong is worse than none, because it is believed.

**Update one** in the same commit when a change moves a file it names, alters a command, adds or removes a rule, or teaches something that cost an hour to learn.

**Add one** when a kind of work recurs and has rules that the code does not make obvious. Do not add one for a single task, or to repeat what the code or documents already say. Link instead.

## While there is little code

These skills were written before the product, so they give rules and not file names. When an area is built:

- Add the real paths and commands, and the traps that were found.
- Replace "proposed" with what was decided, and say where the decision is recorded.
- Remove advice that the code now enforces by itself.

Never name a file or command that does not exist yet.

## Shape

- A folder with a SKILL.md file whose front matter has `name`, the same as the folder, and `description`, on one line in double quotes.
- The description decides whether it is ever read. Say what it covers and *when to use it*, in the words someone would use to ask.
- Keep it under 70 lines: what must stay true, the steps, the traps. Give the reason for a rule. Longer material goes in a page beside it, under 150 lines, with a link.
- List it in the table in `CLAUDE.md`.

## Check

Run `node scripts/check-skills.mjs`. It fails for a malformed skill, a path in backticks, link or npm script that does not exist, a skill name that is *nearly* right, a page nothing links to, or a skill missing from `CLAUDE.md`.

**It does not see** a path written without backticks or as a pattern, a skill name that is quite wrong, other commands, dead web links, or whether the advice is *right*. Reread the skill as someone who has never seen this repository.

If you change the checker, run `node --test scripts/check-skills.test.mjs` and add a case that must be refused.
