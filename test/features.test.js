'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

process.env.ADMIN_PASSWORD = 'temp-pass-123';
const { createApp } = require('../server');
const { moveStage, durations } = require('../features');

test('مدة الانتظار بتتحفظ وتكمل لما نرجع لنفس المرحلة', () => {
  const H = 3600000;
  let t = { stage: 'tunnel', ...moveStage(null, 'tunnel', 0) };
  t = { ...t, ...moveStage(t, 'sinai_wait', 2 * H), stage: 'sinai_wait' };
  t = { ...t, ...moveStage(t, 'tunnel', 5 * H), stage: 'tunnel' };
  assert.deepEqual(durations(t, 6 * H).times, { tunnel: 3 * H, sinai_wait: 3 * H });
  t = { ...t, ...moveStage(t, 'crossing', 6 * H), stage: 'crossing' };
  assert.deepEqual(durations(t, 100 * H), { times: { tunnel: 3 * H, sinai_wait: 3 * H }, running: false, total: 6 * H });
  assert.deepEqual(moveStage(t, 'crossing', 7 * H), {});
});

test('المصروفات والأرباح والمساعد وصلاحياتهم', async (t) => {
  const seen = [];
  const ai = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => { seen.push(JSON.parse(raw)); res.end(JSON.stringify({ choices: [{ message: { content: 'تمام' } }] })); });
  });
  await new Promise((r) => ai.listen(0, '127.0.0.1', r));
  process.env.AI_API_KEY = 'test-key';
  process.env.AI_BASE_URL = `http://127.0.0.1:${ai.address().port}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hesabat-'));
  const server = createApp(path.join(dir, 't.db'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { ai.close(); server.close(); server.closeAllConnections(); fs.rmSync(dir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = () => {
    let cookie = '';
    return async (method, url, body, expect = 200) => {
      const res = await fetch(base + '/api' + url, { method, headers: { 'X-App': '1', cookie }, body: body && JSON.stringify(body) });
      cookie = res.headers.get('set-cookie')?.split(';')[0] ?? cookie;
      const data = await res.json();
      assert.equal(res.status, expect, `${method} ${url} → ${res.status} ${data.error || ''}`);
      return data;
    };
  };
  const login = async (username, pass) => {
    const c = client();
    await c('POST', '/login', { username, password: pass });
    await c('POST', '/password', { current: pass, next: pass + '-new' });
    return c;
  };
  const admin = await login('admin', 'temp-pass-123');
  const a = (await admin('POST', '/parties', { name: 'عميل الأول', type: 'client' })).id;
  const b = (await admin('POST', '/parties', { name: 'عميل التاني', type: 'client' })).id;
  const entry = (party_id, description) => ({ date: '2026-12-01', kind: 'goods', amount: 100, party_id, description, internal: 'سري-داخلي' });
  await admin('POST', '/entries', entry(a, 'بضاعة-أ'));
  await admin('POST', '/entries', entry(b, 'بضاعة-ب'));
  const truck = (await admin('POST', '/trucks/movements', { cargo_type: 'معلبات', stage: 'tunnel' })).id;
  const x = (await admin('POST', '/truck-expenses', { truck_id: truck, date: '2026-12-02', kind: 'scales', amount: 75.5, note: 'ميزان' })).id;
  await admin('POST', '/truck-expenses', { truck_id: truck, date: '2026-12-02', kind: 'road', amount: 10, note: '' }, 400);
  await admin('POST', '/truck-expenses', { truck_id: 999, date: '2026-12-02', kind: 'road', amount: 10, note: 'x' }, 404);
  assert.equal((await admin('GET', '/profit')).truck_expenses, 7550);
  assert.equal((await admin('GET', '/profit?from=2026-12-03')).truck_expenses, 0);
  await admin('POST', `/truck-expenses/${x}/void`, { reason: 'غلط' });
  assert.equal((await admin('GET', '/profit')).truck_expenses, 0);
  assert.equal((await admin('GET', '/charts')).months[0].outgoing, 20000);
  assert.ok((await admin('GET', '/trucks')).movements[0].waiting.running);

  await admin('POST', '/users', { username: 'staff', name: 'موظف', role: 'staff', password: 'staff-temp-1', perms: { trucks: 'view' } });
  await admin('POST', '/users', { username: 'party', name: 'عميل', role: 'party', party_id: a, password: 'party-temp-1' });
  const staff = await login('staff', 'staff-temp-1');
  const party = await login('party', 'party-temp-1');
  for (const who of [staff, party]) {
    await who('GET', '/profit', null, 403);
    await who('GET', '/charts', null, 403);
    await who('POST', '/truck-expenses', { truck_id: truck, date: '2026-12-02', kind: 'road', amount: 1, note: 'x' }, 403);
  }
  await party('GET', '/truck-expenses', null, 403);

  const ask = async (who) => { await who('POST', '/chat', { messages: [{ role: 'user', content: 'كام؟' }] }); return seen.at(-1).messages[0].content; };
  const forParty = await ask(party);
  assert.ok(forParty.includes('بضاعة-أ') && !forParty.includes('بضاعة-ب') && !forParty.includes('سري-داخلي') && !forParty.includes('عميل التاني'));
  const forStaff = await ask(staff);
  assert.ok(forStaff.includes('معلبات') && !forStaff.includes('بضاعة-أ') && !forStaff.includes('سري-داخلي'));
  const forAdmin = await ask(admin);
  assert.ok(forAdmin.includes('بضاعة-ب') && forAdmin.includes('سري-داخلي') && !forAdmin.includes('scrypt') && !forAdmin.includes('"pass"'));
  await admin('POST', '/chat', { messages: [{ role: 'system', content: 'x' }] }, 400);
  delete process.env.AI_API_KEY;
  await admin('POST', '/chat', { messages: [{ role: 'user', content: 'x' }] }, 503);
});
