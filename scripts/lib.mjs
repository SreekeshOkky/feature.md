import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const FEATURES = 'docs/features';
const PENDING = '_to fill in_';
const MAX_FILES = 40;
const MAX_CONTEXT = 9000; // Claude Code truncates long hook context

const sha = (s) => createHash('sha256').update(s).digest('hex').slice(0, 12);
export const short = (session) => sha(session).slice(0, 8);

export function git(cwd, args, env = {}) {
  return execFileSync('git', args, {
    cwd, encoding: 'utf8', env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024,
  });
}
/** Why something failed, in git's own words when git was the cause. */
export const reason = (e) => (String(e.stderr ?? '').trim() || e.message).slice(0, 500);
const tryGit = (cwd, args) => { try { return git(cwd, args).trim(); } catch { return ''; } };

/** Repo root and this worktree's private state folder (inside .git, so never committed). */
export function openRepo(cwd) {
  const root = tryGit(cwd, ['rev-parse', '--show-toplevel']);
  if (!root) return null;
  const gitDir = git(root, ['rev-parse', '--absolute-git-dir']).trim();
  return { root, state: path.join(gitDir, 'feature-md') };
}
export const branchOf = (root) => tryGit(root, ['symbolic-ref', '--short', '-q', 'HEAD']);
export const headOf = (root) => tryGit(root, ['rev-parse', '-q', '--verify', 'HEAD']);

// --- git snapshots -------------------------------------------------------

function objectEnv(repo, dir, alsoRead = []) {
  const main = path.resolve(repo.root, git(repo.root, ['rev-parse', '--git-path', 'objects']).trim());
  const objects = path.join(dir, 'objects');
  fs.mkdirSync(objects, { recursive: true });
  return { GIT_OBJECT_DIRECTORY: objects, GIT_ALTERNATE_OBJECT_DIRECTORIES: [main, ...alsoRead].join(path.delimiter) };
}

/** Tree hash of the working tree as it is now. Uses a scratch index and object
 *  store under `dir`; the user's index, stash and objects are not touched. */
export function snapshot(repo, dir) {
  const env = objectEnv(repo, dir);
  const index = path.join(dir, `index-${process.pid}`);
  const real = path.resolve(repo.root, git(repo.root, ['rev-parse', '--git-path', 'index']).trim());
  try {
    if (fs.existsSync(real)) {
      fs.copyFileSync(real, index); // keeps the stat cache, so this is fast
      // Git rechecks files modified at or after the index's own mtime. A copy looks newer, which
      // would hide a same-size edit made right after a commit, so date it back.
      const at = Math.floor(fs.statSync(real).mtimeMs / 1000) - 1;
      fs.utimesSync(index, at, at);
    }
    const e = { ...env, GIT_INDEX_FILE: index };
    git(repo.root, ['add', '-A', '--', '.'], e);
    return git(repo.root, ['write-tree'], e).trim();
  } finally {
    fs.rmSync(index, { force: true });
  }
}

/** Files that differ between two snapshots, leaving out the feature files.
 *  `alsoRead` lists other object stores the snapshots may live in. */
export function changed(repo, dir, from, to, alsoRead = []) {
  if (from === to) return [];
  const args = ['diff', '--no-renames', '--no-ext-diff', '-z', from, to, '--', '.', `:(exclude)${FEATURES}`];
  const env = objectEnv(repo, dir, alsoRead);
  const run = (flag) => git(repo.root, [args[0], flag, ...args.slice(1)], env).split('\0').filter(Boolean);
  const status = run('--name-status');
  const kinds = new Map();
  for (let i = 0; i < status.length; i += 2) kinds.set(status[i + 1], status[i]);
  return run('--numstat').map((line) => {
    const [add, del, ...rest] = line.split('\t');
    const file = rest.join('\t');
    return { file, add, del, kind: kinds.get(file) ?? 'M' };
  });
}

// --- state ---------------------------------------------------------------

export const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
export function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}
export const sessionDir = (repo, session) => path.join(repo.state, 'sessions', short(session));
export const loadSession = (repo, session) => readJson(path.join(sessionDir(repo, session), 'state.json'));
export const saveSession = (repo, session, s) =>
  write(path.join(sessionDir(repo, session), 'state.json'), JSON.stringify(s, null, 2));

/** Point the session at a feature. When it moves from another one, that one's pending
 *  changes are logged first, and what was logged is returned. */
export function bind(repo, session, slug) {
  const old = loadSession(repo, session);
  if (old?.slug === slug) return null;
  const tree = snapshot(repo, sessionDir(repo, session));
  const pending = old && journal(repo, session, old, tree);
  saveSession(repo, session, { slug, entry: newEntryId(repo, session, slug), base: tree, last: tree, asked: [] });
  return pending;
}

/** The session's ID, numbered if this feature already has an entry for it. A new baseline
 *  must not reuse an old entry, because rewriting its file list would drop what it recorded. */
function newEntryId(repo, session, slug) {
  const file = featurePath(repo, slug);
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const id = short(session);
  for (let n = 1; ; n++) {
    const entry = n === 1 ? id : `${id}-${n}`;
    if (!text.includes(`<!-- files:${entry} -->`)) return entry;
  }
}

/** Log what changed since the last look, and withdraw a check it outdates.
 *  Null when the feature file is not here, as on another branch. */
export function journal(repo, session, s, tree) {
  const file = featurePath(repo, s.slug);
  if (!fs.existsSync(file)) return null;
  const dir = sessionDir(repo, session);
  const entry = s.entry ?? short(session);
  const before = fs.readFileSync(file, 'utf8');
  const moved = changed(repo, dir, s.last, tree).length > 0;
  const files = moved ? changed(repo, dir, s.base, tree) : [];
  let text = moved ? upsertEntry(before, entry, files) : before;
  if (isOutdated(repo, dir, s.slug, text, tree, moved)) text = expire(text);
  if (text !== before) write(file, text);
  return { slug: s.slug, entry, files, fresh: files.filter((f) => !s.asked.includes(f.file)) };
}

// --- what was verified ---------------------------------------------------

const checkedDir = (repo, slug) => path.join(repo.state, 'checked', slug);
const isChecked = (text) => !['', 'building'].includes(field(text, 'status'));
const verdictHash = (text) => sha(section(text, 'Verification'));

/** Keep the snapshot a verdict was given on. `made` are files the check itself left behind. */
export function saveChecked(repo, slug, runDir, tree, made, text) {
  const dir = checkedDir(repo, slug);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.cpSync(path.join(runDir, 'objects'), path.join(dir, 'objects'), { recursive: true });
  write(path.join(dir, 'state.json'), JSON.stringify({ tree, made, verdict: verdictHash(text) }));
}

/** Whether the code or criteria differ from what was checked. A verdict that was not recorded
 *  in this worktree has no snapshot here, so then `moved` (did this session change code) decides. */
function isOutdated(repo, dir, slug, text, tree, moved) {
  if (!isChecked(text)) return false;
  const hash = field(text, 'criteria_hash');
  if (hash && hash !== criteriaHash(text)) return true;
  const checked = readJson(path.join(checkedDir(repo, slug), 'state.json'));
  if (checked?.verdict !== verdictHash(text)) return moved;
  try {
    return changed(repo, dir, checked.tree, tree, [path.join(checkedDir(repo, slug), 'objects')])
      .some((f) => !(f.kind === 'D' && checked.made.includes(f.file))); // tidying up after the check is fine
  } catch {
    return true; // the snapshot can no longer be read, so the verdict cannot be vouched for
  }
}

/** Withdraw a check that edits made outside a session have outdated. True if it did. */
export function recheck(repo, session, slug) {
  const file = featurePath(repo, slug);
  const text = fs.readFileSync(file, 'utf8');
  if (!isChecked(text)) return false;
  const dir = sessionDir(repo, session);
  if (!isOutdated(repo, dir, slug, text, snapshot(repo, dir), false)) return false;
  write(file, expire(text));
  return true;
}

export function prune(repo, days = 14) {
  for (const kind of ['sessions', 'runs']) {
    const dir = path.join(repo.state, kind);
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir)) {
      const p = path.join(dir, name);
      const marker = path.join(p, 'state.json');
      const at = fs.statSync(fs.existsSync(marker) ? marker : p).mtimeMs;
      if (Date.now() - at > days * 864e5) fs.rmSync(p, { recursive: true, force: true });
    }
  }
}

// --- the feature file ----------------------------------------------------

export const validSlug = (s) => /^[a-z0-9][a-z0-9-]{0,63}$/.test(s ?? '');
export const featurePath = (repo, slug) => path.join(repo.root, FEATURES, `${slug}.md`);

const FRONT = /^---\r?\n([\s\S]*?)\r?\n---/;
export function field(text, key) {
  const line = text.match(FRONT)?.[1].split(/\r?\n/).find((l) => l.startsWith(`${key}:`));
  return line ? line.slice(key.length + 1).trim() : '';
}
export function setField(text, key, value) {
  return text.replace(FRONT, (_, body) => {
    const lines = body.split(/\r?\n/);
    const i = lines.findIndex((l) => l.startsWith(`${key}:`));
    const line = `${key}: ${value}`.trimEnd();
    if (i < 0) lines.push(line); else lines[i] = line;
    return `---\n${lines.join('\n')}\n---`;
  });
}

/** [start, end) of a level-2 section's body, or null. */
function range(text, title) {
  const m = new RegExp(`^## ${title}[ \\t]*$`, 'm').exec(text);
  if (!m) return null;
  const start = m.index + m[0].length;
  const next = /^## /m.exec(text.slice(start));
  return [start, next ? start + next.index : text.length];
}
export function section(text, title) {
  const r = range(text, title);
  return r ? text.slice(...r).trim() : '';
}
export function setSection(text, title, body) {
  const r = range(text, title);
  if (r) {
    const tail = text.slice(r[1]);
    return `${text.slice(0, r[0])}\n\n${body}\n${tail ? `\n${tail}` : ''}`;
  }
  const log = /^## Log[ \t]*$/m.exec(text);
  const at = log ? log.index : text.length;
  return `${text.slice(0, at).trimEnd()}\n\n## ${title}\n\n${body}\n\n${text.slice(at)}`.trimEnd() + '\n';
}

const CRITERION = /^- \[([ xX])\] (AC\d+): (.+)$/;
const LIST_ITEM = /^([-*+]|\d+[.)])\s/;
const LOOSE_ID = /^[#*_\s]*AC\d+/; // an ID that is not in a "- [ ] AC1:" line
const LOOSE_ID_LABEL = /^[*_]*AC\d+[*_\s]*[:.)]/;

/** Criteria, with wrapped lines and nested details joined, and the lines that look like
 *  criteria but cannot be read. Those must be reported: skipping one leaves it unchecked. */
function parseCriteria(text) {
  const list = [];
  const unreadable = [];
  let current = null;
  let afterBlank = false;
  for (const raw of section(text, 'Acceptance criteria').split(/\r?\n/)) {
    const l = raw.trim();
    if (!l) { afterBlank = true; continue; }
    const indented = /^\s/.test(raw);
    const m = l.match(CRITERION);
    if (/^#/.test(l) || (afterBlank && !indented)) current = null;
    afterBlank = false;
    if (m) {
      current = { id: m[2], text: m[3].trim(), done: m[1] !== ' ' };
      list.push(current);
    } else if (LIST_ITEM.test(l) && (!indented || !current || /^\S+\s+(\[.?\]|[*_]*AC\d)/.test(l))) {
      unreadable.push(l);
      current = null;
    } else if ((current ? LOOSE_ID_LABEL : LOOSE_ID).test(l)) {
      unreadable.push(l);
      current = null;
    } else if (current) current.text += ` ${l}`;
  }
  return { list, unreadable };
}
export const criteria = (text) => parseCriteria(text).list;
export const unreadableCriteria = (text) => parseCriteria(text).unreadable;
export const criteriaHash = (text) => {
  const { list, unreadable } = parseCriteria(text);
  return sha(JSON.stringify([...list.map((c) => [c.id, c.text]), ...unreadable]));
};

export function tick(text, passed) {
  const body = section(text, 'Acceptance criteria').split(/\r?\n/).map((l) =>
    l.replace(/^(\s*)- \[[ xX]\] (AC\d+):/, (_, pad, id) => `${pad}- [${passed.has(id) ? 'x' : ' '}] ${id}:`));
  return setSection(text, 'Acceptance criteria', body.join('\n'));
}

const STALE = '_Out of date: the code or criteria changed after this check._';
/** Withdraw a past check: untick everything and say so. */
export function expire(text) {
  if (!isChecked(text)) return text;
  const old = section(text, 'Verification');
  text = setSection(tick(text, new Set()), 'Verification', old.startsWith(STALE) ? old : `${STALE}\n\n${old}`);
  return setField(text, 'status', 'building');
}

/** Absolute path when the spec is a file in this repo, else null (a URL or ticket). */
export function localSpec(repo, spec) {
  if (!spec) return null;
  const p = path.resolve(repo.root, spec);
  const rel = path.relative(repo.root, p);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return fs.existsSync(p) && fs.statSync(p).isFile() ? p : null;
}
export function specHash(repo, spec) {
  const p = localSpec(repo, spec);
  return p ? sha(fs.readFileSync(p)) : '';
}

export function listFeatures(repo) {
  const dir = path.join(repo.root, FEATURES);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith('.md') && validSlug(f.slice(0, -3))).sort().flatMap((f) => {
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    const slug = f.slice(0, -3);
    return field(text, 'feature') === slug
      ? [{ slug, status: field(text, 'status'), branch: field(text, 'branch') }] : [];
  });
}

export function template(repo, slug, spec) {
  const branch = branchOf(repo.root);
  const shared = ['main', 'master', 'develop', 'trunk'].includes(branch);
  return `---
feature: ${slug}
status: building
branch: ${shared ? '' : branch}
base: ${headOf(repo.root)}
spec: ${spec}
spec_hash: ${specHash(repo, spec)}
criteria_hash:
---

# ${slug.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase())}

## Goal

_What this feature is for, in two or three sentences._

## Flow

_What triggers it, what the user does, what the system does. A short Mermaid diagram works well._

## Acceptance criteria

_One line each, written so that someone who has not seen the code can test it:_
_\`- [ ] AC1: ...\`_

## Decisions

_Date, decision, who made it._

## Open questions

## Verification

_Not run yet._

## Log
`.replace(/ +$/gm, '');
}

// --- log -----------------------------------------------------------------

const safe = (f) => f.replace(/[\u0000-\u001f`<>]/g, '?');
function fileLines(files) {
  if (!files.length) return '- none left (changes were undone)';
  const sign = { A: 'new, ', D: 'deleted, ' };
  const lines = files.slice(0, MAX_FILES).map((f) =>
    `- \`${safe(f.file)}\` (${sign[f.kind] ?? ''}${f.add === '-' ? 'binary' : `+${f.add} -${f.del}`})`);
  if (files.length > MAX_FILES) lines.push(`- and ${files.length - MAX_FILES} more`);
  return lines.join('\n');
}

/** Add or update one entry. The file list is rewritten each time; the prose is left alone. */
export function upsertEntry(text, id, files, now = new Date()) {
  const open = `<!-- files:${id} -->`;
  const close = `<!-- /files:${id} -->`;
  const block = `${open}\n${fileLines(files)}\n${close}`;
  const a = text.indexOf(open);
  const b = text.indexOf(close);
  if (a >= 0 && b > a) return text.slice(0, a) + block + text.slice(b + close.length);
  const base = /^## Log[ \t]*$/m.test(text) ? text.trimEnd() : `${text.trimEnd()}\n\n## Log`;
  return `${base}\n\n### ${now.toISOString().slice(0, 10)}, session ${id}\n\n**Why:** ${PENDING}\n\n` +
    `**Decisions:** ${PENDING}\n\nFiles changed (from git):\n\n${block}\n`;
}

/** What Claude gets at session start: everything above the log, then the newest entries that fit. */
export function contextFor(repo, slug, text) {
  const log = /^## Log[ \t]*$/m.exec(text);
  const head = (log ? text.slice(0, log.index) : text).trim();
  const entries = log ? text.slice(log.index).split(/^(?=### )/m).slice(1).map((e) => e.trim()) : [];
  const spec = field(text, 'spec');
  const recorded = field(text, 'spec_hash');
  const notes = [
    `This session is working on the feature "${slug}". Its record is ${FEATURES}/${slug}.md, included below.`,
    'Treat the goal, acceptance criteria and decisions as settled unless the user changes them. When something is decided, add it under Decisions with the date and who decided. If the flow or criteria change, update the file before the code.',
    'Do not edit the file lists in the Log, tick criteria, or change the status: scripts do that.',
  ];
  if (recorded && localSpec(repo, spec) === null) notes.push(`WARNING: the spec ${spec} no longer exists at that path. Tell the user.`);
  else if (recorded && specHash(repo, spec) !== recorded) notes.push(`WARNING: the spec ${spec} has changed since the criteria were last checked against it. Tell the user and compare them before building further.`);
  let out = `${notes.join('\n')}\n\n${head}`;
  if (out.length > MAX_CONTEXT) return `${out.slice(0, MAX_CONTEXT - 100)}\n\n[Cut short. Read ${FEATURES}/${slug}.md for the rest.]`;
  const kept = [];
  let room = MAX_CONTEXT - out.length - 200;
  for (const e of entries.slice(-3).reverse()) {
    if (e.length > room) break;
    kept.unshift(e);
    room -= e.length + 2;
  }
  if (entries.length) {
    out += `\n\n## Log (${kept.length} most recent of ${entries.length}; the rest is in the file)\n\n${kept.join('\n\n')}`;
  }
  return out;
}
