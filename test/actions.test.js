'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

process.env.ADMIN_PASSWORD = 'temp-pass-123';
const { createApp } = require('../server');

test('المساعد بيقترح العمليات بالصلاحيات، ومبينفذش غير بالتأكيد', async (t) => {
  let answer = '';
  const ai = http.createServer((req, res) => { req.resume(); req.on('end', () => res.end(JSON.stringify({ choices: [{ message: { content: answer } }] }))); });
  await new Promise((r) => ai.listen(0, '127.0.0.1', r));
  process.env.AI_API_KEY = 'test-key';
  process.env.AI_BASE_URL = `http://127.0.0.1:${ai.address().port}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hesabat-'));
  const server = createApp(path.join(dir, 't.db'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { ai.close(); server.close(); server.closeAllConnections(); fs.rmSync(dir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = async (username, pass) => {
    let cookie = '';
    const call = async (method, url, body, expect = 200) => {
      const res = await fetch(base + '/api' + url, { method, headers: { 'X-App': '1', cookie }, body: body && JSON.stringify(body) });
      cookie = res.headers.get('set-cookie')?.split(';')[0] ?? cookie;
      const data = await res.json();
      assert.equal(res.status, expect, `${method} ${url} → ${res.status} ${data.error || ''}`);
      return data;
    };
    await call('POST', '/login', { username, password: pass });
    await call('POST', '/password', { current: pass, next: pass + '-new' });
    return call;
  };
  const admin = await login('admin', 'temp-pass-123');
  const party = (await admin('POST', '/parties', { name: 'أحمد', type: 'client' })).id;
  const ask = async (who, ops) => {
    answer = 'تمام\n```action\n' + JSON.stringify(ops) + '\n```';
    return { actions: [], ...await who('POST', '/chat', { messages: [{ role: 'user', content: 'نفذ' }] }) };
  };
  const run = (who, a, expect) => who(a.method, a.path, a.body, expect);

  // إضافة: اقتراح بس، ومفيش حاجة بتتسجل قبل التأكيد
  let r = await ask(admin, [{ op: 'create', type: 'entry', data: { kind: 'goods', amount: '5,000', party: 'احمد', description: 'سكر' } }]);
  assert.equal(r.reply, 'تمام');
  assert.equal(r.actions.length, 1);
  assert.equal((await admin('GET', '/entries')).length, 0);
  await run(admin, r.actions[0]);
  let [e] = await admin('GET', '/entries');
  assert.deepEqual([e.amount, e.party_id, e.description], [500000, party, 'سكر']);

  // تعديل حقل واحد بيسيب الباقي زي ما هو
  r = await ask(admin, [{ op: 'update', type: 'entry', id: e.id, data: { amount: 6000 } }]);
  assert.match(r.actions[0].lines.join(), /5,000 ← 6,000/);
  await run(admin, r.actions[0]);
  [e] = await admin('GET', '/entries');
  assert.deepEqual([e.amount, e.party_id, e.description], [600000, party, 'سكر']);

  r = await ask(admin, [{ op: 'create', type: 'truck', data: { cargo_type: 'جرار دقيق', stage: 'tunnel' } }]);
  await run(admin, r.actions[0]);

  r = await ask(admin, [{ op: 'void', type: 'entry', id: e.id, reason: 'غلط' }]);
  await run(admin, r.actions[0]);
  assert.equal((await admin('GET', '/entries'))[0].voided, 'غلط');

  // ممنوعات: نوع مش مدعوم، وسطر مش موجود، وعميل مش موجود
  r = await ask(admin, [{ op: 'create', type: 'users', data: { username: 'x' } }, { op: 'update', type: 'entry', id: 999, data: { amount: 1 } },
    { op: 'create', type: 'entry', data: { kind: 'goods', amount: 1, party: 'مجهول', description: 'x' } }]);
  assert.equal(r.actions.length, 0);

  // موظف يعدل العملاء من غير صلاحية التقارير: رصيد أول المدة ميظهرش في الاقتراح
  await admin('PUT', '/parties/' + party, { name: 'أحمد', type: 'client', opening_egp: 7777 });
  await admin('POST', '/users', { username: 'editor', name: 'e', role: 'staff', perms: { parties: 'edit' }, password: 'temp-pass-000' });
  const editor = await login('editor', 'temp-pass-000');
  r = await ask(editor, [{ op: 'update', type: 'party', id: party, data: { phone: '0100' } }]);
  assert.doesNotMatch(JSON.stringify(r), /7777|opening/);
  await run(editor, r.actions[0]);
  assert.equal((await admin('GET', '/parties'))[0].opening_egp, 777700);

  // موظف للمشاهدة بس، وعميل: مفيش أي اقتراح تعديل
  await admin('POST', '/users', { username: 'viewer', name: 'v', role: 'staff', perms: { goods: 'view' }, password: 'temp-pass-456' });
  await admin('POST', '/users', { username: 'client1', name: 'c', role: 'party', party_id: party, password: 'temp-pass-789' });
  for (const [name, pass] of [['viewer', 'temp-pass-456'], ['client1', 'temp-pass-789']]) {
    const who = await login(name, pass);
    r = await ask(who, [{ op: 'create', type: 'entry', data: { kind: 'goods', amount: 1, description: 'x' } }]);
    assert.equal(r.actions.length, 0, name);
    await who('POST', '/entries', { kind: 'goods', amount: 1, description: 'x' }, 403);
  }
});
