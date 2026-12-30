'use strict';
// كل النصوص بتتحط كـ text nodes (مفيش innerHTML) عشان مفيش XSS
const COMPANY = window.BRAND.company; // من /brand.js حسب النسخة
const $app = document.getElementById('app');
let me = null;
let parties = [];

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (v !== false && v !== null && v !== undefined) el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}
async function api(path, method = 'GET', body) {
  const res = await fetch('/api' + path, { method, headers: { 'X-App': '1', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (res.headers.get('x-demo') && !document.querySelector('.demo')) document.body.prepend(h('div', { class: 'demo' }, 'نسخة تجريبية: أي بيانات هنا بتتمسح لوحدها. متدخلش حسابات حقيقية.'));
  if (!res.ok) {
    if (res.status === 401 && me) { me = null; showLogin(); }
    throw new Error(data.error || 'حصل خطأ');
  }
  return data;
}
const toast = (msg, action) => {
  const t = document.getElementById('toast');
  t.replaceChildren(h('span', null, msg));
  t.className = 'show';
  if (action) t.append(h('button', { type: 'button', class: 'ghost small', onclick: () => {
    t.className = ''; action.run();
  } }, action.title));
  clearTimeout(t._t); t._t = setTimeout(() => (t.className = ''), action ? 7000 : 2500);
};
const can = (s, level = 'view') => me.role === 'admin' || (me.role === 'staff' && (me.perms[s] === 'edit' || (level === 'view' && me.perms[s] === 'view')));
const money = (c, cur) => (c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + (cur ? (cur === 'USD' ? ' $' : ' ج.م') : '');
const today = () => new Date().toLocaleDateString('en-CA');
const searchText = (text) => String(text ?? '').toLowerCase().replace(/[٠-٩۰-۹]/g, (d) => d.charCodeAt(0) & 15)
  .replace(/[\u064B-\u065F\u0670\u0640]/g, '').replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/٫/g, '.').replace(/٬/g, '');
function matchesText(q, ...fields) {
  const value = searchText(fields.join(' '));
  return searchText(q).trim().split(/\s+/).every((word) => value.includes(word));
}
const KINDS = { goods: 'فاتورة بضاعة (عليه)', freight: 'نولون / بياتة (عليه)', expense: 'مصروف / إيجار', receipt: 'تحصيل وارد (له)', paid: 'سداد لمورد (شركة) (عليه)', purchase: 'مشتريات من مورد (شركة) (له)',
  shipment_sale: 'فاتورة عميل بالدولار', shipment_purchase: 'فاتورة استيراد' };
const TYPES = { client: 'عميل (مستورد)', trader: 'عميل (مستورد)', supplier: 'مورد (شركة)' };
const PARTY_TYPE_OPTIONS = [['client', 'عميل (مستورد)'], ['supplier', 'مورد (شركة)']];
const partyTypeOptions = (current) => [...PARTY_TYPE_OPTIONS, ...(current === 'trader' ? [['trader', 'عميل (مستورد)']] : [])];
const SECTION_NAMES = { parties: 'العملاء والموردون', goods: 'فواتير البضائع', freight: 'النولون والبياتات', expenses: 'المصروفات النثرية', money: 'المبيعات والتحويلات',
  usd: 'الدولار والاستيراد', trucks: 'حركة جرارات التصدير', custody: 'عهدة الاستيراد', stock: 'جرد المخزن والملاحظات', memos: 'بنود خارج الحسبة', workers: 'العمال والأجور', reports: 'الملخص وكشوف الحساب' };

const TRUCK_STAGES = [
  ['', 'لم تبدأ الحركة'], ['tunnel', 'منتظر نفق'], ['sinai_wait', 'منتظر التعتيق في مخزن أبناء سيناء'],
  ['sinai_store', 'مخزن أبناء سيناء'], ['crossing', 'تم التعتيق في المعبر'],
];
const TRUCK_COORDINATIONS = [['', '— غير محدد —'], ['تنسيق هندي', 'تنسيق هندي'], ['تنسيق عمي أمين', 'تنسيق عمي أمين'], ['يُحدد لاحقاً', 'يُحدد لاحقاً']];
const TRUCK_STAGE_CLASS = { crossing: 'st-green', sinai_store: 'st-blue', sinai_wait: 'st-orange', tunnel: 'st-yellow', '': 'st-gray' };

// صيغة واضحة للرصيد بدل السالب والموجب
const balance = (c, cur, forParty) => c === 0 ? h('span', null, money(0, cur))
  : h('span', { class: c > 0 ? 'red' : 'green' }, money(Math.abs(c), cur), ' ', forParty ? (c > 0 ? 'عليك' : 'لك') : (c > 0 ? 'عليه' : 'له'));

// ---------- مكونات عامة ----------
const letterhead = (extra) => h('div', { class: 'letterhead' }, h('img', { src: '/logo.png', alt: '' }),
  h('div', null, h('b', null, COMPANY), 'تاريخ الطباعة: ' + today(), extra && h('div', null, extra)));
const wrap = (v) => (Array.isArray(v) ? (v.flat(Infinity).some(Boolean) ? h('div', null, v) : '') : v);
function table(cols, rows, { rowClass, foot, cls, emptyText = 'لا توجد بيانات بعد', latest } = {}) {
  rows = rows.filter((r) => !r?.voided); // المحذوف مكانه «سلة المحذوفات» بس
  if (!rows.length) return h('div', { class: 'tablebox empty' }, emptyText);
  // الأحدث = آخر حاجة اتضافت (أكبر رقم)، وفي كشف الحساب المترتب بالتاريخ = آخر سطر
  const live = rows.length > 1 ? rows : [];
  const newest = latest === 'last' ? live.at(-1) : latest === 'first' ? live[0] : live.reduce((a, r) => (typeof r.id === 'number' && !(a?.id > r.id) ? r : a), undefined);
  return h('div', { class: 'tablebox stack' + (cls ? ' ' + cls : '') }, h('table', null,
    h('thead', null, h('tr', null, cols.map((c) => h('th', { class: c.act ? 'act' : null }, c.t)))),
    h('tbody', null, rows.map((r, i) => h('tr', { class: [rowClass?.(r), r === newest && 'latest'].filter(Boolean).join(' ') || null, 'data-id': r.id }, cols.map((c) => h('td', { class: c.num ? 'num' : c.act ? 'act' : null, 'data-label': c.t }, wrap(c.v(r, i))))))),
    foot ? h('tfoot', null, h('tr', null, foot.map((f) => h('td', { class: 'num' }, f)))) : null));
}
// تابات موحدة لكل الصفحات، وبتفتكر آخر تاب في كل صفحة
const activeTabs = {};
function tabbed(page, tabs) {
  if (!tabs.some((t) => t[0] === activeTabs[page])) activeTabs[page] = tabs[0][0];
  const panels = tabs.map(([key, title, content, printClass]) => h('section', { class: 'tab-page' + (printClass ? ' ' + printClass : ''), 'data-tab': key, role: 'tabpanel', 'aria-label': title },
    h('h3', { class: 'tab-title' }, title), content));
  const bar = h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'أقسام الصفحة' }, tabs.map(([key, title]) => h('button', { type: 'button', role: 'tab', 'data-tab': key, onclick: () => show(key) }, title)));
  bar.addEventListener('keydown', (e) => {
    const i = tabs.findIndex(([key]) => activeTabs[page] === key);
    const next = { ArrowLeft: i + 1, ArrowRight: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    const button = bar.children[(next + tabs.length) % tabs.length];
    show(button.dataset.tab);
    button.focus();
  });
  function show(key) {
    activeTabs[page] = key;
    for (const el of [...panels, ...bar.children]) el.classList.toggle('on', el.dataset.tab === key);
    for (const el of bar.children) {
      el.setAttribute('aria-selected', String(el.dataset.tab === key));
      el.tabIndex = el.dataset.tab === key ? 0 : -1;
    }
  }
  show(activeTabs[page]);
  return h('div', { class: 'tabbed' }, bar, panels);
}
// ---------- التصدير (بناء الملف في excel.js) ----------
let collecting = null; // وقت تصدير السجل الكامل بنجمع الأقسام بدل ما ننزل كل واحد لوحده
function downloadCsv(name, header, rows, sums) {
  const sheet = plainSheet(name, header, rows, sums);
  if (collecting) collecting.push(sheet);
  else saveWorkbook(name, [sheet]);
}
// بيانات ملف الحساب: كل قسم المستخدم ممنوع منه مبيتطلبش أصلاً
async function accountData() {
  const sections = { freight: 'freight', goods: 'goods', expense: 'expenses', receipt: 'money' };
  const data = { allowed: (key) => can(sections[key]), entries: await api('/entries') };
  data.usd = can('usd');
  if (can('usd') || can('goods')) data.shipments = await api('/shipments');
  for (const key of ['custody', 'memos', 'stock']) if (can(key)) data[key] = await api('/' + key);
  const names = new Set([...data.entries, ...(data.shipments || []).filter((s) => s.currency === 'EGP').map(asEntry)].filter((e) => e.currency !== 'USD' && !e.voided && e.party && !['paid', 'purchase'].includes(e.kind)).map((e) => e.party));
  if (names.size === 1) data.party = [...names][0];
  return data;
}
const truckData = async () => truckSheets(await api('/trucks'), await api('/truck-expenses'));
async function exporting(fn) {
  try { toast('بنجهز الملف...'); await fn(); } catch (e) { toast(e.message); }
}
const exportAccounts = () => exporting(async () => {
  const data = await accountData();
  saveWorkbook(`${data.party ? 'حساب ' + data.party : 'الحسابات'} ${today()}`, accountSheets(data));
});
const exportTrucks = () => exporting(async () => saveWorkbook('حركة جرارات التصدير ' + today(), await truckData()));
// شيت قسم واحد بنفس شكله في ملف الحساب وبإجماليه
const exportSection = (name) => exporting(async () => {
  const sheet = accountSheets(await accountData()).find((s) => s.name === name);
  if (!sheet) return toast('مفيش بيانات للتصدير');
  saveWorkbook(`${name} ${today()}`, [sheet]);
});
// كل المسموح للحساب في ملف واحد: شيتات الحساب، وبعدها الجرارات، وبعدها أرصدة العملاء وسجل العمليات
const exportAll = () => exporting(async () => {
  const sheets = accountSheets(await accountData());
  if (can('trucks')) sheets.push(...await truckData());
  if (can('workers')) sheets.push(...await allWorkerSheets());
  collecting = sheets;
  try {
    for (const [key, , allowed, render] of PAGES) {
      if (!['parties', 'audit'].includes(key) || !allowed()) continue;
      const nodes = [await render()].flat(Infinity);
      nodes.flatMap((n) => (n?.querySelectorAll ? [...n.querySelectorAll('button')] : [])).find((b) => b.textContent === 'تصدير إكسيل')?.click();
    }
    saveWorkbook('السجل الكامل ' + today(), sheets);
  } finally { collecting = null; }
});

function field(f, value) {
  let input;
  if (f.options) input = h('select', { name: f.n, required: f.req }, f.options.map(([v, t]) => h('option', { value: v, selected: String(v) === String(value ?? '') }, t)));
  else input = h('input', { name: f.n, type: f.type || 'text', step: f.type === 'number' ? 'any' : null, value: value ?? (f.type === 'date' ? today() : ''),
    required: f.req, list: f.list, placeholder: f.placeholder, inputmode: f.mode, maxlength: f.max,
    autocomplete: f.type === 'password' ? 'new-password' : 'off' });
  return h('div', { class: 'field' }, h('label', null, f.t, input));
}
const optionalFields = (title, ...content) => h('details', { class: 'optional' }, h('summary', null, title), content);
function modal(title, content, onSave, { saveLabel, extra, summary, cls, onDone } = {}) {
  const err = h('div', { class: 'err', role: 'alert' });
  const del = title.startsWith('حذف');
  const save = h('button', { type: 'submit', class: del ? 'danger' : 'save' }, saveLabel || (del ? 'حذف' : 'حفظ'));
  const cancel = h('button', { type: 'button', class: 'ghost', onclick: () => dlg.close() }, 'إغلاق');
  const buttons = [save, extra, cancel].filter(Boolean);
  const dlg = h('dialog', { class: cls, 'aria-label': title }, h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      if (save.disabled) return;
      err.textContent = '';
      buttons.forEach((b) => b.disabled = true);
      try {
        const result = await onSave(Object.fromEntries(new FormData(e.target)), e.submitter);
        dlg.close();
        toast(result?.moved ? 'تم الحفظ وإدخال البضاعة للمخزن' : del ? 'تم الحذف' : 'تم الحفظ', result?.nextAction);
        if (onDone) onDone(result);
        else render();
      } catch (x) {
        err.textContent = x.message;
        err.scrollIntoView({ block: 'nearest' });
        buttons.forEach((b) => b.disabled = false);
      }
    },
  }, h('h3', null, title), content, h('footer', { class: 'dialog-footer' }, err, summary, h('div', { class: 'actions' }, buttons))));
  dlg.addEventListener('cancel', (e) => { if (save.disabled) e.preventDefault(); });
  dlg.addEventListener('invalid', (e) => { const section = e.target.closest('details'); if (section) section.open = true; }, true);
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  return dlg;
}
const form = (title, fields, values, onSave) => modal(title, h('div', { class: 'grid2' }, fields.map((f) => field(f, values[f.n]))), onSave);
const voidModal = (path) => modal('حذف السطر ده؟', [h('p', null, 'هيختفي من الكشف ومن الإجماليات. المدير يقدر يرجعه من «سلة المحذوفات».'), field({ n: 'reason', t: 'سبب الحذف (اختياري)' })],
  (b) => api(path + '/void', 'POST', { reason: b.reason.trim() || 'بدون سبب' }));

const partyOptions = (selected, empty = '— بدون طرف —') => [['', empty], ...parties.filter((p) => p.active || p.id === selected).map((p) => [p.id, `${p.name} · ${p.type === 'supplier' ? 'مورد' : 'عميل'}`])];

// ---------- صفحات الحركات ----------
const ENTRY_PAGES = {
  goods: { title: 'فواتير البضائع', sheet: 'كشف فواتير البضائع والشحنات', section: 'goods', kinds: ['goods', 'purchase'], cur: 'EGP' },
  freight: { title: 'النولون والبياتات', sheet: 'كشف حساب النولون والبياتات والمصاريف التشغيلية', section: 'freight', kinds: ['freight'], cur: 'EGP' },
  expenses: { title: 'المصروفات النثرية والإيجارات', sheet: 'كشف المصروفات النثرية والإيجارات والتشغيل', section: 'expenses', kinds: ['expense'], cur: 'EGP' },
  money: { title: 'المبيعات والتحويلات', sheet: 'كشف المبيعات والتحويلات الواردة', section: 'money', kinds: ['receipt', 'paid'], cur: 'EGP' },
  usdpay: { title: 'مدفوعات الدولار', sheet: 'تسوية السداد بحساب الدولار', section: 'usd', kinds: ['receipt', 'paid'], cur: 'USD' },
};
async function entryForm(page, e) {
  // سطور كشف الحساب ناقصة الملاحظة الداخلية، فبنجيب السطر كامل قبل التعديل
  if (e?.id && e.internal === undefined) {
    try { e = (await api('/entries')).find((x) => x.id === e.id) || e; } catch (x) { return toast(x.message); }
  }
  const picker = page.section === 'goods' ? await truckPicker(e?.trucks) : null;
  const fields = [
    { n: 'party_id', t: 'العميل أو المورد', options: partyOptions(e?.party_id) },
    { n: 'amount', t: page.cur === 'USD' ? 'المبلغ ($)' : 'المبلغ (جنيه)', type: 'number', req: true },
    { n: 'kind', t: 'النوع', options: page.kinds.map((k) => [k, KINDS[k]]) },
    { n: 'date', t: 'التاريخ', type: 'date' },
    { n: 'description', t: 'البيان', req: true },
    { n: 'method', t: 'طريقة الدفع', list: 'methods' },
  ];
  const values = e ? { ...e, amount: e.amount === undefined ? '' : e.amount / 100 } : {};
  const payment = page.kinds.includes('receipt');
  const extra = [
    { n: 'ref', t: 'رقم البند' }, { n: 'notes', t: 'ملاحظة للعميل' }, { n: 'internal', t: 'ملاحظة داخلية' },
  ];
  if (!payment) extra.push(fields.pop());
  const grid = (list) => h('div', { class: 'grid2' }, list.map((f) => field(f, values[f.n])));
  const dlg = modal(e?.id ? 'تعديل الحركة' : payment ? 'تسجيل دفعة' : 'إضافة حركة', [
    grid(fields), optionalFields('ملاحظات وتفاصيل إضافية', grid(extra), picker?.node),
    h('datalist', { id: 'methods' }, ['تحويل نقدي', 'تحويل بنكي', 'إنستاباي', 'تحصيل مبيعات', 'مبيعات مرتجع', 'تغيير عملة', 'شيك'].map((m) => h('option', { value: m }))),
  ], (b) => api('/entries' + (e?.id ? '/' + e.id : ''), e?.id ? 'PUT' : 'POST', { ...b, currency: page.cur, trucks: picker?.value() }));
  if (values.party_id) dlg.querySelector('[name=amount]').focus();
}

async function entriesPage(key) {
  const page = ENTRY_PAGES[key];
  const all = (await api('/entries')).filter((e) => e.currency === page.cur && page.kinds.includes(e.kind));
  if (key === 'goods') all.push(...(await api('/shipments')).filter((s) => s.currency === 'EGP' && !s.voided).map(asEntry));
  const edit = can(page.section, 'edit');
  const search = h('input', { type: 'search', placeholder: 'بحث بالبيان أو الطرف أو الملاحظات', 'aria-label': 'بحث' });
  const from = h('input', { type: 'date', 'aria-label': 'من تاريخ' });
  const to = h('input', { type: 'date', 'aria-label': 'إلى تاريخ' });
  const partyNames = [...new Set(all.map((e) => e.party).filter(Boolean))].sort();
  const who = h('select', { 'aria-label': 'العميل / المورد' }, h('option', { value: '' }, 'كل العملاء والموردين'), partyNames.map((n) => h('option', { value: n }, n)));
  const box = h('div');
  let shown = all;
  let shownSorted = all;
  let runningMap = new Map();
  const body = (e) => [e.description, e.notes && h('div', { class: 'sub' }, e.notes),
    e.internal && h('div', { class: 'sub' }, 'داخلي: ' + e.internal), e.trucks?.length ? h('div', { class: 'sub truck-tag' }, truckText(e)) : null,
    e.invoice && restText(e.raw) && h('div', { class: 'sub' }, restText(e.raw)), e.voided && h('div', { class: 'sub' }, 'ملغاة: ' + e.voided)];
  const amountCol = (t) => ({ t, num: true, v: (e) => money(e.amount, page.cur) });
  const actionCol = { t: '', act: true, v: (e) => (e.voided || !edit) ? null : h('div', { class: 'actions' }, e.invoice ? invoiceButtons(e.raw) : null,
    h('button', { class: 'small ghost', onclick: () => (e.invoice ? invoiceForm(e.raw) : entryForm(page, e)) }, 'تعديل'),
    h('button', { class: 'small danger', onclick: () => voidModal((e.invoice ? '/shipments/' : '/entries/') + e.id) }, 'حذف')) };
  const columns = () => {
    const m = { t: 'م', num: true, v: (e, i) => e.ref || i + 1 };
    const d = { t: 'التاريخ', num: true, v: (e) => e.date || '—' };
    const party = { t: 'الطرف', v: (e) => e.party || '—' };
    if (key === 'goods') return [m, d,
      { t: 'نوع البضاعة والتفاصيل الكاملة', v: (e) => [body(e), h('div', { class: 'sub' }, KINDS[e.kind])] },
      amountCol('المجموع (جنيه)'), party, ...(edit ? [actionCol] : [])];
    if (key === 'freight') return [m, d,
      { t: 'البيان / تفاصيل جرار الشحنة', v: body },
      amountCol('المبلغ (جنيه)'), { t: 'الإجمالي التراكمي', num: true, v: (e) => money(runningMap.get(e.id) || 0, 'EGP') },
      party, ...(edit ? [actionCol] : [])];
    if (key === 'expenses') return [m, d,
      { t: 'البيان / تفصيل المصروف النثري والتشغيلي', v: body }, amountCol('المبلغ (جنيه)'), party, ...(edit ? [actionCol] : [])];
    return [m, d,
      { t: 'نوع الوارد / الدفعة', v: (e) => [KINDS[e.kind], e.method && h('div', { class: 'sub' }, e.method)] },
      { t: 'البيان والتفاصيل الموثقة', v: body }, amountCol(page.cur === 'USD' ? 'المبلغ ($)' : 'المبلغ (جنيه)'), party, ...(edit ? [actionCol] : [])];
  };
  // الأقسام بالجنيه بتتصدر بنفس شيت الإكسيل (بالبحث والفترة المختارين) وبإجماليها
  const exportCsv = () => {
    if (key === 'usdpay') return exportSection('الدولار والاستيراد');
    const own = { goods: 'goods', freight: 'freight', expenses: 'expense', money: 'receipt' }[key];
    const names = new Set(shown.map((e) => e.party).filter(Boolean));
    const sheets = accountSheets({ entries: shown, allowed: (k) => k === own, party: names.size === 1 ? [...names][0] : '' }).filter((x) => x.name !== 'الملخص العام');
    saveWorkbook(`${page.title}${who.value ? ' ' + who.value : ''} ${today()}`, sheets);
  };
  const draw = () => {
    const s = search.value.trim();
    shown = all.filter((e) => (!s || matchesText(s, e.description, truckText(e), e.party, e.notes, KINDS[e.kind]))
      && (!who.value || e.party === who.value) && (!from.value || e.date >= from.value) && (!to.value || e.date <= to.value));
    shownSorted = [...shown].sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
    let running = 0;
    runningMap = new Map();
    for (const e of shownSorted) { if (!e.voided) running += e.amount; runningMap.set(e.id, running); }
    const totals = page.kinds.map((k) => [k, shown.filter((e) => e.kind === k && !e.voided).reduce((t, e) => t + e.amount, 0)]);
    box.replaceChildren(
      h('div', { class: 'cards' }, totals.map(([k, t]) => h('div', { class: 'card key' }, h('span', null, 'إجمالي: ' + KINDS[k]), h('b', null, money(t, page.cur))))),
      table(columns(), key === 'goods' ? shownSorted.slice().reverse() : shownSorted, { latest: key === 'goods' ? 'first' : undefined, rowClass: (e) => (e.voided ? 'void' : null), emptyText: 'لا توجد حركات في هذا الكشف' }));
  };
  [search, who, from, to].forEach((i) => i.addEventListener('input', draw));
  draw();
  return [
    head(page.sheet, edit && h('button', { onclick: () => (key === 'goods' ? invoiceForm(null, { currency: 'EGP' }) : entryForm(page)) }, key === 'goods' ? '+ فاتورة جديدة' : '+ إضافة'),
      h('button', { class: 'ghost', onclick: exportCsv }, 'تصدير إكسيل')),
    h('div', { class: 'filters' }, search, partyNames.length > 1 && who, from, to), box,
  ];
}
const head = (title, ...actions) => h('div', { class: 'head' }, h('h2', null, title), h('div', { class: 'actions' }, actions));
const card = (label, value, key) => h('div', { class: 'card' + (key ? ' key' : '') }, h('span', null, label), h('b', null, value));
const sheetSummary = (rows, title, valueHead = 'القيمة', noteHead = 'ملاحظات وتفاصيل') => h('div', { class: 'tablebox sheetbox' },
  title && h('div', { class: 'sheet-title' }, title),
  h('table', { class: 'sheet-summary' },
    h('thead', null, h('tr', null, h('th', null, 'البند / البيان'), h('th', null, valueHead), h('th', null, noteHead))),
    h('tbody', null, rows.map((r) => r.section
      ? h('tr', { class: 'section-row' }, h('td', { colspan: 3 }, r.section))
      : h('tr', { class: r.key ? 'key-row' : null }, h('td', null, r.label), h('td', { class: 'num' }, r.value), h('td', { class: 'note' }, r.note || ''))))));

// ---------- الملخص ----------
async function summaryPage() {
  const s = await api('/summary');
  const E = s.egp, U = s.usd, C = s.custody, T = s.trucks || { total: 0, counts: {}, warehouse_pending: 0 };
  const memoName = { off_books: 'فروقات / مستحقات خارج الحسبة', third_party: 'مصاريف تأسيس / عُهد طرف الغير' };
  const rows = [
    { section: 'أولاً: الموقف المالي بالجنيه المصري (EGP)' },
    { label: 'إجمالي النولون والبياتات', value: money(E.freight, 'EGP'), note: 'يُحسب تلقائياً من كشف النولون والبياتات' },
    { label: 'إجمالي فواتير البضائع والشحنات', value: money(E.goods, 'EGP'), note: 'يُحسب تلقائياً من كشف فواتير البضائع' },
    { label: 'إجمالي المصروفات النثرية والإيجارات', value: money(E.expense, 'EGP'), note: 'يُحسب تلقائياً من كشف المصروفات النثرية' },
    { label: 'إجمالي الصادر العام المعتمد (بضائع + مصاريف + نولون)', value: money(E.outgoing, 'EGP'), note: 'المجموع الكلي للمستحقات والمصروفات بالجنيه المصري', key: true },
    { label: 'إجمالي ما وصل / الوارد الكلي', value: money(E.receipt, 'EGP'), note: 'يُحسب تلقائياً من كشف المبيعات والتحويلات' },
    { label: 'إجمالي المطلوب (الرصيد المتبقي المستحق)', value: money(E.remaining, 'EGP'), note: 'الصافي النهائي المتبقي (الصادر - الوارد)', key: true },
    ...((E.purchase || E.paid) ? [
      { label: 'مشتريات من مورد (شركة) (خارج الصادر العام)', value: money(E.purchase, 'EGP'), note: 'تُخصم من رصيد المورد (شركة)' },
      { label: 'سداد لمورد (شركة) (خارج الصادر العام)', value: money(E.paid, 'EGP'), note: 'تُسجل على حساب المورد (شركة)' },
    ] : []),
    { section: 'ثانياً: الموقف المالي بالدولار الأمريكي ($ - مستقل تماماً)' },
    { label: 'إجمالي حساب الشحنات / المعلبات بالدولار', value: money(U.sales, 'USD'), note: 'إجمالي الجرارات المسجلة كمبيعات بالدولار' },
    { label: 'إجمالي ما تم سداده فعلياً (بالدولار)', value: money(U.received, 'USD'), note: 'إجمالي المدفوعات والمتحصلات بالدولار الأمريكي' },
    { label: 'الرصيد المتبقي من حساب الدولار', value: money(U.due_to_us, 'USD'), note: 'صافي المتبقي بالدولار', key: true },
    ...((U.imports || U.paid) ? [
      { label: 'إجمالي جرارات الاستيراد', value: money(U.imports, 'USD'), note: 'مستحق علينا لمورد (شركة)' },
      { label: 'المسدد من جرارات الاستيراد', value: money(U.paid, 'USD'), note: 'مدفوعات بالدولار' },
      { label: 'المتبقي علينا من الاستيراد', value: money(U.due_by_us, 'USD'), note: 'صافي مستحق لمورد (شركة)' },
    ] : []),
    { section: 'ثالثاً: تسوية حساب الاستيراد (عُهدة مستقلة)' },
    { label: 'إجمالي ما تم تحويله (عُهدة الاستيراد)', value: money(C.transfer, 'EGP'), note: 'إجمالي المبالغ المحولة للعُهدة' },
    { label: 'إجمالي ما تم تدبيره وصرفه فعلياً', value: money(C.spent, 'EGP'), note: `تدبير فعلي: ${money(C.spend, 'EGP')} + مصاريف تحويل: ${money(C.fee, 'EGP')}` },
    { label: 'الرصيد المتبقي من عُهدة الاستيراد', value: money(C.balance, 'EGP'), note: 'صافي الرصيد المتبقي من العُهدة', key: true },
    { section: 'رابعاً: بنود متابعة وجرد المخزن الحالي' },
    ...s.memos.map((m) => ({ label: memoName[m.kind] || m.kind, value: money(m.total, m.currency), note: 'بند متابعة خارج الحسبة الرئيسية' })),
    { label: 'رصيد المخزن', value: s.stock.filter((x) => x.qty).length, note: s.stock.filter((x) => x.qty).map((x) => `${x.item} · ${Quantity.display(x)}`).join('، ') || 'المخزن فاضي' },
    { section: 'خامساً: متابعة حركة جرارات التصدير' },
    { label: 'تم التعتيق في المعبر', value: T.counts.crossing || 0, note: 'جرارات أنهت التعتيق في المعبر' },
    { label: 'مخزن أبناء سيناء', value: T.counts.sinai_store || 0, note: 'جرارات معتقة ومتواجدة بمخزن أبناء سيناء' },
    { label: 'منتظر التعتيق في مخزن أبناء سيناء', value: T.counts.sinai_wait || 0, note: 'وصلت المخزن وتنتظر دور التعتيق' },
    { label: 'منتظر نفق', value: T.counts.tunnel_wait || 0, note: 'في انتظار عبور النفق' },
    { label: 'إجمالي الجرارات في الحركة', value: T.total || 0, note: 'إجمالي الجرارات المسجلة بالجدول الرئيسي', key: true },
    { label: 'رصيد جرارات مخزن تحت الإنشاء', value: T.warehouse_pending || 0, note: 'جرارات رصيد مخزن تحت الإنشاء', key: true },
  ];
  // كل قسم (أولاً، ثانياً...) في تاب لوحده
  const starts = rows.flatMap((r, i) => (r.section ? [i] : []));
  const part = (n) => rows.slice(starts[n], starts[n + 1]);
  return [
    letterhead(),
    head('الملخص العام',
      can('trucks') && h('button', { class: 'ghost', onclick: () => (location.hash = 'trucks') }, 'متابعة حركة الجرارات'),
      h('button', { class: 'ghost', onclick: () => print() }, 'طباعة / PDF'),
      h('button', { class: 'ghost', onclick: exportAccounts }, 'إكسيل الحسابات'),
      can('trucks') && h('button', { class: 'ghost', onclick: exportTrucks }, 'إكسيل الجرارات'),
      h('button', { class: 'ghost', onclick: exportAll }, 'تصدير السجل كامل')),
    tabbed('summary', [
      ['overview', 'نظرة عامة', sheetSummary(rows.filter((r) => r.key)), 'no-print'],
      ['egp', 'الجنيه', sheetSummary(part(0))],
      ['usd', 'الدولار', sheetSummary(part(1))],
      ['custody', 'عهدة الاستيراد', sheetSummary(part(2))],
      ['stock', 'المخزن والمتابعة', [sheetSummary(part(3)),
        h('h3', null, 'جرد المخزن الحالي'),
        table([{ t: 'الصنف', v: (r) => r.item }, { t: 'العدد', v: (r) => Quantity.display(r) }, { t: 'صاحب البضاعة', v: (r) => r.party || 'الشركة' }], s.stock.filter((x) => x.qty), { emptyText: 'المخزن فاضي' })]],
      ['trucks', 'الجرارات', sheetSummary(part(4))],
    ]),
  ];
}

// ---------- العملاء والموردون وكشف الحساب ----------
function partyForm(p) {
  const opening = can('reports', 'edit');
  modal(p ? 'تعديل بيانات الحساب' : 'عميل أو مورد جديد', [
    h('div', { class: 'grid2' },
      field({ n: 'name', t: 'الاسم', req: true, max: 200 }, p?.name),
      field({ n: 'type', t: 'النوع', options: partyTypeOptions(p?.type) }, p?.type),
      field({ n: 'phone', t: 'التليفون', type: 'tel' }, p?.phone),
      field({ n: 'notes', t: 'ملاحظات' }, p?.notes)),
    (opening || p) && optionalFields(opening ? 'رصيد أول المدة وحالة الحساب' : 'حالة الحساب',
      h('div', { class: 'grid2' }, opening && ['egp', 'usd'].map((cur) =>
        field({ n: 'opening_' + cur, t: 'رصيد ' + (cur === 'egp' ? 'الجنيه' : 'الدولار') + ' (الموجب عليه)', type: 'number' }, (p?.['opening_' + cur] || 0) / 100)),
      field({ n: 'active', t: 'الحالة', options: [[1, 'نشط'], [0, 'موقوف']] }, p?.active ?? 1))),
  ], (b) => api('/parties' + (p ? '/' + p.id : ''), p ? 'PUT' : 'POST', { ...b, active: Number(b.active ?? 1) }));
}
async function partiesPage() {
  const rows = await api('/parties');
  const edit = can('parties', 'edit'), rep = can('reports');
  const search = h('input', { type: 'search', placeholder: 'بحث بالاسم أو التليفون', 'aria-label': 'بحث بالاسم أو التليفون' });
  const box = h('div');
  const filter = h('select', { 'aria-label': 'نوع الحساب' }, h('option', { value: '' }, 'الكل'), h('option', { value: 'client' }, 'العملاء'), h('option', { value: 'supplier' }, 'الموردون'));
  const draw = () => box.replaceChildren(clients(rows.filter((p) => matchesText(search.value, p.name, p.phone)
    && (!filter.value || (p.type === 'supplier' ? 'supplier' : 'client') === filter.value))));
  const clients = (list) => table([
      { t: 'الاسم', v: (p) => [rep ? h('a', { class: 'client', href: '#statement/' + p.id }, p.name) : h('b', null, p.name),
        h('div', { class: 'sub' }, [p.type === 'supplier' ? 'مورد' : 'عميل', p.phone, !p.active && 'موقوف'].filter(Boolean).join(' · '))] },
      ...(rep ? [{ t: 'رصيد الجنيه', num: true, v: (p) => balance(p.balance_egp, 'EGP') }, { t: 'رصيد الدولار', num: true, v: (p) => balance(p.balance_usd, 'USD') }] : []),
      { t: '', act: true, v: (p) => h('div', { class: 'actions' },
        rep && h('button', { class: 'small ghost', onclick: () => (location.hash = 'statement/' + p.id) }, 'كشف الحساب'),
        !!p.active && canInvoice() && h('button', { class: 'small', onclick: () => invoiceFor(p) }, '+ فاتورة'),
        !!p.active && can('money', 'edit') && h('button', { class: 'small ghost', onclick: () => entryForm(ENTRY_PAGES.money, { party_id: p.id, kind: p.type === 'supplier' ? 'paid' : 'receipt' }) }, p.type === 'supplier' ? 'سداد' : 'تحصيل'),
        edit && h('button', { class: 'small ghost', onclick: () => partyForm(p) }, 'تعديل')) },
    ], list, { cls: 'client-list', emptyText: search.value || filter.value ? 'مفيش حساب مطابق' : edit ? 'أضف أول عميل أو مورد عشان تبدأ' : 'مفيش حسابات لسه' });
  search.addEventListener('input', draw);
  filter.addEventListener('change', draw);
  draw();
  return [
    head('العملاء والموردون', canInvoice() && h('button', { onclick: () => invoiceForm(null) }, '+ فاتورة جديدة'),
      edit && h('button', { class: 'ghost', onclick: () => partyForm() }, '+ عميل أو مورد'),
      rep && h('button', { class: 'ghost', onclick: () => downloadCsv('أرصدة العملاء والموردين', ['الاسم', 'النوع', 'التليفون', 'رصيد جنيه (موجب = عليه)', 'رصيد دولار'],
        rows.map((p) => [p.name, TYPES[p.type], p.phone, p.balance_egp / 100, p.balance_usd / 100]), rep ? [3, 4] : []) }, 'تصدير إكسيل')),
    h('div', { class: 'filters party-filters' }, search, filter), box,
  ];
}
async function statementPage(id) {
  const mine = me.role === 'party';
  const base = mine ? '/my-statement' : '/statement/' + Number(id);
  const from = h('input', { type: 'date' }), to = h('input', { type: 'date' });
  const box = h('div'), period = h('span');
  let data;
  const egp = (c) => money(c, 'EGP'), usd = (c) => money(c, 'USD');
  const sum = (rows) => rows.reduce((t, r) => t + r.amount, 0);
  const text = (r) => [r.description, r.lines && r.kind !== 'shipment_sale' && r.kind !== 'shipment_purchase' ? h('div', { class: 'sub' }, invoiceLines(r)) : null,
    r.notes && h('div', { class: 'sub' }, r.notes), r.trucks?.length ? h('div', { class: 'sub truck-tag' }, truckText(r)) : null];
  const asInvoice = (r) => ({ ...r, name: r.description, total: r.amount, party: data.party.name });
  // كشف العميل بنفس تقسيمة ملف الحساب (للفترة المختارة)
  const sheets = () => {
    const rows = [...data.EGP.rows, ...data.USD.rows.map((r) => ({ ...r, currency: 'USD' }))];
    const ships = data.USD.rows.filter((r) => r.kind.startsWith('shipment_')).map((r) => ({ id: r.id, date: r.date, name: r.description, direction: r.kind.slice(9), lines: r.lines, trucks: r.trucks }));
    return accountSheets({
      party: data.party.name, entries: rows.filter((r) => !r.kind.startsWith('shipment_')).map((r) => (r.invoice ? { ...r, description: invoiceTitle(r.description, r) } : r)),
      shipments: data.USD.rows.length ? ships : undefined, openingEgp: data.EGP.opening, openingUsd: data.USD.opening, partyCustody: data.custody,
    });
  };
  const download = () => saveWorkbook(`حساب ${data.party.name} ${today()}`, sheets());
  // القسم المفتوح قدامك بس
  const downloadTab = () => {
    const key = activeTabs.statement;
    const title = { summary: 'الملخص العام', freight: 'النولون والبياتات', goods: 'فواتير البضائع', expense: 'المصروفات النثرية', money: 'المبيعات والتحويلات', purchase: 'مشتريات وسداد الموردين', usd: 'الدولار والاستيراد', custody: 'العهدة' }[key];
    let sheet = sheets().find((x) => x.name === title);
    // الملخص لوحده: معادلاته بتشاور على شيتات مش موجودة، فبنسيب القيم بس
    if (sheet && key === 'summary') sheet = { ...sheet, rows: sheet.rows.map((r) => r.map((c) => (c && typeof c === 'object' && c.f?.includes('!') ? { ...c, f: undefined } : c))) };
    if (key === 'ledger') {
      const rows = [['EGP', 'جنيه'], ['USD', 'دولار']].flatMap(([cur, name]) => data[cur].rows.map((r) => [r.date, r.description, name, r.signed > 0 ? r.signed / 100 : '', r.signed < 0 ? -r.signed / 100 : '', r.balance / 100]));
      sheet = plainSheet('كشف تراكمي', ['التاريخ', 'البيان', 'العملة', mine ? 'عليك' : 'عليه', mine ? 'لك' : 'له', 'الرصيد'], rows, []);
    }
    if (!sheet) return toast('مفيش بيانات في القسم ده');
    saveWorkbook(`${sheet.name} ${data.party.name} ${today()}`, [sheet]);
  };
  const draw = async () => {
    data = await api(`${base}?from=${from.value}&to=${to.value}`);
    period.textContent = from.value || to.value ? `الفترة: ${from.value ? 'من ' + from.value : ''} ${to.value ? 'إلى ' + to.value : ''}` : '';
    const E = data.EGP, U = data.USD;
    const of = (cur, ...kinds) => data[cur].rows.filter((r) => kinds.includes(r.kind));
    // ورقة واحدة = نفس أعمدة الإكسيل + سطر الإجمالي تحت
    const sheetTab = ({ rows, cols, totalLabel, cur = 'EGP', kind, pageKey, editLevel }) => {
      const page = pageKey && ENTRY_PAGES[pageKey];
      const edit = !mine && page && can(editLevel, 'edit');
      const actions = { t: '', act: true, v: (r) => h('div', { class: 'actions' }, r.invoice ? invoiceButtons(asInvoice(r)) : null,
        h('button', { class: 'small ghost', onclick: () => (r.invoice ? invoiceForm(asInvoice(r)) : entryForm(page, r)) }, 'تعديل'),
        h('button', { class: 'small danger', onclick: () => voidModal((r.invoice ? '/shipments/' : '/entries/') + r.id) }, 'حذف')) };
      const columns = edit ? [...cols, actions] : cols;
      const foot = columns.map((c, i) => (c.total ? c.total(rows) : i === 1 ? totalLabel : ''));
      return [
        edit && pageKey !== 'goods' && h('div', { class: 'actions tab-add' }, h('button', { onclick: () => entryForm(page, { kind, party_id: data.party.id, date: today() }) }, '+ إضافة سطر')),
        table(columns, rows, { foot, emptyText: 'لا توجد سطور', latest: 'last' }),
      ];
    };
    const serial = { t: 'م', num: true, v: (r, i) => r.ref || i + 1 };
    const amount = (label, cur = 'EGP') => ({ t: label, num: true, v: (r) => money(r.amount, cur), total: (rows) => money(sum(rows), cur) });
    const dateCol = { t: 'التاريخ', num: true, v: (r) => r.date || '—' };

    const freight = of('EGP', 'freight'), goods = of('EGP', 'goods'), expense = of('EGP', 'expense'), income = of('EGP', 'receipt', 'paid'), purchase = of('EGP', 'purchase');
    const sales = of('USD', 'shipment_sale'), imports = of('USD', 'shipment_purchase'), usdPay = of('USD', 'receipt', 'paid');
    let running = 0;
    const cumulative = new Map(freight.map((r) => [r.id, (running += r.amount)]));
    const t = E.totals, u = U.totals;
    const out = t.freight + t.goods + t.expense;
    const hasUsd = U.rows.length || U.opening;
    const summaryRows = [
      hasUsd && { section: 'الجنيه المصري' },
      E.opening && { label: 'رصيد أول المدة', value: balance(E.opening, 'EGP', mine) },
      t.goods && { label: 'فواتير البضائع (' + goods.length + ')', value: egp(t.goods) },
      t.freight && { label: 'النولون والبياتات (' + freight.length + ')', value: egp(t.freight) },
      t.expense && { label: 'المصروفات (' + expense.length + ')', value: egp(t.expense) },
      [t.goods, t.freight, t.expense].filter(Boolean).length > 1 && { label: 'إجمالي الصادر', value: egp(out), key: true },
      t.receipt && { label: 'التحصيل', value: egp(t.receipt) },
      t.purchase && { label: 'المشتريات', value: egp(t.purchase) },
      t.paid && { label: 'السداد', value: egp(t.paid) },
      { label: 'رصيد الجنيه', value: balance(E.balance, 'EGP', mine), key: true },
      hasUsd && { section: 'الدولار الأمريكي' },
      U.opening && { label: 'رصيد أول المدة', value: balance(U.opening, 'USD', mine) },
      u.shipment_sale && { label: 'فواتير البيع (' + sales.length + ')', value: usd(u.shipment_sale) },
      u.shipment_purchase && { label: 'فواتير الشراء (' + imports.length + ')', value: usd(u.shipment_purchase) },
      u.receipt && { label: 'التحصيل', value: usd(u.receipt) },
      u.paid && { label: 'السداد', value: usd(u.paid) },
      hasUsd && { label: 'رصيد الدولار', value: balance(U.balance, 'USD', mine), key: true },
    ].filter(Boolean);

    const shipmentTable = (ships, title) => {
      const lines = ships.flatMap((s) => [...s.lines.map((l) => ({ ...l, name: s.description })),
        { subtotal: true, invoice: s, name: ['إجمالي ' + s.description, truckText(s), restText(s)].filter(Boolean).join(' — '), total: s.amount }]);
      return [h('h3', null, title), table([
        { t: 'الفاتورة / البيان', v: (l) => [l.name, l.invoice && !mine && can('usd', 'edit') ? h('div', { class: 'actions' }, invoiceButtons(asInvoice(l.invoice)),
          h('button', { type: 'button', class: 'small ghost', onclick: () => invoiceForm(asInvoice(l.invoice)) }, 'تعديل')) : null] }, { t: 'الصنف', v: (l) => l.item || '' },
        { t: 'العدد', v: (l) => l.subtotal ? '' : Quantity.display(l) }, { t: 'سعر الوحدة ($)', num: true, v: (l) => (l.subtotal ? '' : l.price) },
        { t: 'الإجمالي ($)', num: true, v: (l) => usd(l.total) },
      ], lines, { rowClass: (l) => (l.subtotal ? 'subtotal' : null),
        foot: ['الإجمالي العام', '', '', '', usd(sum(ships))] })];
    };

    const custodyTab = () => {
      const moved = sum(data.custody.filter((r) => r.kind === 'transfer')), spent = sum(data.custody) - moved;
      return [h('p', { class: 'note' }, 'العهدة للمتابعة بس، ومش داخلة في الرصيد.'),
        h('div', { class: 'cards' }, card('المحول للعهدة', egp(moved)), card('المصروف منها', egp(spent)), card('المتبقي', egp(moved - spent), true)),
        table([{ t: 'النوع', v: (r) => ({ transfer: 'تحويل للعهدة', spend: 'تدبير / صرف', fee: 'مصاريف تحويل' })[r.kind] }, { t: 'التفاصيل', v: (r) => r.description },
          amount('المبلغ (جنيه)'), dateCol], data.custody, { latest: 'last' })];
    };
    const tabs = [
      ['summary', 'الملخص العام', () => sheetSummary(summaryRows)],
      ['freight', 'النولون والبياتات', () => sheetTab({ rows: freight, kind: 'freight', pageKey: 'freight', editLevel: 'freight', totalLabel: 'الإجمالي النهائي للنولون والبياتات', cols: [
        serial, { t: 'البيان / تفاصيل جرار الشحنة', v: text }, amount('المبلغ (جنيه)'), { t: 'الإجمالي التراكمي', num: true, v: (r) => money(cumulative.get(r.id)), total: () => egp(running) }, dateCol] })],
      ['goods', 'فواتير البضائع', () => sheetTab({ rows: goods, kind: 'goods', pageKey: 'goods', editLevel: 'goods', totalLabel: 'الإجمالي العام لفواتير البضائع', cols: [
        serial, { t: 'نوع البضاعة والتفاصيل الكاملة', v: (r) => [r.description, r.lines ? h('div', { class: 'sub' }, invoiceLines(r)) : null, r.trucks?.length ? h('div', { class: 'sub truck-tag' }, truckText(r)) : null,
          r.lines && restText(r) ? h('div', { class: 'sub' }, restText(r)) : null] },
        amount('المجموع (جنيه)'), { t: 'ملاحظات وتفاصيل التغليف والنقل', v: (r) => r.notes }, dateCol] })],
      ['expense', 'المصروفات النثرية', () => sheetTab({ rows: expense, kind: 'expense', pageKey: 'expenses', editLevel: 'expenses', totalLabel: 'الإجمالي العام للمصروفات', cols: [
        serial, { t: 'البيان / تفصيل المصروف', v: text }, amount('المبلغ (جنيه)'), dateCol] })],
      ['money', 'المبيعات والتحويلات', () => sheetTab({ rows: income, kind: 'receipt', pageKey: 'money', editLevel: 'money', totalLabel: 'الإجمالي الكلي', cols: [
        serial, { t: 'نوع الوارد / الدفعة', v: (r) => r.method || KINDS[r.kind] }, { t: 'البيان والتفاصيل الموثقة', v: (r) => [text(r), r.kind === 'paid' && h('div', { class: 'sub' }, KINDS.paid)] }, amount('المبلغ (جنيه)'), dateCol] })],
      purchase.length ? ['purchase', 'المشتريات', () => sheetTab({ rows: purchase, kind: 'purchase', pageKey: 'goods', editLevel: 'goods', totalLabel: 'إجمالي المشتريات', cols: [
        serial, { t: 'البيان', v: text }, amount('المبلغ (جنيه)'), dateCol] })] : null,
      hasUsd ? ['usd', 'الدولار والاستيراد', () => [
        sales.length ? shipmentTable(sales, 'فواتير العملاء بالدولار') : null, imports.length ? shipmentTable(imports, 'فواتير الاستيراد') : null,
        h('h3', null, 'تسوية السداد'),
        sheetTab({ rows: usdPay, cur: 'USD', kind: 'receipt', pageKey: 'usdpay', editLevel: 'usd', totalLabel: 'إجمالي المسدد', cols: [
          serial, { t: 'البيان', v: text }, amount('المبلغ ($)', 'USD'), dateCol] })]] : null,
      data.custody?.length ? ['custody', `العهدة (${data.custody.length})`, () => custodyTab()] : null,
      ['ledger', 'كشف تراكمي', () => [E, U].map((b, i) => (b.rows.length ? [h('h3', null, i ? 'بالدولار' : 'بالجنيه'), table([
        dateCol, { t: 'البيان', v: text }, { t: mine ? 'عليك' : 'عليه', num: true, v: (r) => (r.signed > 0 ? money(r.signed) : '') },
        { t: mine ? 'لك' : 'له', num: true, v: (r) => (r.signed < 0 ? money(-r.signed) : '') }, { t: 'الرصيد', num: true, v: (r) => balance(r.balance, null, mine) },
      ], b.rows, { latest: 'last' })] : null))],
    ].filter(Boolean);
    const counts = { freight: freight.length, goods: goods.length, expense: expense.length, money: income.length, ledger: E.rows.length + U.rows.length };
    const visible = tabs.filter(([key]) => counts[key] !== 0);
    box.replaceChildren(tabbed('statement', visible.map(([key, title, content]) => [key, title, content(), key === 'ledger' ? 'no-print' : ''])));
  };
  [from, to].forEach((i) => i.addEventListener('change', () => draw().catch((e) => toast(e.message))));
  await draw();
  const dates = h('details', { class: 'period' }, h('summary', { class: 'btn ghost' }, 'تحديد الفترة'),
    h('div', { class: 'filters' }, h('label', null, 'من تاريخ', from), h('label', null, 'إلى تاريخ', to),
      h('button', { class: 'ghost', onclick: () => { from.value = ''; to.value = ''; dates.open = false; draw().catch((e) => toast(e.message)); } }, 'كل الفترات')));
  return [
    letterhead(period),
    head('حساب ' + data.party.name, !mine && quickActions(data.party)),
    h('div', { class: 'actions statement-tools' }, dates, h('button', { class: 'ghost', onclick: () => print() }, 'طباعة'),
      h('button', { class: 'ghost', onclick: download }, 'تصدير الحساب'), h('button', { class: 'ghost', onclick: downloadTab }, 'تصدير القسم')),
    box,
  ];
}

// أزرار الإضافة من صفحة العميل: العميل متحدد من غير ما تختاره تاني
function quickActions(party) {
  const row = (page, kind) => entryForm(ENTRY_PAGES[page], { kind, party_id: party.id, date: today() });
  const supplier = party.type === 'supplier';
  const buttons = [
    canInvoice() && ['+ فاتورة جديدة', () => invoiceFor(party)],
    can('money', 'edit') && [supplier ? '+ سداد' : '+ تحصيل', () => row('money', supplier ? 'paid' : 'receipt')],
    can('freight', 'edit') && ['+ نولون', () => row('freight', 'freight')],
    can('expenses', 'edit') && ['+ مصروف', () => row('expenses', 'expense')],
    can('usd', 'edit') && ['+ دفعة دولار', () => row('usdpay', supplier ? 'paid' : 'receipt')],
    can('custody', 'edit') && ['+ عهدة', () => simpleForm('custody', null, { party_id: party.id })],
  ].filter(Boolean);
  const direct = buttons.slice(0, 2).map(([t, fn], i) => h('button', { type: 'button', class: i ? 'ghost' : null, onclick: fn }, t));
  if (buttons.length <= 2) return direct;
  const more = h('details', { class: 'more-actions' }, h('summary', { class: 'btn ghost' }, 'حركة أخرى'),
    h('div', { class: 'more-list' }, buttons.slice(2).map(([t, fn]) => h('button', { type: 'button', class: 'ghost', onclick: () => { more.open = false; fn(); } }, t))));
  more.addEventListener('keydown', (e) => { if (e.key === 'Escape') { more.open = false; more.firstChild.focus(); } });
  more.addEventListener('focusout', (e) => { if (!more.contains(e.relatedTarget)) more.open = false; });
  return [...direct, more];
}

// ---------- الفواتير ----------
// اختيار الجرارات اللي الفاتورة متحملة عليها. من غير جرار = بضاعة بس
async function truckPicker(current) {
  if (!can('trucks')) return null;
  const movements = (await api('/trucks')).movements.filter((m) => !m.voided);
  const options = [['', '— اختار الجرار —'], ...movements.map((m, i) => [m.id, `${i + 1}. ${m.cargo_type}${m.coordination ? ' - ' + m.coordination : ''}`]),
    ...(can('trucks', 'edit') ? [['new', '+ جرار جديد (لسه متسجلش)']] : [])];
  const list = h('div'), total = h('b');
  const calc = () => {
    const t = [...list.querySelectorAll('input[data-k=tons]')].reduce((a, i) => a + (Number(i.value) || 0), 0);
    total.textContent = list.children.length ? `إجمالي الأطنان: ${Math.round(t * 1000) / 1000}` : 'الفاتورة دي بضاعة بس من غير جرار';
  };
  const add = (l = {}) => {
    const cargo = h('input', { placeholder: 'حمولة الجرار الجديد', 'aria-label': 'حمولة الجرار الجديد', 'data-k': 'cargo', hidden: true });
    const truck = h('select', { 'aria-label': 'الجرار', 'data-k': 'truck', required: true, onchange: () => { const n = truck.value === 'new'; cargo.hidden = !n; cargo.required = n; } },
      options.map(([v, t]) => h('option', { value: v, selected: String(v) === String(l.truck_id ?? '') }, t)));
    const row = h('div', { class: 'truck-line' }, truck, cargo,
      h('input', { type: 'number', step: 'any', min: '0.001', placeholder: 'الأطنان', 'aria-label': 'الأطنان', 'data-k': 'tons', required: true, value: l.tons ?? '', oninput: calc }),
      h('button', { type: 'button', class: 'danger small', 'aria-label': 'شيل الجرار', onclick: () => { row.remove(); calc(); } }, '×'));
    list.append(row);
    calc();
  };
  (current || []).forEach(add);
  calc();
  return {
    node: h('div', { class: 'truck-box' }, h('h3', null, 'الجرار والأطنان'), h('p', { class: 'sub' }, 'لو بعتله جرار اختاره واكتب الأطنان. لو بضاعة بس سيبه فاضي.'), list,
      h('button', { type: 'button', class: 'ghost small', onclick: () => add() }, '+ جرار'), h('p', null, total)),
    value: () => [...list.children].map((r) => {
      const get = (k) => r.querySelector(`[data-k=${k}]`).value;
      return get('truck') === 'new' ? { new_truck: get('cargo'), tons: get('tons') } : { truck_id: Number(get('truck')), tons: get('tons') };
    }),
  };
}
const canInvoice = () => can('goods', 'edit') || can('usd', 'edit');
const invoiceDirection = (party) => party?.type === 'supplier' ? 'purchase' : 'sale';
const invoiceFor = (party) => invoiceForm(null, { party_id: party.id, direction: invoiceDirection(party) });
const retainedUnit = (row, text) => row?.unit && text.trim().endsWith(' ' + row.unit) ? row.unit : undefined;
const priceText = (price, currency) => price ? price.toLocaleString('en-US', { maximumFractionDigits: 8 }) + (currency === 'USD' ? ' $' : ' ج.م') : '—';

function invoiceForm(s, preset = {}) {
  const currencies = [['EGP', 'جنيه مصري', 'goods'], ['USD', 'دولار', 'usd']].filter(([, , section]) => can(section, 'edit'));
  if (!currencies.length) return toast('ليس لديك صلاحية');
  const v = { date: today(), direction: 'sale', currency: currencies[0][0], ...preset, ...s };
  const partyField = field({ n: 'party_id', t: 'العميل أو المورد', req: true, options: partyOptions(v.party_id, 'اختر الاسم') }, v.party_id);
  const party = partyField.querySelector('select');
  const directionField = field({ n: 'direction', t: 'الفاتورة', options: [['sale', 'بيع'], ['purchase', 'شراء']] }, v.direction);
  const direction = directionField.querySelector('select');
  const currencyField = field({ n: 'currency', t: 'العملة', options: currencies }, v.currency);
  const currency = currencyField.querySelector('select');
  const lines = h('div', { class: 'invoice-lines' });
  const total = h('b', { 'aria-live': 'polite' });
  const stockSave = can('stock', 'edit') ? h('button', { type: 'submit', class: 'store' }, 'حفظ وإدخال المخزن') : null;
  const items = new Map();
  let picker = null;
  const calc = () => {
    let cents = 0, valid = true, remaining = false;
    for (const { qty, price, original, rowTotal } of items.values()) {
      const count = Quantity.parse(qty.value, retainedUnit(original, qty.value));
      const unitPrice = Quantity.decimal(price.value);
      const amount = count && unitPrice > 0 && unitPrice <= 1e11 ? Quantity.lineCents(count.qty, unitPrice) : 0;
      qty.setCustomValidity(count ? '' : Quantity.error);
      price.setCustomValidity(unitPrice > 0 && unitPrice <= 1e11 ? '' : 'اكتب سعر وحدة أكبر من صفر');
      if (!amount || amount > 1e13) valid = false;
      cents += amount;
      rowTotal.textContent = items.size > 1 && amount ? money(amount, currency.value) : '';
      if (!count || count.qty > round3((original.loaded || 0) + (original.stored || 0))) remaining = true;
    }
    total.textContent = valid && cents <= 1e13 ? money(cents, currency.value) : '—';
    if (stockSave) {
      const linkedByWeight = (picker ? picker.value() : v.trucks)?.length && !v.lines?.some((l) => l.loaded);
      stockSave.hidden = direction.value !== 'sale' || !remaining || !!linkedByWeight;
    }
  };
  function addLine(original = {}) {
    const input = (key, placeholder, value, attrs = {}) => h('input', { type: 'text', required: true, autocomplete: 'off', 'data-k': key, placeholder, value, ...attrs });
    const item = input('item', 'اسم الصنف', original.item || '', { maxlength: 500 });
    const qty = input('qty', '٣ كراتين', original.qty == null ? '' : Quantity.display(original), { maxlength: 100, oninput: calc });
    const price = input('price', '0.00', original.price ?? '', { inputmode: 'decimal', oninput: calc });
    const rowTotal = h('span', { class: 'line-total' });
    const used = round3((original.loaded || 0) + (original.stored || 0));
    const remove = h('button', { type: 'button', class: 'remove-line', 'aria-label': 'حذف الصنف', title: 'حذف الصنف', onclick: () => {
      items.delete(row);
      row.remove();
      const focus = items.size ? [...items.values()].at(-1).item : addLine();
      calc();
      focus.focus();
    } }, '×');
    const row = h('div', { class: 'line', 'data-id': original.id }, h('label', null, 'الصنف', item),
      h('label', null, 'العدد', qty), h('label', null, 'سعر الوحدة', price), !used && remove,
      h('div', { class: 'line-info' }, used ? h('span', null, 'تم توزيع ' + Quantity.display(original, used)) : null, rowTotal));
    row.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.isComposing || e.target.tagName !== 'INPUT') return;
      e.preventDefault();
      if (!e.target.reportValidity()) return;
      if (e.target === item) qty.focus();
      else if (e.target === qty) price.focus();
      else (row.nextElementSibling?.querySelector('input') || addButton).focus();
    });
    items.set(row, { original, item, qty, price, rowTotal });
    lines.append(row);
    return item;
  }
  const addButton = h('button', { type: 'button', class: 'ghost add-line', onclick: () => {
    if (items.size >= 200) return;
    addLine().focus();
    calc();
  } }, '+ إضافة صنف');
  (v.lines || [{}]).forEach(addLine);
  direction.addEventListener('change', calc);
  currency.addEventListener('change', calc);
  party.addEventListener('change', () => {
    direction.value = invoiceDirection(parties.find((p) => p.id === Number(party.value)));
    calc();
  });
  const newParty = can('parties', 'edit') && h('button', { type: 'button', class: 'add-party ghost', 'aria-label': 'إضافة عميل أو مورد', title: 'إضافة عميل أو مورد', onclick: () => {
    const name = field({ n: 'name', t: 'الاسم', req: true, max: 200 });
    const type = field({ n: 'type', t: 'النوع', options: PARTY_TYPE_OPTIONS }, direction.value === 'sale' ? 'client' : 'supplier');
    modal('إضافة عميل أو مورد', [name, type], async (b) => ({ ...b, ...await api('/parties', 'POST', b) }), {
      saveLabel: 'حفظ واختيار', onDone: (p) => {
        parties.push({ ...p, active: 1 });
        party.append(h('option', { value: p.id }, p.name.trim() + ' · ' + (p.type === 'supplier' ? 'مورد' : 'عميل')));
        party.value = String(p.id);
        party.dispatchEvent(new Event('change'));
        lines.querySelector('input').focus();
      },
    });
  } }, '+');
  const truckBox = h('div');
  const details = optionalFields('عنوان وملاحظات' + (can('trucks') ? ' وجرارات' : ''),
    h('div', { class: 'grid2' }, field({ n: 'name', t: 'عنوان الفاتورة', max: 200, placeholder: 'تلقائي من أسماء الأصناف' }, v.name), field({ n: 'notes', t: 'ملاحظات' }, v.notes)), truckBox);
  const loadPicker = async () => {
    if (!can('trucks') || picker) return;
    try {
      picker = await truckPicker(v.trucks);
      if (!truckBox.isConnected) return;
      truckBox.replaceChildren(picker.node);
      truckBox.addEventListener('click', calc);
      calc();
    } catch (e) { truckBox.replaceChildren(h('p', { class: 'err' }, e.message)); }
  };
  // فتح الفاتورة مش محتاج انتظار تحميل كشف الجرارات.
  if (can('trucks')) details.addEventListener('toggle', () => { if (details.open) loadPicker(); });
  modal(s ? 'تعديل فاتورة' : 'فاتورة جديدة', [
    h('div', { class: 'invoice-head' }, h('div', { class: 'invoice-party' }, partyField, newParty), directionField,
      currencyField, field({ n: 'date', t: 'التاريخ', type: 'date', req: true }, v.date)),
    lines, addButton, details,
  ], async (b, button) => {
    if (v.trucks?.length && !s && !picker) throw new Error('انتظر تحميل الجرار');
    const rows = [...items.values()].map(({ original, item, qty, price }) =>
      ({ id: original.id, item: item.value, qty: qty.value, unit: retainedUnit(original, qty.value), price: price.value }));
    const result = await api('/shipments' + (s ? '/' + s.id : ''), s ? 'PUT' : 'POST',
      { ...b, lines: rows, trucks: picker?.value(), to_stock: !!stockSave && button === stockSave && !stockSave.hidden });
    if (location.hash === '#statement/' + b.party_id) activeTabs.statement = b.currency === 'USD' ? 'usd' : b.direction === 'sale' ? 'goods' : 'purchase';
    if (result.moved) result.nextAction = { title: 'فتح المخزن', run: () => { activeTabs.stock = 'balances'; location.hash = 'stock'; } };
    else if (!s && b.direction === 'sale' && can('trucks', 'edit') && !picker?.value().length) {
      result.nextAction = { title: 'تحميل على جرار', run: () => loadDialog({ shipmentId: result.id }).catch((e) => toast(e.message)) };
    }
    return result;
  }, { cls: 'invoice', saveLabel: 'حفظ الفاتورة فقط', extra: stockSave,
    summary: h('div', { class: 'invoice-total' }, h('span', null, 'إجمالي الفاتورة'), total) });
  if (v.trucks?.length && !s) details.open = true;
  if (v.party_id) lines.querySelector('input').focus();
  calc();
}

// ---------- تحميل الجرار بالأصناف ----------
async function loadDialog({ truckId, shipmentId, fromBalance } = {}) {
  const invoiceEdit = (s) => can(s.currency === 'EGP' ? 'goods' : 'usd', 'edit');
  const [movements, shipments, balances] = await Promise.all([api('/trucks').then((d) => d.movements.filter((m) => !m.voided)),
    !fromBalance && canInvoice() ? api('/shipments') : [], can('stock', 'edit') ? api('/stock-balances') : []]);
  const open = shipments.filter((s) => !s.voided && s.direction === 'sale' && invoiceEdit(s) && s.lines.some((l) => l.remaining > 0));
  const selected = open.find((s) => s.id === shipmentId);
  if (shipmentId && !selected) throw new Error('الفاتورة دي مفيش فيها كمية متبقية');
  const stock = fromBalance ? balances.filter((b) => b.item === fromBalance.item && b.party_id === fromBalance.party_id && b.unit === fromBalance.unit) : balances;
  if (fromBalance && !stock.length) throw new Error('رصيد الصنف اتغير، حدّث الصفحة');
  const truck = h('select', { name: 'truck_id', required: true }, h('option', { value: '' }, 'اختر الجرار'),
    movements.map((m, i) => h('option', { value: m.id, selected: m.id === truckId }, `${i + 1}. ${m.cargo_type}${m.coordination ? ' - ' + m.coordination : ''}`)),
    h('option', { value: 'new', selected: !movements.length }, '+ جرار جديد'));
  const cargo = h('input', { name: 'new_truck' });
  const cargoBox = h('div', { class: 'field' }, h('label', null, 'حمولة الجرار الجديد', cargo));
  const setTruck = () => { cargoBox.hidden = truck.value !== 'new'; cargo.required = !cargoBox.hidden; };
  truck.addEventListener('change', setTruck);
  setTruck();
  const invoice = h('select', { name: 'shipment_id' }, h('option', { value: '' }, 'من غير فاتورة'),
    open.map((s) => h('option', { value: s.id, selected: s.id === shipmentId }, `${s.party || '—'} | ${s.name} | ${s.date}`)));
  const lines = h('div'), fromStock = h('div'), total = h('p', { class: 'load-total' });
  const tonsBox = field({ n: 'tons', t: 'وزن بضاعة الفاتورة بالطن', mode: 'decimal', placeholder: 'اكتب الوزن الفعلي' });
  const tons = tonsBox.querySelector('input');
  const picked = (list) => [...list.querySelectorAll('input')].filter((i) => Quantity.decimal(i.value) > 0);
  const calc = () => {
    const inputs = picked(lines), all = [...inputs, ...picked(fromStock)];
    const kg = all.reduce((sum, i) => sum + Quantity.decimal(i.value) * Number(i.dataset.weight), 0);
    tonsBox.hidden = !inputs.some((i) => !Number(i.dataset.weight));
    tons.required = !tonsBox.hidden;
    if (tonsBox.hidden) tons.value = '';
    total.textContent = kg ? (all.some((i) => !Number(i.dataset.weight)) ? 'الوزن المعروف فقط ' : 'وزن الحمولة ') + weightText(kg) : '';
  };
  function row(item, max, attrs, label) {
    const input = h('input', { type: 'text', inputmode: 'decimal', placeholder: 'العدد', 'data-weight': item.unit_weight, ...attrs,
      'aria-label': 'تحميل من ' + label });
    input.addEventListener('input', () => {
      const q = Quantity.decimal(input.value);
      input.setCustomValidity(!input.value.trim() || (q >= 0 && q <= max && round3(q) === q) ? '' : 'اكتب عددًا من ٠ لحد ' + max);
      calc();
    });
    const fill = h('button', { type: 'button', class: 'small ghost', 'aria-label': 'تحميل كل ' + label, onclick: () => {
      input.value = max;
      input.dispatchEvent(new Event('input'));
    } }, 'الكل');
    return h('div', { class: 'pick' }, h('div', null, h('b', null, item.item),
      h('div', { class: 'sub' }, 'متاح ' + Quantity.display(item, max) + (item.party ? ' · ' + item.party : ''))), input, fill);
  }
  const showLines = () => {
    const s = open.find((x) => String(x.id) === invoice.value);
    tons.value = '';
    lines.replaceChildren(...(s ? s.lines.filter((l) => l.remaining > 0).map((l) => row(l, l.remaining, { 'data-line': l.id }, l.item)) : []));
    calc();
  };
  invoice.addEventListener('change', showLines);
  fromStock.replaceChildren(...stock.map((b, i) => row(b, b.qty, { 'data-stock': i }, [b.item, b.unit, b.party].filter(Boolean).join(' '))));
  showLines();
  modal('تحميل جرار', [
    h('div', { class: 'grid2' }, h('div', { class: 'field' }, h('label', null, 'الجرار', truck)), cargoBox),
    open.length ? [h('div', { class: 'field' }, h('label', null, 'فاتورة العميل', invoice)), lines] : null,
    tonsBox,
    stock.length ? (shipmentId ? optionalFields('إضافة من المخزن', fromStock) : [!fromBalance && h('h3', null, 'من المخزن'), fromStock]) : null,
    total,
  ], (b) => api('/truck-load', 'POST', {
    truck_id: b.truck_id === 'new' ? null : Number(b.truck_id), new_truck: b.new_truck, shipment_id: Number(b.shipment_id) || null,
    tons: b.tons ? Quantity.decimal(b.tons) : undefined,
    items: picked(lines).map((i) => ({ line_id: Number(i.dataset.line), qty: Quantity.decimal(i.value) })),
    stock: picked(fromStock).map((i) => { const x = stock[i.dataset.stock]; return { item: x.item, unit: x.unit, party_id: x.party_id, qty: Quantity.decimal(i.value) }; }),
  }), { saveLabel: 'تحميل' });
}
function toStockDialog(s) {
  const rest = s.lines.filter((l) => l.remaining > 0);
  modal('ترحيل باقي الفاتورة للمخزن', [
    h('p', null, `الكميات دي هتدخل المخزن باسم ${s.party || 'العميل'}، ومش هتغير حسابه:`),
    h('ul', null, rest.map((l) => h('li', null, `${l.item} · ${Quantity.display(l, l.remaining)}`))),
  ], () => api(`/shipments/${s.id}/to-stock`, 'POST'), { saveLabel: 'إدخال المخزن' });
}
// أزرار الفاتورة: تحميلها على جرار، وترحيل باقيها للمخزن
const invoiceButtons = (s) => {
  if (s.direction !== 'sale' || !s.lines?.some((l) => l.remaining > 0)) return null;
  return [can('trucks', 'edit') && h('button', { type: 'button', class: 'small', onclick: () => loadDialog({ shipmentId: s.id }).catch((e) => toast(e.message)) }, 'تحميل على جرار'),
    can('stock', 'edit') && h('button', { type: 'button', class: 'small ghost', onclick: () => toStockDialog(s) }, 'الباقي للمخزن')];
};
const restText = (s) => {
  const used = (s.lines || []).some((l) => l.loaded || l.stored);
  if (!used || s.direction !== 'sale') return '';
  const rest = s.lines.filter((l) => l.remaining > 0);
  return rest.length ? 'المتبقي ' + rest.map((l) => `${l.item} · ${Quantity.display(l, l.remaining)}`).join('، ')
    : s.lines.every((l) => l.stored === l.qty) ? 'تم إدخال المخزن' : 'تم توزيع الفاتورة بالكامل';
};
async function shipmentsPage() {
  const [rows, entries] = await Promise.all([api('/shipments'), api('/entries')]);
  const edit = can('usd', 'edit');
  const dollars = rows.filter((s) => s.currency !== 'EGP');
  const live = dollars.filter((s) => !s.voided);
  const sales = live.filter((s) => s.direction === 'sale').reduce((t, s) => t + s.total, 0);
  const imports = live.filter((s) => s.direction === 'purchase').reduce((t, s) => t + s.total, 0);
  const usdEntries = entries.filter((e) => e.currency === 'USD' && !e.voided);
  const received = usdEntries.filter((e) => e.kind === 'receipt').reduce((t, e) => t + e.amount, 0);
  const paid = usdEntries.filter((e) => e.kind === 'paid').reduce((t, e) => t + e.amount, 0);
  const exportCsv = () => exportSection('الدولار والاستيراد');
  return [
    head('فواتير الدولار', edit && h('button', { onclick: () => invoiceForm(null, { currency: 'USD' }) }, '+ فاتورة جديدة'),
      h('button', { class: 'ghost', onclick: exportCsv }, 'تصدير إكسيل')),
    h('div', { class: 'cards' },
      card('إجمالي فواتير العملاء بالدولار', money(sales, 'USD')),
      card('إجمالي ما تم سداده فعلياً (بالدولار)', money(received, 'USD')),
      card('الرصيد المتبقي من حساب الدولار', money(sales - received, 'USD'), true),
      (imports || paid) ? [card('فواتير الاستيراد', money(imports, 'USD')), card('المسدد من الاستيراد', money(paid, 'USD')), card('المتبقي علينا', money(imports - paid, 'USD'), true)] : null),
    table([
      { t: 'التاريخ', num: true, v: (s) => s.date },
      { t: 'الفاتورة', v: (s) => [h('b', null, s.name), s.lines.map((l) => h('div', { class: 'sub' }, `${l.item} · ${Quantity.display(l)} × ${l.price}$`)),
        s.trucks?.length ? h('div', { class: 'sub truck-tag' }, truckText(s)) : null,
        restText(s) && h('div', { class: 'sub' }, restText(s)), s.voided && h('div', { class: 'sub' }, 'ملغى: ' + s.voided)] },
      { t: 'النوع', v: (s) => KINDS['shipment_' + s.direction] }, { t: 'الطرف', v: (s) => s.party || '—' },
      { t: 'الإجمالي', num: true, v: (s) => money(s.total, 'USD') },
      ...(edit ? [{ t: '', act: true, v: (s) => s.voided ? null : h('div', { class: 'actions' }, invoiceButtons(s),
        h('button', { class: 'small ghost', onclick: () => invoiceForm(s) }, 'تعديل'), h('button', { class: 'small danger', onclick: () => voidModal('/shipments/' + s.id) }, 'حذف')) }] : []),
    ], dollars, { rowClass: (s) => (s.voided ? 'void' : null), emptyText: 'لا توجد فواتير بالدولار' }),
  ];
}

// ---------- العهدة والمخزن والبنود ----------
const SIMPLE = {
  custody: { title: 'عهدة الاستيراد', fields: [{ n: 'date', t: 'التاريخ', type: 'date', req: true }, { n: 'kind', t: 'النوع', options: [['transfer', 'إجمالي ما تم تحويله (عهدة الاستيراد)'], ['spend', 'قيمة التحويل البنكي / التدبير الفعلي'], ['fee', 'مصاريف تحويل وتدبير']] },
    { n: 'amount', t: 'المبلغ (جنيه)', type: 'number', req: true, money: 'EGP' }, { n: 'rate', t: 'سعر الصرف (اختياري)', type: 'number' }, { n: 'description', t: 'التفاصيل', req: true }, { n: 'party_id', t: 'العميل (اختياري)', party: '— عهدة عامة —' }] },
  memos: { title: 'بنود خارج الحسبة', fields: [{ n: 'date', t: 'التاريخ', type: 'date', req: true }, { n: 'kind', t: 'النوع', options: [['off_books', 'فروقات أو مستحقات خارج الحسبة'], ['third_party', 'مصاريف تأسيس / عُهد طرف الغير']] },
    { n: 'currency', t: 'العملة', options: [['EGP', 'جنيه'], ['USD', 'دولار']] }, { n: 'amount', t: 'القيمة', type: 'number', req: true, money: true }, { n: 'description', t: 'البيان', req: true }] },
};
function simpleForm(key, r, preset = {}) {
  const { title, fields } = SIMPLE[key];
  const list = fields.map((f) => (f.party ? { ...f, options: partyOptions(r?.party_id ?? preset.party_id, f.party) } : f));
  form(r ? 'تعديل' : title + ': إضافة', list, r ? { ...r, amount: r.amount / 100 } : preset, (b) => api(`/${key}${r ? '/' + r.id : ''}`, r ? 'PUT' : 'POST', b));
}
async function simplePage(key) {
  const { title, fields } = SIMPLE[key];
  const rows = (await api('/' + key)).slice().sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
  const edit = can(key, 'edit');
  const open = (r) => simpleForm(key, r);
  const show = (f, r) => f.party ? r.party || '—' : f.options ? f.options.find(([v]) => v === r[f.n])?.[1] : f.money ? money(r[f.n], f.money === true ? r.currency : f.money) : r[f.n];
  let balances = null;
  if (key === 'custody') {
    const live = rows.filter((r) => !r.voided);
    const sum = (k) => live.filter((r) => r.kind === k).reduce((t, r) => t + r.amount, 0);
    const transfer = sum('transfer'), spend = sum('spend'), fee = sum('fee');
    balances = h('div', { class: 'cards' },
      card('إجمالي ما تم تحويله (عهدة الاستيراد)', money(transfer, 'EGP')),
      card('إجمالي ما تم تدبيره وصرفه فعلياً', money(spend + fee, 'EGP')),
      card('الرصيد المتبقي من عهدة الاستيراد', money(transfer - spend - fee, 'EGP'), true));
  }
  const csvHeaders = ['م', ...fields.map((f) => f.t.replace(/ \(.*\)/, ''))];
  const exportCsv = () => (key === 'custody' ? exportSection('الدولار والاستيراد') : downloadCsv(title, csvHeaders, rows.filter((r) => !r.voided).map((r, i) => [i + 1,
    ...fields.map((f) => f.party ? r.party || '' : f.money ? r[f.n] / 100 : f.options ? (f.options.find(([v]) => v === r[f.n])?.[1] || r[f.n]) : r[f.n] ?? '')]),
  fields.flatMap((f, i) => (f.money ? [i + 1] : []))));
  const list = table([{ t: 'م', num: true, v: (r, i) => i + 1 }, ...fields.map((f) => ({ t: f.t.replace(/ \(.*\)/, ''), num: f.type === 'number' || f.type === 'date', v: (r) => show(f, r) })),
      ...(edit ? [{ t: '', act: true, v: (r) => r.voided ? h('span', { class: 'sub' }, 'ملغى: ' + r.voided) : h('div', { class: 'actions' },
        r.truck_id || r.source_line_id ? null : h('button', { class: 'small ghost', onclick: () => open(r) }, 'تعديل'), h('button', { class: 'small danger', onclick: () => voidModal(`/${key}/${r.id}`) }, 'حذف')) }] : [])],
    rows, { rowClass: (r) => (r.voided ? 'void' : null) });
  return [
    head(title, edit && h('button', { onclick: () => open() }, '+ إضافة'), h('button', { class: 'ghost', onclick: exportCsv }, 'تصدير إكسيل')),
    balances, list,
  ].filter(Boolean);
}

// ---------- المخزن ----------
function stockForm(r, balance) {
  const v = r || balance || {};
  const count = field({ n: 'qty', t: 'العدد', req: true, max: 100, placeholder: balance ? Quantity.display(balance) : '٣ كراتين' }, r ? Quantity.display(r) : '');
  const qty = count.querySelector('input');
  const price = field({ n: 'price', t: 'سعر الوحدة', placeholder: 'اختياري', mode: 'decimal' }, r?.price);
  const currency = field({ n: 'currency', t: 'العملة', options: [['EGP', 'جنيه مصري'], ['USD', 'دولار']] }, v.currency);
  const item = field({ n: 'item', t: 'الصنف', req: true, max: 500 }, v.item);
  const owner = field({ n: 'party_id', t: 'صاحب البضاعة', options: partyOptions(v.party_id, 'الشركة') }, v.party_id);
  const kind = field({ n: 'kind', t: 'الحركة', options: [['in', 'وارد'], ['out', 'منصرف']] }, v.kind);
  const unit = balance?.unit || '';
  const validate = () => {
    const count = Quantity.parse(qty.value, unit || retainedUnit(r, qty.value));
    qty.setCustomValidity(!count ? Quantity.error : balance && (count.qty > balance.qty || count.unit !== unit) ? 'المتاح ' + Quantity.display(balance) : '');
  };
  qty.addEventListener('input', validate);
  const dlg = modal(r ? 'تعديل حركة المخزن' : balance ? 'صرف من المخزن' : 'حركة مخزن جديدة', [
    balance ? h('p', { class: 'stock-available' }, balance.item, ' · ', balance.party || 'الشركة', ' · متاح ', h('b', null, Quantity.display(balance))) : null,
    h('div', { class: 'grid2' }, !balance && [kind, owner, item], count, !balance && [price, currency]),
    optionalFields('التاريخ والملاحظات', h('div', { class: 'grid2' }, field({ n: 'date', t: 'التاريخ', type: 'date', req: true }, r?.date),
      field({ n: 'notes', t: 'ملاحظات' }, r?.notes))),
  ], async (b) => {
    if (balance) {
      const parsed = Quantity.parse(b.qty, unit);
      Object.assign(b, { kind: 'out', item: balance.item, qty: Quantity.display(balance, parsed.qty), unit, party_id: balance.party_id });
    } else b.unit = retainedUnit(r, b.qty);
    await api('/stock' + (r ? '/' + r.id : ''), r ? 'PUT' : 'POST', b);
    activeTabs.stock = balance ? 'balances' : 'moves';
  }, { cls: 'stock-form', saveLabel: balance ? 'تسجيل الصرف' : 'حفظ' });
  if (balance) qty.focus();
  else dlg.querySelector('[name=item]').focus();
}

async function stockPage() {
  const rows = (await api('/stock')).filter((r) => !r.voided);
  const edit = can('stock', 'edit');
  const balances = stockLeft(rows).filter((b) => b.qty > 0).sort((a, b) => a.item.localeCompare(b.item, 'ar'));
  const search = h('input', { type: 'search', placeholder: 'ابحث بالصنف أو صاحب البضاعة', 'aria-label': 'بحث في المخزن' });
  const results = h('div');
  const owner = { t: 'صاحب البضاعة', v: (r) => r.party || 'الشركة' };
  const product = { t: 'الصنف', v: (r) => h('b', null, r.item) };
  const count = { t: 'العدد', v: (r) => h('b', { class: 'stock-count' }, Quantity.display(r)) };
  const rate = { t: 'سعر الوحدة', num: true, v: (r) => r.mixed ? 'أسعار مختلفة' : priceText(r.price, r.currency) };
  const kind = (r) => r.kind === 'in' ? 'وارد' : 'منصرف';
  const match = (r) => matchesText(search.value, r.item, r.party || 'الشركة', Quantity.display(r), r.notes);
  const draw = () => {
    const stock = balances.filter(match), moves = rows.filter(match);
    const showPrice = rows.some((r) => r.price);
    const common = [product, count, ...(showPrice ? [rate] : []), owner];
    const left = table([...common, ...(edit ? [{ t: '', act: true, v: (r) => h('div', { class: 'actions' },
      h('button', { class: 'small ghost', onclick: () => stockForm(null, r) }, 'صرف'),
      can('trucks', 'edit') && h('button', { class: 'small', onclick: () => loadDialog({ fromBalance: r }).catch((e) => toast(e.message)) }, 'تحميل على جرار')) }] : [])],
    stock, { emptyText: search.value ? 'مفيش رصيد مطابق' : 'المخزن فاضي', cls: 'stock-list' });
    const log = table([{ t: 'التاريخ', v: (r) => r.date }, { t: 'الحركة', v: (r) => h('span', { class: 'flag ' + (r.kind === 'in' ? 'done' : 'wait') }, kind(r)) },
      ...common, { t: 'التفاصيل', v: (r) => r.notes },
      ...(edit ? [{ t: '', act: true, v: (r) => h('div', { class: 'actions' },
        !r.truck_id && !r.source_line_id && h('button', { class: 'small ghost', onclick: () => stockForm(r) }, 'تعديل'),
        h('button', { class: 'small danger', onclick: () => voidModal('/stock/' + r.id) }, 'حذف')) }] : [])],
    moves, { emptyText: search.value ? 'مفيش حركات مطابقة' : 'مفيش حركات مخزن لسه' });
    results.replaceChildren(tabbed('stock', [['balances', 'الأرصدة (' + stock.length + ')', left], ['moves', 'الحركات (' + moves.length + ')', log]]));
  };
  const exportStock = () => {
    const amounts = (r) => [r.item, Quantity.display(r), r.mixed ? 'أسعار مختلفة' : r.price ?? '', !r.mixed && r.price ? r.currency : '', r.party || 'الشركة'];
    const header = ['الصنف', 'العدد', 'سعر الوحدة', 'العملة', 'صاحب البضاعة'];
    saveWorkbook('جرد المخزن ' + today(), [
      plainSheet('الأرصدة', header, balances.filter(match).map(amounts), []),
      plainSheet('الحركات', ['التاريخ', 'الحركة', ...header, 'التفاصيل'], rows.filter(match).map((r) => [r.date, kind(r), ...amounts(r), r.notes]), []),
    ]);
  };
  search.addEventListener('input', draw);
  draw();
  return [head('المخزن', edit && h('button', { onclick: () => stockForm() }, '+ حركة مخزن'), h('button', { class: 'ghost', onclick: exportStock }, 'تصدير إكسيل')),
    h('div', { class: 'filters' }, search), results];
}

// ---------- متابعة حركة جرارات التصدير ----------
function truckMovementForm(t) {
  form(t ? 'تعديل حركة جرار' : 'إضافة جرار للحركة', [
    { n: 'arrival_date', t: 'تاريخ وصول السيارة للتحميل (مخزن الشركة)', type: 'date' },
    { n: 'driver_name', t: 'اسم السائق' },
    { n: 'cargo_type', t: 'نوع الحمولة', req: true },
    { n: 'coordination', t: 'التنسيق', options: TRUCK_COORDINATIONS },
    { n: 'stage', t: 'الموقف الحالي للسيارة (يتحدث تلقائياً)', options: TRUCK_STAGES },
    { n: 'notes', t: 'ملاحظات' },
  ], t ? { ...t } : { arrival_date: '', coordination: '', stage: '' },
  (b) => api('/trucks/movements' + (t ? '/' + t.id : ''), t ? 'PUT' : 'POST', b));
}
function warehousePendingForm(w) {
  form(w ? 'تعديل رصيد جرار' : 'إضافة جرار لرصيد مخزن تحت الإنشاء', [
    { n: 'cargo_type', t: 'بيان / نوع حمولة الجرار', req: true },
    { n: 'notes', t: 'ملاحظات' },
  ], w ? { ...w } : {}, (b) => api('/trucks/warehouse' + (w ? '/' + w.id : ''), w ? 'PUT' : 'POST', b));
}
const tonsOf = (m) => round3((m.loads || []).reduce((a, l) => a + l.tons, 0) + (m.stock || []).reduce((a, x) => a + x.qty * x.unit_weight / 1000, 0));
// فواتير الجرار: عرض، وفك ربط، وربط فاتورة موجودة أو جديدة
async function loadsModal(m) {
  const [invoices, entries] = await Promise.all([can('goods') || can('usd') ? api('/shipments') : [], api('/entries')]);
  const linked = new Set(m.loads.map((l) => l.kind + l.invoice_id));
  const can_ = (currency) => can(currency === 'USD' ? 'usd' : 'goods', 'edit');
  const edit = can('trucks', 'edit');
  const choices = [
    ...invoices.filter((s) => !s.voided && can_(s.currency)).map((s) => ['shipment:' + s.id, `${s.party || '—'} | ${s.name} (${money(s.total, s.currency)})`]),
    ...entries.filter((e) => ['goods', 'purchase'].includes(e.kind) && e.currency === 'EGP' && !e.voided && can_('EGP'))
      .map((e) => ['entry:' + e.id, `${e.party || '—'} | ${e.description.slice(0, 70)} (${money(e.amount, 'EGP')})`]),
  ].filter(([v]) => !linked.has(v.replace(':', '')));
  let close = () => {};
  const rows = m.loads.map((l) => h('div', { class: 'load-row' },
    h('div', null, h('b', null, l.party || '—'), h('div', { class: 'sub' }, l.name || 'فاتورة'), l.items?.length ? h('div', { class: 'sub' }, l.items.map((x) => `${x.item} · ${Quantity.display(x)}`).join('، ')) : null,
      h('div', { class: 'sub' }, l.tons + ' طن')),
    edit && l.id && can_(l.currency) ? h('button', { type: 'button', class: 'small danger', onclick: async () => {
      try { await api(`/truck-loads/${l.id}/remove`, 'POST'); close(); toast('اتفك الربط'); render(); } catch (e) { toast(e.message); }
    } }, 'فك الربط') : null));
  const addNew = edit && (can('goods', 'edit') || can('usd', 'edit'));
  const taken = (m.stock || []).map((x) => h('div', { class: 'load-row' },
    h('div', null, h('b', null, 'من المخزن: ' + x.item), h('div', { class: 'sub' }, `${Quantity.display(x)}${x.party ? '، بضاعة ' + x.party : ''}`)),
    edit && can('stock', 'edit') ? h('button', { type: 'button', class: 'small danger', onclick: async () => {
      try { await api(`/stock/${x.id}/void`, 'POST', { reason: 'اتشال من الجرار' }); close(); toast('رجعت للمخزن'); render(); } catch (e) { toast(e.message); }
    } }, 'رجّع للمخزن') : null));
  modal('حمولة الجرار: ' + m.cargo_type, [
    edit ? h('button', { type: 'button', onclick: () => { close(); loadDialog({ truckId: m.id }).catch((e) => toast(e.message)); } }, '+ تحميل أصناف (من فاتورة أو المخزن)') : null,
    rows.length || taken.length ? [...rows, ...taken] : h('p', { class: 'sub' }, 'الجرار ده لسه فاضي.'),
    addNew ? [h('h3', null, 'ربط فاتورة موجودة'),
      field({ n: 'invoice', t: 'الفاتورة', options: [['', '— اختار —'], ...choices] }), field({ n: 'tons', t: 'الأطنان على الجرار ده', type: 'number' }),
      h('button', { type: 'button', class: 'ghost', onclick: () => { close(); invoiceForm(null, { trucks: [{ truck_id: m.id }] }); } }, '+ فاتورة جديدة للجرار ده')] : null,
  ].flat(), async (b) => {
    if (!b.invoice) return;
    const [kind, id] = b.invoice.split(':');
    await api('/truck-loads', 'POST', { truck_id: m.id, kind, invoice_id: Number(id), tons: b.tons });
  });
  const dlg = [...document.querySelectorAll('dialog')].at(-1);
  close = () => dlg.close();
}
async function trucksPage(data) {
  if (!data?.movements) data = await api('/trucks');
  activeTabs.trucks ||= 'moves';
  const edit = can('trucks', 'edit');
  const T = data.summary;
  const flag = (v) => v === 'تم' ? h('span', { class: 'flag done' }, 'تم')
    : v === 'انتظار' ? h('span', { class: 'flag wait' }, 'انتظار') : h('span', { class: 'sub' }, '—');
  const coord = (v) => v || '—';
  const summaryRows = [
    { label: 'تم التعتيق في المعبر', value: T.counts.crossing || 0, note: 'جرارات أنهت التعتيق في المعبر' },
    { label: 'مخزن أبناء سيناء', value: T.counts.sinai_store || 0, note: 'جرارات معتقة ومتواجدة بمخزن أبناء سيناء' },
    { label: 'منتظر التعتيق في مخزن أبناء سيناء', value: T.counts.sinai_wait || 0, note: 'وصلت المخزن وتنتظر دور التعتيق' },
    { label: 'منتظر نفق', value: T.counts.tunnel_wait || 0, note: 'في انتظار عبور النفق' },
    { label: 'إجمالي الجرارات في الحركة', value: T.total || 0, note: 'إجمالي الجرارات المسجلة بالجدول الرئيسي', key: true },
    { label: 'تنسيق هندي', value: T.coordination.indian || 0, note: 'إجمالي جرارات تنسيق هندي' },
    { label: 'تنسيق عمي أمين', value: T.coordination.ameen || 0, note: 'إجمالي جرارات تنسيق عمي أمين' },
    { label: 'تنسيق غير محدد (يُحدد لاحقاً)', value: (T.coordination.unknown || 0) + (T.coordination.other || 0), note: 'جرارات في انتظار تحديد المنسق' },
    { label: 'إجمالي الأطنان المحملة', value: Math.round(data.movements.filter((m) => !m.voided).reduce((a, m) => a + tonsOf(m), 0) * 1000) / 1000, note: 'من الفواتير المربوطة بالجرارات' },
    { label: 'جرارات من غير فاتورة', value: data.movements.filter((m) => !m.voided && !m.loads.length && !m.stock.length).length, note: 'محتاجة ربط بفاتورة وتسجيل أطنانها' },
    { label: 'رصيد جرارات مخزن تحت الإنشاء', value: T.warehouse_pending || 0, note: 'جرارات رصيد مخزن تحت الإنشاء', key: true },
  ];
  return [
    head('متابعة حركة جرارات التصدير', edit && h('button', { onclick: () => truckMovementForm() }, '+ إضافة جرار'),
      edit && (canInvoice() || can('stock', 'edit')) && h('button', { class: 'ghost', onclick: () => loadDialog().catch((e) => toast(e.message)) }, 'تحميل جرار'),
      h('button', { class: 'ghost', onclick: exportTrucks }, 'تصدير إكسيل')),
    tabbed('trucks', [
    ['summary', 'الملخص', sheetSummary(summaryRows, null, 'العدد', 'ملاحظات')],
    ['moves', `حركة الجرارات (${data.movements.filter((m) => !m.voided).length})`, table([
      { t: 'م', num: true, v: (m, i) => i + 1 },
      { t: 'السائق والوصول', v: (m) => [m.driver_name || '—', m.arrival_date && h('div', { class: 'sub' }, m.arrival_date)] },
      { t: 'الحمولة', v: (m) => [h('b', null, m.cargo_type), m.coordination && h('div', { class: 'sub' }, coord(m.coordination)),
        m.notes && h('div', { class: 'sub' }, m.notes)] },
      { t: 'الأطنان', num: true, v: (m) => tonsOf(m) || '—' },
      ...(can('goods') || can('usd') || can('stock') ? [{ t: 'الفواتير والمخزن', v: (m) => h('button', { type: 'button', class: 'small ' + (m.loads.length || m.stock.length ? 'ghost' : ''), onclick: () => loadsModal(m).catch((e) => toast(e.message)) },
        m.loads.length || m.stock.length ? [...m.loads.map((l) => l.party || l.name || 'فاتورة'), ...(m.stock.length ? ['من المخزن'] : [])].join('، ') : 'تحميل') }] : []),
      { t: 'الموقف الحالي', v: (m) => [!edit || m.voided ? h('span', { class: 'status ' + TRUCK_STAGE_CLASS[m.stage] }, m.current || '—')
        : h('select', { class: 'status ' + TRUCK_STAGE_CLASS[m.stage], 'aria-label': 'موقف ' + m.cargo_type, onchange: async (ev) => {
          try { await api('/trucks/movements/' + m.id, 'PUT', { ...m, stage: ev.target.value }); toast('تم تحديث الموقف'); } catch (x) { toast(x.message); }
          render();
        } }, TRUCK_STAGES.map(([v, t]) => h('option', { value: v, selected: v === m.stage }, t))),
        h('details', { class: 'stages' }, h('summary', null, 'كل المراحل'),
          [['النفق', m.tunnel_wait], ['انتظار أبناء سيناء', m.sinai_wait], ['التعتيق بالمخزن', m.sinai_cleared], ['المعبر', m.crossing_cleared]]
            .map(([label, status]) => h('div', null, label, flag(status))))] },
      ...(edit ? [{ t: '', act: true, v: (m) => m.voided ? h('span', { class: 'sub' }, 'ملغى') : h('div', { class: 'actions' },
        h('button', { class: 'small ghost', onclick: () => truckMovementForm(m) }, 'تعديل'),
        h('button', { class: 'small danger', onclick: () => voidModal('/trucks/movements/' + m.id) }, 'حذف')) }] : []),
    ], data.movements, { cls: 'wide', rowClass: (m) => m.voided ? 'void' : 'trk-' + (m.stage || 'none'), emptyText: 'لا توجد جرارات مسجلة بعد' })],
    ['warehouse', `مخزن تحت الإنشاء (${data.warehouse.filter((w) => !w.voided).length})`, [
    edit && h('div', { class: 'actions tab-add' }, h('button', { class: 'ghost', onclick: () => warehousePendingForm() }, '+ إضافة للرصيد')),
    table([
      { t: 'م', num: true, v: (w, i) => i + 1 },
      { t: 'بيان / نوع حمولة الجرار', v: (w) => [w.cargo_type, w.notes && h('div', { class: 'sub' }, w.notes)] },
      ...(edit ? [{ t: '', act: true, v: (w) => w.voided ? h('span', { class: 'sub' }, 'ملغى') : h('div', { class: 'actions' },
        h('button', { class: 'small ghost', onclick: () => warehousePendingForm(w) }, 'تعديل'),
        h('button', { class: 'small danger', onclick: () => voidModal('/trucks/warehouse/' + w.id) }, 'حذف')) }] : []),
    ], data.warehouse, { rowClass: (w) => w.voided ? 'void' : null, emptyText: 'لا يوجد رصيد جرارات بالمخزن' })]],
    ]),
  ];
}

// ---------- المستخدمين والسجل ----------
const ROLES = { admin: 'مدير (كل الصلاحيات)', staff: 'موظف (صلاحيات محددة)', party: 'عميل (مستورد) / مورد (شركة) (يشوف حسابه بس)' };
function userForm(u) {
  const level = (s) => field({ n: 'perm_' + s, t: SECTION_NAMES[s], options: [['', 'ممنوع'], ['view', 'مشاهدة'], ['edit', 'مشاهدة وتعديل']] }, u?.perms?.[s]);
  const perms = h('div', null, h('h3', null, 'صلاحيات الموظف'), h('div', { class: 'grid2' }, Object.keys(SECTION_NAMES).map(level)));
  const partyBox = field({ n: 'party_id', t: 'مربوط بالعميل (مستورد) / المورد (شركة)', options: partyOptions(u?.party_id, '— اختر —') }, u?.party_id);
  const role = field({ n: 'role', t: 'نوع الحساب', options: Object.entries(ROLES) }, u?.role || 'staff');
  const sync = () => { const v = role.querySelector('select').value; perms.hidden = v !== 'staff'; partyBox.hidden = v !== 'party'; };
  role.addEventListener('change', sync);
  sync();
  modal(u ? 'تعديل حساب' : 'حساب جديد', [
    h('div', { class: 'grid2' },
      field({ n: 'name', t: 'الاسم', req: true }, u?.name), field({ n: 'username', t: 'اسم المستخدم للدخول', req: true }, u?.username),
      field({ n: 'password', t: u ? 'كلمة سر جديدة (سيبها فاضية لو مش هتغيرها)' : 'كلمة سر مؤقتة (8 حروف+)', type: 'password', req: !u }),
      role, partyBox, field({ n: 'active', t: 'الحالة', options: [[1, 'مفعل'], [0, 'موقوف']] }, u ? u.active : 1)),
    perms,
  ], (b) => api('/users' + (u ? '/' + u.id : ''), u ? 'PUT' : 'POST', {
    ...b, active: Number(b.active), perms: Object.fromEntries(Object.keys(SECTION_NAMES).map((s) => [s, b['perm_' + s]])),
  }));
}
async function usersPage() {
  const rows = await api('/users');
  return [
    head('المستخدمين والصلاحيات', h('button', { onclick: () => userForm() }, '+ حساب جديد'), h('a', { href: '/api/backup', class: 'btn ghost', download: true }, 'نسخة احتياطية')),
    table([
      { t: 'الاسم', v: (u) => u.name }, { t: 'اسم المستخدم', v: (u) => u.username }, { t: 'النوع', v: (u) => ROLES[u.role] },
      { t: 'التفاصيل', v: (u) => u.role === 'party' ? parties.find((p) => p.id === u.party_id)?.name
        : Object.entries(u.perms).map(([s, l]) => h('div', { class: 'sub' }, `${SECTION_NAMES[s]}: ${l === 'edit' ? 'تعديل' : 'مشاهدة'}`)) },
      { t: 'الحالة', v: (u) => (u.active ? 'مفعل' : 'موقوف') },
      { t: '', act: true, v: (u) => h('button', { class: 'small ghost', onclick: () => userForm(u) }, 'تعديل') },
    ], rows),
  ];
}
async function auditPage() {
  const rows = await api('/audit');
  const act = { create: 'إضافة', update: 'تعديل', void: 'إلغاء', password: 'تغيير كلمة السر' };
  return [head('سجل العمليات (آخر 500)'), table([
    { t: 'الوقت', num: true, v: (a) => new Date(a.at).toLocaleString('en-GB') }, { t: 'المستخدم', v: (a) => a.author }, { t: 'العملية', v: (a) => act[a.action] }, { t: 'على', v: (a) => a.target },
    { t: 'التفاصيل', v: (a) => a.detail ? h('details', null, h('summary', null, 'عرض'), h('div', { class: 'sub', dir: 'ltr' }, a.detail)) : '' },
  ], rows)];
}

// ---------- البحث الشامل ----------
let jumpTo = null;
let lastPage = '';
let typing;
const searchInput = h('input', { type: 'search', placeholder: 'بحث في كل الأقسام', 'aria-label': 'بحث في كل الأقسام' });
function goSearch() {
  clearTimeout(typing);
  const q = searchInput.value.trim();
  const inSearch = location.hash.startsWith('#search/');
  const target = q ? '#search/' + encodeURIComponent(q) : '#' + lastPage;
  if (!inSearch && !q) return;
  if (inSearch) { history.replaceState(null, '', target); render(); } else location.hash = target;
}
searchInput.addEventListener('input', () => { clearTimeout(typing); typing = setTimeout(goSearch, 350); });
const searchBar = h('form', { class: 'searchbar', role: 'search', onsubmit: (e) => { e.preventDefault(); goSearch(); } }, h('div', { class: 'global-search' }, glyph('search'), searchInput));
function openResult(r) {
  jumpTo = r;
  if (r.tab) activeTabs[r.page === 'mine' ? 'statement' : r.page] = r.tab;
  location.hash = r.page;
}
function showJump(main) {
  const r = jumpTo;
  jumpTo = null;
  if (!r) return;
  const row = main.querySelector((r.tab ? `.tab-page[data-tab="${r.tab}"] ` : '') + `tr[data-id="${Number(r.id)}"]`);
  if (!row) return;
  row.classList.add('hit');
  row.scrollIntoView({ block: 'center' });
}
async function searchPage(raw) {
  let q = '';
  try { q = decodeURIComponent(raw || ''); } catch { q = raw; }
  if (document.activeElement !== searchInput) searchInput.value = q;
  const { groups } = await api('/search?q=' + encodeURIComponent(q));
  if (!groups.length) return [head('نتائج البحث'), h('p', { class: 'tablebox empty' }, `مفيش نتايج لـ «${q}». جرب كلمة أقصر أو جزء من الاسم.`)];
  const list = (g) => [
    g.total > g.rows.length && h('p', { class: 'note' }, `معروض أول ${g.rows.length} من ${g.total}. زود كلمة عشان تضيق البحث.`),
    table([
      { t: 'البيان', v: (r) => [h('a', { href: '#' + r.page, onclick: (e) => { e.preventDefault(); openResult(r); } }, r.title), r.sub && h('div', { class: 'sub' }, r.sub)] },
      { t: 'التاريخ', num: true, v: (r) => r.date || '' },
      { t: 'المبلغ', num: true, v: (r) => (r.amount === undefined ? '' : money(r.amount, r.currency)) },
    ], g.rows.map((r) => ({ ...r }))),
  ];
  return [head(`نتائج البحث عن «${q}»`), tabbed('search', groups.map((g) => [g.key, `${g.title} (${g.total})`, list(g)]))];
}

// ---------- الهيكل والتنقل ----------
const PAGES = [
  ['parties', 'العملاء والموردون', () => can('parties'), partiesPage, ''],
  ['goods', 'فواتير الجنيه', () => can('goods'), () => entriesPage('goods'), ''],
  ['shipments', 'فواتير الدولار', () => can('usd'), shipmentsPage, ''],
  ['money', 'التحصيل والسداد', () => can('money'), () => entriesPage('money'), ''],
  ['stock', 'المخزن', () => can('stock'), stockPage, ''],
  ['trucks', 'الجرارات', () => can('trucks'), trucksPage, ''],
  ['summary', 'الملخص العام', () => can('reports'), summaryPage, 'المتابعة'],
  ['freight', 'النولون والبياتات', () => can('freight'), () => entriesPage('freight'), 'حركات أخرى'],
  ['expenses', 'المصروفات النثرية', () => can('expenses'), () => entriesPage('expenses'), 'حركات أخرى'],
  ['usdpay', 'مدفوعات الدولار', () => can('usd'), () => entriesPage('usdpay'), 'حركات أخرى'],
  ['custody', 'عهدة الاستيراد', () => can('custody'), () => simplePage('custody'), 'حركات أخرى'],
  ['memos', 'خارج الحسبة', () => can('memos'), () => simplePage('memos'), 'المتابعة'],
  ['users', 'المستخدمين', () => me.role === 'admin', usersPage, 'الإدارة'],
  ['audit', 'سجل العمليات', () => me.role === 'admin', auditPage, 'الإدارة'],
  ['mine', 'كشف حسابي', () => me.role === 'party', () => statementPage(), ''],
];
const openGroups = new Set();
function glyph(name) {
  const paths = {
    parties: 'M15 21v-2a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v2 M12.5 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0 M16 3.5a4 4 0 0 1 0 7 M17 14a5 5 0 0 1 5 5v2',
    goods: 'M5 3h14v18l-3.5-2-3.5 2-3.5-2L5 21Z M9 8h6 M9 12h6',
    shipments: 'M12 2a10 10 0 1 0 0 20 10 10 0 1 0 0-20 M15.3 8h-4.6a2 2 0 0 0 0 4h2.6a2 2 0 0 1 0 4H8.7 M12 6v2m0 8v2',
    money: 'M3 7h18l-4-4 M21 17H3l4 4',
    trucks: 'M2 17V5h12v12H8 M2 17h2 M14 9h4l4 5v3h-2 M14 17h2 M8 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0 M20 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
    stock: 'M3 7l9-5 9 5v10l-9 5-9-5Z M3 7l9 5 9-5 M12 12v10 M7.5 4.5l9 5',
    search: 'M18 10a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0 M16 16l5 5',
  };
  if (!paths[name]) return null;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg'), path = document.createElementNS(ns, 'path');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'icon');
  path.setAttribute('d', paths[name]);
  svg.append(path);
  return svg;
}
function sidebar(allowed, current) {
  const groups = [...new Set(allowed.map((p) => p[4]))];
  return h('aside', { class: 'side' },
    h('a', { class: 'brand', href: '#' }, h('img', { src: '/logo.png', alt: COMPANY })),
    h('nav', { class: 'links' }, groups.map((g) => {
      const links = allowed.filter((p) => p[4] === g).map((p) => h('a', { href: '#' + p[0], class: p[0] === current ? 'on' : null, 'aria-current': p[0] === current ? 'page' : null }, glyph(p[0]), p[1]));
      if (!g) return h('div', { class: 'group' }, links);
      // المجموعات الثانوية مقفولة، ومفتوح منها اللي انت فيها أو اللي فتحتها بنفسك
      return h('details', { class: 'group', open: openGroups.has(g) || links.some((a) => a.className === 'on') },
        h('summary', { onclick: (e) => openGroups[e.target.parentNode.open ? 'delete' : 'add'](g) }, g), links);
    })),
    h('div', { class: 'me' }, h('b', null, me.name),
      h('a', { href: '#', onclick: (e) => { e.preventDefault(); showPassword(false); } }, 'كلمة السر'),
      h('a', { href: '#', onclick: async (e) => { e.preventDefault(); await api('/logout', 'POST').catch(() => {}); me = null; location.hash = ''; showLogin(); } }, 'خروج')));
}

let renderSeq = 0;
async function render() {
  if (!me) return showLogin();
  if (me.must_change) return showPassword(true);
  const seq = ++renderSeq;
  const [key, arg] = location.hash.slice(1).split('/');
  const allowed = PAGES.filter((p) => p[2]());
  const page = key === 'search' ? ['search', '', null, () => searchPage(arg)]
    : key === 'statement' && can('reports') ? ['parties', '', null, () => statementPage(arg)] : allowed.find((p) => p[0] === key) || allowed[0];
  if (key !== 'search') { lastPage = location.hash.slice(1); searchInput.value = ''; }
  const typingNow = document.activeElement === searchInput;
  const main = h('main', null, h('p', { class: 'sub' }, 'تحميل...'));
  $app.replaceChildren(h('div', { class: 'shell' }, sidebar(allowed, page?.[0]), h('div', { class: 'content' }, page && searchBar, main)));
  if (typingNow) searchInput.focus();
  if (!page) return main.replaceChildren(h('p', null, 'حسابك ملوش صلاحيات لسه. كلم المدير.'));
  try {
    if (me.role !== 'party') parties = await api('/party-names');
    const content = await page[3](arg);
    if (seq !== renderSeq) return;
    main.replaceChildren(...content.filter(Boolean));
    showJump(main);
  } catch (e) { if (seq === renderSeq) main.replaceChildren(h('p', { class: 'err' }, e.message)); }
}

function authScreen(title, fields, button, onSubmit) {
  const err = h('div', { class: 'err' });
  $app.replaceChildren(h('form', { class: 'login', onsubmit: async (e) => {
    e.preventDefault(); err.textContent = '';
    try { await onSubmit(Object.fromEntries(new FormData(e.target))); } catch (x) { err.textContent = x.message; }
  } }, h('img', { src: '/logo.png', alt: '' }), h('div', { class: 'company' }, COMPANY),
  h('h2', null, title), fields.map((f) => field(f)), err, h('button', { type: 'submit' }, button)));
}
function showLogin() {
  document.getElementById('toast').replaceChildren();
  document.getElementById('toast').className = '';
  document.querySelectorAll('dialog').forEach((d) => d.remove());
  authScreen('تسجيل الدخول', [{ n: 'username', t: 'اسم المستخدم', req: true }, { n: 'password', t: 'كلمة السر', type: 'password', req: true }], 'دخول',
    async (b) => { me = await api('/login', 'POST', b); render(); });
}
function showPassword(forced) {
  authScreen(forced ? 'لازم تغير كلمة السر المؤقتة' : 'تغيير كلمة السر',
    [{ n: 'current', t: 'كلمة السر الحالية', type: 'password', req: true }, { n: 'next', t: 'الجديدة (8 حروف على الأقل)', type: 'password', req: true }], 'حفظ',
    async (b) => { await api('/password', 'POST', b); me.must_change = 0; toast('تم تغيير كلمة السر'); render(); });
  if (!forced) $app.firstChild.append(' ', h('button', { type: 'button', class: 'ghost', onclick: render }, 'رجوع'));
}

addEventListener('hashchange', render);
api('/me').then((u) => { me = u; render(); }).catch(showLogin);
