'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.ADMIN_PASSWORD = 'temp-pass-123';
const { createApp } = require('../server');

test('الحسابات والصلاحيات من أولها لآخرها', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hesabat-'));
  const server = createApp(path.join(dir, 't.db'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.close(); server.closeAllConnections(); fs.rmSync(dir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}`;

  const client = () => {
    let cookie = '';
    return async (method, url, body, expect = 200, headers = { 'X-App': '1' }) => {
      const res = await fetch(base + '/api' + url, { method, headers: { ...headers, cookie }, body: body && JSON.stringify(body) });
      cookie = res.headers.get('set-cookie')?.split(';')[0] ?? cookie;
      const data = res.headers.get('content-type').includes('json') ? await res.json() : await res.arrayBuffer();
      assert.equal(res.status, expect, `${method} ${url} → ${res.status} ${data.error || ''}`);
      return data;
    };
  };

  const admin = client();
  await admin('GET', '/summary', null, 401);
  await admin('POST', '/login', { username: 'admin', password: 'wrong' }, 401);
  await admin('POST', '/login', { username: 'admin', password: 'temp-pass-123' });
  await admin('GET', '/summary', null, 403); // لازم يغير كلمة السر
  await admin('POST', '/password', { current: 'temp-pass-123', next: 'new-pass-456' });
  await admin('POST', '/parties', { name: 'x', type: 'client' }, 403, {}); // CSRF

  const a = (await admin('POST', '/parties', { name: 'تاجر أ', type: 'trader', opening_egp: 100 })).id;
  const b = (await admin('POST', '/parties', { name: 'تاجر ب', type: 'client' })).id;
  const entry = (kind, amount, party_id, date = '2026-12-10', currency = 'EGP') => ({ date, kind, amount, party_id, currency, description: kind, internal: 'سر' });
  await admin('POST', '/entries', entry('goods', 1000.10, a, '2026-12-01'));
  await admin('POST', '/entries', entry('freight', 200.20, a));
  await admin('POST', '/entries', entry('expense', 50, null));
  const receipt = (await admin('POST', '/entries', entry('receipt', 500, a))).id;
  await admin('POST', '/entries', entry('receipt', -5, a), 400);
  await admin('POST', '/entries', entry('goods', 5, a, '2026-02-30'), 400);
  await admin('POST', '/entries', entry('goods', 5, a, '2026-12-01', 'USD'), 400);
  await admin('POST', '/shipments', { date: '2026-12-05', name: 'أول جرار', direction: 'sale', party_id: a, lines: [{ item: 'معلبات', qty: 1000, price: 3.475 }] });
  await admin('POST', '/entries', entry('receipt', 1475, a, '2026-12-06', 'USD'));

  let s = await admin('GET', '/summary');
  assert.equal(s.egp.outgoing, 125030);
  assert.equal(s.egp.remaining, 75030);
  assert.equal(s.usd.due_to_us, 200000);

  let st = await admin('GET', `/statement/${a}?from=2026-12-02&to=2026-12-31`);
  assert.equal(st.EGP.opening, 110010);
  assert.equal(st.EGP.balance, 80030);
  assert.equal(st.USD.balance, 200000);

  // الإلغاء يشيل المبلغ من الحسابات، وممنوع تعديل الملغي
  await admin('POST', `/entries/${receipt}/void`, {}, 400);
  await admin('POST', `/entries/${receipt}/void`, { reason: 'غلط' });
  assert.equal((await admin('GET', '/summary')).egp.receipt, 0);
  await admin('PUT', `/entries/${receipt}`, entry('receipt', 1, a), 409);

  // المخزن مينزلش تحت الصفر
  await admin('POST', '/stock', { date: '2026-12-01', item: 'سكر', kind: 'in', qty: 10 });
  await admin('POST', '/stock', { date: '2026-12-02', item: 'سكر', kind: 'out', qty: 11 }, 400);
  assert.equal((await admin('GET', '/stock')).length, 1);

  // موظف: مشاهدة في البضاعة، تعديل في النولون، ومفيش غير كده
  const staffId = (await admin('POST', '/users', { username: 'staff', name: 'موظف', role: 'staff', password: 'staff-temp-1', perms: { goods: 'view', freight: 'edit' } })).id;
  const staff = client();
  await staff('POST', '/login', { username: 'staff', password: 'staff-temp-1' });
  await staff('POST', '/password', { current: 'staff-temp-1', next: 'staff-pass-2' });
  assert.deepEqual([...new Set((await staff('GET', '/entries')).map((e) => e.kind))].sort(), ['freight', 'goods']);
  await staff('POST', '/entries', entry('goods', 1, a), 403);
  await staff('POST', '/entries', entry('freight', 1, a));
  await staff('POST', '/entries', entry('receipt', 1, a), 403);
  for (const url of ['/summary', '/parties', '/users', '/audit', '/backup', `/statement/${a}`, '/custody']) await staff('GET', url, null, 403);
  // صلاحية البضائع بتشوف فواتير الجنيه بس، مش فواتير الدولار
  assert.ok((await staff('GET', '/shipments')).every((x) => x.currency === 'EGP'));
  // ميقدرش يحول نولون لتحصيل
  const fr = (await staff('GET', '/entries')).find((e) => e.kind === 'freight');
  await staff('PUT', `/entries/${fr.id}`, entry('receipt', 1, a), 403);

  // البحث: كل حساب يلاقي اللي مسموحله بس
  const find = async (who, q) => (await who('GET', '/search?q=' + encodeURIComponent(q))).groups;
  assert.ok((await find(admin, 'تاجر')).some((g) => g.key === 'parties' && g.total === 2));
  assert.ok((await find(admin, 'سكر')).some((g) => g.key === 'stock'));
  assert.ok((await find(admin, '1,000.10')).some((g) => g.key === 'entries'));
  assert.deepEqual((await find(staff, 'تاجر')).map((g) => g.key), ['entries']);
  assert.deepEqual(await find(staff, 'receipt'), []);
  assert.deepEqual(await find(staff, 'سكر'), []);
  assert.deepEqual(await find(admin, ''), []);

  // العميل: كشف حسابه هو بس، من غير الملاحظات الداخلية
  await admin('POST', '/users', { username: 'trader-b', name: 'تاجر ب', role: 'party', party_id: b, password: 'party-temp-1' });
  const party = client();
  await party('POST', '/login', { username: 'trader-b', password: 'party-temp-1' });
  await party('POST', '/password', { current: 'party-temp-1', next: 'party-pass-2' });
  const mine = await party('GET', `/my-statement?party_id=${a}`);
  assert.equal(mine.party.id, b);
  assert.equal(mine.EGP.rows.length, 0);
  assert.ok(!JSON.stringify(mine).includes('سر'));
  for (const url of [`/statement/${a}`, '/entries', '/parties', '/party-names', '/summary']) await party('GET', url, null, 403);
  await party('POST', '/entries', entry('receipt', 1, b), 403);
  assert.deepEqual(await find(party, 'تاجر أ'), []);
  assert.deepEqual(await find(party, 'goods'), []);
  assert.deepEqual(await find(party, 'سر'), []);

  // إيقاف الحساب يطرده فوراً
  await admin('PUT', `/users/${staffId}`, { username: 'staff', name: 'موظف', role: 'staff', active: false });
  await staff('GET', '/me', null, 401);

  assert.ok((await admin('GET', '/audit')).length > 8);
  assert.ok((await admin('GET', '/backup')).byteLength > 1000);

  // قفل بعد 5 محاولات غلط
  const bad = client();
  for (let i = 0; i < 5; i++) await bad('POST', '/login', { username: 'trader-b', password: 'no' }, 401);
  await bad('POST', '/login', { username: 'trader-b', password: 'party-pass-2' }, 429);
});
