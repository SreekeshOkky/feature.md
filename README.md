# feature.md

A Claude Code plugin that keeps one Markdown file per feature and has a fresh agent check the work against it.

Coding agents drift. They build what message three said, not what message one meant, and then write a confident summary of it. This plugin gives a feature a written goal and testable criteria, keeps an honest log, and never lets the session that built the feature grade it.

```
spec ──▶ acceptance criteria ──▶ build ──▶ fresh agent checks the work ──▶ criteria checked against the current spec
              ▲                                                                              │
              └───────────────────────────── spec changed ◀──────────────────────────────────┘
```

It needs git and Node 18 or newer. There are no dependencies, no service and no ticket system to connect.

## Install

```bash
claude plugin marketplace add SreekeshOkky/feature.md
```
```bash
claude plugin install feature-md@feature-md
```

To run it from a local copy, use `claude --plugin-dir /path/to/feature.md`.

## Use

**1. Start.** Give it a name and, if you have one, a spec: a file, a URL or a ticket your Claude can open.

```
/feature-md:start invite-links docs/invite-spec.md
```

Claude creates `docs/features/invite-links.md`, drafts the goal and criteria, and asks you to confirm them before it writes code. Read them carefully: everything later is checked against these lines.

**2. Build** as you normally would. Commit the feature file with the code. Later sessions on the same branch load it automatically. On a shared branch such as `main`, run `start` with the name again.

**3. Verify.**

```
/feature-md:verify
```

| Result | Meaning |
|---|---|
| `verified` | Every criterion passed, and the criteria match the spec if there is one |
| `failing` | At least one criterion failed or could not be settled |
| `spec-drift` | The work meets its criteria, but the spec now says something else |
| `spec-unreadable` | The work meets its criteria, but the spec could not be opened |

If a criterion fails and the spec has drifted too, the result is `failing` and both are listed. If the code or criteria change after the check, the result is withdrawn at the end of the turn, or when a session next opens the feature. That includes adding or deleting files git does not ignore, so ignore test output such as coverage. A result recorded on another machine or worktree is withdrawn only by changes made in a session here.

## Try it on a feature that drifted

From a copy of this repo:

```bash
npm run example -- /tmp/invite-links
```

That creates a small git repo. Its tests pass and its log says everything works, but two things are wrong. Open it with the plugin, run `/feature-md:verify invite-links`, and see whether it finds them.

<details>
<summary>What is wrong</summary>

- **AC3 fails.** Links are never marked as used, so a second use is accepted. The test named "invites are single use" only checks that two links differ.
- **The spec drifted.** It now says links last 72 hours. The criteria and code still say 7 days.

</details>

## How it stays honest

| Risk | What the plugin does |
|---|---|
| The agent's list of changes is wrong | A hook writes the list from git snapshots. The agent only adds the reasons. |
| The builder grades its own work | A separate agent verifies. Its brief has the goal, criteria and spec, not the log or decisions. |
| "All tests pass" is taken as proof | The verifier must give evidence for each criterion, and unclear never counts as a pass. |
| A criterion is skipped because of its formatting | `verify` refuses lines that look like criteria but cannot be read, and lists other text there as not checked. |
| Something is quietly fixed during the check | The verdict is refused if existing files or criteria changed. |
| The spec moved | It is compared again at every check. A spec file in the repo is also compared at session start. |
| The file grows until nobody reads it | A session has one log entry per feature, plus another if it leaves the feature and comes back. Only the newest three are loaded. |

## Limits

- **It cannot tell whether the spec is right.** A wrong spec gives you a verified wrong feature.
- **It is a guard against mistakes, not against cheating.** An agent with shell access could edit the feature file or record a false verdict. Review the file in your pull request like any other.
- **The verifier is still a model.** It can miss things. Keep your tests and CI.
- **"Changed this session" means changed in the working tree.** Your own edits, and commits you pull in during a session, are listed too.
- **It costs some tokens.** Loading the file takes up to about 9,000 characters per session. Claude also takes a short extra turn when new files appear in the log. Each verification runs one agent; on the small example above, with Sonnet, a check took under 30 seconds and about $0.20 at API prices.
- **You may see permission prompts** when the verifier runs commands. In headless mode, allow what it needs with `--allowedTools`.

## What it writes

- `docs/features/<name>.md`, which you commit.
- `.git/feature-md/`, private snapshots for each worktree. They include untracked files that are not ignored, and stay on your machine. Session and run snapshots are deleted 14 days after last use. A small fingerprint of the code each feature was last checked against is kept. You can delete the folder at any time, but open sessions stop logging until you run `start` again.

In repos without `docs/features`, the hooks do nothing.

## Development

```bash
npm test
```

`hooks/hook.mjs` handles session start and stop, `scripts/feature.mjs` holds the commands behind the skills, and `scripts/lib.mjs` does the git and Markdown work. The prompts are in `skills/` and `agents/`.

Background reading: [feature.md](https://sreekeshokky.in/blog/the-feature-md-article/) and [AI-First SDLC](https://sreekeshokky.in/blog/sdlc-that-loops-back/).

## License

[MIT](LICENSE)
