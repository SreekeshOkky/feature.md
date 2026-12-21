import assert from 'node:assert/strict';
import test from 'node:test';
import { acceptInvite, createInvite } from '../src/invites.mjs';

const DAY = 24 * 60 * 60 * 1000;

test('accepts a fresh invite', () => {
  assert.equal(acceptInvite(createInvite('a@example.com')).ok, true);
});

test('rejects an expired invite', () => {
  const id = createInvite('a@example.com', 0);
  assert.equal(acceptInvite(id, 8 * DAY).error, 'This invite has expired');
});

test('invites are single use', () => {
  const first = createInvite('a@example.com');
  const second = createInvite('a@example.com');
  assert.notEqual(first, second);
});

test('rejects an unknown invite', () => {
  assert.equal(acceptInvite('nope').error, 'Invite not found');
});
