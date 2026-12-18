import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.STUDIO_DATA_DIR = mkdtempSync(join(tmpdir(), 'studio-rbac-test-'));
process.env.STUDIO_ADMIN_EMAIL = 'owner@example.test';
process.env.STUDIO_ADMIN_PASSWORD = 'test-password-12345';

const { server } = await import('./server.mjs');
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const base = '/api/apps/studio';

async function call(path, method = 'GET', body, token) {
  const res = await fetch(origin + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

async function login(email, password) {
  const res = await call(`${base}/auth/login`, 'POST', { email, password });
  assert.equal(res.status, 200, `login ${email}`);
  return res.data;
}

async function upload(token) {
  const form = new FormData();
  form.append('file', new Blob(['hello'], { type: 'text/plain' }), 'test.txt');
  const res = await fetch(origin + `${base}/integration-endpoints/Core/UploadFile`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  return res.status;
}

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  rmSync(process.env.STUDIO_DATA_DIR, { recursive: true, force: true });
});

test('RBAC matrix: deny-by-default modules, superadmin-only areas, shared vault and escalation guards', async () => {
  const ownerLogin = await login('owner@example.test', 'test-password-12345');
  const owner = ownerLogin.access_token;
  assert.equal(ownerLogin.user.role, 'superadmin');

  // --- Create accounts: admin, second admin, staff, temp staff ---------------
  const invite = async (email, role) => {
    const res = await call(`${base}/runtime/users/invite-user`, 'POST', {
      user_email: email, role, initial_password: 'member-password-123', full_name: email.split('@')[0],
    }, owner);
    assert.equal(res.status, 200, `invite ${email}`);
    return res.data.user;
  };
  const adminUser = await invite('admin@example.test', 'admin');
  const admin2User = await invite('admin2@example.test', 'admin');
  const staffUser = await invite('staff@example.test', 'user');
  const tempUser = await invite('temp@example.test', 'user');

  // Admin default module_access must not contain superadmin-only or role-only modules.
  assert.equal(Array.isArray(adminUser.module_access), true);
  for (const forbidden of ['accounting', 'reports', 'employees', 'settings', 'admin']) {
    assert.equal(adminUser.module_access.includes(forbidden), false, `admin default excludes ${forbidden}`);
  }
  for (const expected of ['dashboard', 'tasks', 'projects', 'meetings', 'leave-requests', 'passwords', 'documents', 'website-messages', 'site-content', 'blog-content']) {
    assert.equal(adminUser.module_access.includes(expected), true, `admin default includes ${expected}`);
  }
  // Staff default excludes adminOnly, superadminOnly and inactive-by-default vault modules.
  for (const forbidden of ['accounting', 'reports', 'employees', 'settings', 'admin', 'website-messages', 'site-content', 'blog-content', 'passwords', 'documents']) {
    assert.equal(staffUser.module_access.includes(forbidden), false, `staff default excludes ${forbidden}`);
  }
  for (const expected of ['dashboard', 'tasks', 'projects', 'meetings', 'leave-requests']) {
    assert.equal(staffUser.module_access.includes(expected), true, `staff default includes ${expected}`);
  }

  const admin = (await login('admin@example.test', 'member-password-123')).access_token;
  const admin2 = (await login('admin2@example.test', 'member-password-123')).access_token;
  const staff = (await login('staff@example.test', 'member-password-123')).access_token;

  // --- Superadmin-only modules / entities ------------------------------------
  for (const entity of ['Expense', 'Income', 'Salary', 'AccountingPeriodLock', 'Employee', 'AppSettings', 'Customer', 'Goal']) {
    assert.equal((await call(`${base}/entities/${entity}`, 'GET', undefined, admin)).status, 403, `admin denied ${entity}`);
    assert.equal((await call(`${base}/entities/${entity}`, 'GET', undefined, staff)).status, 403, `staff denied ${entity}`);
    assert.equal((await call(`${base}/entities/${entity}`, 'GET', undefined, owner)).status, 200, `owner reads ${entity}`);
  }
  assert.equal((await call(`${base}/entities/AppSettings`, 'POST', { site_name: 'x' }, admin)).status, 403);
  // Employee directory (legacy staff) stays superadmin-only via the entity mapping.
  assert.equal((await call(`${base}/entities/Employee`, 'POST', { name: 'x' }, admin)).status, 403);

  // --- Regular entities follow module_access (admin defaults) ----------------
  for (const entity of ['Task', 'Project', 'Meeting', 'LeaveRequest', 'SiteProject', 'BlogPost', 'BlogCategory', 'Password', 'Document']) {
    assert.equal((await call(`${base}/entities/${entity}`, 'GET', undefined, admin)).status, 200, `admin reads ${entity}`);
  }
  for (const entity of ['Password', 'Document', 'SiteProject', 'BlogPost', 'BlogCategory']) {
    assert.equal((await call(`${base}/entities/${entity}`, 'GET', undefined, staff)).status, 403, `staff denied ${entity}`);
  }
  for (const entity of ['Task', 'Project', 'Meeting', 'LeaveRequest']) {
    assert.equal((await call(`${base}/entities/${entity}`, 'GET', undefined, staff)).status, 200, `staff reads ${entity}`);
  }
  // User directory is readable by active users but never exposes password_hash.
  const directory = await call(`${base}/entities/User`, 'GET', undefined, staff);
  assert.equal(directory.status, 200);
  assert.equal(directory.data.length >= 5, true);
  for (const u of directory.data) assert.equal(Object.hasOwn(u, 'password_hash'), false);

  // --- Site-content / blog fallbacks are gated by content modules ------------
  assert.equal((await call('/api/studio/site-content', 'GET', undefined, admin)).status, 200);
  assert.equal((await call('/api/studio/site-content/blog', 'GET', undefined, admin)).status, 200);
  assert.equal((await call('/api/studio/site-content', 'GET', undefined, staff)).status, 403);
  assert.equal((await call('/api/studio/site-content/blog', 'GET', undefined, staff)).status, 403);
  assert.equal((await call('/api/studio/site-content/blog', 'POST', { title: 'Nope' }, staff)).status, 403);

  // --- Integrations -----------------------------------------------------------
  assert.equal(await upload(admin), 200);
  assert.equal(await upload(staff), 403);
  assert.equal((await call(`${base}/integration-endpoints/Core/InvokeLLM`, 'POST', { prompt: 'hi' }, staff)).status, 403);

  // --- Deny-by-default: revoking module_access takes effect immediately -------
  const setAccess = async (userId, moduleAccess, actor = owner) =>
    call(`${base}/entities/User/${userId}`, 'PUT', { module_access: moduleAccess }, actor);

  // Non-permitted / superadmin-only ids are stripped when saving grants.
  const stripped = await setAccess(staffUser.id, ['dashboard', 'tasks', 'accounting', 'reports', 'employees', 'settings', 'admin']);
  assert.equal(stripped.status, 200);
  assert.deepEqual([...stripped.data.module_access].sort(), ['dashboard', 'tasks']);
  assert.equal((await call(`${base}/entities/Task`, 'GET', undefined, staff)).status, 200);
  assert.equal((await call(`${base}/entities/Project`, 'GET', undefined, staff)).status, 403);
  assert.equal((await call(`${base}/entities/Expense`, 'GET', undefined, staff)).status, 403);

  // Explicit empty module_access (beyond dashboard) denies everything else.
  await setAccess(staffUser.id, []);
  assert.equal((await call(`${base}/entities/Task`, 'GET', undefined, staff)).status, 403);
  assert.equal((await call(`${base}/entities/Project`, 'GET', undefined, staff)).status, 403);

  // Admin may grant only modules they can access themselves (no privilege escalation).
  await setAccess(staffUser.id, ['dashboard', 'tasks'], admin);
  await setAccess(staffUser.id, ['dashboard', 'tasks', 'accounting', 'passwords'], admin);
  {
    const list = await call(`${base}/entities/User/${staffUser.id}`, 'GET', undefined, owner);
    assert.deepEqual([...list.data.module_access].sort(), ['dashboard', 'passwords', 'tasks']);
  }
  // A limited admin cannot delegate modules they themselves no longer have.
  await setAccess(adminUser.id, ['dashboard', 'tasks'], owner);
  await setAccess(staffUser.id, ['dashboard', 'passwords'], admin);
  {
    const list = await call(`${base}/entities/User/${staffUser.id}`, 'GET', undefined, owner);
    assert.deepEqual(list.data.module_access, ['dashboard']);
  }
  // Restore admin defaults for the remaining checks.
  await setAccess(adminUser.id, ['dashboard', 'tasks', 'projects', 'meetings', 'leave-requests', 'passwords', 'documents', 'website-messages', 'site-content', 'blog-content'], owner);

  // --- Shared password vault + access audit log -------------------------------
  const adminSecret = await call(`${base}/entities/Password`, 'POST', {
    title: 'Team mail', username: 'team@example.test', value: 'super-secret', type: 'password',
  }, admin);
  assert.equal(adminSecret.status, 200);
  const secretId = adminSecret.data.id;

  // staff currently has only module_access ["dashboard"] -> vault denied.
  assert.equal((await call(`${base}/entities/Password`, 'GET', undefined, staff)).status, 403);
  assert.equal((await call(`${base}/entities/Password/${secretId}`, 'GET', undefined, staff)).status, 403);
  assert.equal((await call(`${base}/vault/access`, 'POST', { entity_type: 'Password', entity_id: secretId, action: 'reveal' }, staff)).status, 403);

  // Grant passwords only (not documents).
  await setAccess(staffUser.id, ['dashboard', 'tasks', 'passwords'], owner);
  const sharedList = await call(`${base}/entities/Password`, 'GET', undefined, staff);
  assert.equal(sharedList.status, 200);
  assert.equal(sharedList.data.some((p) => p.id === secretId), true, 'team-shared vault lists admin-created secret');
  // Reading a single record logs a "read" entry.
  const single = await call(`${base}/entities/Password/${secretId}`, 'GET', undefined, staff);
  assert.equal(single.status, 200);
  assert.equal(single.data.value, 'super-secret');
  // Reveal and copy are logged through the vault endpoint.
  assert.equal((await call(`${base}/vault/access`, 'POST', { entity_type: 'Password', entity_id: secretId, action: 'reveal', field: 'value' }, staff)).status, 200);
  assert.equal((await call(`${base}/vault/access`, 'POST', { entity_type: 'Password', entity_id: secretId, action: 'copy', field: 'value' }, staff)).status, 200);
  assert.equal((await call(`${base}/vault/access`, 'POST', { entity_type: 'Salary', entity_id: secretId, action: 'reveal' }, staff)).status, 400);
  // Shared vault allows any authorized user to update/delete entries.
  assert.equal((await call(`${base}/entities/Password/${secretId}`, 'PUT', { notes: 'updated by staff' }, staff)).status, 200);
  // Documents module is still denied.
  assert.equal((await call(`${base}/entities/Document`, 'GET', undefined, staff)).status, 403);

  // VaultAccessLog is readable by managers only and contains staff's actions.
  assert.equal((await call(`${base}/entities/VaultAccessLog`, 'GET', undefined, staff)).status, 403);
  assert.equal((await call(`${base}/entities/VaultAccessLog`, 'POST', { action: 'fake' }, admin)).status, 403);
  const audit = await call(`${base}/entities/VaultAccessLog`, 'GET', undefined, admin);
  assert.equal(audit.status, 200);
  const staffEntries = audit.data.filter((l) => l.user_id === staffUser.id && l.entity_type === 'Password');
  assert.equal(staffEntries.some((l) => l.action === 'list' && l.entity_id === null), true, 'vault list is logged');
  const staffActions = staffEntries.filter((l) => l.entity_id === secretId).map((l) => l.action);
  for (const action of ['read', 'reveal', 'copy', 'update']) {
    assert.equal(staffActions.includes(action), true, `vault log contains ${action}`);
  }
  assert.equal((await call(`${base}/entities/VaultAccessLog`, 'GET', undefined, owner)).status, 200);

  // Staff without tasks cannot restore someone else's deleted tasks.
  const task = await call(`${base}/entities/Task`, 'POST', { title: 'Owner task' }, owner);
  assert.equal(task.status, 200);
  assert.equal((await call(`${base}/entities/Task/${task.data.id}`, 'DELETE', undefined, owner)).status, 200);
  assert.equal((await call(`${base}/entities/Task/${task.data.id}/restore`, 'POST', {}, staff)).status, 403);
  assert.equal((await call(`${base}/entities/Task/${task.data.id}/restore`, 'POST', {}, admin)).status, 200);
  // System/audit entities cannot be restored or mutated even by superadmin.
  assert.equal((await call(`${base}/entities/ActivityLog`, 'POST', { action: 'x' }, owner)).status, 403);
  assert.equal((await call(`${base}/entities/ActivityLog/nope/restore`, 'POST', {}, owner)).status, 403);
  assert.equal((await call(`${base}/entities/VaultAccessLog/nope/restore`, 'POST', {}, owner)).status, 403);

  // --- Role / account escalation guards ---------------------------------------
  assert.equal((await call(`${base}/entities/User/${adminUser.id}`, 'PUT', { role: 'superadmin' }, admin)).status, 403);
  assert.equal((await call(`${base}/entities/User/${staffUser.id}`, 'PUT', { role: 'superadmin' }, admin)).status, 403);
  assert.equal((await call(`${base}/entities/User/${staffUser.id}`, 'PUT', { role: 'admin' }, admin)).status, 200);
  // That promoted account is now an admin; the promoting admin may no longer modify it.
  assert.equal((await call(`${base}/entities/User/${staffUser.id}`, 'PUT', { full_name: 'Hijack' }, admin)).status, 403);
  assert.equal((await call(`${base}/entities/User/${staffUser.id}`, 'PUT', { role: 'user' }, admin)).status, 403);
  // Restore staff back to user via superadmin.
  assert.equal((await call(`${base}/entities/User/${staffUser.id}`, 'PUT', { role: 'user', module_access: ['dashboard', 'tasks'] }, owner)).status, 200);
  assert.equal((await call(`${base}/entities/User/${staffUser.id}`, 'PUT', { full_name: 'Staff Renamed' }, admin)).status, 200);

  // Admin cannot touch superadmin or another admin.
  assert.equal((await call(`${base}/entities/User/${ownerLogin.user.id}`, 'PUT', { force_logout: true }, admin)).status, 403);
  assert.equal((await call(`${base}/entities/User/${admin2User.id}`, 'PUT', { full_name: 'Nope' }, admin)).status, 403);
  assert.equal((await call(`${base}/entities/User/${admin2User.id}`, 'DELETE', undefined, admin)).status, 403);
  assert.equal((await call(`${base}/entities/User/${admin2User.id}/deactivate`, 'POST', {}, admin)).status, 403);
  assert.equal((await call(`${base}/entities/User/${staffUser.id}`, 'DELETE', undefined, admin)).status, 200);
  // (staff was soft-deleted above; restore for later checks)
  assert.equal((await call(`${base}/entities/User/${staffUser.id}/restore`, 'POST', {}, admin)).status, 200);

  // Staff cannot escalate themselves or edit someone else.
  assert.equal((await call(`${base}/entities/User/${staffUser.id}`, 'PUT', { role: 'superadmin' }, staff)).status, 403);
  assert.equal((await call(`${base}/entities/User/${staffUser.id}`, 'PUT', { role: 'admin' }, staff)).status, 403);
  assert.equal((await call(`${base}/entities/User/${staffUser.id}`, 'PUT', { module_access: ['accounting'] }, staff)).status, 403);
  assert.equal((await call(`${base}/entities/User/${tempUser.id}`, 'PUT', { full_name: 'Hacked' }, staff)).status, 403);
  // Self profile edits still work.
  assert.equal((await call(`${base}/entities/User/${staffUser.id}`, 'PUT', { full_name: 'Staff Self', department: 'Eng' }, staff)).status, 200);

  // Invites: admin cannot create a superadmin; only managers can invite.
  assert.equal((await call(`${base}/runtime/users/invite-user`, 'POST', { user_email: 'new-super@example.test', role: 'superadmin' }, admin)).status, 403);
  assert.equal((await call(`${base}/runtime/users/invite-user`, 'POST', { user_email: 'new-user@example.test', role: 'user' }, staff)).status, 403);

  // --- Deactivate / purge / export / backup-restore ---------------------------
  assert.equal((await call(`${base}/entities/User/${ownerLogin.user.id}/deactivate`, 'POST', {}, admin)).status, 403);
  assert.equal((await call(`${base}/entities/User/${admin2User.id}/deactivate`, 'POST', {}, admin)).status, 403);
  assert.equal((await call(`${base}/entities/User/${tempUser.id}/deactivate`, 'POST', {}, admin)).status, 200);

  assert.equal((await call(`${base}/purge/Expense`, 'POST', {}, admin)).status, 403);
  assert.equal((await call(`${base}/purge/Expense`, 'POST', {}, owner)).status, 200);
  assert.equal((await call(`${base}/purge/Task`, 'POST', {}, admin)).status, 200);
  assert.equal((await call(`${base}/purge/Task`, 'POST', {}, staff)).status, 403);
  assert.equal((await call(`${base}/purge/Unknown`, 'POST', {}, owner)).status, 404);

  assert.equal((await call(`${base}/export/Expense`, 'GET', undefined, admin)).status, 403);
  assert.equal((await call(`${base}/export/Expense`, 'GET', undefined, owner)).status, 200);
  assert.equal((await call(`${base}/export/User`, 'GET', undefined, admin)).status, 200);
  assert.equal((await call(`${base}/export/Task`, 'GET', undefined, staff)).status, 403);
  assert.equal((await call(`${base}/export/Task`, 'GET', undefined, admin)).status, 200);
  assert.equal((await call(`${base}/export/Bogus`, 'GET', undefined, owner)).status, 404);

  assert.equal((await call(`${base}/backup`, 'GET', undefined, admin)).status, 403);
  assert.equal((await call(`${base}/backup`, 'GET', undefined, owner)).status, 200);
  assert.equal((await call(`${base}/restore`, 'POST', {}, admin)).status, 403);

  // Employee-created profile fields persist for managers (Employees/Admin edit).
  assert.equal((await call(`${base}/entities/User/${staffUser.id}`, 'PUT', { position: 'Developer', skills: ['React'], bio: 'hi' }, admin)).status, 200);
  const refreshed = await call(`${base}/entities/User/${staffUser.id}`, 'GET', undefined, admin);
  assert.equal(refreshed.data.position, 'Developer');
  assert.deepEqual(refreshed.data.skills, ['React']);
});
