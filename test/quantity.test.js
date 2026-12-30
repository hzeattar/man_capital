'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const cleanup = require('./cleanup');
const Quantity = require('../public/quantity');
const { createApp } = require('../server');

test('العدد يقبل رقم واحد مع وصف اختياري ويحفظ طريقة الكتابة', () => {
  for (const [value, qty, unit] of [['٣ كراتين', 3, 'كراتين'], ['٢٫٥طن', 2.5, 'طن'], ['1,025.125', 1025.125, ''],
    ['۵٬۰۰۰ كجم', 5000, 'كجم'], ['كرتونة 10', 10, 'كرتونة'], [3, 3, '']]) {
    assert.deepEqual(Quantity.parse(value), { qty, unit, qty_text: String(value) });
  }
  for (const value of ['', null, -2, '٠', 'شيكارة', '3 × 12', '١ طن ٥٠ كيلو', '1e3', '1..2', '2,5', '٣٫١٢٣٤', '2/3', {}, true]) {
    assert.equal(Quantity.parse(value), null, String(value));
  }
  assert.equal(Quantity.display(Quantity.parse('٣ كراتين'), 1.5), '١٫٥ كراتين');
  assert.equal(Quantity.display({ qty: 50, unit: 'بالتة' }), '50 بالتة');
  assert.equal(Quantity.parse('٤ شيكارة 50 كيلو'), null);
  assert.equal(Quantity.parse('٤ شيكارة 50 كيلو', 'شيكارة 50 كيلو').qty, 4);
  assert.equal(Quantity.lineCents(1, 1.005), 101);
});

async function setup(t) {
  process.env.ADMIN_PASSWORD = 'invoice-test-password';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'invoice-'));
  const server = createApp(path.join(dir, 'test.db'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => cleanup(dir, server));
  const login = async (username) => {
    let cookie = '';
    const request = async (method, route, data, status = 200) => {
      const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/' + route,
        { method, headers: { 'X-App': '1', cookie }, body: data && JSON.stringify(data) });
      cookie = response.headers.get('set-cookie')?.split(';')[0] || cookie;
      const result = await response.json();
      assert.equal(response.status, status, method + ' ' + route + ' ' + JSON.stringify(result));
      return result;
    };
    const password = process.env.ADMIN_PASSWORD;
    await request('POST', 'login', { username, password });
    await request('POST', 'password', { current: password, next: password + '-new' });
    return request;
  };
  const api = await login('admin');
  const { id } = await api('POST', 'parties', { name: 'عميل تجريبي', type: 'client' });
  const invoice = { date: '2026-12-26', party_id: id, direction: 'sale', currency: 'EGP',
    lines: [{ item: 'زيت', qty: '٣ كراتين', price: '٢٤٥٫٥٠' }, { item: 'عدس', qty: '٢٫٥ طن', price: 100 }] };
  return { api, invoice, login };
}

test('الحفظ مع الترحيل يحافظ على الوصف والسعر ويتابع المتبقي بس', async (t) => {
  const { api, invoice } = await setup(t);
  const { id, moved } = await api('POST', 'shipments', { ...invoice, to_stock: true });
  assert.equal(moved, 2);
  const [saved] = await api('GET', 'shipments');
  assert.equal(saved.name, 'زيت + عدس');
  assert.equal(saved.total, 98650);
  assert.deepEqual(saved.lines.map((l) => [l.qty_text, l.qty, l.unit, l.remaining]), [['٣ كراتين', 3, 'كراتين', 0], ['٢٫٥ طن', 2.5, 'طن', 0]]);
  const oil = (await api('GET', 'stock')).find((r) => r.item === 'زيت');
  assert.deepEqual([oil.source_line_id, oil.qty_text, oil.qty, oil.price, oil.currency, oil.party_id], [saved.lines[0].id, '٣ كراتين', 3, 245.5, 'EGP', invoice.party_id]);
  assert.equal((await api('GET', 'statement/' + invoice.party_id)).EGP.balance, 98650);
  const route = 'shipments/' + id;
  await api('POST', route + '/to-stock', null, 400);
  await api('PUT', route, { ...invoice, to_stock: true, notes: 'لازم يتراجع' }, 400);
  assert.equal((await api('GET', 'shipments'))[0].notes, '');
  const lines = invoice.lines.map((r, i) => ({ ...r, id: saved.lines[i].id }));
  lines[0].qty = '٤ كراتين';
  lines[0].price = 300;
  const edit = await api('PUT', route, { ...invoice, lines, to_stock: true });
  assert.equal(edit.moved, 1);
  const changes = (await api('GET', 'stock')).filter((s) => s.item === 'زيت');
  assert.deepEqual(changes.map((s) => [s.qty_text, s.price]), [['١ كراتين', 300], ['٣ كراتين', 300]]);
  assert.equal((await api('GET', 'statement/' + invoice.party_id)).EGP.balance, 145000);
  lines[0].qty = '٤ أكياس';
  await api('PUT', route, { ...invoice, lines }, 400);
  assert.equal((await api('GET', 'stock-balances')).find((r) => r.item === 'زيت').qty_text, '٤ كراتين');
  const manual = { date: invoice.date, item: 'زيت', kind: 'out', party_id: invoice.party_id };
  await api('POST', 'stock', { ...manual, qty: '٥ كراتين' }, 400);
  await api('POST', 'stock', { ...manual, qty: 'كرتونة' }, 400);
  await api('POST', 'stock', { ...manual, qty: '١ كراتين' });
  assert.equal((await api('GET', 'stock-balances')).find((r) => r.item === 'زيت').qty_text, '٣ كراتين');
});

test('حفظ فقط، تحميل من فاتورة، ترحيل جزء، وصرف من المخزن', async (t) => {
  const { api, invoice } = await setup(t);
  const head = { ...invoice, currency: 'USD' };
  const { id } = await api('POST', 'shipments', head);
  assert.equal((await api('GET', 'stock')).length, 0);
  const [saved] = await api('GET', 'shipments');
  await api('POST', 'truck-load', { new_truck: 'جرار عدس', shipment_id: id, items: [{ line_id: saved.lines[1].id, qty: 1 }] });
  await api('POST', 'shipments/' + id + '/to-stock');
  const lentils = (await api('GET', 'stock')).find((s) => s.item === 'عدس');
  assert.deepEqual([lentils.qty, lentils.qty_text, lentils.currency], [1.5, '١٫٥ طن', 'USD']);
  await api('POST', 'truck-load', { new_truck: 'من المخزن', stock: [{ item: 'عدس', party_id: head.party_id, qty: 0.5, unit: 'طن' }] });
  assert.equal((await api('GET', 'stock-balances')).find((s) => s.item === 'عدس').qty_text, '١ طن');
  assert.equal((await api('GET', 'statement/' + head.party_id)).USD.balance, 98650);
  const manual = { date: invoice.date, kind: 'in', item: 'سكر', qty: '١٠ أجولة', price: '٥١٫٢٥' };
  await api('POST', 'stock', manual);
  const sugar = (await api('GET', 'stock')).find((s) => s.item === 'سكر');
  assert.deepEqual([sugar.qty_text, sugar.price, sugar.currency], ['١٠ أجولة', 51.25, 'EGP']);
});

test('رفض العدد الغامض أو الترحيل غير المسموح يلغي العملية كلها ويحجب أسعار الفواتير', async (t) => {
  const { api, invoice, login } = await setup(t);
  for (const qty of ['شيكارة', '١ طن ٣ كجم', -1, 0, '0.0004']) {
    await api('POST', 'shipments', { ...invoice, lines: [{ item: 'أرز', qty, price: 50 }], to_stock: true }, 400);
  }
  await api('POST', 'shipments', { ...invoice, direction: 'purchase', to_stock: true }, 400);
  for (const section of ['goods', 'stock']) {
    await api('POST', 'users', { name: section, username: section, password: process.env.ADMIN_PASSWORD, role: 'staff', perms: { [section]: 'edit' } });
  }
  const editor = await login('goods'), keeper = await login('stock');
  await editor('POST', 'shipments', { ...invoice, to_stock: true, trucks: [] }, 403);
  assert.equal((await api('GET', 'shipments')).length, 0);
  assert.equal((await api('GET', 'stock')).length, 0);
  assert.equal((await api('GET', 'statement/' + invoice.party_id)).EGP.balance, 0);
  const { id } = await editor('POST', 'shipments', invoice);
  await keeper('POST', 'shipments/' + id + '/to-stock', null, 403);
  await api('POST', 'shipments/' + id + '/to-stock');
  assert.ok((await keeper('GET', 'stock')).every((s) => !s.price && !s.currency && !s.invoice_price && s.qty_text));
});

test('تعديل سعر فاتورة قديمة يترك الوزن والتعبئة ويصدر العدد بنفس كتابته', async (t) => {
  const { api, invoice } = await setup(t);
  const head = { ...invoice, currency: 'USD' };
  const line = { item: 'سكر', qty: 4, unit: 'شيكارة', unit_weight: 50, pallets: '2 × 2', price: 30 };
  const { id } = await api('POST', 'shipments', { ...head, lines: [line] });
  await api('PUT', 'shipments/' + id, { ...head, lines: [{ item: 'سكر', qty: '٤ شيكارة', price: 40 }] });
  const [s] = await api('GET', 'shipments');
  assert.deepEqual([s.lines[0].unit_weight, s.lines[0].pallets], [50, '2 × 2']);
  const source = fs.readFileSync(path.join(__dirname, '../public/excel.js'), 'utf8');
  const rows = vm.runInNewContext(source + '\ndollarSheet({shipments:[s]}).rows', { Quantity, s });
  assert.equal(rows[1][3].v, 'العدد');
  assert.equal(rows[1][4].v, 'سعر الوحدة ($)');
  assert.equal(rows[2][3], '٤ شيكارة');
  assert.equal(rows[2][5].v, 160);
  assert.equal(rows[2][5].f, 'ROUND(4*E3,2)');
});

test('رصيد القائمة يطابق كشف الحساب بالعملتين بعد البيع والشراء والتحصيل والسداد والإلغاء', async (t) => {
  const { api, invoice } = await setup(t);
  const { id } = await api('POST', 'parties', { name: 'طرف تاني', type: 'trader', opening_egp: -3, opening_usd: 10 });
  for (const currency of ['EGP', 'USD']) {
    const head = { ...invoice, party_id: id, currency };
    await api('POST', 'shipments', head);
    await api('POST', 'shipments', { ...head, direction: 'purchase', lines: [head.lines[1]] });
    const payment = { date: invoice.date, currency, party_id: id, amount: 10.50, kind: 'paid', description: 'سداد' };
    await api('POST', 'entries', payment);
    await api('POST', 'entries', { ...payment, kind: 'receipt', amount: 5.75 });
    const extra = await api('POST', 'entries', payment);
    await api('POST', 'entries/' + extra.id + '/void', { reason: 'مكرر' });
    const duplicate = await api('POST', 'shipments', head);
    await api('POST', 'shipments/' + duplicate.id + '/void', { reason: 'مكرر' });
  }
  const parties = await api('GET', 'parties');
  const current = parties.find((p) => p.id === id);
  assert.deepEqual([current.balance_egp, current.balance_usd], [73825, 75125]);
  for (const party of parties) {
    const statement = await api('GET', 'statement/' + party.id);
    assert.deepEqual([party.balance_egp, party.balance_usd], [statement.EGP.balance, statement.USD.balance]);
  }
});
