import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { check } from "./check-skills.mjs";

const DESCRIPTION = "Say what this covers, and when somebody should reach for it.";
const SKILL = `---\nname: good\ndescription: "${DESCRIPTION}"\n---\n# Good\n\nText.\n`;
const GUIDE = "# Guide\n\n## Skills\n\n| Skill | Use |\n| --- | --- |\n| `good` | Things |\n\n## Next\n";

/** Checks a small repository: the good one, with some files changed. */
function problemsWith(t, changes = {}) {
  const root = mkdtempSync(join(tmpdir(), "skills-"));
  t.after(() => rmSync(root, { recursive: true }));
  const files = { ".claude/skills/good/SKILL.md": SKILL, "CLAUDE.md": GUIDE, ...changes };
  for (const [name, text] of Object.entries(files)) {
    if (text === null) continue;
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  return check(root);
}

const skill = (text) => ({ ".claude/skills/good/SKILL.md": text });

test("this repository is in order", () => {
  assert.deepEqual(check(join(dirname(fileURLToPath(import.meta.url)), "..")), []);
});

test("a good skill passes", (t) => {
  assert.deepEqual(problemsWith(t), []);
});

test("routes, addresses and examples in a fence are not repository paths", (t) => {
  const text = "`/api/v1/orders/` [site](https://example.com/a.md)\n\n```\n`gone/file.ts`\n```\n";
  assert.deepEqual(problemsWith(t, skill(SKILL + text)), []);
});

const refused = {
  "no skills at all": [skill(null), /no skills found/],
  "a folder without a skill": [{ ".claude/skills/empty/notes.md": "x" }, /empty: no SKILL\.md/],
  "no front matter": [skill("# Good\n"), /no front matter/],
  "another name than its folder": [skill(SKILL.replace("name: good", "name: bad")), /name must be "good"/],
  "a description without quotes": [skill(SKILL.replaceAll('"', "")), /in double quotes/],
  "a description that says nothing": [skill(SKILL.replace(DESCRIPTION, "Short.")), /41 to 1024/],
  "an empty body": [skill(SKILL.split("# Good")[0]), /nothing after/],
  "too long to be read": [skill(SKILL + "More.\n".repeat(80)), /more than 70/],
  "a missing path": [skill(`${SKILL}See \`docs/gone.md\`.\n`), /names docs\/gone\.md/],
  "a missing path inside a command": [skill(`${SKILL}Run \`node gone.mjs\`.\n`), /names gone\.mjs/],
  "a broken link": [skill(`${SKILL}[areas](areas.md)\n`), /names areas\.md/],
  "a missing path in a page beside it": [
    { ".claude/skills/good/more.md": "`docs/gone.md`" },
    /more\.md: names docs\/gone\.md/,
  ],
  "no guide": [{ "CLAUDE.md": null }, /CLAUDE\.md: missing/],
  "a skill the guide leaves out": [{ "CLAUDE.md": "# Guide\n" }, /leaves out good/],
  "a skill only the guide knows": [
    { "CLAUDE.md": GUIDE.replace("| `good` | Things |", "| `good` | Things |\n| `gone` | No |") },
    /lists gone/,
  ],
};

for (const [name, [changes, expected]] of Object.entries(refused)) {
  test(`refused: ${name}`, (t) => {
    assert.match(problemsWith(t, changes).join("\n"), expected);
  });
}
