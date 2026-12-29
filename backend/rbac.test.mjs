import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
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
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
  const form = new FormData();
  form.append('file', new Blob([pngBytes], { type: 'image/png' }), 'test.png');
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
  // A limited admin cannot grant modules they themselves lack, yet editing a user
  // must preserve modules the user already has that the admin cannot manage.
  await setAccess(adminUser.id, ['dashboard', 'tasks'], owner);
  await setAccess(staffUser.id, ['dashboard', 'blog-content'], admin);
  {
    const list = await call(`${base}/entities/User/${staffUser.id}`, 'GET', undefined, owner);
    assert.deepEqual([...list.data.module_access].sort(), ['dashboard', 'passwords'], 'passwords preserved and blog-content denied');
  }
  // Superadmin may still explicitly revoke passwords.
  await setAccess(staffUser.id, ['dashboard'], owner);
  {
    const list = await call(`${base}/entities/User/${staffUser.id}`, 'GET', undefined, owner);
    assert.deepEqual(list.data.module_access, ['dashboard']);
  }
  // Restore admin defaults for the remaining checks.
  await setAccess(adminUser.id, ['dashboard', 'tasks', 'projects', 'meetings', 'leave-requests', 'passwords', 'documents', 'website-messages', 'site-content', 'blog-content'], owner);

  // --- Shared password vault + access audit log + AES-256-GCM at rest ---------
  const adminSecret = await call(`${base}/entities/Password`, 'POST', {
    title: 'Team mail', username: 'team@example.test', value: 'super-secret', type: 'password',
  }, admin);
  assert.equal(adminSecret.status, 200);
  const secretId = adminSecret.data.id;
  assert.equal(Object.hasOwn(adminSecret.data, 'value'), false, 'POST response omits raw secret value');
  assert.equal(adminSecret.data.has_value, true);

  // Verify ciphertext at rest in db.json (AES-256-GCM tagged format enc:v1:...)
  const dbPath = join(process.env.STUDIO_DATA_DIR, 'db.json');
  const rawDbAfterPost = JSON.parse(readFileSync(dbPath, 'utf8'));
  const storedSecret = rawDbAfterPost.entities.Password.find((p) => p.id === secretId);
  assert.equal(typeof storedSecret.value, 'string');
  assert.equal(storedSecret.value.startsWith('enc:v1:'), true, 'secret is encrypted at rest with enc:v1:');
  assert.equal(storedSecret.value.includes('super-secret'), false, 'plaintext secret is not persisted');

  // staff currently has only module_access ["dashboard"] -> vault denied.
  assert.equal((await call(`${base}/entities/Password`, 'GET', undefined, staff)).status, 403);
  assert.equal((await call(`${base}/entities/Password/${secretId}`, 'GET', undefined, staff)).status, 403);
  assert.equal((await call(`${base}/vault/access`, 'POST', { entity_type: 'Password', entity_id: secretId, action: 'reveal' }, staff)).status, 403);

  // Grant passwords only (not documents).
  await setAccess(staffUser.id, ['dashboard', 'tasks', 'passwords'], owner);
  const sharedList = await call(`${base}/entities/Password`, 'GET', undefined, staff);
  assert.equal(sharedList.status, 200);
  const listedEntry = sharedList.data.find((p) => p.id === secretId);
  assert.ok(listedEntry, 'team-shared vault lists admin-created secret');
  assert.equal(Object.hasOwn(listedEntry, 'value'), false, 'list GET hides raw value');
  assert.equal(listedEntry.has_value, true);
  // Attempting to select value via ?fields=value still omits it.
  const fieldList = await call(`${base}/entities/Password?fields=id,value`, 'GET', undefined, staff);
  assert.equal(fieldList.status, 200);
  assert.equal(Object.hasOwn(fieldList.data[0], 'value'), false);
  // Reading a single record decrypts plaintext and logs a "read" entry.
  const single = await call(`${base}/entities/Password/${secretId}`, 'GET', undefined, staff);
  assert.equal(single.status, 200);
  assert.equal(single.data.value, 'super-secret');
  assert.equal(single.data.has_value, true);
  // Reveal and copy are logged through the vault endpoint.
  assert.equal((await call(`${base}/vault/access`, 'POST', { entity_type: 'Password', entity_id: secretId, action: 'reveal', field: 'value' }, staff)).status, 200);
  assert.equal((await call(`${base}/vault/access`, 'POST', { entity_type: 'Password', entity_id: secretId, action: 'copy', field: 'value' }, staff)).status, 200);
  assert.equal((await call(`${base}/vault/access`, 'POST', { entity_type: 'Salary', entity_id: secretId, action: 'reveal' }, staff)).status, 400);
  // Shared vault allows any authorized user to update metadata WITHOUT losing the stored secret.
  const metaUpdate = await call(`${base}/entities/Password/${secretId}`, 'PUT', { notes: 'updated by staff' }, staff);
  assert.equal(metaUpdate.status, 200);
  assert.equal(Object.hasOwn(metaUpdate.data, 'value'), false);
  assert.equal((await call(`${base}/entities/Password/${secretId}`, 'GET', undefined, staff)).data.value, 'super-secret');
  // Export CSV redacts secret value.
  const csvRes = await call(`${base}/export/Password`, 'GET', undefined, admin);
  assert.equal(csvRes.status, 200);
  assert.equal(csvRes.data.includes('super-secret'), false, 'CSV export does not expose plaintext secret');
  assert.equal(csvRes.data.includes('enc:v1:'), false, 'CSV export does not expose raw ciphertext');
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

  // --- Notification scoping, assignee resolution & PUT notifications ----------
  // Create a task assigned by display name (matching TaskForm behavior) to staff + actor (owner).
  const assignedTask = await call(`${base}/entities/Task`, 'POST', {
    title: 'Scoped Notif Task',
    assignees: [staffUser.full_name, ownerLogin.user.full_name],
  }, owner);
  assert.equal(assignedTask.status, 200);

  const staffNotifs = await call(`${base}/entities/Notification`, 'GET', undefined, staff);
  assert.equal(staffNotifs.status, 200);
  const taskNotif = staffNotifs.data.find((n) => n.entity_id === assignedTask.data.id);
  assert.ok(taskNotif, 'staff receives task notification resolved by display name');
  assert.equal(taskNotif.user_id, staffUser.id, 'notification user_id stores real user.id, not raw name');
  assert.equal(taskNotif.created_by_id, ownerLogin.user.id, 'notification includes created_by_id');

  // Neither admin nor superadmin should see staff's notification!
  const ownerNotifs = await call(`${base}/entities/Notification`, 'GET', undefined, owner);
  assert.equal(ownerNotifs.status, 200);
  assert.equal(ownerNotifs.data.some((n) => n.entity_id === assignedTask.data.id), false, 'superadmin does not receive other user notification or self-assignment notification');
  const adminNotifs = await call(`${base}/entities/Notification`, 'GET', undefined, admin);
  assert.equal(adminNotifs.status, 200);
  assert.equal(adminNotifs.data.some((n) => n.entity_id === assignedTask.data.id), false, 'admin does not receive other user notification');

  // Single GET / PUT / DELETE on another user's notification must be 403 even for superadmin.
  assert.equal((await call(`${base}/entities/Notification/${taskNotif.id}`, 'GET', undefined, owner)).status, 403);
  assert.equal((await call(`${base}/entities/Notification/${taskNotif.id}`, 'PUT', { read: true }, owner)).status, 403);
  assert.equal((await call(`${base}/entities/Notification/${taskNotif.id}`, 'DELETE', undefined, owner)).status, 403);
  // Staff can read and mark their own notification as read.
  assert.equal((await call(`${base}/entities/Notification/${taskNotif.id}`, 'PUT', { read: true }, staff)).status, 200);

  // Adding a NEW assignee on Task PUT sends a notification only to the newly added user.
  const putAssign = await call(`${base}/entities/Task/${assignedTask.data.id}`, 'PUT', {
    assignees: [staffUser.full_name, adminUser.email],
  }, owner);
  assert.equal(putAssign.status, 200);
  const adminNotifsAfterPut = await call(`${base}/entities/Notification`, 'GET', undefined, admin);
  assert.equal(adminNotifsAfterPut.data.filter((n) => n.entity_id === assignedTask.data.id).length, 1, 'newly added assignee resolved by email receives notification on PUT');
  const staffNotifsAfterPut = await call(`${base}/entities/Notification`, 'GET', undefined, staff);
  assert.equal(staffNotifsAfterPut.data.filter((n) => n.entity_id === assignedTask.data.id).length, 1, 'existing assignee is not duplicated on PUT');

  // --- Comment entity (tasks-gated) -------------------------------------------
  const commentCreate = await call(`${base}/entities/Comment`, 'POST', {
    entity_type: 'task', entity_id: assignedTask.data.id, text: 'Looks good', author_name: 'Staff',
  }, staff);
  assert.equal(commentCreate.status, 200);
  const commentList = await call(`${base}/entities/Comment?q=${encodeURIComponent(JSON.stringify({ entity_type: 'task', entity_id: assignedTask.data.id }))}`, 'GET', undefined, staff);
  assert.equal(commentList.status, 200);
  assert.equal(commentList.data.length, 1);
  // Revoking tasks module blocks Comment access.
  await setAccess(staffUser.id, ['dashboard'], owner);
  assert.equal((await call(`${base}/entities/Comment`, 'GET', undefined, staff)).status, 403);
  await setAccess(staffUser.id, ['dashboard', 'tasks'], owner);

  // --- Role / account escalation guards ---------------------------------------
  assert.equal((await call(`${base}/entities/User/${adminUser.id}`, 'PUT', { role: 'superadmin' }, admin)).status, 403);
  assert.equal((await call(`${base}/entities/User/${staffUser.id}`, 'PUT', { role: 'superadmin' }, admin)).status, 403);
  // Only superadmin can promote a user to admin.
  assert.equal((await call(`${base}/entities/User/${staffUser.id}`, 'PUT', { role: 'admin' }, admin)).status, 403);
  assert.equal((await call(`${base}/runtime/users/invite-user`, 'POST', { user_email: 'new-admin@example.test', role: 'admin' }, admin)).status, 403);
  // Superadmin CAN promote user -> admin and demote back -> user.
  assert.equal((await call(`${base}/entities/User/${staffUser.id}`, 'PUT', { role: 'admin' }, owner)).status, 200);
  // A promoted admin cannot be edited or demoted by another regular admin.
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

test('Vault legacy plaintext backward-compatible read and re-encryption on update', async () => {
  const ownerLogin = await login('owner@example.test', 'test-password-12345');
  const owner = ownerLogin.access_token;

  // Inject a legacy plaintext record via restore (mimicking pre-encryption db.json).
  const legacyPayload = {
    entities: {
      Document: [{ id: 'doc_legacy_plain', title: 'Legacy Note', value: 'old-plain-value', type: 'document', created_by_id: ownerLogin.user.id }],
    },
  };
  const form = new FormData();
  form.append('file', new Blob([JSON.stringify(legacyPayload)], { type: 'application/json' }), 'legacy.json');
  const restoreRes = await fetch(origin + `${base}/restore`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${owner}` },
    body: form,
  });
  assert.equal(restoreRes.status, 200);

  // Restoring a legacy backup encrypts plaintext vault values immediately on disk.
  const diskAfterRestore = JSON.parse(readFileSync(join(process.env.STUDIO_DATA_DIR, 'db.json'), 'utf8'));
  const docAfterRestore = diskAfterRestore.entities.Document.find((d) => d.id === 'doc_legacy_plain');
  assert.equal(docAfterRestore.value.startsWith('enc:v1:'), true, 'legacy plaintext encrypted on restore');
  assert.equal(docAfterRestore.value.includes('old-plain-value'), false);

  // Single-record read decrypts/returns legacy plaintext seamlessly.
  const readPlain = await call(`${base}/entities/Document/doc_legacy_plain`, 'GET', undefined, owner);
  assert.equal(readPlain.status, 200);
  assert.equal(readPlain.data.value, 'old-plain-value');
  assert.equal(readPlain.data.has_value, true);

  // Updating metadata without sending value preserves encrypted value at rest.
  const updateRes = await call(`${base}/entities/Document/doc_legacy_plain`, 'PUT', { notes: 'touched' }, owner);
  assert.equal(updateRes.status, 200);
  const disk = JSON.parse(readFileSync(join(process.env.STUDIO_DATA_DIR, 'db.json'), 'utf8'));
  const docOnDisk = disk.entities.Document.find((d) => d.id === 'doc_legacy_plain');
  assert.equal(docOnDisk.value.startsWith('enc:v1:'), true, 'legacy plaintext stays encrypted on update');
  assert.equal(docOnDisk.value.includes('old-plain-value'), false);

  // Reading again still returns the original secret accurately.
  const readAfter = await call(`${base}/entities/Document/doc_legacy_plain`, 'GET', undefined, owner);
  assert.equal(readAfter.data.value, 'old-plain-value');
});

test('Phase 1 remediation regressions: Notification spoofing, Comment authz/validation, Vault edge cases, invite-user preservation, ZWNJ matching', async () => {
  const ownerLogin = await login('owner@example.test', 'test-password-12345');
  const owner = ownerLogin.access_token;

  const invite = async (email, role, fullName) => {
    const res = await call(`${base}/runtime/users/invite-user`, 'POST', {
      user_email: email, role, initial_password: 'member-password-123', full_name: fullName,
    }, owner);
    assert.equal(res.status, 200, `invite ${email}`);
    return res.data.user;
  };
  const staff1User = await invite('reg-staff1@example.test', 'user', 'Staff One');
  const staff2User = await invite('reg-staff2@example.test', 'user', 'Staff Two');
  const zwnjUser = await invite('reg-zwnj@example.test', 'user', 'امین\u200cغلامی');
  const limitedAdminUser = await invite('reg-admin@example.test', 'admin', 'Limited Admin');
  await call(`${base}/entities/User/${limitedAdminUser.id}`, 'PUT', { module_access: ['dashboard', 'tasks'] }, owner);

  const staff1 = (await login('reg-staff1@example.test', 'member-password-123')).access_token;
  const staff2 = (await login('reg-staff2@example.test', 'member-password-123')).access_token;
  const zwnjToken = (await login('reg-zwnj@example.test', 'member-password-123')).access_token;
  const limitedAdmin = (await login('reg-admin@example.test', 'member-password-123')).access_token;

  // 1. Cross-user Notification spoofing rejected for non-superadmins (staff and admin).
  const spoofByStaff = await call(`${base}/entities/Notification`, 'POST', {
    user_id: ownerLogin.user.id,
    title: 'Spoofed',
    message: 'Phish',
    link: 'https://evil.example',
  }, staff1);
  assert.equal(spoofByStaff.status, 403, 'staff cannot POST Notification');
  const spoofByAdmin = await call(`${base}/entities/Notification`, 'POST', {
    user_id: ownerLogin.user.id,
    title: 'Spoofed by admin',
  }, limitedAdmin);
  assert.equal(spoofByAdmin.status, 403, 'admin cannot POST Notification');
  const ownerNotifs = await call(`${base}/entities/Notification`, 'GET', undefined, owner);
  assert.equal(ownerNotifs.data.some((n) => n.title === 'Spoofed' || n.title === 'Spoofed by admin'), false);

  // 2. Comment validation, server-side authorship, ownership guard & immutable fields.
  assert.equal((await call(`${base}/entities/Comment`, 'POST', {}, staff1)).status, 400, 'empty Comment rejected');
  assert.equal((await call(`${base}/entities/Comment`, 'POST', { entity_type: 'task', entity_id: 'task_1', text: '   ' }, staff1)).status, 400, 'whitespace Comment rejected');
  assert.equal((await call(`${base}/entities/Comment`, 'POST', { entity_type: 'task', entity_id: '', text: 'hi' }, staff1)).status, 400, 'empty entity_id rejected');

  const taskRes = await call(`${base}/entities/Task`, 'POST', { title: 'Comment Reg Task', assignees: ['امین غلامی'] }, owner);
  assert.equal(taskRes.status, 200);
  const createdComment = await call(`${base}/entities/Comment`, 'POST', {
    entity_type: 'task',
    entity_id: taskRes.data.id,
    text: '  Legit comment  ',
    author_name: 'Owner Fake',
    author_email: 'owner@example.test',
  }, staff1);
  assert.equal(createdComment.status, 200);
  assert.equal(createdComment.data.text, 'Legit comment');
  assert.equal(createdComment.data.author_name, staff1User.full_name, 'server overwrites spoofed author_name');
  assert.equal(createdComment.data.author_email, staff1User.email, 'server overwrites spoofed author_email');

  // Another user cannot edit staff1's comment.
  assert.equal((await call(`${base}/entities/Comment/${createdComment.data.id}`, 'PUT', { text: 'Hijacked' }, staff2)).status, 403);

  // Owner cannot overwrite immutable author/entity fields or set empty text.
  assert.equal((await call(`${base}/entities/Comment/${createdComment.data.id}`, 'PUT', { text: '   ' }, staff1)).status, 400);
  const ownerEdit = await call(`${base}/entities/Comment/${createdComment.data.id}`, 'PUT', {
    text: 'Edited comment',
    author_name: 'Spoofed Again',
    author_email: 'spoof@example.test',
    entity_type: 'project',
    entity_id: 'other_id',
    created_by_id: ownerLogin.user.id,
  }, staff1);
  assert.equal(ownerEdit.status, 200);
  assert.equal(ownerEdit.data.text, 'Edited comment');
  assert.equal(ownerEdit.data.author_name, staff1User.full_name);
  assert.equal(ownerEdit.data.author_email, staff1User.email);
  assert.equal(ownerEdit.data.entity_type, 'task');
  assert.equal(ownerEdit.data.entity_id, taskRes.data.id);
  assert.equal(ownerEdit.data.created_by_id, staff1User.id);

  // 3. Persian ZWNJ vs space assignee normalization delivers notification.
  const zwnjNotifs = await call(`${base}/entities/Notification`, 'GET', undefined, zwnjToken);
  assert.equal(zwnjNotifs.status, 200);
  assert.equal(zwnjNotifs.data.some((n) => n.entity_id === taskRes.data.id && n.user_id === zwnjUser.id), true, 'space matches ZWNJ in full_name');

  // 4. Vault enc:v1: literal prefix encrypted on POST, ?fields= preserves has_value, ?sort=value ignored.
  const literalEncPost = await call(`${base}/entities/Password`, 'POST', {
    title: 'Prefix Secret',
    value: 'enc:v1:not-valid',
    type: 'password',
  }, owner);
  assert.equal(literalEncPost.status, 200);
  assert.equal(Object.hasOwn(literalEncPost.data, 'value'), false);
  assert.equal(literalEncPost.data.has_value, true);

  const dbDisk = JSON.parse(readFileSync(join(process.env.STUDIO_DATA_DIR, 'db.json'), 'utf8'));
  const storedPrefix = dbDisk.entities.Password.find((p) => p.id === literalEncPost.data.id);
  assert.notEqual(storedPrefix.value, 'enc:v1:not-valid', 'literal enc:v1: value must be encrypted, not stored raw');
  assert.equal(storedPrefix.value.startsWith('enc:v1:'), true);

  const readPrefix = await call(`${base}/entities/Password/${literalEncPost.data.id}`, 'GET', undefined, owner);
  assert.equal(readPrefix.status, 200);
  assert.equal(readPrefix.data.value, 'enc:v1:not-valid');

  const fieldsRes = await call(`${base}/entities/Password?fields=id,title,value,has_value`, 'GET', undefined, owner);
  assert.equal(fieldsRes.status, 200);
  const projected = fieldsRes.data.find((p) => p.id === literalEncPost.data.id);
  assert.ok(projected);
  assert.equal(Object.hasOwn(projected, 'value'), false, '?fields= omits raw value');
  assert.equal(projected.has_value, true, '?fields= preserves has_value');

  // ?sort=value and ?sort=-value must not error and must ignore value ordering (no order oracle).
  const sortAsc = await call(`${base}/entities/Password?sort=value`, 'GET', undefined, owner);
  const sortDesc = await call(`${base}/entities/Password?sort=-value`, 'GET', undefined, owner);
  assert.equal(sortAsc.status, 200);
  assert.equal(sortDesc.status, 200);
  assert.deepEqual(sortAsc.data.map((r) => r.id), sortDesc.data.map((r) => r.id), 'sort=value and sort=-value ignore value field');

  // 5. Limited admin reactivating deactivated user preserves ungrantable modules (passwords).
  await call(`${base}/entities/User/${staff2User.id}`, 'PUT', { module_access: ['dashboard', 'tasks', 'passwords'] }, owner);
  assert.equal((await call(`${base}/entities/User/${staff2User.id}/deactivate`, 'POST', {}, owner)).status, 200);
  const reactivateRes = await call(`${base}/runtime/users/invite-user`, 'POST', {
    user_email: staff2User.email,
    role: 'user',
    full_name: staff2User.full_name,
  }, limitedAdmin);
  assert.equal(reactivateRes.status, 200);
  assert.equal(reactivateRes.data.reactivated, true);
  assert.deepEqual([...reactivateRes.data.user.module_access].sort(), ['dashboard', 'passwords', 'tasks'], 'limited admin reactivation preserves passwords');

  // 6. PUT /entities/Notification/:id cannot reassign user_id or spoof content fields.
  const ownedNotif = await call(`${base}/entities/Notification`, 'POST', {
    user_id: staff1User.id,
    title: 'Original Title',
    message: 'Original Message',
    link: '/tasks',
    type: 'task_assigned',
  }, owner);
  assert.equal(ownedNotif.status, 200);
  const notifId = ownedNotif.data.id;

  const hijackAttempt = await call(`${base}/entities/Notification/${notifId}`, 'PUT', {
    user_id: ownerLogin.user.id,
    title: 'phish',
    message: 'evil',
    link: 'https://evil.example',
    type: 'system',
    read: true,
  }, staff1);
  assert.equal(hijackAttempt.status, 200);
  assert.equal(hijackAttempt.data.user_id, staff1User.id, 'user_id must stay immutable');
  assert.equal(hijackAttempt.data.title, 'Original Title', 'title must stay immutable');
  assert.equal(hijackAttempt.data.message, 'Original Message', 'message must stay immutable');
  assert.equal(hijackAttempt.data.link, '/tasks', 'link must stay immutable');
  assert.equal(hijackAttempt.data.type, 'task_assigned', 'type must stay immutable');
  assert.equal(hijackAttempt.data.read, true, 'read flag is updated');

  // Omitting read preserves existing read: true and still ignores spoofed fields.
  const hijackWithoutRead = await call(`${base}/entities/Notification/${notifId}`, 'PUT', {
    user_id: ownerLogin.user.id,
    title: 'phish2',
  }, staff1);
  assert.equal(hijackWithoutRead.status, 200);
  assert.equal(hijackWithoutRead.data.user_id, staff1User.id);
  assert.equal(hijackWithoutRead.data.title, 'Original Title');
  assert.equal(hijackWithoutRead.data.read, true, 'omitting read preserves existing read state');

  // Superadmin must not see the attempted hijacked notification, and staff1 keeps the original.
  const ownerNotifsAfterHijack = await call(`${base}/entities/Notification`, 'GET', undefined, owner);
  assert.equal(ownerNotifsAfterHijack.status, 200);
  assert.equal(ownerNotifsAfterHijack.data.some((n) => n.id === notifId || n.title === 'phish' || n.title === 'phish2'), false, 'superadmin does not see hijacked notification');
  const staff1NotifsAfterHijack = await call(`${base}/entities/Notification`, 'GET', undefined, staff1);
  assert.equal(staff1NotifsAfterHijack.status, 200);
  const retained = staff1NotifsAfterHijack.data.find((n) => n.id === notifId);
  assert.ok(retained, 'staff1 retains their notification');
  assert.equal(retained.title, 'Original Title');
  assert.equal(retained.message, 'Original Message');
  assert.equal(retained.link, '/tasks');
  assert.equal(retained.read, true);

  // Even superadmin cannot reassign their own notification's user_id via PUT.
  const ownerSelfNotif = await call(`${base}/entities/Notification`, 'POST', {
    user_id: ownerLogin.user.id,
    title: 'Owner Notice',
    message: 'Internal',
  }, owner);
  assert.equal(ownerSelfNotif.status, 200);
  const ownerReassign = await call(`${base}/entities/Notification/${ownerSelfNotif.data.id}`, 'PUT', {
    user_id: staff1User.id,
    read: true,
  }, owner);
  assert.equal(ownerReassign.status, 200);
  assert.equal(ownerReassign.data.user_id, ownerLogin.user.id, 'superadmin cannot reassign notification user_id');
  assert.equal(ownerReassign.data.read, true);

  // 7. /restore filters out null / non-object entries in Password so GET /:id never throws 500.
  const malformedPayload = {
    entities: {
      Password: [
        null,
        'not-an-object',
        ['array-entry'],
        { id: 'pw_after_null', title: 'Valid After Null', value: 'plain-after-null', type: 'password' },
      ],
    },
  };
  const malformedForm = new FormData();
  malformedForm.append('file', new Blob([JSON.stringify(malformedPayload)], { type: 'application/json' }), 'malformed.json');
  const malformedRestoreRes = await fetch(origin + `${base}/restore`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${owner}` },
    body: malformedForm,
  });
  assert.equal(malformedRestoreRes.status, 200);

  const diskAfterMalformed = JSON.parse(readFileSync(join(process.env.STUDIO_DATA_DIR, 'db.json'), 'utf8'));
  assert.equal(diskAfterMalformed.entities.Password.length, 1, 'null and non-object entries filtered out on restore');
  assert.equal(diskAfterMalformed.entities.Password[0].id, 'pw_after_null');
  assert.equal(diskAfterMalformed.entities.Password[0].value.startsWith('enc:v1:'), true);

  const readValidAfterNull = await call(`${base}/entities/Password/pw_after_null`, 'GET', undefined, owner);
  assert.equal(readValidAfterNull.status, 200);
  assert.equal(readValidAfterNull.data.value, 'plain-after-null');

  const readMissingAfterNull = await call(`${base}/entities/Password/does-not-exist`, 'GET', undefined, owner);
  assert.equal(readMissingAfterNull.status, 404, 'missing record returns 404, not 500 TypeError');
});
