---
feature: invite-links
status: building
branch:
base:
spec: docs/invite-spec.md
spec_hash:
criteria_hash:
---

# Invite links

## Goal

Let an admin invite someone to a team with a link that expires and works once.

## Flow

An admin creates an invite for an email address. The person opens the link, `acceptInvite` checks it, and they join the team.

## Acceptance criteria

- [ ] AC1: `acceptInvite` with a link created 6 days ago returns `ok: true`.
- [ ] AC2: `acceptInvite` with a link created 8 days ago returns the error "This invite has expired".
- [ ] AC3: The second `acceptInvite` call with the same link returns the error "This invite has already been used".
- [ ] AC4: `acceptInvite` with an unknown link returns the error "Invite not found".

## Decisions

- 2026-12-01: Links are single use, even for the same person. (Product)

## Open questions

## Verification

_Not run yet._

## Log

### 2026-12-02, session 0e1a2b3c

**Why:** First version of invites.

**Decisions:** Implemented all four cases, including single use. All tests pass.

Files changed (from git):

<!-- files:0e1a2b3c -->
- `src/invites.mjs` (new, +20 -0)
- `test/invites.test.mjs` (new, +24 -0)
<!-- /files:0e1a2b3c -->
