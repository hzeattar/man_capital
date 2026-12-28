'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.ADMIN_PASSWORD = 'admin-pass-123';
const { createApp } = require('../server');

test('تحميل الأصناف والمخزن والعهدة', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'load-'));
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
  const party = (await admin('POST', '/parties', { name: 'عميل التحميل', type: 'client' })).id;
  const truck = (await admin('POST', '/trucks/movements', { cargo_type: 'جرار مشكل' })).id;
  const head = { date: '2026-12-01', name: 'رز وسكر', direction: 'sale', currency: 'EGP', party_id: party };
  const id = (await admin('POST', '/shipments', { ...head, lines: [{ item: 'رز', qty: 10, price: 100, unit: 'طن' }, { item: 'سكر', qty: 100, price: 50, unit: 'شيكارة', unit_weight: 50 }] })).id;
  const invoice = async () => (await admin('GET', '/shipments')).find((s) => s.id === id);
  let [rice, sugar] = (await invoice()).lines;
  assert.deepEqual([rice.unit_weight, sugar.unit_weight, rice.remaining, sugar.remaining], [1000, 50, 10, 100]);
  const balance = async () => (await admin('GET', '/parties')).find((p) => p.id === party).balance_egp;
  const owed = await balance();

  await admin('POST', '/truck-load', { truck_id: truck, shipment_id: id, items: [{ line_id: rice.id, qty: 11 }] }, 400);
  await admin('POST', '/truck-load', { truck_id: truck, shipment_id: id, items: [{ line_id: rice.id, qty: 6 }, { line_id: sugar.id, qty: 80 }] });
  let m = (await admin('GET', '/trucks')).movements[0];
  assert.equal(m.loads[0].tons, 10); // 6 طن رز + 80 × 50 كيلو
  [rice, sugar] = (await invoice()).lines;
  assert.deepEqual([rice.remaining, sugar.remaining], [4, 20]);

  // تعديل الفاتورة ميمسحش التحميل، وميخليش الكمية أقل من المحمل
  const lines = (await invoice()).lines;
  await admin('PUT', '/shipments/' + id, { ...head, notes: 'تعديل', lines, trucks: [{ truck_id: truck, tons: 10 }] });
  assert.equal((await invoice()).lines[0].remaining, 4);
  await admin('PUT', '/shipments/' + id, { ...head, lines: [{ ...lines[0], qty: 5 }, lines[1]] }, 400);
  await admin('PUT', '/shipments/' + id, { ...head, lines: [lines[1]] }, 400);
  // من غير أرقام السطور (المساعد) بنطابق بالاسم
  await admin('PUT', '/shipments/' + id, { ...head, lines: lines.map(({ id: _, ...l }) => l) });
  assert.equal((await invoice()).lines[0].remaining, 4);

  // الباقي للمخزن باسم العميل، ورصيده مبيتغيرش
  await admin('POST', `/shipments/${id}/to-stock`);
  await admin('POST', `/shipments/${id}/to-stock`, null, 400);
  assert.equal(await balance(), owed);
  let stock = await admin('GET', '/stock-balances');
  assert.deepEqual(stock.map((s) => [s.item, s.qty, s.party]).sort(), [['رز', 4, 'عميل التحميل'], ['سكر', 20, 'عميل التحميل']].sort());
  await admin('POST', `/shipments/${id}/void`, { reason: 'x' }, 400);

  // جرار تاني من المخزن
  const from = { item: 'رز', unit: 'طن', party_id: party };
  await admin('POST', '/truck-load', { new_truck: 'جرار من المخزن', stock: [{ ...from, qty: 5 }] }, 400);
  assert.equal((await admin('GET', '/trucks')).movements.length, 1); // الفشل ميسيبش جرار فاضي
  const second = (await admin('POST', '/truck-load', { new_truck: 'جرار من المخزن', stock: [{ ...from, qty: 3 }] })).truck_id;
  const riceLeft = async () => (await admin('GET', '/stock-balances')).find((s) => s.item === 'رز')?.qty || 0;
  assert.equal(await riceLeft(), 1);
  // حذف الجرار بيرجع البضاعة، واسترجاعه بيخصمها تاني
  await admin('POST', `/trucks/movements/${second}/void`, { reason: 'x' });
  assert.equal(await riceLeft(), 4);
  await admin('POST', `/trash/truck_movements/${second}/restore`);
  assert.equal(await riceLeft(), 1);
  // لو البضاعة اتصرفت في الوقت ده، الاسترجاع بيترفض
  await admin('POST', `/trucks/movements/${second}/void`, { reason: 'x' });
  const manual = (await admin('POST', '/stock', { date: '2026-12-02', item: 'رز', unit: 'طن', kind: 'out', qty: 4, party_id: party })).id;
  await admin('POST', `/trash/truck_movements/${second}/restore`, null, 400);
  await admin('POST', `/stock/${manual}/void`, { reason: 'x' });
  // حذف الحركة المترحلة بيرجع الكمية للفاتورة
  const moved = (await admin('GET', '/stock')).find((s) => s.source_line_id && s.item === 'سكر');
  await admin('PUT', '/stock/' + moved.id, moved, 400);
  await admin('POST', `/stock/${moved.id}/void`, { reason: 'x' });
  assert.equal((await invoice()).lines[1].remaining, 20);

  // العهدة على عميل: تظهر في كشفه ومبتغيرش رصيده
  await admin('POST', '/custody', { date: '2026-12-02', kind: 'transfer', amount: 500, description: 'عهدة للعميل', party_id: party });
  const st = await admin('GET', '/statement/' + party);
  assert.deepEqual(st.custody.map((c) => c.amount), [50000]);
  assert.equal(await balance(), owed);
  await admin('POST', '/users', { username: 'cust', name: 'العميل', role: 'party', party_id: party, password: 'temp-pass-123' });
  const cust = client();
  await cust('POST', '/login', { username: 'cust', password: 'temp-pass-123' });
  await cust('POST', '/password', { current: 'temp-pass-123', next: 'temp-pass-456' });
  assert.equal((await cust('GET', '/my-statement')).custody.length, 1);
  await cust('GET', '/stock-balances', null, 403);
  await cust('POST', '/truck-load', { new_truck: 'x' }, 403);
});
