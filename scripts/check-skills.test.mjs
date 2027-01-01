import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { check } from "./check-skills.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const FILE = ".claude/skills/good-skill/SKILL.md";
const DESCRIPTION = "Say what this covers, and when somebody should reach for it.";
const SKILL = `---\nname: good-skill\ndescription: "${DESCRIPTION}"\n---\n# Good\n\nText.\n`;
const ROW = "| `good-skill` | Things |";
const GUIDE = `# Guide\n\n## Skills\n\n| Skill | Use |\n| --- | --- |\n${ROW}\n\n## Next\n`;

/** A small repository: a good one, with some files changed. */
function repository(t, changes = {}) {
  const root = mkdtempSync(join(tmpdir(), "skills-"));
  t.after(() => rmSync(root, { recursive: true }));
  for (const [name, text] of Object.entries({ [FILE]: SKILL, "CLAUDE.md": GUIDE, ...changes })) {
    if (text === null) continue;
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  return root;
}

const skill = (text) => ({ [FILE]: text });
const adding = (text) => skill(`${SKILL}\n${text}\n`);
const guide = (text) => ({ "CLAUDE.md": text });
const described = (length) => skill(SKILL.replace(DESCRIPTION, "x".repeat(length)));
const long = (lines) => skill(SKILL + "More.\n".repeat(lines - SKILL.trimEnd().split("\n").length));

test("this repository is in order", () => {
  assert.deepEqual(check(join(HERE, "..")), []);
});

// The command is what CI runs, and its exit code is all that CI looks at.
test("the command succeeds for a good repository and fails for a bad one", (t) => {
  const run = (root) => spawnSync(process.execPath, [join(HERE, "check-skills.mjs"), root]);
  assert.equal(run(repository(t)).status, 0);
  const bad = run(repository(t, adding("`docs/gone.md`")));
  assert.equal(bad.status, 1);
  assert.match(String(bad.stderr), /names docs\/gone\.md/);
});

const accepted = {
  "a good skill": {},
  "routes, addresses and patterns": adding("`/api/v1/orders/` `https://a.test/b.md` `*.md` [a](https://a.test/b.md)"),
  "a product that looks like a file": adding("`Node.js`"),
  "an example in a fence": adding("```\n`docs/gone.md`\n```"),
  "an example in another fence": adding("~~~\n`docs/gone.md`\n```\n`docs/gone.md`\n~~~"),
  "an example in a fence inside a list": adding("- One\n\n  ```\n  `docs/gone.md`\n  ```"),
  "an indented example": adding("    `docs/gone.md`\n\n    `docs/gone.md`"),
  "a file that exists, with a line": { ...adding("`docs/here.md:12`"), "docs/here.md": "x" },
  "a file without an ending": { ...adding("`server/Dockerfile`"), "server/Dockerfile": "x" },
  "a page beside it, and a link to its heading": {
    ...adding('[more](more.md#part "Title") and `more.md`'),
    ".claude/skills/good-skill/more.md": "x",
  },
  "an npm script that exists": {
    ...adding("`npm run build`"),
    "package.json": '{"scripts":{"build":"x"}}',
  },
  "a hyphenated word of its own": adding("`append-only`"),
  "a quoted name": skill(SKILL.replace("name: good-skill", 'name: "good-skill"')),
  "a byte-order mark": skill(`\uFEFF${SKILL}`),
  "Windows line endings": {
    [FILE]: SKILL.replaceAll("\n", "\r\n"),
    "CLAUDE.md": GUIDE.replaceAll("\n", "\r\n"),
  },
  "a folder named like a page": { ".claude/skills/good-skill/notes.md/x.txt": "x" },
  "the longest skill and description allowed": { ...long(70) },
  "the longest description allowed": described(1024),
};

const refused = {
  "no skills at all": [skill(null), /no skills found/],
  "a folder without a skill": [{ ".claude/skills/empty/x.txt": "x" }, /empty: no SKILL\.md/],
  "a loose file": [{ ".claude/skills/extra.md": "x" }, /only folders belong here/],
  "no front matter": [skill("# Good\n"), /no front matter/],
  "another name than its folder": [skill(SKILL.replace("name: good", "name: bad")), /name must be "good-skill"/],
  "a name given twice": [skill(SKILL.replace("name:", "name: other\nname:")), /name is given twice/],
  "something else in the front matter": [skill(SKILL.replace("name:", "tools: [x\nname:")), /only name and description/],
  "a description without quotes": [skill(SKILL.replaceAll('"', "")), /in double quotes/],
  "a description that says too little": [described(40), /41 to 1024/],
  "a description that says too much": [described(1025), /41 to 1024/],
  "an empty body": [skill(SKILL.split("# Good")[0]), /nothing after/],
  "a skill one line too long": [long(71), /71 lines, more than 70/],
  "a page too long": [
    { ...adding("[more](more.md)"), ".claude/skills/good-skill/more.md": "x\n".repeat(151) },
    /151 lines, more than 150/,
  ],
  "a page nothing links to": [{ ".claude/skills/good-skill/more.md": "x" }, /no page of this skill links/],
  "a missing path": [adding("`docs/gone.md`"), /names docs\/gone\.md/],
  "a missing path in a command": [adding("`node gone.mjs, then`"), /names gone\.mjs/],
  "a missing path with a line": [adding("`src/gone.ts:12`"), /names src\/gone\.ts/],
  "a missing folder": [adding("`docs/gone`"), /names docs\/gone/],
  "a missing Dockerfile": [adding("`web/Dockerfile`"), /names web\/Dockerfile/],
  "a missing sample of settings": [adding("`server/.env.example`"), /names server\/\.env\.example/],
  "a missing infrastructure file": [adding("`infra/main.tf`"), /names infra\/main\.tf/],
  "a path outside the repository": [adding("`../../../../../../../../../tmp/`"), /names \.\./],
  "a missing path after an example": [adding("```\nx\n```\n`docs/gone.md`"), /names docs\/gone\.md/],
  "a missing path under a list item": [adding("- One\n\n    `docs/gone.md`"), /names docs\/gone\.md/],
  "a broken link": [adding("[a](gone.md)"), /names gone\.md/],
  "a broken link with a title": [adding('[a](gone.md "Title")'), /names gone\.md/],
  "a broken reference link": [adding("[a][b]\n\n[b]: gone.md"), /names gone\.md/],
  "a missing path in a page beside it": [
    { ...adding("[more](more.md)"), ".claude/skills/good-skill/more.md": "`docs/gone.md`" },
    /more\.md: names docs\/gone\.md/,
  ],
  "a misspelt skill": [adding("`good-skil`"), /names good-skil; is that good-skill\?/],
  "an npm script that is missing": [adding("`npm run test:all`"), /names npm run test:all/],
  "no guide": [guide(null), /CLAUDE\.md: missing/],
  "a missing path in the guide": [guide(`${GUIDE}\n\`docs/gone.md\`\n`), /CLAUDE\.md: names docs\/gone\.md/],
  "a skill the guide leaves out": [guide("# Guide\n"), /leaves out good-skill/],
  "a skill the guide says nothing about": [guide(GUIDE.replace("Things", "")), /leaves out good-skill/],
  "a skill only in a hidden comment": [guide(GUIDE.replace(ROW, `<!--\n${ROW}\n-->`)), /leaves out good-skill/],
  "a skill listed twice": [guide(GUIDE.replace(ROW, `${ROW}\n${ROW}`)), /lists good-skill twice/],
  "a skill only the guide knows": [guide(GUIDE.replace(ROW, `${ROW}\n| \`gone\` | No |`)), /lists gone/],
};

for (const [name, changes] of Object.entries(accepted)) {
  test(`accepted: ${name}`, (t) => assert.deepEqual(check(repository(t, changes)), []));
}

for (const [name, [changes, expected]] of Object.entries(refused)) {
  test(`refused: ${name}`, (t) => assert.match(check(repository(t, changes)).join("\n"), expected));
}
