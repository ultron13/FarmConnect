// A skill is believed, so one that names something missing is a trap.
// Needs nothing but Node: node scripts/check-skills.mjs [repository folder]

import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SKILLS = ".claude/skills";
const MAX_LINES = 70; // of a SKILL.md
const MAX_PAGE_LINES = 150; // of a page beside it
const MAX_DESCRIPTION = 1024;

const PLAIN = /^(?!\/|[a-z]+:)[\w.@/-]+$/i; // no routes, addresses or patterns
const EXTENSION =
  /\.(?:cjs|css|env|html|js|json|jsx|lock|md|mjs|prisma|sh|sql|svg|tf|toml|ts|tsx|txt|yaml|yml)$/;
const FILE_NAME = /^(?:Dockerfile|Makefile|LICENSE|\.env(?:\.\w+)?|\.gitignore)$/;
// A name that begins with one of these is a path, whatever it ends with.
const FOLDER =
  /^(?:\.claude|\.github|apps|client|database|docker|docs|infra|infrastructure|packages|scripts|server|src|tests)\//;
const PRODUCT = /^[A-Z]\w*\.js$/; // Node.js, Next.js

const read = (path) =>
  readFileSync(path, "utf8").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
const isFile = (path) => existsSync(path) && statSync(path).isFile();

/** The text that a reader takes at its word: no examples, no hidden comments. */
function prose(text) {
  const kept = [];
  let fence = null;
  let list = false;
  let example = false;
  for (const line of text.replace(/<!--[\s\S]*?(?:-->|$)/g, "").split("\n")) {
    const mark = line.match(/^\s*(`{3,}|~{3,})(.*)$/);
    if (fence) {
      const closes = mark && !mark[2].trim() && mark[1].startsWith(fence);
      if (closes) fence = null;
      continue;
    }
    if (mark) {
      fence = mark[1];
      continue;
    }
    // Four spaces after an empty line are an example, unless a list goes on.
    const blank = !line.trim();
    const indented = /^(?: {4}|\t)/.test(line);
    if (/^\s*(?:[-*+]|\d+[.)])\s/.test(line)) list = !indented || list;
    else if (!blank && !/^\s/.test(line)) list = false;
    example = indented && !list && (example || !kept.at(-1)?.trim());
    if (!example) kept.push(line);
  }
  return kept.join("\n");
}

/** How many letters to change, add or drop to make one word of the other. */
function distance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] !== b[j - 1]));
    }
    row = next;
  }
  return row[b.length];
}

const nearly = (word, names) =>
  /^[a-z][a-z-]{5,}$/.test(word) &&
  !names.includes(word) &&
  names.find((name) => distance(word, name) <= (name.length < 9 ? 1 : 2));

function npmScripts(root) {
  const file = join(root, "package.json");
  return isFile(file) ? Object.keys(JSON.parse(read(file)).scripts ?? {}) : [];
}

/** What a page names that is not there. */
function wrongNames(root, file, text, skills) {
  const body = prose(text);
  const wrong = new Set();
  const here = posix.dirname(file);
  const exists = (path) => {
    const inside = (from) => {
      const full = posix.normalize(posix.join(from, path));
      return !full.startsWith("..") && existsSync(join(root, full));
    };
    return inside(".") || inside(here);
  };
  for (const [, code] of body.matchAll(/`([^`\n]+)`/g)) {
    const meant = nearly(code, skills);
    if (meant) wrong.add(`names ${code}; is that ${meant}?`);

    const script = code.match(/\bnpm run ([\w:.-]+)/)?.[1];
    if (script && !npmScripts(root).includes(script)) {
      wrong.add(`names npm run ${script}, which does not exist`);
    }
    for (const token of code.split(/\s+/)) {
      const word = token.replace(/[,;]$/, "").replace(/:\d+(?:-\d+)?$/, "");
      const path =
        PLAIN.test(word) &&
        !PRODUCT.test(word) &&
        (word.endsWith("/") ||
          EXTENSION.test(word) ||
          FOLDER.test(word) ||
          FILE_NAME.test(posix.basename(word)));
      if (path && !exists(word)) wrong.add(`names ${word}, which does not exist`);
    }
  }
  for (const link of links(body)) {
    const target = posix.normalize(posix.join(here, link));
    if (target.startsWith("..") || !existsSync(join(root, target))) {
      wrong.add(`names ${link}, which does not exist`);
    }
  }
  return [...wrong].map((problem) => `${file}: ${problem}`);
}

/** Links to files, without titles, anchors and addresses elsewhere. */
function links(body) {
  const inline = [...body.matchAll(/\]\(\s*<?([^)\s>]+)>?[^)]*\)/g)];
  const reference = [...body.matchAll(/^ {0,3}\[[^\]]+\]:\s*<?([^\s>]+)>?/gm)];
  return [...inline, ...reference]
    .map((match) => match[1])
    .filter((link) => !/^(?:[a-z]+:|#)/i.test(link))
    .map((link) => link.split("#")[0]);
}

function checkFront(file, name, text) {
  const front = text.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!front) return [`${file}: no front matter between two lines of ---`];

  const problems = [];
  const fields = {};
  for (const line of front[1].split("\n")) {
    const [, key, value] = line.match(/^(name|description):[ \t]+(.*\S)\s*$/) ?? [];
    if (!key) problems.push(`${file}: front matter may hold only name and description, not "${line}"`);
    else if (key in fields) problems.push(`${file}: ${key} is given twice`);
    else fields[key] = value;
  }
  if (fields.name?.replace(/^(["'])(.*)\1$/, "$2") !== name) {
    problems.push(`${file}: name must be "${name}", the same as its folder`);
  }
  // Quoted, because a colon in plain YAML text silently breaks the field.
  let description;
  try {
    description = JSON.parse(fields.description ?? "");
  } catch {
    /* reported below */
  }
  if (typeof description !== "string") {
    problems.push(`${file}: description must be one line in double quotes`);
  } else if (description.length <= 40 || description.length > MAX_DESCRIPTION) {
    problems.push(`${file}: description must be 41 to ${MAX_DESCRIPTION} characters`);
  }
  if (!front[2].trim()) problems.push(`${file}: nothing after the front matter`);
  return problems;
}

function checkSkill(root, name, skills) {
  const folder = `${SKILLS}/${name}`;
  if (!isFile(join(root, folder, "SKILL.md"))) return [`${folder}: no SKILL.md`];

  const problems = checkFront(`${folder}/SKILL.md`, name, read(join(root, folder, "SKILL.md")));
  const pages = readdirSync(join(root, folder), { recursive: true })
    .map((page) => page.replaceAll("\\", "/"))
    .filter((page) => page.endsWith(".md") && isFile(join(root, folder, page)));

  const linked = new Set(["SKILL.md"]);
  for (const page of linked) {
    if (!pages.includes(page)) continue;
    for (const link of links(prose(read(join(root, folder, page))))) {
      linked.add(posix.normalize(posix.join(posix.dirname(page), link)));
    }
  }
  for (const page of pages) {
    const file = `${folder}/${page}`;
    const text = read(join(root, file));
    const most = page === "SKILL.md" ? MAX_LINES : MAX_PAGE_LINES;
    const lines = text.trimEnd().split("\n").length;
    if (lines > most) problems.push(`${file}: ${lines} lines, more than ${most}`);
    if (!linked.has(page)) problems.push(`${file}: no page of this skill links to it`);
    problems.push(...wrongNames(root, file, text, skills));
  }
  return problems;
}

function checkGuide(root, skills) {
  if (!isFile(join(root, "CLAUDE.md"))) return ["CLAUDE.md: missing"];
  const text = read(join(root, "CLAUDE.md"));
  const problems = wrongNames(root, "CLAUDE.md", text, skills);
  const section = prose(text).split(/^## Skills$/m)[1]?.split(/^## /m)[0] ?? "";
  const listed = [...section.matchAll(/^\| `([^`]+)` \| *[^|\s]/gm)].map((m) => m[1]);
  for (const name of skills.filter((name) => !listed.includes(name))) {
    problems.push(`CLAUDE.md: the skills table leaves out ${name}`);
  }
  for (const name of new Set(listed)) {
    if (!skills.includes(name)) {
      problems.push(`CLAUDE.md: the skills table lists ${name}, which does not exist`);
    }
    if (listed.indexOf(name) !== listed.lastIndexOf(name)) {
      problems.push(`CLAUDE.md: the skills table lists ${name} twice`);
    }
  }
  return problems;
}

/** Every problem found, as text. An empty list means that none was found. */
export function check(root) {
  const folder = join(root, SKILLS);
  const entries = existsSync(folder) ? readdirSync(folder, { withFileTypes: true }) : [];
  const skills = entries.filter((e) => e.isDirectory()).map((e) => e.name).sort();
  if (skills.length === 0) return [`${SKILLS}: no skills found`];
  return [
    ...entries
      .filter((e) => !e.isDirectory())
      .map((e) => `${SKILLS}/${e.name}: only folders belong here`),
    ...skills.flatMap((name) => checkSkill(root, name, skills)),
    ...checkGuide(root, skills),
  ];
}

const self = fileURLToPath(import.meta.url);
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(self)) {
  const problems = check(resolve(process.argv[2] ?? join(dirname(self), "..")));
  for (const problem of problems) console.error(problem);
  console.log(problems.length ? `${problems.length} problem(s)` : "No problems found");
  process.exitCode = problems.length ? 1 : 0;
}
