// SessionStart: give Claude the current feature.md.
// Stop: write the changed files into its log from git, then ask for the reasoning once.
import fs from 'node:fs';
import {
  bind, branchOf, contextFor, featurePath, FEATURES, journal, listFeatures, loadSession, openRepo, prune, reason,
  recheck, saveSession, sessionDir, snapshot, usesFeatures,
} from '../scripts/lib.mjs';

// `warning` is shown to the user; `text` goes to Claude.
const say = (event, text, warning) => console.log(JSON.stringify({
  ...(warning && { systemMessage: `feature.md: ${warning}` }),
  ...(text && { hookSpecificOutput: { hookEventName: event, additionalContext: text } }),
}));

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
  let note = '';
  let warning;
  try {
    note = bind(repo, session, slug);
    if (note) note += '\n';
    if (recheck(repo, session, slug)) note += 'The last check of this feature was withdrawn, because the code or criteria have changed since. Tell the user.\n';
  } catch (e) { // still load the record, but do not let the log stop quietly
    warning = `changes to "${slug}" may not be logged in this session. ${reason(e)}\nFix that, then run /feature-md:start ${slug}.`;
  }
  say('SessionStart', note + contextFor(repo, slug, fs.readFileSync(featurePath(repo, slug), 'utf8')), warning);
}

function onStop(repo, session, alreadyContinuing) {
  const s = loadSession(repo, session);
  if (!s || !fs.existsSync(featurePath(repo, s.slug))) return; // no feature open, or on a branch without it
  const tree = snapshot(repo, sessionDir(repo, session));
  const { entry, files, fresh } = journal(repo, session, s, tree);
  const ask = fresh.length > 0 && !alreadyContinuing;
  saveSession(repo, session, { ...s, last: tree, asked: ask ? files.map((f) => f.file) : s.asked });
  if (ask) {
    say('Stop', `feature.md: the files changed this session are now in the Log of ${FEATURES}/${s.slug}.md. In the entry for session ${entry}, fill in or update "Why" and "Decisions" in one to three short lines each. Record only what was actually decided, and write "none" if nothing was. Leave the file list as it is. Then stop; no summary is needed.`);
  }
}

let input = {};
let event;
try {
  input = JSON.parse(fs.readFileSync(0, 'utf8'));
  event = input.hook_event_name;
  const repo = openRepo(input.cwd);
  if (repo && input.session_id) {
    if (event === 'SessionStart') onStart(repo, input.session_id);
    if (event === 'Stop') onStop(repo, input.session_id, input.stop_hook_active);
  }
} catch (e) {
  // A broken journal must never break the session, but someone who uses it has to know.
  if (input.cwd && usesFeatures(input.cwd)) say(event, '', `${event === 'Stop' ? 'this turn\'s changes were not logged' : 'the feature record could not be loaded'}. ${reason(e)}`);
}
