'use strict';
// إضافات الواجهة فوق app.js: مدة الانتظار، مصروفات الجرار، سجل مفهوم، الأرباح، الرسوم، المساعد، قائمة الموبايل
const egp = (c) => money(c, 'EGP');
const setPage = (key, fn) => { const p = PAGES.find((x) => x[0] === key); if (p) p[3] = fn(p[3]); };

// ---------- مدة انتظار الجرارات ومصروفاتها ----------
const STAGE_LABEL = { tunnel: 'نفق', sinai_wait: 'انتظار أبناء سيناء', sinai_store: 'مخزن أبناء سيناء' };
const EXPENSE_LABEL = { road: 'مصروف طريق', scales: 'موازين', other: 'مصروف آخر' };
function span(ms) {
  const min = Math.floor(ms / 60000), d = Math.floor(min / 1440), hr = Math.floor((min % 1440) / 60);
  return [d && d + ' يوم', hr && hr + ' ساعة', !d && (min % 60) + ' دقيقة'].filter(Boolean).join(' و');
}
function waitingCell(m, loadedAt) {
  const w = m.waiting;
  const box = h('div', { class: 'wait' });
  const draw = () => {
    const extra = w.running ? Date.now() - loadedAt : 0;
    const rows = Object.keys(STAGE_LABEL).filter((k) => w.times[k] !== undefined)
      .map((k) => h('div', { class: 'sub' + (w.running && k === m.stage ? ' live' : '') }, `${STAGE_LABEL[k]}: ${span(w.times[k] + (k === m.stage ? extra : 0))}`));
    box.replaceChildren(...(rows.length ? [h('b', null, span(w.total + extra)), ...rows] : [h('span', { class: 'sub' }, '—')]));
  };
  draw();
  if (w.running) {
    const timer = setInterval(() => (box.isConnected ? draw() : clearInterval(timer)), 30000);
  }
  return box;
}
function expensesModal(truck) {
  const edit = can('trucks', 'edit') && !truck.voided;
  const list = h('div'), err = h('div', { class: 'err' });
  let changed = false;
  const load = async () => {
    const rows = (await api('/truck-expenses')).filter((x) => x.truck_id === truck.id);
    const live = rows.filter((x) => !x.voided);
    rows.splice(0, rows.length, ...live);
    const byKind = Object.entries(EXPENSE_LABEL).map(([k, t]) => [t, live.filter((x) => x.kind === k).reduce((a, x) => a + x.amount, 0)]);
    list.replaceChildren(
      h('div', { class: 'cards' }, byKind.map(([t, v]) => card(t, egp(v))), card('إجمالي مصروفات الجرار', egp(live.reduce((a, x) => a + x.amount, 0)), true)),
      table([
        { t: 'التاريخ', num: true, v: (x) => x.date },
        { t: 'النوع', v: (x) => EXPENSE_LABEL[x.kind] },
        { t: 'البيان / ملاحظات', v: (x) => [x.note, x.voided && h('div', { class: 'sub' }, 'ملغى: ' + x.voided)] },
        { t: 'المبلغ', num: true, v: (x) => egp(x.amount) },
        ...(edit ? [{ t: '', act: true, v: (x) => !x.voided && h('button', { type: 'button', class: 'small danger', onclick: async () => {
          const reason = prompt('تحذف المصروف ده؟ اكتب السبب أو سيبها زي ما هي', 'بدون سبب');
          if (!reason) return;
          try { await api(`/truck-expenses/${x.id}/void`, 'POST', { reason }); changed = true; await load(); } catch (e) { err.textContent = e.message; }
        } }, 'حذف') }] : []),
      ], rows, { rowClass: (x) => (x.voided ? 'void' : null), emptyText: 'لا توجد مصروفات مسجلة على الجرار ده' }));
  };
  const add = edit && h('form', { class: 'expense-add', onsubmit: async (ev) => {
    ev.preventDefault(); err.textContent = '';
    const f = ev.target, button = f.querySelector('button');
    button.disabled = true;
    try {
      await api('/truck-expenses', 'POST', { ...Object.fromEntries(new FormData(f)), truck_id: truck.id });
      changed = true; f.elements.amount.value = ''; f.elements.note.value = ''; toast('تم تسجيل المصروف'); await load();
    } catch (e) { err.textContent = e.message; }
    button.disabled = false;
  } }, h('div', { class: 'grid2' },
    field({ n: 'date', t: 'التاريخ', type: 'date', req: true }),
    field({ n: 'kind', t: 'نوع المصروف', options: Object.entries(EXPENSE_LABEL) }),
    field({ n: 'amount', t: 'المبلغ (جنيه)', type: 'number', req: true }),
    field({ n: 'note', t: 'إيه هو المصروف / ملاحظات', req: true })), h('button', { type: 'submit' }, '+ إضافة المصروف'));
  const dlg = h('dialog', null, h('h3', null, 'حاسبة مصروفات الجرار: ' + truck.cargo_type), add, err, list,
    h('div', { class: 'actions' }, h('button', { type: 'button', class: 'ghost', onclick: () => dlg.close() }, 'إغلاق')));
  dlg.addEventListener('close', () => { dlg.remove(); if (changed) render(); });
  document.body.append(dlg);
  dlg.showModal();
  load().catch((e) => (err.textContent = e.message));
}
setPage('trucks', (original) => async () => {
  const loadedAt = Date.now();
  const [data, expenses] = await Promise.all([api('/trucks'), api('/truck-expenses')]);
  const content = await original(data);
  const root = h('div', null, content.filter(Boolean));
  const tableEl = root.querySelector('.tab-page[data-tab="moves"] table');
  if (tableEl) {
    const before = (row) => row.querySelector('.act');
    const headRow = tableEl.querySelector('thead tr');
    headRow.insertBefore(h('th', null, 'مدة الانتظار'), before(headRow));
    headRow.insertBefore(h('th', null, 'المصروفات'), before(headRow));
    const totals = new Map();
    for (const x of expenses) if (!x.voided) totals.set(x.truck_id, (totals.get(x.truck_id) || 0) + x.amount);
    for (const m of data.movements) {
      const row = tableEl.querySelector(`tr[data-id="${m.id}"]`);
      if (!row) continue;
      const total = totals.get(m.id) || 0;
      row.insertBefore(h('td', { 'data-label': 'مدة الانتظار' }, waitingCell(m, loadedAt)), before(row));
      row.insertBefore(h('td', { 'data-label': 'المصروفات', class: 'num' },
        h('button', { type: 'button', class: 'small ghost', onclick: () => expensesModal(m) }, total ? egp(total) : 'إضافة')), before(row));
    }
  }
  return [...root.childNodes];
});

// ---------- سجل العمليات بلغة مفهومة ----------
const TARGETS = { entries: 'حركة حساب', parties: 'طرف', users: 'حساب مستخدم', shipments: 'فاتورة', truck_loads: 'ربط فاتورة بجرار', truck_movements: 'حركة جرار', truck_expenses: 'مصروف جرار',
  warehouse_pending: 'رصيد مخزن تحت الإنشاء', custody: 'بند عهدة استيراد', stock: 'حركة مخزن', memos: 'بند خارج الحسبة', workers: 'عامل', attendance: 'حضور عامل', worker_payments: 'قبض / سلفة عامل' };
const FIELDS = { date: 'التاريخ', ref: 'رقم البند', kind: 'النوع', currency: 'العملة', amount: 'المبلغ', party_id: 'الطرف', description: 'البيان', notes: 'الملاحظات',
  internal: 'الملاحظة الداخلية', method: 'طريقة الدفع', name: 'الاسم', type: 'النوع', phone: 'التليفون', opening_egp: 'رصيد أول المدة (جنيه)', opening_usd: 'رصيد أول المدة (دولار)',
  active: 'الحالة', username: 'اسم المستخدم', role: 'نوع الحساب', perms: 'الصلاحيات', password_reset: 'إعادة تعيين كلمة السر', direction: 'نوع الفاتورة', trucks: 'الجرارات', tons: 'الأطنان', total: 'الإجمالي', lines: 'الأصناف',
  arrival_date: 'تاريخ الوصول', driver_name: 'السائق', cargo_type: 'الحمولة', coordination: 'التنسيق', stage: 'الموقف', rate: 'سعر الصرف', item: 'الصنف', qty_text: 'العدد', qty: 'العدد', items: 'الأصناف', price: 'سعر الوحدة',
  note: 'بيان المصروف', truck: 'الجرار', reason: 'سبب الحذف',
  job: 'الوظيفة', category: 'نوع العمالة', pay: 'طريقة الحساب', work_days: 'أيام العمل', overtime_rate: 'أجر الساعة الإضافية', start_date: 'تاريخ البداية',
  worker: 'العامل', worker_id: 'رقم العامل', status: 'الحالة', check_in: 'الحضور', check_out: 'الانصراف', overtime: 'ساعات إضافية', trips: 'الطلعات', voided: 'سبب الحذف' };
const CUSTOM_KIND = { transfer: 'تحويل للعهدة', spend: 'تدبير وصرف', fee: 'مصاريف تحويل', in: 'وارد', out: 'منصرف', off_books: 'خارج الحسبة', third_party: 'عهدة طرف الغير', ...EXPENSE_LABEL };
function auditValue(key, v, row, table) {
  if (v === null || v === undefined || v === '') return 'فاضي';
  if (key === 'category') return W_CATEGORY[v] || v;
  if (key === 'status') return W_STATUS[v] || v;
  if (key === 'pay' && W_PAY[v]) return W_PAY[v];
  if (key === 'kind' && table === 'worker_payments') return W_KIND[v] || v;
  if (table === 'workers' && key === 'rate') return money(v, 'EGP');
  if (table === 'attendance' && key === 'rate') return money(v, 'EGP');
  if (key === 'overtime_rate') return money(v, 'EGP');
  if (['amount', 'total', 'opening_egp', 'opening_usd'].includes(key)) {
    const usd = key === 'opening_usd' || row.currency === 'USD' || (table === 'shipments' && !row.currency);
    return money(v, usd ? 'USD' : 'EGP');
  }
  if (key === 'party_id') return parties.find((p) => p.id === v)?.name || 'طرف رقم ' + v;
  if (key === 'kind') return KINDS[v] || CUSTOM_KIND[v] || v;
  if (key === 'type') return TYPES[v] || v;
  if (key === 'role') return ROLES[v] || v;
  if (key === 'stage') return TRUCK_STAGES.find((s) => s[0] === v)?.[1] || v;
  if (key === 'direction') return v === 'sale' ? 'فاتورة عميل' : 'فاتورة مورد';
  if (key === 'trucks') return v.map((l) => `${l.truck || 'جرار رقم ' + l.truck_id} (${l.tons} طن)`).join('، ') || 'من غير جرار';
  if (key === 'currency') return v === 'USD' ? 'دولار' : 'جنيه';
  if (key === 'active') return v ? 'مفعل' : 'موقوف';
  if (key === 'password_reset') return v ? 'أيوه' : 'لا';
  if (key === 'perms') {
    let p = v;
    try { if (typeof v === 'string') p = JSON.parse(v); } catch { return v; }
    return Object.entries(p).map(([s, l]) => `${SECTION_NAMES[s] || s}: ${l === 'edit' ? 'تعديل' : 'مشاهدة'}`).join('، ') || 'بدون';
  }
  if (key === 'lines') return invoiceLines({ lines: v });
  if (key === 'items') return v.map((l) => l.item + ' · ' + Quantity.display(l)).join('، ');
  if (key === 'qty') return Quantity.display(row);
  return String(v);
}
function explain(a) {
  const [table, id] = a.target.split(':');
  let d = {};
  try { d = a.detail ? JSON.parse(a.detail) : {}; } catch { d = {}; }
  const what = TARGETS[table] || table;
  const lines = (row, keys) => keys.filter((k) => FIELDS[k] && !(k === 'qty' && row.qty_text) && row[k] !== '' && row[k] !== null && row[k] !== undefined)
    .map((k) => h('div', { class: 'sub' }, `${FIELDS[k]}: ${auditValue(k, row[k], row, table)}`));
  if (a.action === 'restore') return ['استرجع نسخة احتياطية (البيانات كلها اتبدلت بيها)'];
  if (table.startsWith('import')) return [table === 'import_trucks' ? 'استورد حركة الجرارات من ملف الإكسيل' : 'استورد الحسابات من ملف الإكسيل'];
  if (a.action === 'password') return ['غيّر كلمة السر بتاعته'];
  if (a.action === 'void') return [`حذف ${what} رقم ${id}`, ...lines(d, Object.keys(d))];
  if (a.action === 'untrash') return [`رجّع ${what} رقم ${id} من سلة المحذوفات`, ...lines(d, Object.keys(d))];
  if (a.action === 'delete') return [`حذف ${what} رقم ${id} نهائياً`, ...lines(d, Object.keys(d))];
  if (a.action === 'create') return [`أضاف ${what} جديد`, ...lines(d, Object.keys(d))];
  if (!d.before) return [`عدّل ${what} رقم ${id}`, ...lines(d, Object.keys(d))];
  const same = (k) => JSON.stringify(d.before[k] ?? '') === JSON.stringify(d.after[k] ?? '');
  const changed = Object.keys(d.after).filter((k) => FIELDS[k] && !(k === 'qty' && d.after.qty_text) && !same(k));
  const title = d.after.description || d.after.name || d.after.cargo_type || d.after.item || '';
  return [`عدّل ${what} رقم ${id}${title ? ' «' + title + '»' : ''}`,
    ...(changed.length ? changed.map((k) => h('div', { class: 'sub' },
      `${FIELDS[k]}: من «${auditValue(k, d.before[k], d.before, table)}» إلى «${auditValue(k, d.after[k], d.after, table)}»`)) : [h('div', { class: 'sub' }, 'حفظ من غير ما يغير حاجة')])];
}
setPage('audit', () => async () => {
  const rows = await api('/audit');
  const exportAudit = () => downloadCsv('سجل العمليات', ['الوقت', 'مين', 'عمل إيه'],
    rows.map((a) => [new Date(a.at).toLocaleString('ar-EG-u-nu-latn', { dateStyle: 'medium', timeStyle: 'short' }), a.author || '', h('div', null, explain(a)).textContent]));
  return [head('سجل العمليات (آخر 500)', h('button', { class: 'ghost', onclick: exportAudit }, 'تصدير إكسيل')), table([
    { t: 'الوقت', num: true, v: (a) => new Date(a.at).toLocaleString('ar-EG-u-nu-latn', { dateStyle: 'medium', timeStyle: 'short' }) },
    { t: 'مين', v: (a) => a.author || '—' },
    { t: 'عمل إيه', v: (a) => explain(a) },
  ], rows)];
});

// ---------- استرجاع نسخة احتياطية ----------
async function restoreBackup(file) {
  if (!confirm(`هيتم استبدال كل البيانات اللي على السيستم ببيانات الملف «${file.name}»، وكلمات السر هترجع زي ما كانت فيه. متأكد؟`)) return;
  const res = await fetch('/api/restore', { method: 'POST', headers: { 'X-App': '1', 'Content-Type': 'application/octet-stream' }, body: file });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return toast(data.error || 'حصل خطأ');
  const c = data.counts;
  alert(`تم نقل البيانات: ${c.entries} حركة حساب، ${c.parties} طرف، ${c.truck_movements} حركة جرار، ${c.users} حساب.\nادخل تاني باسم المستخدم وكلمة السر اللي كانوا في النسخة.`);
  location.reload();
}
setPage('users', (original) => async () => {
  const nodes = await original();
  const input = h('input', { type: 'file', onchange: (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) restoreBackup(f).catch((x) => toast(x.message)); } });
  input.hidden = true;
  nodes[0].append(h('button', { type: 'button', class: 'ghost', onclick: () => input.click() }, 'استرجاع نسخة'), input);
  return nodes;
});

// ---------- لوحة المتابعة ----------
const monthName = (m) => new Date(m + '-15').toLocaleDateString('ar-EG-u-nu-latn', { month: 'long' });
const whole = (c) => Math.round(c / 100).toLocaleString('en-US');
const compact = (c) => new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 }).format(c / 100);
const sized = (el, prop, pct) => { el.style[prop] = pct + '%'; return el; };
const panel = (title, ...kids) => h('section', { class: 'chart' }, h('h3', null, title), kids);
const nothing = (text) => h('p', { class: 'sub' }, text);
// سقف مقروء للمحور: 1 أو 2 أو 4 أو 5 مضروب في عشرة
function niceMax(v) {
  const step = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 4, 5, 8, 10].map((m) => m * step).find((x) => x >= v);
}
function dueBlock(egp, usdDue) {
  const rate = egp.outgoing > 0 ? Math.min(100, (egp.receipt / egp.outgoing) * 100) : 0;
  return h('section', { class: 'due' },
    h('div', null, h('span', { class: 'label' }, egp.remaining < 0 ? 'وارد زيادة عن الصادر' : 'المطلوب تحصيله'),
      h('b', { class: 'big' }, whole(Math.abs(egp.remaining)), h('small', null, 'ج.م')),
      usdDue ? h('span', { class: 'usd' }, `وبالدولار: ${money(usdDue, 'USD')}`) : null),
    h('div', null, h('span', { class: 'label' }, `اتحصّل ${Math.round(rate)}% من الصادر`),
      h('div', { class: 'meter', role: 'img', 'aria-label': `نسبة التحصيل ${Math.round(rate)}%` }, sized(h('i'), 'width', rate)),
      h('dl', null, h('div', null, h('dt', null, 'إجمالي الصادر'), h('dd', null, whole(egp.outgoing))),
        h('div', null, h('dt', null, 'إجمالي الوارد'), h('dd', null, whole(egp.receipt))))));
}
function routeBlock(t) {
  const stops = [['منتظر نفق', t.tunnel_wait], ['منتظر التعتيق', t.sinai_wait], ['مخزن أبناء سيناء', t.sinai_store], ['تم التعتيق في المعبر', t.crossing]];
  return panel('الجرارات على خط السير', h('ol', { class: 'route' }, stops.map(([label, n]) => h('li', { class: n ? 'has' : null }, h('b', null, n || 0), label))));
}
function monthlyBlock(months, undated) {
  const missing = undated?.count ? h('p', { class: 'sub' }, `${undated.count} حركة من غير تاريخ مش ظاهرة في الرسم: صادر ${whole(undated.outgoing)} ووارد ${whole(undated.received)} ج.م. اكتب تاريخها عشان تظهر.`) : null;
  const shown = months.slice(-6);
  if (!shown.length) return panel('الصادر والوارد شهرياً', nothing('لسه مفيش حركات بتاريخ'), missing);
  const top = niceMax(Math.max(100, ...shown.flatMap((m) => [m.outgoing, m.received])));
  const full = (m) => `${monthName(m.month)} ${m.month.slice(0, 4)}`;
  const lines = [1, 0.75, 0.5, 0.25].map((f) => sized(h('div', { class: 'grid-line' }, h('span', null, compact(top * f))), 'top', (1 - f) * 100));
  const cols = h('div', { class: 'cols' }, shown.map((m) => h('div', { class: 'col', tabindex: '0', 'aria-label': `${full(m)}: الصادر ${whole(m.outgoing)}، الوارد ${whole(m.received)}` },
    sized(h('i'), 'height', (m.outgoing / top) * 100), sized(h('i', { class: 's2' }), 'height', (m.received / top) * 100),
    h('div', { class: 'tip' }, h('b', null, full(m)), h('div', null, 'الصادر: ' + whole(m.outgoing)), h('div', null, 'الوارد: ' + whole(m.received))))));
  const figures = h('details', { class: 'figures' }, h('summary', null, 'عرض الأرقام'), h('table', null,
    h('thead', null, h('tr', null, ['الشهر', 'الصادر', 'الوارد'].map((t) => h('th', null, t)))),
    h('tbody', null, shown.map((m) => h('tr', null, h('td', null, full(m)), h('td', null, whole(m.outgoing)), h('td', null, whole(m.received)))))));
  return panel('الصادر والوارد شهرياً (جنيه)', h('div', { class: 'legend' }, h('span', null, 'الصادر'), h('span', { class: 's2' }, 'الوارد')),
    h('div', { class: 'plot' }, lines, cols), h('div', { class: 'xaxis' }, shown.map((m) => h('span', null, monthName(m.month)))), missing, figures);
}
function splitBlock(split) {
  const parts = [['فواتير البضائع', split.goods, 's1'], ['النولون والبياتات', split.freight, 's2'], ['المصروفات النثرية', split.expense, 's3']];
  const total = parts.reduce((a, p) => a + p[1], 0);
  if (!total) return panel('الصادر رايح في إيه', nothing('لسه مفيش صادر مسجل'));
  return panel('الصادر رايح في إيه',
    h('div', { class: 'stacked' }, parts.filter((p) => p[1] > 0).map(([, v, c]) => sized(h('i', { class: c }), 'flexBasis', (v / total) * 100))),
    h('ul', { class: 'rows' }, parts.map(([label, v, c]) => h('li', null, h('span', { class: 'dot ' + c }), h('span', null, label), h('b', null, whole(v)), h('span', { class: 'pct' }, Math.round((v / total) * 100) + '%')))));
}
function debtBlock(balances) {
  if (!balances.length) return panel('أكبر المديونيات', nothing('محدش عليه فلوس دلوقتي'));
  const max = Math.max(...balances.map((b) => b.value));
  return panel('أكبر المديونيات (جنيه)', h('ul', { class: 'rank' }, balances.map((b) => h('li', null,
    h('div', null, h('a', { href: '#statement/' + b.id }, b.name), h('b', null, whole(b.value))), sized(h('i'), 'width', (b.value / max) * 100)))));
}
setPage('summary', (original) => async () => {
  const [content, d] = await Promise.all([original(), api('/charts')]);
  const dash = h('div', { class: 'dash' }, dueBlock(d.egp, d.usd_due), routeBlock(d.trucks),
    h('div', { class: 'dash-grid' }, monthlyBlock(d.months, d.undated), debtBlock(d.balances)), splitBlock(d.split));
  content.splice(content.length - 1, 0, dash);
  return content;
});

// ---------- حاسبة صافي الأرباح (للمدير) ----------
const PROFIT_LINES = [
  ['goods', 'فواتير البضائع', 'in'], ['freight', 'النولون والبياتات', 'in'], ['usd_sales', 'فواتير العملاء بالدولار', 'in', 'USD'],
  ['purchase', 'مشتريات من الموردين', 'out'], ['usd_imports', 'فواتير الاستيراد', 'out', 'USD'], ['expense', 'المصروفات النثرية والإيجارات', 'out'],
  ['truck_expenses', 'مصروفات الجرارات (طريق وموازين)', 'out'], ['wages', 'أجور العمال', 'out'], ['transfer_fees', 'مصاريف تحويل العملة', 'out'],
];
async function profitPage() {
  const from = h('input', { type: 'date' }), to = h('input', { type: 'date' });
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem('profit') || '{}'); } catch { saved = {}; }
  const rate = h('input', { type: 'number', step: 'any', min: '0', value: saved.rate || '', placeholder: 'مثلاً 50' });
  const result = h('div', { class: 'profit-result', role: 'status' });
  const inputs = {}, checks = {};
  let extra = 0;
  const other = h('input', { type: 'number', step: 'any', value: '0', oninput: () => calc() });
  const calc = () => {
    let income = 0, cost = 0, needRate = false;
    for (const [key, , side, cur] of PROFIT_LINES) {
      if (!checks[key].checked) continue;
      let v = Number(inputs[key].value) || 0;
      if (cur === 'USD') { if (v && !Number(rate.value)) needRate = true; v *= Number(rate.value) || 0; }
      if (side === 'in') income += v; else cost += v;
    }
    extra = Number(other.value) || 0;
    cost += extra;
    const net = income - cost;
    const fmt = (v) => money(Math.round(v * 100), 'EGP');
    // من غير تكلفة بضاعة الرقم مش «ربح»، فمنسميهوش كده ولا نطلع له هامش
    const noGoodsCost = income > 0 && !extra && !Number(inputs.purchase.value) && !Number(inputs.usd_imports.value);
    result.replaceChildren(needRate ? h('p', { class: 'err' }, 'اكتب سعر الدولار عشان مبالغ الدولار تدخل في الحسبة') : '',
      noGoodsCost ? h('p', { class: 'err' }, 'تكلفة البضاعة مش متسجلة، فالرقم اللي تحت مش الربح. اكتبها في «تكاليف تانية» أو سجل مشتريات الموردين.') : '',
      h('div', { class: 'cards' }, card('إجمالي الإيرادات', fmt(income)), card('إجمالي التكاليف', fmt(cost))),
      h('div', { class: 'net ' + (net < 0 ? 'loss' : 'gain') }, h('span', null, net < 0 ? 'صافي الخسارة' : noGoodsCost ? 'الإيرادات ناقص المصاريف (قبل تكلفة البضاعة)' : 'صافي الربح'), h('b', null, fmt(Math.abs(net))),
        income > 0 && !noGoodsCost && h('span', null, `هامش ${((net / income) * 100).toFixed(1)}%`)));
  };
  const line = ([key, label, , cur]) => {
    checks[key] = h('input', { type: 'checkbox', onchange: calc });
    checks[key].checked = !saved.off?.includes(key);
    inputs[key] = h('input', { type: 'number', step: 'any', 'aria-label': label, oninput: calc });
    return h('div', { class: 'profit-line' }, h('label', null, checks[key], `${label} (${cur === 'USD' ? 'دولار' : 'جنيه'})`), inputs[key]);
  };
  const side = (s, title) => h('section', { class: 'chart' }, h('h3', null, title), PROFIT_LINES.filter((l) => l[2] === s).map(line));
  const revenue = side('in', 'الإيرادات'), costs = side('out', 'التكاليف');
  costs.append(h('div', { class: 'profit-line' }, h('label', null, 'تكاليف تانية مش متسجلة (جنيه)'), other));
  const range = h('p', { class: 'sub' });
  const load = async () => {
    range.textContent = from.value || to.value ? 'البنود اللي من غير تاريخ مش داخلة في الفترة المحددة. امسح التاريخين عشان تحسب الكل.' : '';
    const d = await api(`/profit?from=${from.value}&to=${to.value}`);
    for (const [key] of PROFIT_LINES) inputs[key].value = d[key] / 100;
    calc();
  };
  const remember = () => { try { localStorage.setItem('profit', JSON.stringify({ rate: rate.value, off: PROFIT_LINES.map((l) => l[0]).filter((k) => !checks[k].checked) })); } catch { /* التخزين مقفول */ } };
  [from, to].forEach((i) => i.addEventListener('change', () => load().catch((e) => toast(e.message))));
  rate.addEventListener('input', () => { calc(); remember(); });
  revenue.addEventListener('change', remember);
  costs.addEventListener('change', remember);
  await load();
  return [head('حاسبة صافي الأرباح'),
    h('p', { class: 'note' }, 'الأرقام جاية من السيستم. علّم على البنود اللي بتدخل في الربح، وتقدر تغيّر أي رقم للتجربة من غير ما يتغير حاجة في الحسابات.'),
    h('div', { class: 'filters' }, h('label', null, 'من تاريخ', from), h('label', null, 'إلى تاريخ', to), h('label', null, 'سعر الدولار بالجنيه', rate)),
    range,
    result, h('div', { class: 'charts' }, revenue, costs)];
}
PAGES.splice(PAGES.findIndex((p) => p[0] === 'users'), 0, ['profit', 'حاسبة الأرباح', () => me.role === 'admin', profitPage, 'الإدارة']);

// ---------- المساعد الذكي ----------
let chatOwner = null;
let history_ = [];
const chatLog = h('div', { class: 'chat-log', 'aria-live': 'polite' });
const chatInput = h('input', { placeholder: 'اسأل أو اطلب: ضيف، عدّل، الغي...', maxlength: '2000', 'aria-label': 'سؤالك' });
const bubble = (who, text) => { const b = h('div', { class: 'msg ' + who }, text); chatLog.append(b); chatLog.scrollTop = chatLog.scrollHeight; return b; };
// المساعد بيقترح بس، والتنفيذ لما المستخدم يضغط تأكيد
function actionCard(a, owner) {
  const state = h('div', { class: 'state' });
  const settle = (text, told) => {
    buttons.remove();
    state.textContent = text;
    if (told && owner === chatOwner) history_ = [...history_, { role: 'user', content: `[${told}: ${a.title}]` }].slice(-8);
  };
  const confirm = h('button', { type: 'button', onclick: async () => {
    if (owner !== chatOwner) return;
    confirm.disabled = true; state.textContent = '';
    try {
      await api(a.path, a.method, a.body);
      settle('اتنفذ واتسجل في النظام', 'أكدت واتنفذ');
      render();
    } catch (e) { confirm.disabled = false; state.textContent = e.message; }
  } }, 'تأكيد');
  const buttons = h('div', { class: 'actions' }, confirm, h('button', { type: 'button', class: 'ghost', onclick: () => settle('اتلغى، ومفيش حاجة اتغيرت', 'رفضت') }, 'إلغاء'));
  chatLog.append(h('div', { class: 'msg bot proposal' + (a.path.endsWith('/void') ? ' danger-card' : '') }, h('b', null, a.title),
    h('ul', null, a.lines.map((l) => h('li', null, l))), buttons, state));
  chatLog.scrollTop = chatLog.scrollHeight;
}
const chatPanel = h('section', { class: 'chat', hidden: true, 'aria-label': 'المساعد الذكي' },
  h('header', null, h('b', null, 'المساعد الذكي'), h('button', { type: 'button', 'aria-label': 'إغلاق', onclick: () => (chatPanel.hidden = true) }, '×')),
  chatLog, h('form', { onsubmit: async (e) => {
    e.preventDefault();
    const q = chatInput.value.trim();
    const send = e.target.querySelector('button');
    if (!q || send.disabled) return;
    chatInput.value = '';
    bubble('user', q);
    const wait = bubble('bot', 'بيفكر...');
    const owner = chatOwner, messages = [...history_, { role: 'user', content: q }];
    send.disabled = true;
    try {
      const { reply, actions = [] } = await api('/chat', 'POST', { messages });
      if (owner === chatOwner) {
        const note = actions.map((a) => `\n[اتعرض على المستخدم للتأكيد: ${a.title}]`).join('');
        history_ = [...messages, { role: 'assistant', content: reply + note }].slice(-8);
        wait.textContent = reply.replaceAll('**', '');
        for (const a of actions) actionCard(a, owner);
      }
    } catch (x) { wait.textContent = x.message; wait.classList.add('fail'); }
    send.disabled = false;
    chatLog.scrollTop = chatLog.scrollHeight;
  } }, chatInput, h('button', { type: 'submit' }, 'إرسال')));
const chatButton = h('button', { type: 'button', class: 'chat-open', onclick: () => { chatPanel.hidden = !chatPanel.hidden; if (!chatPanel.hidden) chatInput.focus(); } }, 'اسأل المساعد');
document.body.append(chatPanel);
searchBar.append(chatButton);

// ---------- مع كل رسم للصفحة: زرار القائمة على الموبايل وإظهار المساعد ----------
new MutationObserver(() => {
  const side = $app.querySelector('.side');
  if (side && !side.querySelector('.menu')) {
    const menu = h('button', { type: 'button', class: 'menu', 'aria-expanded': 'false', onclick: () => {
      menu.setAttribute('aria-expanded', String(side.classList.toggle('open')));
    } }, '☰ القائمة');
    side.querySelector('.brand').after(menu);
  }
  if (!side) chatPanel.hidden = true;
  // محادثة مستخدم متتنقلش لمستخدم تاني على نفس الجهاز
  if (!me || me.id !== chatOwner) { chatOwner = me?.id ?? null; history_ = []; chatLog.replaceChildren(); if (me) bubble('bot', 'أهلاً ' + me.name + '. اسألني عن حساباتك.'); }
}).observe($app, { childList: true });
if (me) render();
