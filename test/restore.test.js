'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.ADMIN_PASSWORD = 'temp-pass-123';
const { createApp } = require('../server');

const cleanup = require('./cleanup');
async function start(servers, dir, name) {
  const server = createApp(path.join(dir, name));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  servers.push(server);
  const base = `http://127.0.0.1:${server.address().port}/api`;
  let cookie = '';
  const call = async (method, url, body, expect = 200) => {
    const raw = Buffer.isBuffer(body);
    const res = await fetch(base + url, { method, headers: { 'X-App': '1', cookie }, body: raw ? body : body && JSON.stringify(body) });
    cookie = res.headers.get('set-cookie')?.split(';')[0] ?? cookie;
    const data = res.headers.get('content-type').includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer());
    assert.equal(res.status, expect, `${method} ${url} → ${res.status} ${data.error || ''}`);
    return data;
  };
  await call('POST', '/login', { username: 'admin', password: 'temp-pass-123' });
  return call;
}

test('استرجاع النسخة الاحتياطية', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hesabat-'));
  const servers = [];
  t.after(() => cleanup(dir, ...servers));

  const old = await start(servers, dir, 'old.db');
  await old('POST', '/password', { current: 'temp-pass-123', next: 'from-backup-1' });
  const party = (await old('POST', '/parties', { name: 'تاجر', type: 'client' })).id;
  await old('POST', '/entries', { date: '2026-12-01', kind: 'goods', currency: 'EGP', amount: 10, party_id: party, description: 'بضاعة' });
  const backup = await old('GET', '/backup');

  const fresh = await start(servers, dir, 'new.db');
  await fresh('POST', '/password', { current: 'temp-pass-123', next: 'server-pass-1' });
  await fresh('POST', '/parties', { name: 'هيتمسح', type: 'client' });
  await fresh('POST', '/restore', Buffer.from('not a database'), 400);
  assert.equal((await fresh('GET', '/parties')).length, 1);

  const { counts } = await fresh('POST', '/restore', backup);
  assert.equal(counts.entries, 1);
  await fresh('GET', '/me', null, 401); // الجلسات اتلغت
  await fresh('POST', '/login', { username: 'admin', password: 'server-pass-1' }, 401);
  await fresh('POST', '/login', { username: 'admin', password: 'from-backup-1' });
  assert.deepEqual((await fresh('GET', '/parties')).map((p) => p.name), ['تاجر']);
  assert.ok(fs.readdirSync(dir).some((f) => f.startsWith('new.db.before-restore-')));
  assert.ok(!fs.readdirSync(dir).some((f) => f.startsWith('new.db.restore-')));
});

test('البنود من غير تاريخ بتتحسب في الأرباح وبتتذكر جنب الرسم', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hesabat-'));
  const servers = [];
  t.after(() => cleanup(dir, ...servers));
  const call = await start(servers, dir, 'u.db');
  await call('POST', '/password', { current: 'temp-pass-123', next: 'new-pass-456' });
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(dir, 'u.db')); // الاستيراد من الإكسيل بيكتب تاريخ فاضي
  db.exec("INSERT INTO entries (date,kind,currency,amount,description,created_by) VALUES ('','goods','EGP',5000,'x',1)");
  db.close();
  assert.equal((await call('GET', '/profit?from=&to=')).goods, 5000);
  assert.equal((await call('GET', '/profit?from=2026-01-01')).goods, 0);
  assert.equal((await call('GET', '/charts')).undated.outgoing, 5000);
});
