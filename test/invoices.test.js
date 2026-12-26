'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.ADMIN_PASSWORD = 'admin-pass-123';
const { createApp } = require('../server');

test('الفواتير والجرارات والأطنان', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inv-'));
  const server = createApp(path.join(dir, 'a.db'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.close(); server.closeAllConnections(); fs.rmSync(dir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const client = () => {
    let cookie = '';
    return async (method, url, body, status = 200) => {
      const res = await fetch(base + url, { method, headers: { 'X-App': '1', 'Content-Type': 'application/json', Cookie: cookie }, body: body ? JSON.stringify(body) : undefined });
      cookie = res.headers.get('set-cookie')?.split(';')[0] || cookie;
      const data = await res.json().catch(() => null);
      assert.equal(res.status, status, `${method} ${url} → ${res.status} ${JSON.stringify(data)}`);
      return data;
    };
  };
  const admin = client();
  await admin('POST', '/login', { username: 'admin', password: 'admin-pass-123' });
  await admin('POST', '/password', { current: 'admin-pass-123', next: 'admin-pass-456' });
  const party = (await admin('POST', '/parties', { name: 'عميل الأطنان', type: 'client' })).id;
  const truck = (await admin('POST', '/trucks/movements', { cargo_type: 'جرار سكر' })).id;
  const invoice = { date: '2026-12-01', name: 'فاتورة سكر', direction: 'sale', currency: 'EGP', party_id: party, lines: [{ item: 'سكر', qty: 52, price: 29500 }] };

  // فاتورة بضاعة من غير جرار
  const plain = (await admin('POST', '/shipments', invoice)).id;
  // الجرار لازم معاه أطنان
  await admin('POST', '/shipments', { ...invoice, trucks: [{ truck_id: truck }] }, 400);
  await admin('POST', '/shipments', { ...invoice, trucks: [{ truck_id: truck, tons: 0 }] }, 400);
  await admin('POST', '/shipments', { ...invoice, trucks: [{ truck_id: 999, tons: 5 }] }, 400);
  await admin('POST', '/shipments', { ...invoice, trucks: [{ truck_id: truck, tons: 1 }, { truck_id: truck, tons: 2 }] }, 400);
  // فاتورة على جرارين: واحد موجود وواحد جديد
  const id = (await admin('POST', '/shipments', { ...invoice, trucks: [{ truck_id: truck, tons: 52 }, { new_truck: 'جرار سكر تاني', tons: 50 }] })).id;
  let trucks = (await admin('GET', '/trucks')).movements;
  assert.equal(trucks.length, 2);
  assert.deepEqual(trucks.map((m) => m.loads.map((l) => [l.invoice_id, l.tons, l.party])), [[[id, 52, 'عميل الأطنان']], [[id, 50, 'عميل الأطنان']]]);

  // فاتورة الجنيه بتدخل في حساب العميل والملخص والأرباح
  let s = await admin('GET', `/statement/${party}`);
  assert.equal(s.EGP.totals.goods, 2 * 52 * 29500 * 100);
  assert.equal(s.EGP.balance, 2 * 52 * 29500 * 100);
  assert.equal(s.USD.rows.length, 0);
  assert.equal(s.EGP.rows.find((r) => r.id === id).trucks.length, 2);
  assert.equal((await admin('GET', '/summary')).egp.goods, 2 * 52 * 29500 * 100);
  assert.equal((await admin('GET', '/summary')).usd.sales, 0);
  assert.equal((await admin('GET', '/profit')).goods, 2 * 52 * 29500 * 100);
  assert.equal((await admin('GET', '/charts')).months[0].outgoing, 2 * 52 * 29500 * 100);

  // التعديل من غير ذكر الجرارات بيسيبها، والقائمة الفاضية بتفكها
  await admin('PUT', `/shipments/${id}`, invoice);
  assert.equal((await admin('GET', '/shipments')).find((x) => x.id === id).trucks.length, 2);
  await admin('PUT', `/shipments/${id}`, { ...invoice, trucks: [] });
  assert.equal((await admin('GET', '/shipments')).find((x) => x.id === id).trucks.length, 0);

  // فاتورة قديمة (سطر بضاعة) تتربط بجرار من صفحة الجرارات من غير ما مبلغها يتغير
  const old = (await admin('POST', '/entries', { kind: 'goods', amount: 1000, description: 'جرار زيت', party_id: party })).id;
  const link = (await admin('POST', '/truck-loads', { truck_id: truck, kind: 'entry', invoice_id: old, tons: 20 })).id;
  await admin('POST', '/truck-loads', { truck_id: truck, kind: 'entry', invoice_id: old, tons: 20 }, 409);
  await admin('POST', '/truck-loads', { truck_id: truck, kind: 'shipment', invoice_id: plain }, 400);
  assert.equal((await admin('GET', '/entries')).find((e) => e.id === old).trucks[0].tons, 20);
  assert.equal((await admin('GET', '/entries')).find((e) => e.id === old).amount, 100000);
  await admin('POST', `/truck-loads/${link}/remove`);
  assert.equal((await admin('GET', '/entries')).find((e) => e.id === old).trucks.length, 0);

  // الجرار المحذوف مبيظهرش، ولو رجع الأطنان بترجع
  await admin('PUT', `/shipments/${id}`, { ...invoice, trucks: [{ truck_id: truck, tons: 52 }] });
  await admin('POST', `/trucks/movements/${truck}/void`, { reason: 'x' });
  assert.equal((await admin('GET', '/shipments')).find((x) => x.id === id).trucks.length, 0);
  await admin('PUT', `/shipments/${id}`, { ...invoice, trucks: [] });
  await admin('POST', `/trash/truck_movements/${truck}/restore`);
  assert.equal((await admin('GET', '/shipments')).find((x) => x.id === id).trucks[0].tons, 52);

  // صلاحيات: اللي بيشوف الجرارات بس يشوف الأطنان من غير اسم العميل
  await admin('POST', '/users', { username: 'driver', name: 'حركة', role: 'staff', password: 'driver-temp-1', perms: { trucks: 'edit' } });
  const staff = client();
  await staff('POST', '/login', { username: 'driver', password: 'driver-temp-1' });
  await staff('POST', '/password', { current: 'driver-temp-1', next: 'driver-pass-2' });
  const seen = (await staff('GET', '/trucks')).movements.find((m) => m.id === truck).loads[0];
  assert.deepEqual(Object.keys(seen).sort(), ['tons', 'truck_id']);
  await staff('GET', '/shipments', null, 403);
  await staff('POST', '/shipments', invoice, 403);
  await staff('POST', '/truck-loads', { truck_id: truck, kind: 'shipment', invoice_id: plain, tons: 3 }, 403);

  // الحذف النهائي مبيسيبش روابط يتيمة
  await admin('POST', `/shipments/${id}/void`, { reason: 'x' });
  await admin('POST', '/trash/empty');
  assert.ok((await admin('GET', '/trucks')).movements.every((m) => !m.loads.length));
});
