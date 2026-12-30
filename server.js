'use strict';
// سيستم الحسابات — سيرفر Node بدون أي مكتبات خارجية
const http = require('node:http');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const brand = require('./brand');
const Quantity = require('./public/quantity');
const { open, hashPassword, checkPassword } = require('./db');
const features = require('./features');
const workers = require('./workers');

const SECTIONS = ['parties', 'goods', 'freight', 'expenses', 'money', 'usd', 'trucks', 'custody', 'stock', 'memos', 'workers', 'reports'];
const SESSION_MS = 12 * 3600 * 1000;

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new HttpError(status, message); };

// ---------- التحقق من المدخلات ----------
const str = (v, label, { required = false, max = 500 } = {}) => {
  const s = typeof v === 'string' ? v.trim() : '';
  if (required && !s) fail(400, `${label} مطلوب`);
  if (s.length > max) fail(400, `${label} طويل جداً`);
  return s;
};
const num = (v, label) => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  if (!Number.isFinite(n) || Math.abs(n) > 1e11) fail(400, `${label} غير صحيح`);
  return n;
};
const MAX_MONEY = 1e11; // جنيه أو دولار
const cents = (v, label) => Math.round(num(v, label) * 100);
const positiveCents = (v, label) => { const c = cents(v, label); if (c <= 0) fail(400, `${label} لازم يكون أكبر من صفر`); return c; };
const date = (v) => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || new Date(v + 'T00:00:00Z').toJSON()?.slice(0, 10) !== v) fail(400, 'التاريخ غير صحيح');
  return v;
};
const oneOf = (v, list, label) => (list.includes(v) ? v : fail(400, `${label} غير صحيح`));
const password = (v) => { if (typeof v !== 'string' || v.length < 8 || v.length > 200) fail(400, 'كلمة السر لازم 8 حروف على الأقل'); return v; };

// ---------- الصلاحيات ----------
const can = (user, section, level = 'view') => {
  if (user.role === 'admin') return true;
  if (user.role !== 'staff') return false;
  const p = user.perms[section];
  return p === 'edit' || (level === 'view' && p === 'view');
};
const need = (user, section, level) => { if (!can(user, section, level)) fail(403, 'ليس لديك صلاحية'); };
const adminOnly = (user) => { if (user.role !== 'admin') fail(403, 'للمدير فقط'); };
const sectionOf = (kind, currency) => currency === 'USD' ? 'usd'
  : ({ goods: 'goods', purchase: 'goods', freight: 'freight', expense: 'expenses', receipt: 'money', paid: 'money' })[kind];

// موجب = بيزود المستحق على الطرف (عليه)، سالب = لصالحه (له)
const SIGN = { goods: 1, freight: 1, expense: 1, paid: 1, receipt: -1, purchase: -1 };

// مراحل حركة جرار التصدير كما في شيت الإكسيل:
// انتظار نفق -> انتظار مخازن أبناء سيناء -> مخزن أبناء سيناء -> تم التعتيق في المعبر
const TRUCK_STAGES = ['', 'tunnel', 'sinai_wait', 'sinai_store', 'crossing'];
const TRUCK_STAGE_INFO = {
  '': { current: '', tunnel_wait: '', sinai_wait: '', sinai_cleared: '', crossing_cleared: '' },
  tunnel: { current: 'منتظر نفق', tunnel_wait: 'انتظار', sinai_wait: '', sinai_cleared: '', crossing_cleared: '' },
  sinai_wait: { current: 'منتظر التعتيق في مخزن أبناء سيناء', tunnel_wait: 'تم', sinai_wait: 'انتظار', sinai_cleared: '', crossing_cleared: '' },
  sinai_store: { current: 'مخزن أبناء سيناء', tunnel_wait: 'تم', sinai_wait: 'تم', sinai_cleared: 'تم', crossing_cleared: '' },
  crossing: { current: 'تم التعتيق في المعبر', tunnel_wait: 'تم', sinai_wait: 'تم', sinai_cleared: 'تم', crossing_cleared: 'تم' },
};

function createApp(dbFile) {
  const db = open(dbFile);
  const q = (sql) => db.prepare(sql);
  const all = (sql, ...a) => q(sql).all(...a);
  const get = (sql, ...a) => q(sql).get(...a);
  const run = (sql, ...a) => q(sql).run(...a);
  const insert = (table, row) => {
    const keys = Object.keys(row);
    return Number(run(`INSERT INTO ${table} (${keys}) VALUES (${keys.map(() => '?')})`, ...keys.map((k) => row[k])).lastInsertRowid);
  };
  const update = (table, id, row) => {
    const keys = Object.keys(row);
    run(`UPDATE ${table} SET ${keys.map((k) => k + '=?')} WHERE id=?`, ...keys.map((k) => row[k]), id);
  };
  const tx = (fn) => {
    db.exec('BEGIN IMMEDIATE');
    try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
  };
  const log = (user, action, target, detail) =>
    insert('audit', { at: new Date().toISOString(), user_id: user.id, action, target, detail: detail ? JSON.stringify(detail) : '' });

  const partyRef = (v) => {
    if (v === null || v === undefined || v === '') return null;
    const p = get('SELECT id FROM parties WHERE id=?', num(v, 'الطرف'));
    return p ? p.id : fail(400, 'الطرف غير موجود');
  };
  const existing = (table, id) => get(`SELECT * FROM ${table} WHERE id=?`, id) || fail(404, 'غير موجود');
  const live = (table, id) => { const r = existing(table, id); if (r.voided) fail(409, 'الحركة ملغاة'); return r; };

  // ---------- كميات أصناف الفاتورة: اتحملت على جرارات، اترحلت للمخزن، والمتبقي ----------
  const roundQty = (v) => Math.round(v * 1000) / 1000;
  // حركات المخزن بتاعة جرار محذوف مبتتحسبش، وبترجع لو الجرار رجع
  const LIVE_STOCK = 'voided IS NULL AND (truck_id IS NULL OR truck_id IN (SELECT id FROM truck_movements WHERE voided IS NULL))';
  const lineUsed = (lineId) => ({
    loaded: roundQty(get(`SELECT COALESCE(SUM(x.qty),0) q FROM truck_load_lines x JOIN truck_loads l ON l.id=x.load_id
      JOIN truck_movements t ON t.id=l.truck_id WHERE x.shipment_line_id=? AND t.voided IS NULL`, lineId).q),
    stored: roundQty(get(`SELECT COALESCE(SUM(qty),0) q FROM stock WHERE source_line_id=? AND kind='in' AND ${LIVE_STOCK}`, lineId).q),
  });
  const shipmentLines = (id) => all('SELECT id,item,pallets,qty,qty_text,price,total,unit,unit_weight FROM shipment_lines WHERE shipment_id=? ORDER BY id', id).map((l) => {
    const used = lineUsed(l.id);
    return { ...l, ...used, remaining: roundQty(l.qty - used.loaded - used.stored) };
  });
  const checkAllocations = () => {
    for (const l of all('SELECT l.id,l.item,l.qty FROM shipment_lines l JOIN shipments s ON s.id=l.shipment_id WHERE s.voided IS NULL')) {
      const used = lineUsed(l.id);
      if (roundQty(used.loaded + used.stored) > l.qty + 1e-9) fail(400, `الكمية المتبقية من «${l.item}» في الفاتورة لا تكفي`);
    }
  };

  // ---------- أطنان الفواتير على الجرارات ----------
  // key: entry_id أو shipment_id. الجرار المحذوف مبيظهرش
  function loadsBy(key) {
    const map = new Map();
    for (const l of all(`SELECT l.${key} k, l.truck_id, l.tons, t.cargo_type truck FROM truck_loads l JOIN truck_movements t ON t.id=l.truck_id
      WHERE l.${key} IS NOT NULL AND t.voided IS NULL ORDER BY l.id`)) {
      if (!map.has(l.k)) map.set(l.k, []);
      map.get(l.k).push({ truck_id: l.truck_id, truck: l.truck, tons: l.tons });
    }
    return map;
  }
  const invoiceSection = (s) => (s.currency === 'EGP' ? 'goods' : 'usd');
  const withTrucks = (rows, key) => { const map = loadsBy(key); return rows.map((r) => ({ ...r, trucks: map.get(r.id) || [] })); };
  const parseTons = (v) => { const t = num(v, 'الأطنان'); if (!(t > 0) || t > 10_000) fail(400, 'اكتب عدد الأطنان لكل جرار'); return t; };
  // undefined = متلمسش الجرارات. {new_truck} بيسجل جرار جديد في الحركة
  function parseLoads(user, list) {
    if (list === undefined) return undefined;
    if (!Array.isArray(list) || list.length > 50) fail(400, 'بيانات الجرارات غلط');
    if (list.length) need(user, 'trucks');
    const seen = new Set();
    return list.map((raw) => {
      const l = raw || {};
      const tons = parseTons(l.tons);
      if (l.new_truck !== undefined && !Number(l.truck_id)) {
        need(user, 'trucks', 'edit');
        return { tons, new_truck: str(l.new_truck, 'حمولة الجرار الجديد', { required: true, max: 200 }) };
      }
      const truck = get('SELECT id FROM truck_movements WHERE id=? AND voided IS NULL', Number(l.truck_id) || 0) || fail(400, 'اختار الجرار');
      if (seen.has(truck.id)) fail(400, 'الجرار متكرر في نفس الفاتورة');
      seen.add(truck.id);
      return { tons, truck_id: truck.id };
    });
  }
  function saveLoads(user, key, id, loads) {
    if (loads === undefined) return;
    // روابط الجرارات المحذوفة بتفضل عشان ترجع لو الجرار رجع.
    // الرابط اللي لسه موجود بيتحدث مكانه عشان أصنافه المحملة متتمسحش
    const current = all(`SELECT l.id, l.truck_id FROM truck_loads l JOIN truck_movements t ON t.id=l.truck_id WHERE l.${key}=? AND t.voided IS NULL`, id);
    const kept = new Set();
    for (const l of loads) {
      let truck_id = l.truck_id;
      if (!truck_id) {
        const row = { arrival_date: '', driver_name: '', cargo_type: l.new_truck, coordination: '', stage: '', notes: '' };
        truck_id = insert('truck_movements', { ...row, ...features.moveStage(null, ''), created_by: user.id });
        log(user, 'create', 'truck_movements:' + truck_id, row);
      }
      const old = current.find((c) => c.truck_id === truck_id);
      if (old) { update('truck_loads', old.id, { tons: l.tons }); kept.add(old.id); }
      else insert('truck_loads', { truck_id, [key]: id, tons: l.tons });
    }
    for (const c of current) if (!kept.has(c.id)) run('DELETE FROM truck_loads WHERE id=?', c.id);
  }
  const loadRows = (key, id) => all(`SELECT l.truck_id, t.cargo_type truck, l.tons FROM truck_loads l JOIN truck_movements t ON t.id=l.truck_id WHERE l.${key}=? ORDER BY l.id`, id);

  // ---------- الأرصدة وكشف الحساب ----------
  function ledger(partyId, currency) {
    const rows = all(
      `SELECT id,date,kind,amount,description,notes,method,ref,currency,party_id FROM entries WHERE party_id=? AND currency=? AND voided IS NULL`, partyId, currency,
    ).map((e) => ({ ...e, signed: SIGN[e.kind] * e.amount }));
    const byEntry = loadsBy('entry_id'), byShipment = loadsBy('shipment_id');
    for (const r of rows) if (byEntry.has(r.id)) r.trucks = byEntry.get(r.id);
    // فاتورة الجنيه بتتحسب ضمن فواتير البضائع / المشتريات، وفاتورة الدولار في حساب الدولار
    for (const s of all('SELECT * FROM shipments WHERE party_id=? AND currency=? AND voided IS NULL', partyId, currency)) {
      const lines = shipmentLines(s.id);
      const sale = s.direction === 'sale';
      rows.push({ id: s.id, date: s.date, kind: currency === 'USD' ? 'shipment_' + s.direction : sale ? 'goods' : 'purchase', invoice: true, direction: s.direction,
        currency, party_id: s.party_id, amount: s.total, description: s.name, notes: s.notes, method: '', lines, trucks: byShipment.get(s.id) || [],
        signed: (sale ? 1 : -1) * s.total });
    }
    return rows.sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
  }
  function statement(partyId, from, to) {
    const party = existing('parties', partyId);
    const out = { party: { id: party.id, name: party.name, type: party.type, phone: party.phone } };
    for (const [currency, opening] of [['EGP', party.opening_egp], ['USD', party.opening_usd]]) {
      let balance = opening, start = opening, debit = 0, credit = 0;
      const rows = [];
      for (const r of ledger(partyId, currency)) {
        if (to && r.date > to) continue;
        balance += r.signed;
        if (from && r.date < from) { start = balance; continue; }
        if (r.signed > 0) debit += r.signed; else credit -= r.signed;
        rows.push({ ...r, balance });
      }
      const total = (...kinds) => rows.filter((r) => kinds.includes(r.kind)).reduce((t, r) => t + r.amount, 0);
      const totals = {
        freight: total('freight'), goods: total('goods'), expense: total('expense'), receipt: total('receipt'),
        paid: total('paid'), purchase: total('purchase'), shipment_sale: total('shipment_sale'), shipment_purchase: total('shipment_purchase'),
      };
      out[currency] = { opening: start, debit, credit, balance, rows, totals };
    }
    // العهدة للمتابعة بس: مبتدخلش في رصيد العميل
    out.custody = all('SELECT id,date,kind,amount,rate,description FROM custody WHERE party_id=? AND voided IS NULL ORDER BY date,id', party.id)
      .filter((r) => (!from || r.date >= from) && (!to || r.date <= to));
    return out;
  }
  // صفحة العملاء محتاجة الأرصدة بس. تفاصيل الأصناف والجرارات بتتجاب عند فتح الكشف.
  function partyBalances() {
    const customers = all('SELECT *, opening_egp balance_egp, opening_usd balance_usd FROM parties ORDER BY name');
    const byId = new Map(customers.map((p) => [p.id, p]));
    for (const r of all(`SELECT party_id, currency, kind, SUM(amount) amount FROM entries
        WHERE voided IS NULL AND party_id IS NOT NULL GROUP BY party_id, currency, kind
      UNION ALL
        SELECT party_id, currency, CASE direction WHEN 'sale' THEN 'goods' ELSE 'purchase' END, SUM(total) FROM shipments
        WHERE voided IS NULL AND party_id IS NOT NULL GROUP BY party_id, currency, direction`)) {
      const party = byId.get(r.party_id);
      if (party) party[r.currency === 'EGP' ? 'balance_egp' : 'balance_usd'] += SIGN[r.kind] * r.amount;
    }
    return customers;
  }

  function truckSummary() {
    const rows = all('SELECT coordination, stage FROM truck_movements WHERE voided IS NULL');
    const counts = { crossing: 0, sinai_store: 0, sinai_wait: 0, tunnel_wait: 0, none: 0 };
    const stageKey = { '': 'none', tunnel: 'tunnel_wait', sinai_wait: 'sinai_wait', sinai_store: 'sinai_store', crossing: 'crossing' };
    const coordination = { indian: 0, ameen: 0, unknown: 0, other: 0 };
    for (const r of rows) {
      counts[stageKey[r.stage || '']] += 1;
      if (r.coordination === 'تنسيق هندي') coordination.indian += 1;
      else if (r.coordination === 'تنسيق عمي أمين') coordination.ameen += 1;
      else if (!r.coordination || r.coordination === 'يُحدد لاحقاً') coordination.unknown += 1;
      else coordination.other += 1;
    }
    const pending = get('SELECT COUNT(*) n FROM warehouse_pending WHERE voided IS NULL').n;
    return { total: rows.length, counts, coordination, warehouse_pending: pending };
  }

  function summary() {
    const sum = (sql, ...a) => get(sql, ...a).t || 0;
    const e = (kind, currency = 'EGP') => sum('SELECT SUM(amount) t FROM entries WHERE kind=? AND currency=? AND voided IS NULL', kind, currency);
    const s = (d, currency = 'USD') => sum('SELECT SUM(total) t FROM shipments WHERE direction=? AND currency=? AND voided IS NULL', d, currency);
    const c = (k) => sum('SELECT SUM(amount) t FROM custody WHERE kind=? AND voided IS NULL', k);
    const egp = { freight: e('freight'), goods: e('goods') + s('sale', 'EGP'), expense: e('expense'), receipt: e('receipt'), purchase: e('purchase') + s('purchase', 'EGP'), paid: e('paid') };
    egp.outgoing = egp.freight + egp.goods + egp.expense; // الصادر العام المعتمد
    egp.remaining = egp.outgoing - egp.receipt;           // المطلوب = الصادر - الوارد
    const usd = { sales: s('sale'), received: e('receipt', 'USD'), imports: s('purchase'), paid: e('paid', 'USD') };
    usd.due_to_us = usd.sales - usd.received;
    usd.due_by_us = usd.imports - usd.paid;
    const custody = { transfer: c('transfer'), spend: c('spend'), fee: c('fee') };
    custody.spent = custody.spend + custody.fee;
    custody.balance = custody.transfer - custody.spent;
    return { egp, usd, custody, trucks: truckSummary(), stock: stockBalances(), memos: all('SELECT kind,currency,SUM(amount) total FROM memos WHERE voided IS NULL GROUP BY kind,currency') };
  }
  // الرصيد لكل صنف ووحدة وصاحب (بضاعة عميل متحفظة باسمه، أو بضاعة الشركة)
  const stockBalances = () => all(
    `WITH balances AS (
       SELECT item, unit, party_id, ROUND(SUM(CASE kind WHEN 'in' THEN qty ELSE -qty END),3) qty,
         MAX(unit_weight) unit_weight, MAX(CASE WHEN kind='in' THEN id END) last_in
       FROM stock WHERE ${LIVE_STOCK} GROUP BY item, unit, party_id
     )
     SELECT b.item, b.unit, b.party_id, p.name party, b.qty, b.unit_weight, s.qty source_qty, s.qty_text
     FROM balances b LEFT JOIN parties p ON p.id=b.party_id LEFT JOIN stock s ON s.id=b.last_in
     ORDER BY b.item, p.name`).map(({ source_qty, ...b }) => ({
    ...b, qty_text: Quantity.display({ ...b, qty: source_qty ?? b.qty }, b.qty),
  }));

  // ---------- الحركات المسجلة ----------
  const parseEntry = (b) => {
    const row = {
      date: b.date ? date(b.date) : '', ref: str(b.ref, 'رقم البند', { max: 20 }), kind: oneOf(b.kind, Object.keys(SIGN), 'النوع'), currency: oneOf(b.currency || 'EGP', ['EGP', 'USD'], 'العملة'),
      amount: positiveCents(b.amount, 'المبلغ'), party_id: partyRef(b.party_id), description: str(b.description, 'البيان', { required: true, max: 1000 }),
      notes: str(b.notes, 'الملاحظات'), internal: str(b.internal, 'ملاحظة داخلية'), method: str(b.method, 'طريقة الدفع', { max: 50 }),
    };
    if (row.currency === 'USD' && !['receipt', 'paid'].includes(row.kind)) fail(400, 'الدولار: تحصيل أو سداد فقط، والبضاعة تتسجل كجرار');
    return row;
  };

  function quantityFields(row) {
    const unit = str(row.unit, 'الوحدة', { max: 60 });
    const parsed = Quantity.parse(row.qty ?? row.qty_text, unit);
    if (!parsed) fail(400, Quantity.error);
    // لو اتبعت سطر قديم برقم ووصف، نحتفظ بالكتابة بس لما تطابق الرقم والوحدة.
    const saved = typeof row.qty === 'number' && Quantity.parse(row.qty_text, unit);
    if (saved && saved.qty === parsed.qty && saved.unit === parsed.unit) parsed.qty_text = saved.qty_text;
    const given = row.unit_weight != null && String(row.unit_weight).trim() !== '';
    const unit_weight = given ? num(row.unit_weight, 'وزن الوحدة') : parsed.unit === 'طن' ? 1000 : ['كيلو', 'كجم'].includes(parsed.unit) ? 1 : 0;
    if (unit_weight < 0 || unit_weight > 1e6) fail(400, 'وزن الوحدة غير صحيح');
    return { ...parsed, unit_weight };
  }
  const unitPrice = (v) => {
    const price = num(Quantity.decimal(v), 'سعر الوحدة');
    if (price <= 0) fail(400, 'سعر الوحدة لازم يكون أكبر من صفر');
    return price;
  };
  const parseShipment = (b) => {
    if (!Array.isArray(b.lines) || !b.lines.length || b.lines.length > 200) fail(400, 'أضف صنف واحد على الأقل');
    const lines = b.lines.map((raw) => {
      const l = raw || {};
      const count = quantityFields(l), price = unitPrice(l.price);
      if (count.qty * price > MAX_MONEY) fail(400, 'قيمة الصنف كبيرة جداً');
      const total = Quantity.lineCents(count.qty, price);
      if (!total) fail(400, 'إجمالي الصنف أقل من أصغر وحدة نقدية');
      return { id: Number(l.id) || 0, item: str(l.item, 'الصنف', { required: true }), pallets: str(l.pallets, 'البالتات', { max: 100 }), ...count, price, total };
    });
    if (lines.reduce((t, l) => t + l.total, 0) > MAX_MONEY * 100) fail(400, 'إجمالي الفاتورة كبير جداً');
    const name = str(b.name, 'عنوان الفاتورة', { max: 200 }) || lines.map((l) => l.item).join(' + ').slice(0, 200);
    return { lines, head: { currency: oneOf(b.currency || 'USD', ['EGP', 'USD'], 'العملة'), date: date(b.date), name, direction: oneOf(b.direction, ['sale', 'purchase'], 'النوع'),
      party_id: partyRef(b.party_id), notes: str(b.notes, 'الملاحظات'), total: lines.reduce((t, l) => t + l.total, 0) } };
  };

  const parseTruckMovement = (b) => ({
    arrival_date: b.arrival_date ? date(b.arrival_date) : '',
    driver_name: str(b.driver_name, 'اسم السائق', { max: 100 }),
    cargo_type: str(b.cargo_type, 'نوع الحمولة', { required: true, max: 300 }),
    coordination: str(b.coordination, 'التنسيق', { max: 100 }),
    stage: oneOf(b.stage || '', TRUCK_STAGES, 'المرحلة'),
    notes: str(b.notes, 'الملاحظات', { max: 1000 }),
  });
  const parseWarehousePending = (b) => ({
    cargo_type: str(b.cargo_type, 'بيان الحمولة', { required: true, max: 300 }),
    notes: str(b.notes, 'الملاحظات', { max: 1000 }),
  });
  const decorateTruck = (t) => ({ ...t, ...TRUCK_STAGE_INFO[t.stage || ''], waiting: features.durations(t) });

  // جداول بسيطة: عهدة، مخزن، بنود خارج الحسبة
  const SIMPLE = {
    custody: (b) => ({ date: date(b.date), kind: oneOf(b.kind, ['transfer', 'spend', 'fee'], 'النوع'), amount: positiveCents(b.amount, 'المبلغ'),
      rate: b.rate ? num(b.rate, 'سعر الصرف') : null, description: str(b.description, 'البيان', { required: true }), party_id: partyRef(b.party_id) }),
    stock: (b) => {
      const price = b.price == null || b.price === '' ? null : unitPrice(b.price);
      return { date: date(b.date), item: str(b.item, 'الصنف', { required: true }), ...quantityFields(b),
        price, currency: price ? oneOf(b.currency || 'EGP', ['EGP', 'USD'], 'العملة') : null,
        kind: oneOf(b.kind, ['in', 'out'], 'النوع'), notes: str(b.notes, 'الملاحظات'), party_id: partyRef(b.party_id) };
    },
    memos: (b) => ({ date: date(b.date), kind: oneOf(b.kind, ['off_books', 'third_party'], 'النوع'), currency: oneOf(b.currency || 'EGP', ['EGP', 'USD'], 'العملة'),
      amount: cents(b.amount, 'المبلغ'), description: str(b.description, 'البيان', { required: true }) }),
  };
  const checkStock = () => { if (stockBalances().some((s) => s.qty < 0)) fail(400, 'الرصيد في المخزن لا يكفي'); };

  // ---------- البحث الشامل ----------
  // توحيد الكتابة العربية: الهمزات والتاء المربوطة والياء والتشكيل والأرقام الهندي
  const fold = (v) => String(v ?? '').toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '').replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
    .replace(/[٠-٩]/g, (d) => d.charCodeAt(0) - 0x660).replaceAll('٫', '.').replace(/(\d)[,٬](?=\d{3})/g, '$1');

  // كل حساب بيدور بس في اللي مسموحله يشوفه
  function search(user, q) {
    const words = fold(q).split(/\s+/).filter(Boolean);
    const groups = [];
    if (!words.length) return { groups };
    const add = (key, title, rows, text, shape) => {
      const found = rows.filter((r) => { const hay = fold(text(r).join(' | ')); return words.every((w) => hay.includes(w)); });
      if (found.length) groups.push({ key, title, total: found.length, rows: found.slice(0, 100).map(shape) });
    };
    const money = (c) => (c / 100).toFixed(2);
    const KIND = { goods: 'فاتورة بضاعة', freight: 'نولون بياتة', expense: 'مصروف إيجار', receipt: 'تحصيل وارد', paid: 'سداد', purchase: 'مشتريات' };

    if (user.role === 'party') {
      const st = statement(user.party_id);
      const rows = [...st.EGP.rows, ...st.USD.rows.map((r) => ({ ...r, currency: 'USD' }))];
      add('mine', 'كشف حسابي', rows,
        (r) => [r.description, r.notes, r.method, r.ref, r.date, money(r.amount), KIND[r.kind], ...(r.lines || []).map((l) => l.item)],
        (r) => ({ id: r.id, page: 'mine', tab: r.currency === 'USD' ? 'usd' : ({ receipt: 'money', paid: 'money' })[r.kind] || r.kind,
          title: r.description, sub: r.notes, date: r.date, amount: r.amount, currency: r.currency || 'EGP' }));
      return { groups };
    }

    if (can(user, 'parties')) add('parties', 'العملاء والموردين', all('SELECT * FROM parties ORDER BY name'),
      (p) => [p.name, p.phone, p.notes],
      (p) => ({ id: p.id, page: can(user, 'reports') ? 'statement/' + p.id : 'parties', title: p.name, sub: [p.phone, p.notes].filter(Boolean).join('، ') }));

    const entries = all('SELECT e.*, p.name party FROM entries e LEFT JOIN parties p ON p.id=e.party_id WHERE e.voided IS NULL ORDER BY e.date DESC, e.id DESC')
      .filter((e) => can(user, sectionOf(e.kind, e.currency)));
    const pageOf = (e) => e.currency === 'USD' ? 'usdpay' : ({ goods: 'goods', purchase: 'goods', freight: 'freight', expense: 'expenses', receipt: 'money', paid: 'money' })[e.kind];
    add('entries', 'الحركات والفواتير', entries,
      (e) => [e.description, e.notes, e.internal, e.method, e.ref, e.date, e.party, money(e.amount), KIND[e.kind]],
      (e) => ({ id: e.id, page: pageOf(e), title: e.description, sub: [KIND[e.kind], e.party, e.notes].filter(Boolean).join('، '), date: e.date, amount: e.amount, currency: e.currency }));

    if (can(user, 'usd') || can(user, 'goods')) {
      const lines = all('SELECT * FROM shipment_lines');
      add('shipments', 'الفواتير', all('SELECT s.*, p.name party FROM shipments s LEFT JOIN parties p ON p.id=s.party_id WHERE s.voided IS NULL')
        .filter((s) => can(user, invoiceSection(s))).map((s) => ({ ...s, lines: lines.filter((l) => l.shipment_id === s.id) })),
      (s) => [s.name, s.notes, s.party, s.date, money(s.total), ...s.lines.flatMap((l) => [l.item, l.pallets, Quantity.display(l)])],
      (s) => ({ id: s.id, page: s.currency === 'EGP' ? 'goods' : 'shipments', title: s.name, sub: s.lines.map((l) => l.item).join('، '), date: s.date, amount: s.total, currency: s.currency }));
    }

    if (can(user, 'workers')) add('workers', 'العمال', all('SELECT * FROM workers ORDER BY name'), (w) => [w.name, w.phone, w.job, w.notes],
      (w) => ({ id: w.id, page: 'workers/' + w.id, title: w.name, sub: [w.job, w.phone].filter(Boolean).join('، ') }));

    if (can(user, 'trucks')) {
      add('trucks', 'حركة الجرارات', all('SELECT * FROM truck_movements WHERE voided IS NULL ORDER BY id').map(decorateTruck),
        (t) => [t.cargo_type, t.driver_name, t.coordination, t.current, t.notes, t.arrival_date],
        (t) => ({ id: t.id, page: 'trucks', tab: 'moves', title: t.cargo_type, sub: [t.current, t.coordination, t.driver_name].filter(Boolean).join('، '), date: t.arrival_date }));
      add('warehouse', 'مخزن تحت الإنشاء', all('SELECT * FROM warehouse_pending WHERE voided IS NULL ORDER BY id'),
        (w) => [w.cargo_type, w.notes],
        (w) => ({ id: w.id, page: 'trucks', tab: 'warehouse', title: w.cargo_type, sub: w.notes }));
    }

    const table = (name) => (can(user, name) ? all(`SELECT * FROM ${name} WHERE voided IS NULL ORDER BY date DESC, id DESC`) : []);
    add('custody', 'عهدة الاستيراد', table('custody'), (r) => [r.description, r.date, money(r.amount)],
      (r) => ({ id: r.id, page: 'custody', title: r.description, date: r.date, amount: r.amount, currency: 'EGP' }));
    add('stock', 'المخزن', table('stock'), (r) => [r.item, Quantity.display(r), r.notes, r.date],
      (r) => ({ id: r.id, page: 'stock', tab: 'moves', title: r.item, sub: [r.kind === 'in' ? 'وارد' : 'منصرف', Quantity.display(r), r.notes].filter(Boolean).join('، '), date: r.date }));
    add('memos', 'خارج الحسبة', table('memos'), (r) => [r.description, r.date, money(r.amount)],
      (r) => ({ id: r.id, page: 'memos', title: r.description, date: r.date, amount: r.amount, currency: r.currency }));

    if (user.role === 'admin') add('users', 'المستخدمين', all('SELECT id,name,username FROM users ORDER BY id'),
      (u) => [u.name, u.username], (u) => ({ id: u.id, page: 'users', title: u.name, sub: u.username }));
    return { groups };
  }

  // ---------- المستخدمين ----------
  const publicUser = (u) => ({ id: u.id, username: u.username, name: u.name, role: u.role, perms: typeof u.perms === 'string' ? JSON.parse(u.perms) : u.perms,
    party_id: u.party_id, active: u.active, must_change: u.must_change });
  const parseUser = (b) => {
    const role = oneOf(b.role, ['admin', 'staff', 'party'], 'الدور');
    const perms = {};
    if (role === 'staff') for (const s of SECTIONS) if (['view', 'edit'].includes(b.perms?.[s])) perms[s] = b.perms[s];
    const party_id = role === 'party' ? partyRef(b.party_id) || fail(400, 'اختر العميل (مستورد) / المورد (شركة)') : null;
    return { username: str(b.username, 'اسم المستخدم', { required: true, max: 50 }), name: str(b.name, 'الاسم', { required: true, max: 100 }), role,
      perms: JSON.stringify(perms), party_id, active: b.active === false || b.active === 0 ? 0 : 1 };
  };
  const unique = (fn) => { try { return fn(); } catch (e) { if (/UNIQUE/.test(e.message)) fail(409, 'الاسم مستخدم من قبل'); throw e; } };

  // ---------- نسخة احتياطية تلقائية: مرة في اليوم جنب القاعدة، وبنحتفظ بآخر 14 ----------
  let backedUp = '';
  function autoBackup() {
    const day = new Date().toISOString().slice(0, 10);
    if (backedUp === day) return;
    backedUp = day;
    try {
      const dir = path.join(path.dirname(dbFile), 'backups');
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `auto-${day}.db`);
      if (!fs.existsSync(file)) db.exec(`VACUUM INTO '${file.replaceAll("'", "''")}'`);
      for (const old of fs.readdirSync(dir).filter((f) => /^auto-.*\.db$/.test(f)).sort().slice(0, -14)) fs.rmSync(path.join(dir, old));
    } catch (e) { console.error('auto backup failed:', e.message); }
  }
  autoBackup();

  // ---------- المسارات ----------
  const routes = [];
  const route = (method, pattern, handler, rawLimit) => routes.push({ method, re: new RegExp('^/api' + pattern + '$'), handler, rawLimit });

  const attempts = new Map(); // حماية من تخمين كلمة السر
  route('POST', '/login', ({ body, res, req }) => {
    autoBackup();
    const username = str(body.username, 'اسم المستخدم', { required: true, max: 50 });
    // ورا بروكسي الاستضافة كل الزوار ليهم نفس العنوان، فبناخد العنوان الحقيقي من الهيدر
    // cf-connecting-ip بنصدقه بس لو الاستضافة ورا Cloudflare، غير كده أي حد يقدر يزوره
    const trust = process.env.TRUST_PROXY;
    const ip = (trust === 'cloudflare' && req.headers['cf-connecting-ip'])
      || (trust && String(req.headers['x-forwarded-for'] || '').split(',').pop().trim()) || req.socket.remoteAddress;
    const key = ip + '|' + username.toLowerCase();
    if (attempts.size > 5000) for (const [k, v] of attempts) if (v.until < Date.now()) attempts.delete(k);
    const a = attempts.get(key);
    if (a && a.count >= 5 && a.until > Date.now()) fail(429, 'محاولات كتير، استنى 15 دقيقة');
    const u = get('SELECT * FROM users WHERE username=? AND active=1', username);
    if (!u || typeof body.password !== 'string' || !checkPassword(body.password, u.pass)) {
      attempts.set(key, { count: (a && a.until > Date.now() ? a.count : 0) + 1, until: Date.now() + 15 * 60000 });
      fail(401, 'اسم المستخدم أو كلمة السر غلط');
    }
    attempts.delete(key);
    run('DELETE FROM sessions WHERE expires<?', Date.now());
    const token = crypto.randomBytes(32).toString('hex');
    insert('sessions', { token: sha(token), user_id: u.id, expires: Date.now() + SESSION_MS });
    const secure = process.env.SECURE_COOKIE === '1' ? '; Secure' : '';
    res.setHeader('Set-Cookie', `sid=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}${secure}`);
    return publicUser(u);
  });
  route('POST', '/logout', ({ token, res }) => {
    run('DELETE FROM sessions WHERE token=?', sha(token));
    res.setHeader('Set-Cookie', 'sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
    return {};
  });
  route('GET', '/me', ({ user }) => publicUser(user));
  route('POST', '/password', ({ user, body, token }) => {
    if (typeof body.current !== 'string' || !checkPassword(body.current, user.pass)) fail(400, 'كلمة السر الحالية غلط');
    const next = password(body.next);
    if (next === body.current) fail(400, 'اختار كلمة سر مختلفة');
    update('users', user.id, { pass: hashPassword(next), must_change: 0 });
    run('DELETE FROM sessions WHERE user_id=? AND token<>?', user.id, sha(token));
    log(user, 'password', 'users:' + user.id);
    return {};
  });

  // بوابة العميل: كشف حسابه هو فقط
  route('GET', '/my-statement', ({ user, url }) => {
    if (user.role !== 'party') fail(403, 'للعملاء فقط');
    return statement(user.party_id, url.searchParams.get('from'), url.searchParams.get('to'));
  });

  // قائمة أسماء للاختيار في النماذج (بدون أرصدة)
  route('GET', '/party-names', ({ user }) => {
    if (user.role === 'party') fail(403, 'ليس لديك صلاحية');
    return all('SELECT id,name,type,active FROM parties ORDER BY name');
  });
  route('GET', '/parties', ({ user }) => {
    need(user, 'parties');
    const rows = partyBalances();
    return can(user, 'reports') ? rows : rows.map(({ balance_egp, balance_usd, opening_egp, opening_usd, ...p }) => p);
  });
  const parseParty = (b) => ({ name: str(b.name, 'الاسم', { required: true, max: 200 }), type: oneOf(b.type, ['client', 'trader', 'supplier'], 'النوع'),
    phone: str(b.phone, 'التليفون', { max: 30 }), notes: str(b.notes, 'الملاحظات'), opening_egp: cents(b.opening_egp || 0, 'رصيد أول المدة'),
    opening_usd: cents(b.opening_usd || 0, 'رصيد أول المدة'), active: b.active === false || b.active === 0 ? 0 : 1 });
  route('POST', '/parties', ({ user, body }) => {
    need(user, 'parties', 'edit');
    const row = parseParty(body);
    // الأرصدة الافتتاحية تغير الحسابات، فمحتاجة صلاحية التقارير
    if ((row.opening_egp || row.opening_usd) && !can(user, 'reports', 'edit')) fail(403, 'رصيد أول المدة يحتاج صلاحية تعديل التقارير');
    const id = unique(() => insert('parties', row));
    log(user, 'create', 'parties:' + id, row);
    return { id };
  });
  route('PUT', '/parties/(\\d+)', ({ user, body, id }) => {
    need(user, 'parties', 'edit');
    const before = existing('parties', id);
    const row = parseParty(body);
    if (!can(user, 'reports', 'edit')) { row.opening_egp = before.opening_egp; row.opening_usd = before.opening_usd; }
    unique(() => update('parties', id, row));
    log(user, 'update', 'parties:' + id, { before, after: row });
    return {};
  });
  route('GET', '/statement/(\\d+)', ({ user, id, url }) => {
    need(user, 'reports');
    const out = statement(id, url.searchParams.get('from'), url.searchParams.get('to'));
    if (!can(user, 'custody')) out.custody = [];
    return out;
  });
  route('GET', '/search', ({ user, url }) => search(user, (url.searchParams.get('q') || '').slice(0, 100)));
  route('GET', '/summary', ({ user }) => { need(user, 'reports'); return summary(); });

  route('GET', '/entries', ({ user }) => user.role === 'party' ? fail(403, 'ليس لديك صلاحية') : withTrucks(all(
    `SELECT e.*, p.name party, u.name author FROM entries e LEFT JOIN parties p ON p.id=e.party_id JOIN users u ON u.id=e.created_by ORDER BY e.date DESC, e.id DESC`,
  ).filter((e) => can(user, sectionOf(e.kind, e.currency))), 'entry_id'));
  const invoiceEntry = (row) => ['goods', 'purchase'].includes(row.kind) && row.currency === 'EGP';
  route('POST', '/entries', ({ user, body }) => {
    const row = parseEntry(body);
    need(user, sectionOf(row.kind, row.currency), 'edit');
    const loads = invoiceEntry(row) ? parseLoads(user, body.trucks) : undefined;
    return tx(() => {
      const id = insert('entries', { ...row, created_by: user.id });
      saveLoads(user, 'entry_id', id, loads);
      log(user, 'create', 'entries:' + id, { ...row, ...(loads?.length ? { trucks: loadRows('entry_id', id) } : {}) });
      return { id };
    });
  });
  route('PUT', '/entries/(\\d+)', ({ user, body, id }) => {
    const before = live('entries', id);
    need(user, sectionOf(before.kind, before.currency), 'edit');
    const row = parseEntry(body);
    need(user, sectionOf(row.kind, row.currency), 'edit');
    if (body.internal === undefined) row.internal = before.internal;
    // لو السطر مبقاش فاتورة، الجرارات بتتفك منه
    const loads = invoiceEntry(row) ? parseLoads(user, body.trucks) : [];
    return tx(() => {
      const oldLoads = loadRows('entry_id', id);
      update('entries', id, row);
      saveLoads(user, 'entry_id', id, loads);
      log(user, 'update', 'entries:' + id, { before: { ...before, ...(oldLoads.length ? { trucks: oldLoads } : {}) }, after: { ...row, ...(loads?.length ? { trucks: loadRows('entry_id', id) } : {}) } });
      return {};
    });
  });
  const voidRow = (table, user, id, body) => {
    const reason = str(body.reason, 'سبب الإلغاء', { required: true, max: 200 });
    update(table, id, { voided: reason });
    log(user, 'void', `${table}:${id}`, { reason });
  };
  route('POST', '/entries/(\\d+)/void', ({ user, body, id }) => {
    const e = live('entries', id);
    need(user, sectionOf(e.kind, e.currency), 'edit');
    voidRow('entries', user, id, body);
    return {};
  });

  route('GET', '/shipments', ({ user }) => {
    if (!can(user, 'usd') && !can(user, 'goods')) fail(403, 'ليس لديك صلاحية');
    return withTrucks(all('SELECT s.*, p.name party FROM shipments s LEFT JOIN parties p ON p.id=s.party_id ORDER BY s.date DESC, s.id DESC'), 'shipment_id')
      .filter((s) => can(user, invoiceSection(s))).map((s) => ({ ...s, lines: shipmentLines(s.id) }));
  });
  // السطر الموجود بيتحدث مكانه عشان الكميات المحملة والمترحلة تفضل مربوطة بيه
  const saveLines = (id, lines, input) => {
    const old = shipmentLines(id);
    const taken = new Set();
    for (const [i, { id: given, ...l }] of lines.entries()) {
      const match = old.find((o) => o.id === given && !taken.has(o.id)) || (!given && old.find((o) => o.item === l.item && !taken.has(o.id)));
      if (!match) { insert('shipment_lines', { shipment_id: id, ...l }); continue; }
      taken.add(match.id);
      const used = roundQty(match.loaded + match.stored);
      if (used > 0 && (match.item !== l.item || match.unit !== l.unit)) fail(400, `«${match.item}» اتحمل منه أو اترحل للمخزن، مينفعش تغير اسمه أو وحدته`);
      if (l.qty < used - 1e-9) fail(400, `«${match.item}» اتصرف منه ${used}، مينفعش الكمية تبقى أقل من كده`);
      // الاختيارات القديمة مبقتش ظاهرة في النموذج. تعديل السعر أو العدد يسيبها زي ما هي.
      if (match.item === l.item && match.unit === l.unit) {
        if (input[i].pallets === undefined) l.pallets = match.pallets;
        if (input[i].unit_weight === undefined) l.unit_weight = match.unit_weight;
      }
      update('shipment_lines', match.id, l);
    }
    for (const o of old.filter((x) => !taken.has(x.id))) {
      if (o.loaded + o.stored > 0) fail(400, `«${o.item}» اتحمل منه أو اترحل للمخزن، مينفعش يتمسح`);
      run('DELETE FROM shipment_lines WHERE id=?', o.id);
    }
  };
  const storedFrom = (shipmentId) => get(`SELECT 1 x FROM stock WHERE source_shipment_id=? AND ${LIVE_STOCK}`, shipmentId);
  const loggedLines = (id) => all('SELECT item,pallets,qty,qty_text,price,total,unit,unit_weight FROM shipment_lines WHERE shipment_id=? ORDER BY id', id);
  route('POST', '/shipments', ({ user, body }) => {
    const { head, lines } = parseShipment(body);
    need(user, invoiceSection(head), 'edit');
    const loads = parseLoads(user, body.trucks);
    return tx(() => {
      const id = insert('shipments', { ...head, created_by: user.id });
      saveLines(id, lines.map((l) => ({ ...l, id: 0 })), body.lines);
      saveLoads(user, 'shipment_id', id, loads);
      log(user, 'create', 'shipments:' + id, { ...head, lines, ...(loads?.length ? { trucks: loadRows('shipment_id', id) } : {}) });
      return body.to_stock === true ? { id, ...storeRemainder(user, id) } : { id };
    });
  });
  route('PUT', '/shipments/(\\d+)', ({ user, body, id }) => {
    const before = live('shipments', id);
    need(user, invoiceSection(before), 'edit');
    const { head, lines } = parseShipment({ currency: before.currency, ...body });
    need(user, invoiceSection(head), 'edit');
    const loads = parseLoads(user, body.trucks);
    return tx(() => {
      const oldLines = loggedLines(id);
      if ((head.party_id !== before.party_id || head.direction !== before.direction) && storedFrom(id)) fail(400, 'الفاتورة اترحل منها للمخزن، احذف حركة المخزن الأول');
      const oldLoads = loadRows('shipment_id', id);
      update('shipments', id, head);
      saveLines(id, lines, body.lines);
      saveLoads(user, 'shipment_id', id, loads);
      log(user, 'update', 'shipments:' + id, { before: { ...before, lines: oldLines, trucks: oldLoads }, after: { ...head, lines: loggedLines(id), trucks: loadRows('shipment_id', id) } });
      return body.to_stock === true ? storeRemainder(user, id) : {};
    });
  });
  route('POST', '/shipments/(\\d+)/void', ({ user, body, id }) => {
    need(user, invoiceSection(live('shipments', id)), 'edit');
    if (storedFrom(id)) fail(400, 'الفاتورة اترحل منها للمخزن، احذف حركة المخزن الأول');
    voidRow('shipments', user, id, body);
    return {};
  });

  // ربط فاتورة موجودة بجرار من صفحة الجرارات، وفك الربط
  const invoiceOf = (user, kind, id) => {
    if (kind === 'entry') {
      const e = live('entries', id);
      if (!invoiceEntry(e)) fail(400, 'السطر ده مش فاتورة');
      need(user, sectionOf(e.kind, e.currency), 'edit');
      return { key: 'entry_id', name: e.description };
    }
    const s = live('shipments', id);
    need(user, invoiceSection(s), 'edit');
    return { key: 'shipment_id', name: s.name };
  };
  route('POST', '/truck-loads', ({ user, body }) => {
    need(user, 'trucks', 'edit');
    const truck = live('truck_movements', Number(body.truck_id) || 0);
    const inv = invoiceOf(user, oneOf(body.kind, ['entry', 'shipment'], 'نوع الفاتورة'), Number(body.invoice_id) || 0);
    const tons = parseTons(body.tons);
    if (get(`SELECT 1 x FROM truck_loads WHERE truck_id=? AND ${inv.key}=?`, truck.id, Number(body.invoice_id))) fail(409, 'الفاتورة دي مربوطة بالجرار بالفعل');
    const id = insert('truck_loads', { truck_id: truck.id, [inv.key]: Number(body.invoice_id), tons });
    log(user, 'create', 'truck_loads:' + id, { truck: truck.cargo_type, description: inv.name, tons });
    return { id };
  });
  route('POST', '/truck-loads/(\\d+)/remove', ({ user, id }) => {
    need(user, 'trucks', 'edit');
    const l = existing('truck_loads', id);
    const inv = invoiceOf(user, l.entry_id ? 'entry' : 'shipment', l.entry_id || l.shipment_id);
    run('DELETE FROM truck_loads WHERE id=?', l.id);
    log(user, 'delete', 'truck_loads:' + l.id, { truck: live('truck_movements', l.truck_id).cargo_type, description: inv.name, tons: l.tons });
    return {};
  });

  // ---------- تحميل الجرار بالأصناف: من فاتورة عميل و/أو من المخزن ----------
  const newTruck = (user, cargo) => {
    const row = { arrival_date: '', driver_name: '', cargo_type: str(cargo, 'حمولة الجرار الجديد', { required: true, max: 200 }), coordination: '', stage: '', notes: '' };
    const id = insert('truck_movements', { ...row, ...features.moveStage(null, ''), created_by: user.id });
    log(user, 'create', 'truck_movements:' + id, row);
    return { id, ...row };
  };
  const list = (v) => (Array.isArray(v) && v.length <= 200 ? v : v === undefined ? [] : fail(400, 'بيانات غير صحيحة'));
  route('POST', '/truck-load', ({ user, body }) => {
    need(user, 'trucks', 'edit');
    const items = list(body.items).map((x) => ({ line_id: Number(x?.line_id), qty: num(x?.qty, 'الكمية') }));
    const fromStock = list(body.stock).map((x) => ({ item: str(x?.item, 'الصنف', { required: true }), unit: str(x?.unit, 'الوحدة', { max: 60 }), party_id: partyRef(x?.party_id), qty: num(x?.qty, 'الكمية') }));
    if (!items.length && !fromStock.length) fail(400, 'اكتب الكمية اللي هتتحمل');
    if ([...items, ...fromStock].some((x) => !(x.qty > 0))) fail(400, 'الكمية لازم أكبر من صفر');
    if (fromStock.length) need(user, 'stock', 'edit');
    const day = body.date ? date(body.date) : new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });
    return tx(() => {
      const truck = Number(body.truck_id) ? live('truck_movements', Number(body.truck_id)) : newTruck(user, body.new_truck);
      const detail = { truck: truck.cargo_type };
      if (items.length) {
        const s = live('shipments', Number(body.shipment_id) || 0);
        need(user, invoiceSection(s), 'edit');
        if (s.direction !== 'sale') fail(400, 'التحميل من فواتير العملاء بس');
        const lines = new Map(shipmentLines(s.id).map((l) => [l.id, l]));
        const load = get('SELECT * FROM truck_loads WHERE truck_id=? AND shipment_id=?', truck.id, s.id);
        const load_id = load?.id ?? insert('truck_loads', { truck_id: truck.id, shipment_id: s.id, tons: 0.001 });
        for (const x of items) {
          const line = lines.get(x.line_id) || fail(400, 'الصنف مش في الفاتورة دي');
          const had = get('SELECT id,qty FROM truck_load_lines WHERE load_id=? AND shipment_line_id=?', load_id, line.id);
          if (had) update('truck_load_lines', had.id, { qty: roundQty(had.qty + x.qty) });
          else insert('truck_load_lines', { load_id, shipment_line_id: line.id, qty: x.qty });
        }
        checkAllocations();
        const computed = roundQty(get('SELECT COALESCE(SUM(x.qty*l.unit_weight),0)/1000.0 t FROM truck_load_lines x JOIN shipment_lines l ON l.id=x.shipment_line_id WHERE x.load_id=?', load_id).t);
        const manual = body.tons !== undefined && body.tons !== '' ? parseTons(body.tons) : 0;
        const tons = manual || computed || load?.tons || fail(400, 'اكتب أطنان الحمولة (الأصناف دي من غير وزن)');
        update('truck_loads', load_id, { tons });
        Object.assign(detail, { description: s.name, tons, items: items.map((x) => ({ item: lines.get(x.line_id).item, qty: x.qty })) });
      }
      for (const x of fromStock) {
        const have = stockBalances().find((b) => b.item === x.item && b.unit === x.unit && (b.party_id ?? null) === x.party_id);
        if (!have || have.qty < x.qty - 1e-9) fail(400, `الموجود من «${x.item}» في المخزن ${have?.qty || 0} بس`);
        insert('stock', { date: day, item: x.item, unit: x.unit, unit_weight: have.unit_weight, kind: 'out', qty: x.qty, qty_text: Quantity.display(have, x.qty), party_id: x.party_id,
          truck_id: truck.id, notes: 'تحميل على جرار: ' + truck.cargo_type, created_by: user.id });
      }
      if (fromStock.length) detail.stock = fromStock.map((x) => ({ item: x.item, qty: x.qty }));
      checkStock();
      log(user, 'create', 'truck_loads:' + truck.id, detail);
      return { truck_id: truck.id };
    });
  });
  // باقي فاتورة العميل (اللي ماتحملش على جرار) بيدخل المخزن باسمه. حساب العميل مبيتغيرش
  // الحفظ مع الترحيل واستكمال فاتورة موجودة بيستخدموا نفس المعاملة ونفس الصلاحيات.
  function storeRemainder(user, id) {
    need(user, 'stock', 'edit');
    const s = live('shipments', id);
    need(user, invoiceSection(s), 'edit');
    if (s.direction !== 'sale') fail(400, 'الترحيل لفواتير العملاء بس');
    const rest = shipmentLines(s.id).filter((l) => l.remaining > 0);
    if (!rest.length) fail(400, 'مفيش باقي من الفاتورة دي');
    const day = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });
    const items = rest.map((l) => {
      const qty_text = Quantity.display(l, l.remaining);
      insert('stock', { date: day, item: l.item, unit: l.unit, unit_weight: l.unit_weight, kind: 'in', qty: l.remaining, qty_text, party_id: s.party_id,
        source_shipment_id: s.id, source_line_id: l.id, notes: 'فاتورة ' + s.name, created_by: user.id });
      return { item: l.item, qty: l.remaining, qty_text };
    });
    log(user, 'create', 'stock:shipment-' + s.id, { description: s.name, items });
    return { moved: rest.length };
  }
  route('POST', '/shipments/(\\d+)/to-stock', ({ user, id }) => tx(() => storeRemainder(user, id)));
  route('GET', '/stock-balances', ({ user }) => { need(user, 'stock'); return stockBalances().filter((b) => b.qty > 0); });

  route('GET', '/trucks', ({ user }) => {
    need(user, 'trucks');
    const movements = all(
      'SELECT t.*, u.name author FROM truck_movements t JOIN users u ON u.id=t.created_by ORDER BY t.id',
    ).map(decorateTruck);
    const warehouse = all(
      'SELECT w.*, u.name author FROM warehouse_pending w JOIN users u ON u.id=w.created_by ORDER BY w.id',
    );
    // الأطنان تظهر لأي حد بيشوف الجرارات، واسم الفاتورة والعميل لمن له صلاحية عليها
    const loads = all(`SELECT l.id, l.truck_id, l.tons, l.entry_id, l.shipment_id, COALESCE(e.description, s.name) name, COALESCE(e.currency, s.currency) currency,
        e.kind, p.name party FROM truck_loads l LEFT JOIN entries e ON e.id=l.entry_id LEFT JOIN shipments s ON s.id=l.shipment_id
      LEFT JOIN parties p ON p.id=COALESCE(e.party_id, s.party_id) WHERE e.voided IS NULL AND s.voided IS NULL ORDER BY l.id`)
      .map((l) => (can(user, l.entry_id ? sectionOf(l.kind, l.currency) : invoiceSection(l))
        ? { id: l.id, truck_id: l.truck_id, tons: l.tons, kind: l.entry_id ? 'entry' : 'shipment', invoice_id: l.entry_id || l.shipment_id, name: l.name, party: l.party || '', currency: l.currency,
          items: all('SELECT s.item, s.unit, s.qty_text, s.qty original, x.qty FROM truck_load_lines x JOIN shipment_lines s ON s.id=x.shipment_line_id WHERE x.load_id=? ORDER BY x.id', l.id)
            .map(({ original, ...x }) => ({ ...x, qty_text: Quantity.display({ ...x, qty: original }, x.qty) })) }
        : { truck_id: l.truck_id, tons: l.tons }));
    const taken = all('SELECT s.id, s.truck_id, s.item, s.unit, s.qty, s.qty_text, s.unit_weight, p.name party FROM stock s LEFT JOIN parties p ON p.id=s.party_id WHERE s.truck_id IS NOT NULL AND s.voided IS NULL ORDER BY s.id')
      .map((s) => (can(user, 'stock') ? s : { ...s, party: '' }));
    return { movements: movements.map((m) => ({ ...m, loads: loads.filter((l) => l.truck_id === m.id), stock: taken.filter((s) => s.truck_id === m.id) })), warehouse, summary: truckSummary() };
  });
  route('POST', '/trucks/movements', ({ user, body }) => {
    need(user, 'trucks', 'edit');
    const row = parseTruckMovement(body);
    const id = insert('truck_movements', { ...row, ...features.moveStage(null, row.stage), created_by: user.id });
    log(user, 'create', 'truck_movements:' + id, row);
    return { id };
  });
  route('PUT', '/trucks/movements/(\\d+)', ({ user, body, id }) => {
    need(user, 'trucks', 'edit');
    const before = live('truck_movements', id);
    const row = parseTruckMovement(body);
    update('truck_movements', id, { ...row, ...features.moveStage(before, row.stage) });
    log(user, 'update', 'truck_movements:' + id, { before, after: row });
    return {};
  });
  route('POST', '/trucks/movements/(\\d+)/void', ({ user, body, id }) => {
    need(user, 'trucks', 'edit');
    live('truck_movements', id);
    voidRow('truck_movements', user, id, body);
    return {};
  });
  route('POST', '/trucks/warehouse', ({ user, body }) => {
    need(user, 'trucks', 'edit');
    const row = parseWarehousePending(body);
    const id = insert('warehouse_pending', { ...row, created_by: user.id });
    log(user, 'create', 'warehouse_pending:' + id, row);
    return { id };
  });
  route('PUT', '/trucks/warehouse/(\\d+)', ({ user, body, id }) => {
    need(user, 'trucks', 'edit');
    const before = live('warehouse_pending', id);
    const row = parseWarehousePending(body);
    update('warehouse_pending', id, row);
    log(user, 'update', 'warehouse_pending:' + id, { before, after: row });
    return {};
  });
  route('POST', '/trucks/warehouse/(\\d+)/void', ({ user, body, id }) => {
    need(user, 'trucks', 'edit');
    live('warehouse_pending', id);
    voidRow('warehouse_pending', user, id, body);
    return {};
  });

  for (const [table, parse] of Object.entries(SIMPLE)) {
    route('GET', `/${table}`, ({ user }) => {
      need(user, table);
      if (table === 'memos') return all('SELECT * FROM memos ORDER BY date DESC, id DESC');
      if (table === 'stock') {
        // السعر يتبع تعديل الفاتورة، ويظهر للي يقدر يشوف فواتير العملة دي بس.
        return all(`SELECT t.*, p.name party, l.price invoice_price, s.currency invoice_currency
          FROM stock t LEFT JOIN parties p ON p.id=t.party_id
          LEFT JOIN shipment_lines l ON l.id=t.source_line_id AND l.shipment_id=t.source_shipment_id
          LEFT JOIN shipments s ON s.id=l.shipment_id AND s.voided IS NULL
          WHERE t.truck_id IS NULL OR t.truck_id IN (SELECT id FROM truck_movements WHERE voided IS NULL)
          ORDER BY t.date DESC, t.id DESC`).map(({ invoice_price, invoice_currency, ...row }) =>
          invoice_currency && can(user, invoiceSection({ currency: invoice_currency })) ? { ...row, price: invoice_price, currency: invoice_currency } : row);
      }
      return all(`SELECT t.*, p.name party FROM ${table} t LEFT JOIN parties p ON p.id=t.party_id ORDER BY t.date DESC, t.id DESC`);
    });
    route('POST', `/${table}`, ({ user, body }) => {
      need(user, table, 'edit');
      const row = parse(body);
      return tx(() => {
        const id = insert(table, { ...row, created_by: user.id });
        if (table === 'stock') checkStock();
        log(user, 'create', `${table}:${id}`, row);
        return { id };
      });
    });
    route('PUT', `/${table}/(\\d+)`, ({ user, body, id }) => {
      need(user, table, 'edit');
      const before = live(table, id);
      if (before.truck_id || before.source_line_id) fail(400, 'الحركة دي جاية من جرار أو فاتورة: احذفها بدل ما تعدلها');
      const row = parse({ ...body, ...(table === 'stock' && body.price === undefined ? { price: before.price, currency: before.currency } : {}) });
      if (table === 'stock' && row.unit === before.unit && body.unit_weight === undefined) row.unit_weight = before.unit_weight;
      return tx(() => {
        update(table, id, row);
        if (table === 'stock') checkStock();
        log(user, 'update', `${table}:${id}`, { before, after: row });
        return {};
      });
    });
    route('POST', `/${table}/(\\d+)/void`, ({ user, body, id }) => {
      need(user, table, 'edit');
      live(table, id);
      return tx(() => { voidRow(table, user, id, body); if (table === 'stock') checkStock(); return {}; });
    });
  }

  route('GET', '/users', ({ user }) => { adminOnly(user); return all('SELECT * FROM users ORDER BY id').map(publicUser); });
  route('POST', '/users', ({ user, body }) => {
    adminOnly(user);
    const row = { ...parseUser(body), pass: hashPassword(password(body.password)) };
    const id = unique(() => insert('users', row));
    log(user, 'create', 'users:' + id, { username: row.username, role: row.role, perms: row.perms, party_id: row.party_id });
    return { id };
  });
  route('PUT', '/users/(\\d+)', ({ user, body, id }) => {
    adminOnly(user);
    existing('users', id);
    const row = parseUser(body);
    if (id === user.id && (row.role !== 'admin' || !row.active)) fail(400, 'مينفعش توقف أو تنزل صلاحيات حسابك');
    if (id === user.id && body.password) fail(400, 'غير كلمة سرك من «كلمة السر» في القائمة');
    if (body.password) Object.assign(row, { pass: hashPassword(password(body.password)), must_change: 1 });
    unique(() => update('users', id, row));
    if (id !== user.id) run('DELETE FROM sessions WHERE user_id=?', id); // التغيير يسري فوراً
    log(user, 'update', 'users:' + id, { username: row.username, role: row.role, perms: row.perms, party_id: row.party_id, active: row.active, password_reset: !!body.password });
    return {};
  });
  route('GET', '/audit', ({ user }) => {
    adminOnly(user);
    return all('SELECT a.*, u.name author FROM audit a LEFT JOIN users u ON u.id=a.user_id ORDER BY a.id DESC LIMIT 500');
  });
  route('GET', '/backup', ({ user, res }) => {
    adminOnly(user);
    const tmp = dbFile + '.backup-' + crypto.randomBytes(4).toString('hex');
    db.exec(`VACUUM INTO '${tmp.replaceAll("'", "''")}'`);
    const data = fs.readFileSync(tmp);
    fs.unlinkSync(tmp);
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="backup-${new Date().toISOString().slice(0, 10)}.db"` });
    res.end(data);
  });

  // استرجاع نسخة احتياطية: بيبدل البيانات كلها، وبياخد نسخة من الحالية الأول
  route('POST', '/restore', ({ user, body }) => {
    adminOnly(user);
    if (body.subarray(0, 16).toString() !== 'SQLite format 3\0') fail(400, 'الملف ده مش نسخة احتياطية من السيستم');
    const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14) + '-' + crypto.randomBytes(2).toString('hex');
    const tmp = `${dbFile}.restore-${stamp}`;
    const quoted = (f) => `'${f.replaceAll("'", "''")}'`;
    fs.writeFileSync(tmp, body);
    try {
      try {
        const src = new DatabaseSync(tmp, { readOnly: true });
        try {
          if (src.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw new Error('corrupt');
          if (!src.prepare("SELECT 1 FROM users WHERE role='admin' AND active=1").get()) throw new Error('no admin');
          src.prepare('SELECT 1 FROM parties, entries LIMIT 1').get();
        } finally { src.close(); }
        open(tmp).close(); // يرقي النسخ القديمة لنفس شكل القاعدة الحالية
      } catch { fail(400, 'النسخة دي تالفة أو ناقصة، مفيش حاجة اتغيرت'); }
      db.exec(`VACUUM INTO ${quoted(`${dbFile}.before-restore-${stamp}`)}`);
      // بنحتفظ بآخر 5 نسخ «قبل الاسترجاع» عشان القرص ميتمليش
      const prefix = path.basename(dbFile) + '.before-restore-';
      for (const old of fs.readdirSync(path.dirname(dbFile)).filter((f) => f.startsWith(prefix)).sort().slice(0, -5)) fs.rmSync(path.join(path.dirname(dbFile), old));
      const tables = all("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").map((t) => t.name);
      const counts = {};
      db.exec('PRAGMA foreign_keys = OFF');
      db.exec(`ATTACH DATABASE ${quoted(tmp)} AS src`);
      try {
        tx(() => {
          for (const t of tables) {
            run(`DELETE FROM main.${t}`);
            if (t === 'sessions') continue; // الكل يدخل من جديد
            const cols = all(`PRAGMA main.table_info(${t})`).map((c) => c.name).join(',');
            counts[t] = Number(run(`INSERT INTO main.${t} (${cols}) SELECT ${cols} FROM src.${t}`).changes);
          }
          if (all('PRAGMA main.foreign_key_check').length) fail(400, 'النسخة دي فيها بيانات مش مترابطة، مفيش حاجة اتغيرت');
          insert('audit', { at: new Date().toISOString(), user_id: null, action: 'restore', target: 'database', detail: '' });
        });
      } finally {
        db.exec('DETACH DATABASE src');
        db.exec('PRAGMA foreign_keys = ON');
      }
      return { counts };
    } finally {
      for (const f of [tmp, tmp + '-wal', tmp + '-shm']) fs.rmSync(f, { force: true });
    }
  }, 20_000_000);

  const staff = workers.register({ route, all, get, run, insert, update, need, fail, str, num, date, cents, positiveCents, log, tx });
  features.register({ route, all, get, insert, update, need, adminOnly, can, fail, str, date, positiveCents, log, statement, summary, partyBalances, truckSummary, sectionOf, staff });

  // ---------- سلة المحذوفات (للمدير): استرجاع أو حذف نهائي ----------
  const TRASH = ['entries', 'shipments', 'truck_movements', 'warehouse_pending', 'truck_expenses', 'custody', 'stock', 'memos', 'attendance', 'worker_payments'];
  const trashed = (table, id) => {
    if (!TRASH.includes(table)) fail(404, 'غير موجود');
    const row = existing(table, id);
    return row.voided ? row : fail(409, 'السطر ده مش محذوف');
  };
  function removeForever(user, table, row) {
    const detail = { ...row };
    if (table === 'truck_movements') {
      detail.stock = all('SELECT item,unit,qty FROM stock WHERE truck_id=?', row.id);
      run('DELETE FROM stock WHERE truck_id=?', row.id);
      detail.expenses = all('SELECT * FROM truck_expenses WHERE truck_id=?', row.id);
      run('DELETE FROM truck_expenses WHERE truck_id=?', row.id);
      detail.loads = all('SELECT entry_id, shipment_id, tons FROM truck_loads WHERE truck_id=?', row.id);
      run('DELETE FROM truck_loads WHERE truck_id=?', row.id);
    }
    if (table === 'entries' || table === 'shipments') {
      const key = table === 'entries' ? 'entry_id' : 'shipment_id';
      const loads = loadRows(key, row.id);
      if (loads.length) detail.trucks = loads;
      run(`DELETE FROM truck_loads WHERE ${key}=?`, row.id);
    }
    if (table === 'shipments') detail.lines = loggedLines(row.id);
    run(`DELETE FROM ${table} WHERE id=?`, row.id);
    log(user, 'delete', `${table}:${row.id}`, detail);
  }
  route('GET', '/trash', ({ user }) => {
    adminOnly(user);
    return TRASH.flatMap((table) => all(`SELECT * FROM ${table} WHERE voided IS NOT NULL ORDER BY id DESC`).map((r) => ({
      table, id: r.id, date: r.date || r.arrival_date || '', reason: r.voided, amount: r.amount ?? r.total ?? null,
      currency: r.currency || 'EGP',
      title: r.description || r.cargo_type || r.name || r.note || r.item || r.notes || '',
      who: r.worker_id ? get('SELECT name FROM workers WHERE id=?', r.worker_id)?.name : r.party_id ? get('SELECT name FROM parties WHERE id=?', r.party_id)?.name : '',
    })));
  });
  route('POST', '/trash/([a-z_]+)/(\\d+)/(restore|delete)', ({ user, params }) => {
    adminOnly(user);
    const [table, id, action] = params;
    const row = trashed(table, Number(id));
    return tx(() => {
      if (action === 'restore') {
        try { update(table, row.id, { voided: null }); } catch (e) { if (/UNIQUE/.test(e.message)) fail(409, 'فيه حضور متسجل للعامل ده في نفس اليوم'); throw e; }
        if (['stock', 'truck_movements'].includes(table)) checkStock();
        if (['stock', 'truck_movements', 'shipments'].includes(table)) checkAllocations();
      } else {
        removeForever(user, table, row);
        return {};
      }
      log(user, 'untrash', `${table}:${row.id}`, row);
      return {};
    });
  });
  route('POST', '/trash/empty', ({ user }) => {
    adminOnly(user);
    return tx(() => {
      let deleted = 0;
      // مصروفات الجرارات قبل الجرارات عشان كل سطر يتسجل لوحده
      for (const table of [...TRASH].sort((a, b) => (b === 'truck_expenses') - (a === 'truck_expenses'))) {
        for (const row of all(`SELECT * FROM ${table} WHERE voided IS NOT NULL`)) { removeForever(user, table, row); deleted += 1; }
      }
      return { deleted };
    });
  });

  // ---------- الخادم ----------
  const STATIC = {
    '/quantity.js': ['quantity.js', 'text/javascript; charset=utf-8'],
    '/': ['index.html', 'text/html; charset=utf-8'], '/app.js': ['app.js', 'text/javascript; charset=utf-8'], '/style.css': ['style.css', 'text/css; charset=utf-8'],
    '/features.js': ['features.js', 'text/javascript; charset=utf-8'], '/excel.js': ['excel.js', 'text/javascript; charset=utf-8'], '/workers.js': ['workers.js', 'text/javascript; charset=utf-8'],
    '/logo.png': ['logo.png', 'image/png'],
    '/brand.js': ['brand.js', 'text/javascript; charset=utf-8'], '/brand.css': ['brand.css', 'text/css; charset=utf-8'], '/icon.png': ['icon.png', 'image/png'],
    ...Object.fromEntries(['arabic-400', 'arabic-600', 'latin-400', 'latin-600'].map((f) => [`/plex-${f}.woff2`, [`plex-${f}.woff2`, 'font/woff2']])),
  };
  const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
  const readBody = (req, rawLimit) => new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > (rawLimit || 200_000)) { reject(new HttpError(413, 'الطلب كبير')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      if (rawLimit) return resolve(Buffer.concat(chunks));
      try { const v = chunks.length ? JSON.parse(Buffer.concat(chunks)) : {}; resolve(v && typeof v === 'object' ? v : {}); } catch { reject(new HttpError(400, 'طلب غير صالح')); }
    });
  });

  const server = http.createServer(async (req, res) => {
    res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (process.env.SECURE_COOKIE === '1') res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    if (process.env.DEMO === '1') res.setHeader('X-Demo', '1');
    try {
      const url = new URL(req.url, 'http://x');
      if (!url.pathname.startsWith('/api/')) {
        const f = STATIC[url.pathname];
        if (!f) { res.writeHead(404); return res.end('404'); }
        res.writeHead(200, { 'Content-Type': f[1], 'Cache-Control': 'no-cache' });
        if (f[0] === 'brand.js') return res.end(brand.script());
        if (f[0] === 'brand.css') return res.end(brand.css());
        const file = fs.readFileSync(brand.asset(f[0]));
        return res.end(f[0] === 'index.html' ? brand.html(file.toString()) : file);
      }
      res.setHeader('Cache-Control', 'no-store');
      // الهيدر المخصص يمنع أي موقع تاني من إرسال طلبات باسم المستخدم (CSRF)
      if (req.method !== 'GET' && req.headers['x-app'] !== '1') fail(403, 'طلب مرفوض');
      let match;
      const r = routes.find((x) => x.method === req.method && (match = url.pathname.match(x.re)));
      if (!r) fail(404, 'غير موجود');
      const token = /(?:^|;\s*)sid=([a-f0-9]{64})/.exec(req.headers.cookie || '')?.[1] || '';
      let user = null;
      if (url.pathname !== '/api/login') {
        user = get('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires>? AND u.active=1', sha(token), Date.now());
        if (!user) fail(401, 'سجل دخول الأول');
        user.perms = JSON.parse(user.perms);
        if (user.must_change && !['/api/me', '/api/password', '/api/logout'].includes(url.pathname)) fail(403, 'غير كلمة السر الأول');
      }
      const body = req.method === 'GET' ? {} : await readBody(req, user?.role === 'admin' ? r.rawLimit : 0);
      const result = await r.handler({ req, res, url, user, body, token, id: match[1] ? Number(match[1]) : null, params: match.slice(1) });
      if (!res.writableEnded) { res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(result)); }
    } catch (e) {
      const status = e.status || 500;
      if (status === 500) console.error(e);
      if (!res.headersSent) res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: status === 500 ? 'خطأ في السيرفر' : e.message }));
    }
  });
  server.on('close', () => db.close());
  return server;
}

module.exports = { createApp };

if (require.main === module) {
  const envFile = path.join(__dirname, '.env');
  if (fs.existsSync(envFile)) process.loadEnvFile(envFile);
  const file = process.env.DB_FILE || path.join(__dirname, 'data', 'hesabat.db');
  const port = Number(process.env.PORT) || 3000;
  const host = process.env.HOST || '127.0.0.1';
  const server = createApp(file);
  server.on('error', (e) => {
    console.error(e.code === 'EADDRINUSE' ? `Port ${port} is busy. The system is probably already running: close the old window first.` : e.message);
    process.exit(1);
  });
  server.listen(port, host, () => console.log(`Running: http://localhost:${port}  (keep this window open)`));
}
