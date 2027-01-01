// A skill is believed, so one that names something missing is a trap.
// Needs nothing but Node: node scripts/check-skills.mjs [repository folder]

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SKILLS = ".claude/skills";
const MAX_LINES = 70;

// `docs/scope.md`, `scripts/` or `README.md`, but not `/orders` or `a/b`.
const PATH =
  /^(?!\/|https?:)[\w.@/-]+(?:\.(?:cjs|css|js|json|jsx|md|mjs|prisma|sh|sql|toml|ts|tsx|yaml|yml)|\/)$/;

const withoutFences = (text) => text.replace(/^```[\s\S]*?^```/gm, "");

/** Repository paths in backticks, and links to files beside the page. */
function missingPaths(root, file, text) {
  const body = withoutFences(text);
  const missing = [];
  for (const [, code] of body.matchAll(/`([^`\n]+)`/g)) {
    for (const word of code.split(/\s+/)) {
      if (PATH.test(word) && !existsSync(join(root, word))) missing.push(word);
    }
  }
  for (const [, link] of body.matchAll(/\]\(([^)\s]+)\)/g)) {
    if (/^(?:[a-z]+:|#)/i.test(link)) continue;
    const target = link.split("#")[0];
    if (!existsSync(join(root, dirname(file), target))) missing.push(link);
  }
  return [...new Set(missing)];
}

function checkSkill(root, name) {
  const file = `${SKILLS}/${name}/SKILL.md`;
  if (!existsSync(join(root, file))) return [`${SKILLS}/${name}: no SKILL.md`];

  const problems = [];
  const text = readFileSync(join(root, file), "utf8").replace(/\r\n/g, "\n");
  const front = text.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!front) return [`${file}: no front matter between two lines of ---`];

  const field = (key) =>
    front[1].match(new RegExp(`^${key}:[ \\t]*(.+)$`, "m"))?.[1].trim();

  if (field("name") !== name) {
    problems.push(`${file}: name must be "${name}", the same as its folder`);
  }

  // Quoted, because a colon in plain YAML text silently breaks the field.
  let description;
  try {
    description = JSON.parse(field("description") ?? "");
  } catch {
    /* reported below */
  }
  if (typeof description !== "string") {
    problems.push(`${file}: description must be one line in double quotes`);
  } else if (description.length <= 40 || description.length > 1024) {
    problems.push(`${file}: description must be 41 to 1024 characters`);
  }

  if (!front[2].trim()) problems.push(`${file}: nothing after the front matter`);
  const lines = text.trimEnd().split("\n").length;
  if (lines > MAX_LINES) {
    problems.push(`${file}: ${lines} lines, more than ${MAX_LINES}`);
  }
  return problems;
}

/** Every problem found, as text. An empty list means all is well. */
export function check(root) {
  const folder = join(root, SKILLS);
  const names = existsSync(folder)
    ? readdirSync(folder, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort()
    : [];
  if (names.length === 0) return [`${SKILLS}: no skills found`];

  const problems = [];
  for (const name of names) {
    problems.push(...checkSkill(root, name));
    for (const page of readdirSync(join(folder, name), { recursive: true })) {
      if (!page.endsWith(".md")) continue;
      const file = `${SKILLS}/${name}/${page}`;
      const text = readFileSync(join(root, file), "utf8");
      for (const path of missingPaths(root, file, text)) {
        problems.push(`${file}: names ${path}, which does not exist`);
      }
    }
  }

  const guide = join(root, "CLAUDE.md");
  if (!existsSync(guide)) return [...problems, "CLAUDE.md: missing"];
  const text = readFileSync(guide, "utf8");
  for (const path of missingPaths(root, "CLAUDE.md", text)) {
    problems.push(`CLAUDE.md: names ${path}, which does not exist`);
  }
  const section = text.split(/^## Skills$/m)[1]?.split(/^## /m)[0] ?? "";
  const listed = [...section.matchAll(/^\| `([^`]+)` \|/gm)].map((m) => m[1]);
  for (const name of names.filter((name) => !listed.includes(name))) {
    problems.push(`CLAUDE.md: the skills table leaves out ${name}`);
  }
  for (const name of listed.filter((name) => !names.includes(name))) {
    problems.push(`CLAUDE.md: the skills table lists ${name}, which does not exist`);
  }
  return problems;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), "..");
  const problems = check(resolve(root));
  for (const problem of problems) console.error(problem);
  console.log(problems.length ? `${problems.length} problem(s)` : "Skills are in order");
  process.exitCode = problems.length ? 1 : 0;
}
