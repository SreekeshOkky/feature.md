---
name: start
description: Start or reopen a feature record (docs/features/<name>.md) that holds the goal, acceptance criteria, decisions and change log. Use when the user begins a feature, asks for a feature.md, or returns to a feature that already has one.
argument-hint: "[name] [spec file or URL]"
allowed-tools: Bash(node ${CLAUDE_PLUGIN_ROOT}/scripts/feature.mjs *) Read Edit
---

# Start a feature

The user gave: `$ARGUMENTS`

1. Work out a short name (lowercase, dashes) and the spec, if there is one: a file in the repo, a URL or a ticket. If the user gave neither a name nor a description, run the command below without a name to list the features, and ask which one they mean.
2. Run this, with single quotes around the spec:
   ```
   node "${CLAUDE_PLUGIN_ROOT}/scripts/feature.mjs" start "${CLAUDE_SESSION_ID}" <name> '<spec>'
   ```
3. Read the file it names. If it was **opened**, tell the user in a few lines where the feature stands (status, last decisions, open questions) and stop.
4. If it was **created**, read the spec if there is one, and look at the code the feature will touch. Then fill in:
   - **Goal** and **Flow**, from what the user or the spec said. Do not invent requirements.
   - **Acceptance criteria**, as `- [ ] AC1: ...` lines numbered in order, replacing the hint. Each must be something a person who has not seen the code can test, with exact values: "An invite opened 73 hours after it was sent shows the expired page", not "Invites expire properly". Include the failure cases the spec names. Three to eight is usual.
   - **Decisions**: only ones already made, with date and who.
   - **Open questions**: whatever the spec leaves unclear. Do not settle these yourself.
5. Show the user the criteria and open questions and ask them to confirm or correct them. **Do not write code until they have.** The final check is only as good as these lines.

Leave the front matter, Verification and Log alone. Scripts maintain them.
