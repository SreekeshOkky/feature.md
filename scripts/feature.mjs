#!/usr/bin/env node
// Commands behind the skills: start, verify, brief, record, result.
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  bind, changed, criteria, criteriaHash, featurePath, field, FEATURES, fingerprint, listFeatures, loadSession, localSpec,
  openRepo, readJson, reason, recheck, saveChecked, section, setField, setSection, snapshot, specHash, template, tick,
  uncheckedNotes, unreadableCriteria, validSlug, write,
} from './lib.mjs';

const die = (msg) => { console.error(msg); process.exit(1); };
const open = () => { try { return openRepo(process.cwd()); } catch (e) { return die(`git cannot read this repository: ${reason(e)}`); } };
const repo = open() ?? die('Not a git repository. feature.md needs git to record what changed.');
const self = fileURLToPath(import.meta.url);
const [command, ...args] = process.argv.slice(2);
const read = (slug) => fs.readFileSync(featurePath(repo, slug), 'utf8');

function loadRun(id) {
  if (!/^[0-9a-f]{12}$/.test(id ?? '')) die('Unknown verification run.');
  const dir = path.join(repo.state, 'runs', id);
  const run = readJson(path.join(dir, 'state.json')) ?? die('Unknown verification run.');
  return { dir, run };
}

function start([session, slug, ...rest]) {
  if (!session) die('Usage: start <session> <name> [spec]');
  if (!slug) {
    const all = listFeatures(repo);
    console.log(all.length ? all.map((f) => `${f.slug} (${f.status})`).join('\n') : 'No features yet.');
    return;
  }
  if (!validSlug(slug)) die('Use a short name with lowercase letters, numbers and dashes, like invite-links.');
  const file = featurePath(repo, slug);
  const isNew = !fs.existsSync(file);
  const spec = rest.join(' ').replace(/[\r\n]+/g, ' ').trim();
  if (!isNew && field(read(slug), 'feature') !== slug) die(`${FEATURES}/${slug}.md exists but is not a feature.md file. Pick another name.`);
  if (isNew) write(file, template(repo, slug, spec));
  let note;
  try {
    note = bind(repo, session, slug);
  } catch (e) {
    if (isNew) fs.rmSync(file);
    throw e;
  }
  console.log(`${isNew ? 'Created' : 'Opened'} ${FEATURES}/${slug}.md. This session now logs to it.`);
  if (recheck(repo, session, slug)) console.log('Its last check was withdrawn, because the code or criteria have changed since.');
  if (note) console.log(note);
}

function verify([session, slug]) {
  slug ||= loadSession(repo, session)?.slug;
  if (!slug) die('No feature is open in this session. Pass its name.');
  if (!validSlug(slug) || !fs.existsSync(featurePath(repo, slug))) die(`There is no ${FEATURES}/${slug}.md.`);
  const text = read(slug);
  const list = criteria(text);
  const bad = unreadableCriteria(text);
  if (bad.length) die(`These lines under Acceptance criteria cannot be read, so they would not be checked:\n${bad.map((l) => `  ${l}`).join('\n')}\nWrite each criterion as "- [ ] AC1: ...", and indent any details below it.`);
  if (!list.length) die('There are no acceptance criteria. Add lines like "- [ ] AC1: ..." first.');
  if (new Set(list.map((c) => c.id)).size !== list.length) die('Two criteria share an ID. Give each its own number.');
  const id = randomBytes(6).toString('hex');
  const dir = path.join(repo.state, 'runs', id);
  const tree = snapshot(repo, dir);
  write(path.join(dir, 'state.json'), JSON.stringify({ slug, tree, criteria: criteriaHash(text) }));
  const notes = uncheckedNotes(text);
  const unchecked = notes.length ? `not checked, because these lines are not criteria:\n${notes.map((l) => `  ${l}`).join('\n')}\n` : '';
  console.log(`run: ${id}\n${unchecked}For the verifier agent only, do not run it yourself.\nprompt: Run \`node "${self}" brief ${id}\` in ${repo.root} and do what it says.`);
}

// Goal, criteria and spec only. The log and decisions are the builder's own account, so they stay out.
function brief([id]) {
  const { run } = loadRun(id);
  const text = read(run.slug);
  const spec = field(text, 'spec');
  const where = !spec ? 'none' : localSpec(repo, spec) ? `the file ${spec}, as it is now` : `${spec} (not a file in this repo; open it with whatever tool you have)`;
  console.log(`# Verification of "${run.slug}"

Repo: ${repo.root}
Starting commit: ${field(text, 'base') || 'none recorded'}
Spec: ${where}

## Goal

${section(text, 'Goal')}

## Acceptance criteria

${criteria(text).map((c) => `${c.id}: ${c.text}`).join('\n')}

## Do not read

${FEATURES}/${run.slug}.md. It holds the builder's account of the work.

## Record your verdict

Run this once, with one line per criterion and your own words:

node "${self}" record ${id} <<'VERDICT'
AC1 | pass | what you ran or read, and what happened
AC2 | fail | the input, what should happen, what did
SPEC | ${spec ? 'match' : 'none'}
VERDICT

Criterion verdicts: pass, fail, unclear.
Spec verdicts: ${spec ? 'match, drift, unreadable. After drift, add one line per difference: DIFF | what the spec says, and what the criteria say' : 'none'}
Write plain words: no quotes, braces, backticks or dollar signs, which can trip the permission check.`);
}

/** "AC1 | pass | evidence", "SPEC | drift", "DIFF | text". Anything else is refused. */
function parse(input) {
  const out = { criteria: [], spec: null, differences: [] };
  for (const raw of input.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
    const [key, second = '', ...rest] = raw.split('|').map((p) => p.trim());
    if (/^AC\d+$/.test(key)) out.criteria.push({ id: key, verdict: second, evidence: rest.join(' | ') });
    else if (key === 'SPEC' && out.spec === null) out.spec = second;
    else if (key === 'DIFF') out.differences.push([second, ...rest].join(' | '));
    else die(`Could not read this line: ${raw}`);
  }
  return out;
}

const line = (s) => String(s ?? '').replace(/\s+/g, ' ').replace(/<!--|-->/g, '').trim();

function record([id]) {
  const { dir, run } = loadRun(id);
  if (run.used) die('This run already has a verdict.');
  const input = parse(fs.readFileSync(0, 'utf8'));
  let text = read(run.slug);
  if (criteriaHash(text) !== run.criteria) die('The criteria changed during the check. Start a new verification.');
  const tree = snapshot(repo, dir);
  const edited = changed(repo, dir, run.tree, tree);
  const touched = edited.filter((f) => f.kind !== 'A').map((f) => f.file);
  if (touched.length) die(`These files changed during the check: ${touched.join(', ')}. Start a new verification.`);

  const expected = criteria(text);
  const given = input.criteria;
  const rows = expected.map((c) => {
    const hits = given.filter((g) => g.id === c.id);
    if (hits.length !== 1) die(`Give exactly one verdict for ${c.id}.`);
    const [v] = hits;
    if (!['pass', 'fail', 'unclear'].includes(v.verdict)) die(`${c.id}: verdict must be pass, fail or unclear.`);
    if (!line(v.evidence)) die(`${c.id}: evidence is missing.`);
    return { ...c, verdict: v.verdict, evidence: line(v.evidence) };
  });
  if (given.length !== expected.length) die('There are verdicts for criteria that do not exist.');

  const spec = field(text, 'spec');
  const allowed = spec ? ['match', 'drift', 'unreadable'] : ['none'];
  const sv = input.spec;
  if (!allowed.includes(sv)) die(`The SPEC verdict must be ${allowed.join(', ')}.`);
  const diffs = input.differences.map(line).filter(Boolean);
  if (sv === 'drift' && !diffs.length) die('List what differs between the spec and the criteria.');

  const failed = rows.some((r) => r.verdict !== 'pass');
  const status = failed ? 'failing' : sv === 'drift' ? 'spec-drift' : sv === 'unreadable' ? 'spec-unreadable' : 'verified';
  const specLine = {
    match: `Spec: the criteria match ${spec}.`,
    drift: `Spec: ${spec} and the criteria disagree.\n\n${diffs.map((d) => `- ${d}`).join('\n')}`,
    unreadable: `Spec: ${spec} could not be read, so the criteria were not compared with it.`,
    none: 'Spec: none given, so only the criteria were checked.',
  }[sv];
  text = tick(text, new Set(rows.filter((r) => r.verdict === 'pass').map((r) => r.id)));
  text = setSection(text, 'Verification', `Result: **${status}**, ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC\n\n` +
    `${rows.map((r) => `- ${r.id} **${r.verdict}**: ${r.evidence}`).join('\n')}\n\n${specLine}`);
  text = setField(text, 'status', status);
  text = setField(text, 'criteria_hash', run.criteria);
  if (sv === 'match') text = setField(text, 'spec_hash', specHash(repo, spec));
  text = setField(text, 'check', id);
  // The feature file goes last: a verdict exists only once it is in there.
  saveChecked(repo, run.slug, id, fingerprint(repo, dir, tree));
  write(path.join(dir, 'state.json'), JSON.stringify({ ...run, used: true }));
  write(featurePath(repo, run.slug), text);
  console.log(`Recorded: ${status}`);
}

function result([id]) {
  const { run } = loadRun(id);
  const text = read(run.slug);
  if (field(text, 'check') !== id) die('The feature file has no verdict from this run. Treat the feature as not verified.');
  console.log(section(text, 'Verification'));
}

const commands = { start, verify, brief, record, result };
try {
  (commands[command] ?? (() => die(`Commands: ${Object.keys(commands).join(', ')}`)))(args);
} catch (e) {
  die(`feature.md could not finish "${command}": ${reason(e)}`);
}
