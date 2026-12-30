import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.STUDIO_DATA_DIR = mkdtempSync(join(tmpdir(), 'studio-arch-'));
process.env.STUDIO_ADMIN_EMAIL = 'owner@example.test';
process.env.STUDIO_ADMIN_PASSWORD = 'test-password-12345';

const { verifyPassword, hashPassword } = await import('./crypto.mjs');
const { resolveSafeUpload } = await import('./uploads.mjs');
const { server } = await import('./server.mjs');
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const base = '/api/apps/studio';

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  rmSync(process.env.STUDIO_DATA_DIR, { recursive: true, force: true });
});

async function login() {
  const res = await fetch(origin + `${base}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: process.env.STUDIO_ADMIN_EMAIL,
      password: process.env.STUDIO_ADMIN_PASSWORD,
    }),
  });
  return (await res.json()).access_token;
}

test('verifyPassword guards against wrong-length hashes without throwing', () => {
  const valid = hashPassword('correct-horse-battery');
  assert.equal(verifyPassword('correct-horse-battery', valid), true);
  assert.equal(verifyPassword('wrong-password', valid), false);
  assert.equal(verifyPassword('anything', 'abcdef:1234'), false);
  assert.equal(verifyPassword('anything', 'abcdef:nothex'), false);
  assert.equal(verifyPassword('anything', ''), false);
  assert.equal(verifyPassword('anything', 'missing-colon'), false);
});

test('resolveSafeUpload blocks traversal and non-UUID filenames', () => {
  assert.equal(resolveSafeUpload('../db.json'), null);
  assert.equal(resolveSafeUpload('..\\db.json'), null);
  assert.equal(resolveSafeUpload('123e4567-e89b-12d3-a456-426614174000.svg'), null);
  assert.equal(resolveSafeUpload('not-a-uuid.png'), null);
  assert.equal(resolveSafeUpload(''), null);
});

test('ETag / If-None-Match returns 304 and invalidates after mutation', async () => {
  const token = await login();
  const headers = { Authorization: `Bearer ${token}` };

  const first = await fetch(origin + `${base}/entities/Project`, { headers });
  assert.equal(first.status, 200);
  const etag1 = first.headers.get('etag');
  assert.ok(etag1 && etag1.startsWith('W/"v'));

  const cached = await fetch(origin + `${base}/entities/Project`, {
    headers: { ...headers, 'If-None-Match': etag1 },
  });
  assert.equal(cached.status, 304);

  const created = await fetch(origin + `${base}/entities/Project`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'پروژه تست ETag' }),
  });
  assert.equal(created.status, 200);

  const refreshed = await fetch(origin + `${base}/entities/Project`, {
    headers: { ...headers, 'If-None-Match': etag1 },
  });
  assert.equal(refreshed.status, 200);
  const etag2 = refreshed.headers.get('etag');
  assert.notEqual(etag2, etag1);
  const projects = await refreshed.json();
  assert.equal(projects.some((p) => p.name === 'پروژه تست ETag'), true);
});

test('disk-backed upload endpoint requires auth and blocks traversal paths', async () => {
  const token = await login();
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
  const form = new FormData();
  form.append('file', new Blob([pngBytes], { type: 'image/png' }), 'receipt.png');

  const uploadRes = await fetch(origin + `${base}/integration-endpoints/Core/UploadFile`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  assert.equal(uploadRes.status, 200);
  const uploaded = await uploadRes.json();
  assert.match(uploaded.file_url, /^\/api\/files\/[0-9a-f-]+\.png$/i);

  const unauth = await fetch(origin + uploaded.file_url);
  assert.equal(unauth.status, 401);

  const auth = await fetch(origin + uploaded.file_url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(auth.status, 200);
  assert.equal(auth.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(new Uint8Array(await auth.arrayBuffer()), pngBytes);

  const traversal = await fetch(origin + '/api/files/..%2Fdb.json', {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(traversal.status, 404);
});
