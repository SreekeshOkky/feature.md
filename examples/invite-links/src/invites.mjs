import { randomUUID } from 'node:crypto';

const DAY = 24 * 60 * 60 * 1000;
const LIFETIME = 7 * DAY;

const invites = new Map();

export function createInvite(email, now = Date.now()) {
  const id = randomUUID();
  invites.set(id, { email, createdAt: now, used: false });
  return id;
}

export function acceptInvite(id, now = Date.now()) {
  const invite = invites.get(id);
  if (!invite) return { ok: false, error: 'Invite not found' };
  if (now - invite.createdAt > LIFETIME) return { ok: false, error: 'This invite has expired' };
  if (invite.used) return { ok: false, error: 'This invite has already been used' };
  return { ok: true, email: invite.email };
}
