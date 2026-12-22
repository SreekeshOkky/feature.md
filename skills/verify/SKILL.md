---
name: verify
description: Check a feature against its acceptance criteria with a fresh agent that has not seen the build conversation, then check the criteria against the current spec. Use when the user asks to verify a feature that has a feature.md, or asks whether it is done.
argument-hint: "[name]"
allowed-tools: Bash(node ${CLAUDE_PLUGIN_ROOT}/scripts/feature.mjs *) Read Agent
---

# Verify a feature

Name given, if any: `$ARGUMENTS`

You may have built this feature, so you do not grade it. You start the check and report it.

1. Run this, leaving out the name if none was given:
   ```
   node "${CLAUDE_PLUGIN_ROOT}/scripts/feature.mjs" verify "${CLAUDE_SESSION_ID}" <name>
   ```
   If it reports a problem, tell the user and stop. If it lists lines that are not checked, include them in your report, not in the agent's prompt.
2. Launch one `feature-md:verifier` agent in the foreground. Its prompt is the text after `prompt: `, exactly. Add nothing: no summary, no hints, no opinion on what works.
3. When it returns, run this with the run ID from step 1:
   ```
   node "${CLAUDE_PLUGIN_ROOT}/scripts/feature.mjs" result <run>
   ```
   This is the verdict, whatever the agent said in its message. If none was recorded, say the feature is not verified and why. Never record a verdict yourself.
4. Report it to the user: the overall result, then each failed or unclear criterion with its evidence, then any difference from the spec.
5. Do not fix anything yet.
   - For a **failed** criterion, offer to fix the code.
   - For **spec-drift**, ask which side is right. If the spec is, the criteria change first, then the code. If the criteria are, the spec needs correcting.
   - For **unclear**, say what would settle it.
