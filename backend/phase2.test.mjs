import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.STUDIO_DATA_DIR = mkdtempSync(join(tmpdir(), 'studio-phase2-'));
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

async function uploadBytes(token, bytes, mime, filename) {
  const form = new FormData();
  form.append('file', new Blob([bytes], { type: mime }), filename);
  const res = await fetch(origin + `${base}/integration-endpoints/Core/UploadFile`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  return { status: res.status, data: await res.json() };
}

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  rmSync(process.env.STUDIO_DATA_DIR, { recursive: true, force: true });
});

test('ActivityLog stores deep normalized diffs, Persian labels, and redacts Vault secrets', async () => {
  const login = await call(`${base}/auth/login`, 'POST', {
    email: process.env.STUDIO_ADMIN_EMAIL,
    password: process.env.STUDIO_ADMIN_PASSWORD,
  });
  assert.equal(login.status, 200);
  const token = login.data.access_token;

  const p1 = (await call(`${base}/entities/Project`, 'POST', { name: 'آلفا' }, token)).data;
  const p2 = (await call(`${base}/entities/Project`, 'POST', { name: 'بتا' }, token)).data;

  const task = (await call(`${base}/entities/Task`, 'POST', {
    title: 'تسک اولیه',
    description: '',
    status: 'todo',
    priority: 'low',
    assignees: ['علی', 'سارا'],
    project_ids: [p1.id],
    project_id: p1.id,
    project_name: 'آلفا',
    tags: ['فوری'],
  }, token)).data;

  // Check POST activity uses Persian entity label instead of raw "Task"
  let logs = (await call(`${base}/entities/ActivityLog?sort=-created_date`, 'GET', undefined, token)).data;
  const createLog = logs.find((l) => l.entity_id === task.id && l.action === 'create');
  assert.ok(createLog);
  assert.match(createLog.details, /تسک/);
  assert.doesNotMatch(createLog.details, /\bTask\b/);

  // No-op PUT with identical arrays in different order and undefined vs ""
  const logsBeforeNoop = logs.length;
  const noopRes = await call(`${base}/entities/Task/${task.id}`, 'PUT', {
    title: 'تسک اولیه',
    description: undefined,
    assignees: ['سارا', 'علی'],
    project_ids: [p1.id],
    tags: ['فوری'],
  }, token);
  assert.equal(noopRes.status, 200);
  logs = (await call(`${base}/entities/ActivityLog?sort=-created_date`, 'GET', undefined, token)).data;
  assert.equal(logs.length, logsBeforeNoop, 'no-op PUT must not emit spurious ActivityLog entries');

  // Meaningful multi-field PUT
  const editRes = await call(`${base}/entities/Task/${task.id}`, 'PUT', {
    title: 'تسک ویرایش‌شده',
    description: '<p>توضیحات <b>جدید</b> تسک</p>',
    status: 'in_progress',
    assignees: ['سارا', 'رضا'],
    project_ids: [p1.id, p2.id],
    project_id: p1.id,
    project_name: 'آلفا، بتا',
    receipt_url: 'data:image/png;base64,iVBORw0KGgo=',
  }, token);
  assert.equal(editRes.status, 200);

  logs = (await call(`${base}/entities/ActivityLog?sort=-created_date`, 'GET', undefined, token)).data;
  const updateLog = logs.find((l) => l.entity_id === task.id && l.action === 'status_change');
  assert.ok(updateLog, 'status transition should record action=status_change');
  assert.ok(Array.isArray(updateLog.changes));

  const byField = Object.fromEntries(updateLog.changes.map((c) => [c.field, c]));
  assert.equal(byField.title.from, 'تسک اولیه');
  assert.equal(byField.title.to, 'تسک ویرایش‌شده');
  assert.equal(byField.status.from, 'در انتظار');
  assert.equal(byField.status.to, 'در حال انجام');
  assert.equal(byField.description.from, 'خالی');
  assert.equal(byField.description.to, 'توضیحات جدید تسک');
  assert.equal(byField.project_ids.from, 'آلفا');
  assert.equal(byField.project_ids.to, 'آلفا، بتا');
  // Redundant derived fields suppressed when project_ids changed
  assert.equal(byField.project_id, undefined);
  assert.equal(byField.project_name, undefined);
  assert.equal(byField.assignees.label, 'مسئولان');
  assert.equal(byField.receipt_url.to, 'فایل رسید پیوست‌شده');
  assert.doesNotMatch(updateLog.details, /data:image\/png/);

  // Status-only transition from falsy value
  const emptyStatusTask = (await call(`${base}/entities/Task`, 'POST', { title: 'بدون وضعیت', status: '' }, token)).data;
  await call(`${base}/entities/Task/${emptyStatusTask.id}`, 'PUT', { status: 'done' }, token);
  logs = (await call(`${base}/entities/ActivityLog?sort=-created_date`, 'GET', undefined, token)).data;
  const statusOnly = logs.find((l) => l.entity_id === emptyStatusTask.id && l.action === 'status_change');
  assert.ok(statusOnly);
  assert.match(statusOnly.details, /از «خالی» به «انجام شده»/);

  // Delete + restore Persian labels
  await call(`${base}/entities/Task/${task.id}`, 'DELETE', undefined, token);
  await call(`${base}/entities/Task/${task.id}/restore`, 'POST', {}, token);
  logs = (await call(`${base}/entities/ActivityLog?sort=-created_date`, 'GET', undefined, token)).data;
  const deleteLog = logs.find((l) => l.entity_id === task.id && l.action === 'delete');
  const restoreLog = logs.find((l) => l.entity_id === task.id && l.action === 'restore');
  assert.match(deleteLog.details, /تسک/);
  assert.match(restoreLog.details, /تسک/);
  assert.doesNotMatch(deleteLog.details, /\bTask\b/);
  assert.doesNotMatch(restoreLog.details, /\bTask\b/);

  // SECURITY: Vault secret update MUST be redacted in ActivityLog (zero plaintext or ciphertext leak)
  const secretV1 = 'SUPER-SECRET-V1-VALUE-9988';
  const secretV2 = 'SUPER-SECRET-V2-VALUE-7766';
  const pw = (await call(`${base}/entities/Password`, 'POST', {
    title: 'رمز پنل',
    username: 'admin',
    value: secretV1,
  }, token)).data;

  // Saving unchanged secret value should NOT record a value change
  const logsBeforeSameSecret = (await call(`${base}/entities/ActivityLog?sort=-created_date`, 'GET', undefined, token)).data.length;
  await call(`${base}/entities/Password/${pw.id}`, 'PUT', { value: secretV1 }, token);
  const logsAfterSameSecret = (await call(`${base}/entities/ActivityLog?sort=-created_date`, 'GET', undefined, token)).data.length;
  assert.equal(logsAfterSameSecret, logsBeforeSameSecret, 'unchanged vault secret must not trigger value diff');

  // Updating secret value must log redacted entry with zero secret leak
  await call(`${base}/entities/Password/${pw.id}`, 'PUT', { value: secretV2, username: 'root' }, token);
  logs = (await call(`${base}/entities/ActivityLog?sort=-created_date`, 'GET', undefined, token)).data;
  const pwUpdate = logs.find((l) => l.entity_id === pw.id && l.action === 'update');
  assert.ok(pwUpdate);
  const rawLogJson = JSON.stringify(pwUpdate);
  assert.doesNotMatch(rawLogJson, new RegExp(secretV1));
  assert.doesNotMatch(rawLogJson, new RegExp(secretV2));
  assert.doesNotMatch(rawLogJson, /enc:v1:/);
  const valueChange = pwUpdate.changes.find((c) => c.field === 'value');
  assert.ok(valueChange);
  assert.equal(valueChange.redacted, true);
  assert.equal(valueChange.label, 'مقدار محرمانه');
  assert.equal(valueChange.from, undefined);
  assert.equal(valueChange.to, undefined);
});

test('UploadFile enforces strict MIME allowlist, magic bytes, and 3MB size limit', async () => {
  const login = await call(`${base}/auth/login`, 'POST', {
    email: process.env.STUDIO_ADMIN_EMAIL,
    password: process.env.STUDIO_ADMIN_PASSWORD,
  });
  const token = login.data.access_token;

  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
  const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  const webpBytes = Buffer.from('RIFF\x24\x00\x00\x00WEBPVP8 ');
  const pdfBytes = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n');

  const okPng = await uploadBytes(token, pngBytes, 'image/png', 'r.png');
  assert.equal(okPng.status, 200);
  assert.match(okPng.data.file_url, /^\/api\/files\/[0-9a-f-]+\.png$/i);

  const okJpg = await uploadBytes(token, jpegBytes, 'image/jpeg', 'r.jpg');
  assert.equal(okJpg.status, 200);
  assert.match(okJpg.data.file_url, /^\/api\/files\/[0-9a-f-]+\.jpg$/i);

  const okWebp = await uploadBytes(token, webpBytes, 'image/webp', 'r.webp');
  assert.equal(okWebp.status, 200);
  assert.match(okWebp.data.file_url, /^\/api\/files\/[0-9a-f-]+\.webp$/i);

  const okPdf = await uploadBytes(token, pdfBytes, 'application/pdf', 'r.pdf');
  assert.equal(okPdf.status, 200);
  assert.match(okPdf.data.file_url, /^\/api\/files\/[0-9a-f-]+\.pdf$/i);

  // Disallowed MIME types rejected
  const badSvg = await uploadBytes(token, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), 'image/svg+xml', 'x.svg');
  assert.equal(badSvg.status, 400);

  const badHtml = await uploadBytes(token, Buffer.from('<script>alert(1)</script>'), 'text/html', 'x.html');
  assert.equal(badHtml.status, 400);

  const badTxt = await uploadBytes(token, Buffer.from('plain text'), 'text/plain', 'x.txt');
  assert.equal(badTxt.status, 400);

  // Spoofed MIME (HTML disguised as image/png) rejected via magic bytes check
  const fakePng = await uploadBytes(token, Buffer.from('<html>not a png</html>'), 'image/png', 'fake.png');
  assert.equal(fakePng.status, 400);

  // Oversized file (>3MB) rejected with accurate error message
  const bigPng = Buffer.alloc(3 * 1024 * 1024 + 100);
  Buffer.from(pngBytes).copy(bigPng, 0);
  const tooBig = await uploadBytes(token, bigPng, 'image/png', 'big.png');
  assert.equal(tooBig.status, 413);
  assert.doesNotMatch(String(tooBig.data.message || ''), /profile image/i);
});
