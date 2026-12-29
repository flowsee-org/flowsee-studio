import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.STUDIO_DATA_DIR = mkdtempSync(join(tmpdir(), 'studio-phase4-'));
process.env.STUDIO_ADMIN_EMAIL = 'owner@example.test';
process.env.STUDIO_ADMIN_PASSWORD = 'test-password-12345';

const { server } = await import('./server.mjs');
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const base = '/api/apps/studio';

async function call(path, method = 'GET', body, token) {
  const res = await fetch(origin + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, data: await res.json() };
}

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  rmSync(process.env.STUDIO_DATA_DIR, { recursive: true, force: true });
});

test('BookLoan validation, shared team visibility, return workflow and delete permissions', async () => {
  const admin = (await call(`${base}/auth/login`, 'POST', {
    email: process.env.STUDIO_ADMIN_EMAIL,
    password: process.env.STUDIO_ADMIN_PASSWORD,
  })).data.access_token;

  await call(`${base}/runtime/users/invite-user`, 'POST', {
    user_email: 'lib-user1@example.test', role: 'user', initial_password: 'user1-password-123',
  }, admin);
  await call(`${base}/runtime/users/invite-user`, 'POST', {
    user_email: 'lib-user2@example.test', role: 'user', initial_password: 'user2-password-123',
  }, admin);

  const user1 = (await call(`${base}/auth/login`, 'POST', {
    email: 'lib-user1@example.test', password: 'user1-password-123',
  })).data.access_token;
  const user2 = (await call(`${base}/auth/login`, 'POST', {
    email: 'lib-user2@example.test', password: 'user2-password-123',
  })).data.access_token;

  // Missing required fields rejected
  assert.equal((await call(`${base}/entities/BookLoan`, 'POST', { borrower_name: 'Ali' }, user1)).status, 400);
  assert.equal((await call(`${base}/entities/BookLoan`, 'POST', { book_title: 'Clean Code' }, user1)).status, 400);

  // Create loan
  const created = await call(`${base}/entities/BookLoan`, 'POST', {
    book_title: '  Clean Code  ',
    borrower_name: '  Ali Rezaei  ',
    borrowed_at: '1405/10/08',
    due_date: '1405/10/22',
  }, user1);
  assert.equal(created.status, 200);
  assert.equal(created.data.book_title, 'Clean Code');
  assert.equal(created.data.borrower_name, 'Ali Rezaei');
  assert.equal(created.data.status, 'borrowed');

  // Another staff member can see and mark returned, but cannot delete
  const list = await call(`${base}/entities/BookLoan`, 'GET', undefined, user2);
  assert.equal(list.status, 200);
  assert.equal(list.data.some((l) => l.id === created.data.id), true);

  const returned = await call(`${base}/entities/BookLoan/${created.data.id}`, 'PUT', {
    returned_at: '1405/10/15',
  }, user2);
  assert.equal(returned.status, 200);
  assert.equal(returned.data.status, 'returned');

  assert.equal((await call(`${base}/entities/BookLoan/${created.data.id}`, 'DELETE', undefined, user2)).status, 403);
  assert.equal((await call(`${base}/entities/BookLoan/${created.data.id}`, 'DELETE', undefined, user1)).status, 200);
});

test('TimeEntry enforces ownership scoping, anti-spoofing, and manager visibility', async () => {
  const admin = (await call(`${base}/auth/login`, 'POST', {
    email: process.env.STUDIO_ADMIN_EMAIL,
    password: process.env.STUDIO_ADMIN_PASSWORD,
  })).data.access_token;

  const u1Invite = await call(`${base}/runtime/users/invite-user`, 'POST', {
    user_email: 'time-user1@example.test', role: 'user', initial_password: 'user1-password-123',
  }, admin);
  const u2Invite = await call(`${base}/runtime/users/invite-user`, 'POST', {
    user_email: 'time-user2@example.test', role: 'user', initial_password: 'user2-password-123',
  }, admin);

  const user1 = (await call(`${base}/auth/login`, 'POST', {
    email: 'time-user1@example.test', password: 'user1-password-123',
  })).data.access_token;
  const user2 = (await call(`${base}/auth/login`, 'POST', {
    email: 'time-user2@example.test', password: 'user2-password-123',
  })).data.access_token;

  // Attempt to spoof user_id on POST is overwritten with authenticated user
  const entry = await call(`${base}/entities/TimeEntry`, 'POST', {
    user_id: u2Invite.data.user.id,
    description: '  Build tracker  ',
    duration_seconds: -50,
    billable: 1,
    is_running: false,
    work_date: '1405/10/08',
  }, user1);
  assert.equal(entry.status, 200);
  assert.equal(entry.data.user_id, u1Invite.data.user.id);
  assert.equal(entry.data.duration_seconds, 0);
  assert.equal(entry.data.billable, true);
  assert.equal(entry.data.description, 'Build tracker');

  // user2 cannot read, update, or delete user1's entry
  assert.equal((await call(`${base}/entities/TimeEntry/${entry.data.id}`, 'GET', undefined, user2)).status, 403);
  assert.equal((await call(`${base}/entities/TimeEntry/${entry.data.id}`, 'PUT', { description: 'Hijack' }, user2)).status, 403);
  assert.equal((await call(`${base}/entities/TimeEntry/${entry.data.id}`, 'DELETE', undefined, user2)).status, 403);
  const u2List = await call(`${base}/entities/TimeEntry`, 'GET', undefined, user2);
  assert.equal(u2List.status, 200);
  assert.equal(u2List.data.length, 0);

  // Admin can view all entries
  const adminList = await call(`${base}/entities/TimeEntry`, 'GET', undefined, admin);
  assert.equal(adminList.status, 200);
  assert.equal(adminList.data.some((e) => e.id === entry.data.id), true);

  // Owner cannot spoof user_id on PUT
  const updated = await call(`${base}/entities/TimeEntry/${entry.data.id}`, 'PUT', {
    user_id: u2Invite.data.user.id,
    duration_seconds: 1800,
  }, user1);
  assert.equal(updated.status, 200);
  assert.equal(updated.data.user_id, u1Invite.data.user.id);
  assert.equal(updated.data.duration_seconds, 1800);
});
