import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { criteria, field, reason, section, setSection, upsertEntry } from '../scripts/lib.mjs';

const at = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const FILE = 'docs/features/demo.md';

function repo({ branch = 'demo', commit = true, name = '' } = {}) {
  const dir = path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'feature-md-'))), name);
  fs.mkdirSync(dir, { recursive: true });
  const g = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { cwd: dir, encoding: 'utf8' });
  g('init', '-q', '-b', branch);
  const r = {
    dir, g,
    put: (f, s) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), s); },
    get: (f) => fs.readFileSync(path.join(dir, f), 'utf8'),
    cli: (args, input) => spawnSync('node', [at('scripts/feature.mjs'), ...args], { cwd: dir, input, encoding: 'utf8' }),
    hook(event, session = 's1', extra = {}) {
      const p = spawnSync('node', [at('hooks/hook.mjs')], { cwd: dir, encoding: 'utf8', input: JSON.stringify({ hook_event_name: event, session_id: session, cwd: dir, ...extra }) });
      assert.equal(p.status, 0);
      assert.equal(p.stderr, '');
      return p.stdout ? JSON.parse(p.stdout).hookSpecificOutput.additionalContext : '';
    },
  };
  r.put('a.js', 'one\n');
  r.put('.gitignore', 'secret.env\n');
  if (commit) { g('add', '-A'); g('commit', '-qm', 'init'); }
  return r;
}

function started(opts) {
  const r = repo(opts);
  r.put('spec.md', 'limit is 5\n');
  const p = r.cli(['start', 's1', 'demo', 'spec.md']);
  assert.equal(p.status, 0, p.stderr);
  r.put(FILE, setSection(r.get(FILE), 'Acceptance criteria', '- [ ] AC1: limit is 5\n- [ ] AC2: six is refused'));
  return r;
}
const runId = (r) => r.cli(['verify', 's1']).stdout.match(/run: (\w+)/)[1];
const verdict = ({ ac1 = 'pass | ran it', ac2 = 'pass | ran it', spec = 'SPEC | match' } = {}) => `AC1 | ${ac1}
AC2 | ${ac2}
${spec}
`;

test('hooks are silent in a repo that does not use feature files, and outside git', () => {
  const r = repo();
  assert.equal(r.hook('SessionStart'), '');
  r.put('a.js', 'two\n');
  assert.equal(r.hook('Stop'), '');
  assert.ok(!fs.existsSync(path.join(r.dir, '.git/feature-md')));
  assert.equal(r.hook('Stop', 's1', { cwd: os.tmpdir() }), '');
});

test('the log lists what git saw, including deletes and new files, not ignored or earlier edits', () => {
  const r = repo();
  r.put('b.js', 'x\n'); r.g('add', '-A'); r.g('commit', '-qm', 'b');
  r.put('earlier.js', 'dirty before the feature started\n');
  r.cli(['start', 's1', 'demo']);
  r.put('a.js', 'one\ntwo\n');
  r.put('dir/new file.js', 'n\n');
  r.put('secret.env', 'k');
  fs.rmSync(path.join(r.dir, 'b.js'));
  assert.match(r.hook('Stop'), /fill in/);
  const log = section(r.get(FILE), 'Log');
  assert.match(log, /`a\.js` \(\+1 -0\)/);
  assert.match(log, /`dir\/new file\.js` \(new, \+1 -0\)/);
  assert.match(log, /`b\.js` \(deleted/);
  assert.doesNotMatch(log, /earlier|secret|docs\/features/);
});

test('commits made during the session still count, and the user index is untouched', () => {
  const r = started();
  r.put('a.js', 'two\n');
  r.g('add', 'a.js'); r.g('commit', '-qm', 'work');
  r.put('c.js', 'c\n');
  const before = r.g('status', '--porcelain');
  r.hook('Stop');
  assert.match(section(r.get(FILE), 'Log'), /a\.js[\s\S]*c\.js/);
  assert.equal(r.g('status', '--porcelain'), before);
});

test('a same-size edit right after a commit is not missed', () => {
  for (let i = 0; i < 8; i++) {
    const r = started();
    r.put('a.js', 'two\n');
    r.hook('Stop');
    assert.match(section(r.get(FILE), 'Log'), /a\.js/);
  }
});

test('asks for reasons only when new files appear, keeps the prose, and never loops', () => {
  const r = started();
  r.put('a.js', 'two\n');
  assert.notEqual(r.hook('Stop'), '');
  r.put(FILE, r.get(FILE).replace('**Why:** _to fill in_', () => '**Why:** costs $& $1'));
  assert.equal(r.hook('Stop'), '');
  r.put('a.js', 'two\nthree\n');
  assert.equal(r.hook('Stop'), '');
  r.put('d.js', 'd\n');
  assert.equal(r.hook('Stop', 's1', { stop_hook_active: true }), '');
  const text = r.get(FILE);
  assert.match(text, /costs \$& \$1/);
  assert.match(text, /a\.js` \(\+2 -1\)[\s\S]*d\.js/);
  assert.equal(text.match(/^### /gm).length, 1);
});

test('a new session on the same branch loads the feature and gets its own entry', () => {
  const r = started();
  r.put('a.js', 'two\n'); r.hook('Stop');
  assert.match(r.hook('SessionStart', 's2'), /AC2: six is refused/);
  r.put('e.js', 'e\n'); r.hook('Stop', 's2');
  const second = r.get(FILE).split(/^### /m)[2];
  assert.match(second, /e\.js/);
  assert.doesNotMatch(second, /a\.js/);
});

test('on another branch it only names unfinished features', () => {
  const r = started({ branch: 'main' });
  const said = r.hook('SessionStart', 's9');
  assert.match(said, /Unfinished: demo/);
  assert.doesNotMatch(said, /AC1/);
});

test('session context stays bounded and keeps the newest log entries', () => {
  const r = started();
  let text = r.get(FILE);
  for (let i = 0; i < 40; i++) text = upsertEntry(text, `old${i}`, [{ file: `f${i}.js`, add: 1, del: 0 }]);
  r.put(FILE, text);
  const said = r.hook('SessionStart', 's2');
  assert.ok(said.length < 9500);
  assert.match(said, /3 most recent of 40/);
  assert.match(said, /f39\.js/);
  assert.doesNotMatch(said, /f3\.js/);
});

test('warns at session start when a local spec changed', () => {
  const r = started();
  assert.doesNotMatch(r.hook('SessionStart'), /WARNING/);
  r.put('spec.md', 'limit is 9\n');
  assert.match(r.hook('SessionStart'), /WARNING: the spec spec\.md has changed/);
});

test('the brief leaves out the builder account', () => {
  const r = started();
  r.put(FILE, setSection(r.get(FILE), 'Decisions', 'everything definitely works'));
  const b = r.cli(['brief', runId(r)]).stdout;
  assert.match(b, /AC1: limit is 5/);
  assert.match(b, /the file spec\.md/);
  assert.doesNotMatch(b, /definitely/);
});

test('a full pass is recorded, and later edits withdraw it', () => {
  const r = started();
  const id = runId(r);
  assert.notEqual(r.cli(['result', id]).status, 0);
  assert.match(r.cli(['record', id], verdict()).stdout, /verified/);
  let text = r.get(FILE);
  assert.equal(field(text, 'status'), 'verified');
  assert.ok(criteria(text).every((c) => c.done));
  r.hook('Stop');
  assert.equal(field(r.get(FILE), 'status'), 'verified');
  r.put('a.js', 'changed\n'); r.hook('Stop');
  text = r.get(FILE);
  assert.equal(field(text, 'status'), 'building');
  assert.ok(criteria(text).every((c) => !c.done));
  assert.match(section(text, 'Verification'), /Out of date/);
});

test('editing the criteria withdraws a pass too', () => {
  const r = started();
  r.cli(['record', runId(r)], verdict());
  r.put(FILE, r.get(FILE).replace('AC1: limit is 5', 'AC1: limit is 7'));
  r.hook('Stop');
  assert.equal(field(r.get(FILE), 'status'), 'building');
});

test('failures, unclear results and spec drift are never verified', () => {
  for (const [over, want] of [
    [{ ac2: 'fail | x' }, 'failing'], [{ ac2: 'unclear | x' }, 'failing'],
    [{ spec: 'SPEC | drift\nDIFF | spec says 9' }, 'spec-drift'],
    [{ spec: 'SPEC | unreadable' }, 'spec-unreadable'],
  ]) {
    const r = started();
    assert.match(r.cli(['record', runId(r)], verdict(over)).stdout, new RegExp(want));
    assert.equal(field(r.get(FILE), 'status'), want);
  }
});

test('incomplete or invented verdicts are refused', () => {
  const r = started();
  const id = runId(r);
  for (const bad of [
    'nope', '',
    'AC1 | pass | x\nSPEC | match',
    `${verdict()}AC3 | pass | x`,
    `${verdict()}AC1 | fail | x`,
    verdict({ ac1: 'pass |  ' }),
    verdict({ ac1: 'passed | x' }),
    verdict({ spec: '' }),
    verdict({ spec: 'SPEC | none' }),
    verdict({ spec: 'SPEC | drift' }),
  ]) assert.notEqual(r.cli(['record', id], bad).status, 0, bad);
  assert.equal(field(r.get(FILE), 'status'), 'building');
});

test('a verdict is refused when code or criteria changed during the check; new test output is fine', () => {
  const r = started();
  let id = runId(r);
  r.put('coverage/out.txt', 'x');
  r.put('a.js', 'fixed by the checker\n');
  assert.match(r.cli(['record', id], verdict()).stderr, /a\.js/);
  id = runId(r);
  r.put('coverage/more.txt', 'x');
  assert.equal(r.cli(['record', id], verdict()).status, 0);
  id = runId(r);
  r.put(FILE, r.get(FILE).replace('AC1: limit is 5', 'AC1: anything'));
  assert.match(r.cli(['record', id], verdict()).stderr, /criteria changed/);
});

test('start refuses bad names and files it does not own', () => {
  const r = repo();
  assert.notEqual(r.cli(['start', 's1', '../x']).status, 0);
  r.put('docs/features/notes.md', '# mine\n');
  assert.notEqual(r.cli(['start', 's1', 'notes']).status, 0);
  assert.equal(r.get('docs/features/notes.md'), '# mine\n');
});

test('works before the first commit and in a linked worktree', () => {
  const fresh = started({ commit: false });
  fresh.put('z.js', 'z\n');
  assert.match(fresh.hook('Stop'), /fill in/);

  const r = started();
  r.g('add', '-A'); r.g('commit', '-qm', 'feature');
  const wt = `${r.dir}-wt`;
  r.g('worktree', 'add', '-q', '-b', 'other', wt);
  assert.match(r.hook('SessionStart', 's5', { cwd: wt }), /Unfinished: demo/);
  assert.equal(spawnSync('node', [at('scripts/feature.mjs'), 'start', 's5', 'demo'], { cwd: wt }).status, 0);
  fs.writeFileSync(path.join(wt, 'w.js'), 'w\n');
  assert.match(r.hook('Stop', 's5', { cwd: wt }), /fill in/);
  assert.match(fs.readFileSync(path.join(wt, FILE), 'utf8'), /w\.js/);
  assert.doesNotMatch(r.get(FILE), /w\.js/);
});

test('verify refuses criteria it cannot read, and joins wrapped lines and details', () => {
  const r = started();
  const good = '- [ ] AC1: limit is 5\n';
  const set = (s) => r.put(FILE, setSection(r.get(FILE), 'Acceptance criteria', s));
  for (const bad of ['- [ ] **AC2**: x', '* [ ] AC2: x', '- [ ] AC2 : x', '- AC2: x', '- [] AC2: x', '1. AC2: x', 'AC2: x', '**AC2**: x', '- six is refused', '  * [ ] AC2: x', '\n### AC2: x', '\nAC2 refuses six',
    ...['[ ] AC2: x', '`AC2`: x', '| AC2 | x |', 'AC-2: x', '> - [ ] AC2: x', '• AC2: x', 'ac2: x', '[ ] x'].flatMap((l) => [l, `\n${l}`])]) {
    set(good + bad);
    const p = r.cli(['verify', 's1']);
    assert.notEqual(p.status, 0, bad);
    assert.ok(p.stderr.includes(bad.trim()), bad);
  }
  set(`_A hint._\n\n${good}  and six\n  is refused\n  - even twice\n\n  and later\n- [ ] AC2: other\n\nA closing remark.`);
  assert.deepEqual(criteria(r.get(FILE)).map((c) => c.text), ['limit is 5 and six is refused - even twice and later', 'other']);
  assert.match(r.cli(['verify', 's1']).stdout, /not checked[^\n]*\n  _A hint\._\n  A closing remark\.\nFor the verifier/);
});

test('the hint in a new file is not reported', () => {
  const r = started();
  r.put(FILE, r.get(FILE).replace('- [ ] AC1', '_One line each, written so that someone who has not seen the code can test it:_\n_`- [ ] AC1: ...`_\n\n- [ ] AC1'));
  const p = r.cli(['verify', 's1']);
  assert.equal(p.status, 0, p.stderr);
  assert.doesNotMatch(p.stdout, /not checked/);
});

test('adding a criterion that cannot be read withdraws a pass', () => {
  const r = started();
  r.cli(['record', runId(r)], verdict());
  r.put(FILE, r.get(FILE).replace(/(- \[x\] AC2: .*)/, '$1\n* [ ] AC3: new'));
  r.hook('Stop');
  assert.equal(field(r.get(FILE), 'status'), 'building');
});

test('a pass survives the turn it was built in and files the check left, but not a later edit in that turn', () => {
  const r = started();
  r.put('a.js', 'built\n');
  let id = runId(r);
  r.put('coverage/out.txt', 'x');
  assert.equal(r.cli(['record', id], verdict()).status, 0);
  assert.match(r.hook('Stop'), /fill in/);
  assert.equal(field(r.get(FILE), 'status'), 'verified');
  r.g('add', '-A'); r.g('commit', '-qm', 'work');
  r.hook('Stop');
  assert.equal(field(r.get(FILE), 'status'), 'verified');

  id = runId(r);
  assert.equal(r.cli(['record', id], verdict()).status, 0);
  r.put('a.js', 'edited after the check\n');
  r.hook('Stop');
  assert.equal(field(r.get(FILE), 'status'), 'building');
});

test('edits between sessions withdraw a pass, at session start or on reopening', () => {
  for (const reopen of [(r) => r.hook('SessionStart', 's2'), (r) => r.cli(['start', 's2', 'demo']).stdout]) {
    const r = started();
    r.cli(['record', runId(r)], verdict());
    r.hook('Stop');
    assert.doesNotMatch(reopen(r), /withdrawn/);
    assert.equal(field(r.get(FILE), 'status'), 'verified');
    r.put('a.js', 'changed in an editor\n');
    assert.match(reopen(r), /withdrawn/);
    assert.equal(field(r.get(FILE), 'status'), 'building');
  }
});

test('a pass from another machine is kept until this session changes code', () => {
  const r = started();
  r.cli(['record', runId(r)], verdict());
  fs.rmSync(path.join(r.dir, '.git/feature-md'), { recursive: true });
  r.hook('SessionStart'); r.hook('Stop');
  assert.equal(field(r.get(FILE), 'status'), 'verified');
  r.put('a.js', 'changed\n'); r.hook('Stop');
  assert.equal(field(r.get(FILE), 'status'), 'building');
});

test('switching features and back keeps every change in the right log', () => {
  const r = started();
  r.put('first.js', '1\n'); r.hook('Stop');
  r.put('pending.js', '1\n');
  assert.match(r.cli(['start', 's1', 'other']).stdout, /earlier are now logged in docs\/features\/demo\.md/);
  r.put('elsewhere.js', '1\n'); r.hook('Stop');
  r.cli(['start', 's1', 'demo']);
  r.put('second.js', '1\n'); r.hook('Stop');
  const [, one, two, ...more] = r.get(FILE).split(/^### /m);
  assert.equal(more.length, 0);
  assert.match(one, /first\.js[\s\S]*pending\.js/);
  assert.match(two, /second\.js/);
  assert.doesNotMatch(two, /first|pending|elsewhere/);
  const other = section(r.get('docs/features/other.md'), 'Log');
  assert.match(other, /elsewhere\.js/);
  assert.doesNotMatch(other, /first|pending|second/);
});

test('when git cannot take a snapshot the user is told, and the record still loads', () => {
  const r = started();
  fs.mkdirSync(path.join(r.dir, 'vendor'));
  execFileSync('git', ['init', '-q'], { cwd: path.join(r.dir, 'vendor') });
  r.put('vendor/x', '1');
  const raw = (event, session) => {
    const p = spawnSync('node', [at('hooks/hook.mjs')], { cwd: r.dir, encoding: 'utf8', input: JSON.stringify({ hook_event_name: event, session_id: session, cwd: r.dir }) });
    assert.equal(p.status, 0);
    return JSON.parse(p.stdout);
  };
  const stop = raw('Stop', 's1');
  assert.match(stop.systemMessage, /not logged[\s\S]*vendor/);
  assert.equal(stop.hookSpecificOutput, undefined);
  const begin = raw('SessionStart', 's2');
  assert.match(begin.systemMessage, /may not be logged[\s\S]*vendor/);
  assert.match(begin.hookSpecificOutput.additionalContext, /AC1: limit is 5/);
  const p = r.cli(['start', 's3', 'fresh']);
  assert.equal(p.status, 1);
  assert.match(p.stderr, /could not finish "start"[\s\S]*vendor/);
  assert.doesNotMatch(p.stderr, /at .*\.mjs/);
  assert.ok(!fs.existsSync(path.join(r.dir, 'docs/features/fresh.md')));
});

test('deleting a file that was added during the check withdraws the pass', () => {
  const r = started();
  const id = runId(r);
  r.put('fix.js', 'needed\n');
  assert.equal(r.cli(['record', id], verdict()).status, 0);
  r.hook('Stop');
  assert.equal(field(r.get(FILE), 'status'), 'verified');
  fs.rmSync(path.join(r.dir, 'fix.js'));
  r.hook('Stop');
  assert.equal(field(r.get(FILE), 'status'), 'building');
});

test('a reformatted result still counts as this pass', () => {
  const r = started();
  r.cli(['record', runId(r)], verdict());
  r.put(FILE, r.get(FILE).replace(/^- AC/gm, '* AC'));
  r.hook('SessionStart', 's2');
  assert.equal(field(r.get(FILE), 'status'), 'verified');
  r.put('a.js', 'changed\n');
  r.hook('SessionStart', 's3');
  assert.equal(field(r.get(FILE), 'status'), 'building');
});

test('a pass survives git cleaning up the commit it was checked on', () => {
  const r = started();
  r.g('add', '-A'); r.g('commit', '-qm', 'work');
  r.cli(['record', runId(r)], verdict());
  r.g('commit', '-q', '--amend', '-am', 'reworded');
  r.g('reflog', 'expire', '--expire=now', '--all'); r.g('gc', '-q', '--prune=now');
  r.hook('SessionStart', 's2');
  assert.equal(field(r.get(FILE), 'status'), 'verified');
});

test('works in a folder with a colon in its name', { skip: process.platform === 'win32' }, () => {
  const r = started({ name: 'a:b "c' });
  r.g('add', '-A'); r.g('commit', '-qm', 'work');
  r.put('a.js', 'two\n');
  r.cli(['record', runId(r)], verdict());
  r.hook('Stop');
  assert.equal(field(r.get(FILE), 'status'), 'verified');
  assert.match(section(r.get(FILE), 'Log'), /a\.js/);
});

test('changes for a feature missing from this branch are logged when the session returns to it', () => {
  const r = started();
  const text = r.get(FILE);
  r.put('kept.js', '1\n');
  fs.rmSync(path.join(r.dir, FILE));
  assert.match(r.cli(['start', 's1', 'other']).stdout, /demo\.md is not on this branch/);
  r.put('elsewhere.js', '1\n'); r.hook('Stop');
  r.put(FILE, text);
  assert.match(r.cli(['start', 's1', 'demo']).stdout, /now logged in docs\/features\/demo\.md/);
  const log = section(r.get(FILE), 'Log');
  assert.match(log, /kept\.js/);
  assert.doesNotMatch(log, /elsewhere/);
});

test('a repo git cannot read is reported, but only where feature files are used', () => {
  const r = started();
  const other = repo();
  other.put('docs/features/folder.md/x', '');
  fs.symlinkSync('nowhere', path.join(other.dir, 'docs/features/broken.md'));
  assert.equal(other.hook('SessionStart'), '');
  for (const x of [r, other]) fs.appendFileSync(path.join(x.dir, '.git/config'), '[broken\n');
  assert.equal(other.hook('SessionStart') + other.hook('Stop'), '');
  const p = spawnSync('node', [at('hooks/hook.mjs')], { cwd: r.dir, encoding: 'utf8', input: JSON.stringify({ hook_event_name: 'Stop', session_id: 's1', cwd: r.dir }) });
  assert.match(JSON.parse(p.stdout).systemMessage, /not logged[\s\S]*config/);
  assert.match(r.cli(['verify', 's1']).stderr, /cannot read this repository[\s\S]*config/);
});

test('an error is not buried under warnings', () => {
  const stderr = `${'warning: LF will be replaced by CRLF\n'.repeat(50)}error: the cause\nfatal: adding files failed\n`;
  assert.equal(reason({ stderr, message: 'x' }), 'error: the cause\nfatal: adding files failed');
  assert.equal(reason({ stderr: '', message: 'x' }), 'x');
});

test('a verdict that could not be saved is not left half recorded', { skip: process.platform === 'win32' }, () => {
  const r = started();
  const id = runId(r);
  r.put('.git/feature-md/checked', 'in the way');
  assert.equal(r.cli(['record', id], verdict()).status, 1);
  assert.equal(field(r.get(FILE), 'status'), 'building');
  assert.notEqual(r.cli(['result', id]).status, 0);
  fs.rmSync(path.join(r.dir, '.git/feature-md/checked'));
  assert.equal(r.cli(['record', id], verdict()).status, 0);
  assert.match(r.cli(['result', id]).stdout, /verified/);
  assert.match(r.cli(['record', id], verdict()).stderr, /already has a verdict/);
});

test('the example is green, has a changed spec, and really is broken', async () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'feature-md-ex-')), 'ex');
  execFileSync('node', [at('scripts/make-example.mjs'), dir]);
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
  assert.equal(spawnSync('node', ['--test'], { cwd: dir, env }).status, 0);
  assert.match(fs.readFileSync(path.join(dir, 'docs/invite-spec.md'), 'utf8'), /72 hours/);
  const m = await import(path.join(dir, 'src/invites.mjs'));
  const id = m.createInvite('a@example.com');
  m.acceptInvite(id);
  assert.equal(m.acceptInvite(id).ok, true); // the planted bug: a second use is accepted
});
