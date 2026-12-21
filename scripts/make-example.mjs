// Copies the example into its own git repo, then changes the spec the way a product owner would.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { git, setField, specHash } from './lib.mjs';

const dest = path.resolve(process.argv[2] ?? 'invite-links-example');
if (fs.existsSync(dest)) { console.error(`${dest} already exists.`); process.exit(1); }
fs.cpSync(fileURLToPath(new URL('../examples/invite-links', import.meta.url)), dest, { recursive: true });

const id = ['-c', 'user.name=Example', '-c', 'user.email=example@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null'];
const commit = (msg) => { git(dest, ['add', '-A']); git(dest, [...id, 'commit', '-qm', msg]); };
git(dest, ['init', '-q', '-b', 'main']);

const feature = path.join(dest, 'docs/features/invite-links.md');
const spec = path.join(dest, 'docs/invite-spec.md');
fs.writeFileSync(feature, setField(fs.readFileSync(feature, 'utf8'), 'spec_hash', specHash({ root: dest }, 'docs/invite-spec.md')));
commit('Add invite links');

fs.writeFileSync(spec, fs.readFileSync(spec, 'utf8').replace('for 7 days after', 'for 72 hours after'));
commit('Spec: shorten invite lifetime');
console.log(`Example ready in ${dest}`);
