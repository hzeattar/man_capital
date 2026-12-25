'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('العمال من أول الإضافة لحد الحذف النهائي والمساعد', async () => {
  process.env.ADMIN_PASSWORD = 'admin-pass-123';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'w-'));
  const { createApp } = require('../server');
  const server = createApp(path.join(dir, 't.db'));
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  let cookie = '';
  const call = async (p, method = 'GET', body, expect = 200) => {
    const res = await fetch(base + p, { method, headers: { 'X-App': '1', 'Content-Type': 'application/json', cookie }, body: body && JSON.stringify(body) });
    cookie = res.headers.get('set-cookie')?.split(';')[0] || cookie;
    const data = await res.json();
    assert.strictEqual(res.status, expect, `${method} ${p} → ${res.status} ${data.error || ''}`);
    return data;
  };
  await call('/login', 'POST', { username: 'admin', password: 'admin-pass-123' });
  await call('/password', 'POST', { current: 'admin-pass-123', next: 'admin-pass-456' });

  const { id } = await call('/workers', 'POST', { name: 'محمد', category: 'seasonal', pay: 'daily', rate: 200, overtime_rate: 30 });
  await call('/attendance/bulk', 'POST', { date: '2026-12-20', rows: [{ worker_id: id, status: 'present', check_in: '08:00', overtime: 2 }] });
  await call('/attendance', 'POST', { worker_id: id, date: '2026-12-20', status: 'present', check_in: '08:00', check_out: '16:00', overtime: 2 });
  await call('/worker-payments', 'POST', { worker_id: id, date: '2026-12-21', kind: 'advance', amount: 100 });
  let d = await call('/workers/' + id);
  assert.strictEqual(d.attendance.length, 1);
  assert.strictEqual(d.total.balance, 16000);
  // تغيير الأجر مبيغيرش اللي اتسجل
  await call('/workers/' + id, 'PUT', { name: 'محمد', category: 'seasonal', pay: 'daily', rate: 500 });
  assert.strictEqual((await call('/workers/' + id)).total.balance, 16000);
  assert.strictEqual((await call('/profit')).wages, 26000);
  await call(`/workers/${id}/delete`, 'POST', {}, 409);

  const att = d.attendance[0].id;
  await call(`/attendance/${att}/void`, 'POST', { reason: 'غلط' });
  assert.strictEqual((await call('/trash')).length, 1);
  await call(`/trash/attendance/${att}/restore`, 'POST');
  assert.strictEqual((await call('/workers/' + id)).total.balance, 16000);
  await call(`/trash/attendance/${att}/delete`, 'POST', {}, 409);
  await call(`/attendance/${att}/void`, 'POST', { reason: 'غلط' });
  await call(`/trash/attendance/${att}/delete`, 'POST');
  assert.strictEqual((await call('/trash')).length, 0);
  await call('/trash/users/1/delete', 'POST', {}, 404);
  assert.ok((await call('/search?q=' + encodeURIComponent('محمد'))).groups.some((g) => g.key === 'workers'));
  assert.ok(fs.readdirSync(path.join(dir, 'backups')).length === 1);

  const actions = require('../actions');
  const db = new (require('node:sqlite').DatabaseSync)(path.join(dir, 't.db'));
  const c = { all: (q, ...a) => db.prepare(q).all(...a), get: (q, ...a) => db.prepare(q).get(...a), can: () => true, sectionOf: () => 'goods' };
  const built = actions.build(c, { role: 'admin' }, [
    { op: 'create', type: 'attendance', data: { worker: 'محمد', check_in: '09:00' } },
    { op: 'create', type: 'worker_payment', data: { worker: 'محمد', kind: 'pay', amount: 50 } },
    { op: 'update', type: 'worker', id, data: { rate: 250 } },
  ]);
  assert.deepStrictEqual(built.errors, []);
  for (const a of built.actions) await call(a.path, a.method, a.body);
  assert.strictEqual((await call('/workers/' + id)).worker.rate, 25000);
  db.close();
  server.close();
});

test('استرجاع نسخة فيها عمال وحضور', async () => {
  const { createApp } = require('../server');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r-'));
  const server = createApp(path.join(dir, 't.db'));
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  let cookie = '';
  const call = async (p, method = 'GET', body, raw) => {
    const res = await fetch(base + p, { method, headers: { 'X-App': '1', 'Content-Type': raw ? 'application/octet-stream' : 'application/json', cookie }, body: raw || (body && JSON.stringify(body)) });
    cookie = res.headers.get('set-cookie')?.split(';')[0] || cookie;
    assert.strictEqual(res.status, 200, `${method} ${p} → ${res.status}`);
    return res.headers.get('content-type').includes('json') ? res.json() : Buffer.from(await res.arrayBuffer());
  };
  await call('/login', 'POST', { username: 'admin', password: 'admin-pass-123' });
  await call('/password', 'POST', { current: 'admin-pass-123', next: 'admin-pass-456' });
  const { id } = await call('/workers', 'POST', { name: 'سيد', category: 'trip', pay: 'trip', rate: 100 });
  await call('/attendance', 'POST', { worker_id: id, date: '2026-12-01', status: 'present', trips: 2 });
  await call('/worker-payments', 'POST', { worker_id: id, date: '2026-12-01', kind: 'pay', amount: 50 });
  const backup = await call('/backup');
  await call('/restore', 'POST', null, backup);
  await call('/login', 'POST', { username: 'admin', password: 'admin-pass-456' });
  assert.strictEqual((await call('/workers/' + id)).total.balance, 15000);
  server.close();
});
