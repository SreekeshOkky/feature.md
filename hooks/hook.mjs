// SessionStart: give Claude the current feature.md.
// Stop: write the changed files into its log from git, then ask for the reasoning once.
import fs from 'node:fs';
import {
  bind, branchOf, changed, contextFor, criteriaHash, expire, featurePath, field, FEATURES, listFeatures,
  loadSession, openRepo, prune, saveSession, sessionDir, snapshot, upsertEntry, write,
} from '../scripts/lib.mjs';

const say = (event, text) =>
  console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: text } }));

function onStart(repo, session) {
  const features = listFeatures(repo);
  if (!features.length) return;
  prune(repo);
  let slug = loadSession(repo, session)?.slug;
  if (!features.some((f) => f.slug === slug)) {
    const branch = branchOf(repo.root);
    const here = features.filter((f) => branch && f.branch === branch);
    slug = here.length === 1 ? here[0].slug : null;
  }
  if (!slug) {
    const open = features.filter((f) => f.status !== 'verified').map((f) => f.slug);
    if (open.length) say('SessionStart', `This repo keeps a record per feature in ${FEATURES}. Unfinished: ${open.slice(0, 20).join(', ')}. If the user's request belongs to one, use the feature-md:start skill with its name before changing code.`);
    return;
  }
  bind(repo, session, slug);
  say('SessionStart', contextFor(repo, slug, fs.readFileSync(featurePath(repo, slug), 'utf8')));
}

function onStop(repo, session, alreadyContinuing) {
  const s = loadSession(repo, session);
  if (!s) return;
  const file = featurePath(repo, s.slug);
  if (!fs.existsSync(file)) return; // on a branch without this feature
  const dir = sessionDir(repo, session);
  const tree = snapshot(repo, dir);
  const before = fs.readFileSync(file, 'utf8');
  let text = before;

  const moved = changed(repo, dir, s.last, tree).length > 0;
  const files = moved ? changed(repo, dir, s.base, tree) : [];
  if (moved) text = upsertEntry(text, session, files);
  const checked = field(text, 'criteria_hash');
  if (moved || (checked && checked !== criteriaHash(text))) text = expire(text);
  if (text !== before) write(file, text);

  const fresh = files.filter((f) => !s.asked.includes(f.file));
  const ask = fresh.length > 0 && !alreadyContinuing;
  saveSession(repo, session, { ...s, last: tree, asked: ask ? files.map((f) => f.file) : s.asked });
  if (ask) {
    say('Stop', `feature.md: the files changed this session are now in the Log of ${FEATURES}/${s.slug}.md. In this session's entry (the last one), fill in or update "Why" and "Decisions" in one to three short lines each. Record only what was actually decided, and write "none" if nothing was. Leave the file list as it is. Then stop; no summary is needed.`);
  }
}

try {
  const input = JSON.parse(fs.readFileSync(0, 'utf8'));
  const repo = openRepo(input.cwd);
  if (repo && input.session_id) {
    if (input.hook_event_name === 'SessionStart') onStart(repo, input.session_id);
    if (input.hook_event_name === 'Stop') onStop(repo, input.session_id, input.stop_hook_active);
  }
} catch (e) {
  // A broken journal must never break the session.
  console.error(`feature-md: ${e.message}`);
}
