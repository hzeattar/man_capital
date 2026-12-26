'use strict';
// واجهة العمالة (العمال، الحضور والانصراف، الأجور والقبض) وسلة المحذوفات

const W_CATEGORY = { fixed: 'ثابت', seasonal: 'موسمي', trip: 'بالطلعة' };
const W_PAY = { daily: 'يومي', weekly: 'أسبوعي', monthly: 'شهري', trip: 'بالطلعة' };
const W_STATUS = { present: 'حاضر', half: 'نص يوم', absent: 'غايب', leave: 'إجازة' };
const W_KIND = { pay: 'قبض', advance: 'سلفة', bonus: 'مكافأة', deduction: 'خصم' };
const wOptions = (names) => Object.entries(names);
const wRate = (w) => money(w.rate, 'EGP') + ' / ' + ({ daily: 'اليوم', weekly: 'الأسبوع', monthly: 'الشهر', trip: 'الطلعة' })[w.pay];
// موجب = لسه له فلوس، سالب = واخد أكتر من اللي اشتغله
const wText = (c) => money(Math.abs(c), 'EGP') + (c > 0 ? ' له' : c < 0 ? ' عليه' : '');
const wBalance = (c) => h('span', { class: c < 0 ? 'red' : c > 0 ? 'green' : null }, wText(c));
const wNow = () => new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const monthStart = () => today().slice(0, 8) + '01';

function workerForm(w) {
  form(w ? 'تعديل بيانات عامل' : 'عامل جديد', [
    { n: 'name', t: 'اسم العامل', req: true }, { n: 'phone', t: 'التليفون', type: 'tel' }, { n: 'job', t: 'الوظيفة' },
    { n: 'category', t: 'نوع العمالة', options: wOptions(W_CATEGORY) },
    { n: 'pay', t: 'طريقة الحساب', options: wOptions(W_PAY) },
    { n: 'rate', t: 'الأجر (لليوم أو الأسبوع أو الشهر أو الطلعة)', type: 'number', req: true },
    { n: 'work_days', t: 'أيام العمل (للأسبوعي 6 وللشهري 26)', type: 'number' },
    { n: 'overtime_rate', t: 'أجر الساعة الإضافية', type: 'number' },
    { n: 'start_date', t: 'تاريخ بداية الشغل', type: 'date' },
    { n: 'active', t: 'الحالة', options: [[1, 'شغال'], [0, 'موقوف']] },
    { n: 'notes', t: 'ملاحظات' },
  ], w ? { ...w, rate: w.rate / 100, overtime_rate: w.overtime_rate / 100, work_days: w.work_days > 1 ? w.work_days : '' } : { category: 'fixed', pay: 'daily', active: 1, start_date: today() },
  (b) => api('/workers' + (w ? '/' + w.id : ''), w ? 'PUT' : 'POST', { ...b, active: Number(b.active) }));
}
function paymentForm(workers, workerId) {
  form('قبض / سلفة / مكافأة / خصم', [
    { n: 'worker_id', t: 'العامل', options: workers.map((w) => [w.id, w.name]) },
    { n: 'kind', t: 'النوع', options: wOptions(W_KIND) },
    { n: 'amount', t: 'المبلغ (جنيه)', type: 'number', req: true },
    { n: 'date', t: 'التاريخ', type: 'date', req: true },
    { n: 'notes', t: 'ملاحظات' },
  ], { worker_id: workerId }, (b) => api('/worker-payments', 'POST', b));
}
function attendanceForm(w, row, records = []) {
  const blank = { status: 'present', check_in: wNow(), trips: w.pay === 'trip' ? 1 : '' };
  const saved = (day) => records.find((a) => a.date === day);
  row ||= saved(today());
  form(`حضور وانصراف: ${w.name}`, [
    { n: 'date', t: 'التاريخ', type: 'date', req: true },
    { n: 'status', t: 'الحالة', options: wOptions(W_STATUS) },
    { n: 'check_in', t: 'وقت الحضور', type: 'time' },
    { n: 'check_out', t: 'وقت الانصراف', type: 'time' },
    { n: 'overtime', t: 'ساعات إضافية', type: 'number' },
    { n: 'trips', t: 'عدد الطلعات', type: 'number' },
    { n: 'notes', t: 'ملاحظات' },
  ], row || { date: today(), ...blank }, (b) => api('/attendance', 'POST', { ...b, worker_id: w.id }));
  // لو اختار يوم متسجل قبل كده، نعرض بياناته بدل ما نمسحها
  const el = [...document.querySelectorAll('dialog form')].at(-1).elements;
  el.date.addEventListener('change', () => {
    const values = saved(el.date.value) || { ...blank, check_in: '' };
    for (const n of ['status', 'check_in', 'check_out', 'overtime', 'trips', 'notes']) el[n].value = values[n] || '';
  });
}

// ---------- التصدير ----------
function workerSheets(workers, attendance, payments, suffix = '') {
  const name = new Map(workers.map((w) => [w.id, w.name]));
  const p = (c) => c / 100;
  return [
    plainSheet('العمال' + suffix, ['م', 'الاسم', 'الوظيفة', 'التليفون', 'النوع', 'طريقة الحساب', 'الأجر', 'أيام الحضور', 'المستحق', 'مكافآت', 'خصومات', 'سلف', 'المقبوض', 'الباقي (موجب = له)'],
      workers.map((w, i) => { const t = w.period || w.total; return [i + 1, w.name, w.job, w.phone, W_CATEGORY[w.category], W_PAY[w.pay], p(w.rate), t.days, p(t.earned), p(t.bonus), p(t.deduction), p(t.advance), p(t.paid), p(t.balance)]; }),
      [8, 9, 10, 11, 12, 13]),
    plainSheet('الحضور والانصراف', ['م', 'التاريخ', 'العامل', 'الحالة', 'الحضور', 'الانصراف', 'ساعات إضافية', 'الطلعات', 'قيمة اليوم', 'ملاحظات'],
      attendance.map((a, i) => [i + 1, a.date, name.get(a.worker_id) || '', W_STATUS[a.status], a.check_in, a.check_out, a.overtime, a.trips, a.value === undefined ? '' : p(a.value), a.notes]),
      attendance.every((a) => a.value !== undefined) ? [6, 7, 8] : [6, 7]),
    plainSheet('القبض والسلف', ['م', 'التاريخ', 'العامل', 'النوع', 'المبلغ', 'ملاحظات'],
      payments.map((x, i) => [i + 1, x.date, name.get(x.worker_id) || '', W_KIND[x.kind], p(x.amount), x.notes]), [4]),
  ];
}
// كل العمال: القيمة اليومية بتيجي من صفحة كل عامل
async function allWorkerSheets() {
  const workers = await api('/workers');
  const details = await Promise.all(workers.map((w) => api('/workers/' + w.id)));
  const byDate = (a, b) => a.date.localeCompare(b.date) || a.id - b.id;
  return workerSheets(workers.map((w) => ({ ...w, period: null })), details.flatMap((d) => d.attendance).sort(byDate), details.flatMap((d) => d.payments).sort(byDate));
}

// ---------- قائمة العمال والحضور اليومي ----------
async function workersPage(id) {
  if (id) return workerPage(Number(id));
  const edit = can('workers', 'edit');
  const [workers, payments] = await Promise.all([api('/workers'), api('/worker-payments')]);
  const names = new Map(workers.map((w) => [w.id, w.name]));
  const active = workers.filter((w) => w.active);
  const due = workers.reduce((t, w) => t + Math.max(0, w.total.balance), 0);
  const advances = workers.reduce((t, w) => t + Math.max(0, -w.total.balance), 0);

  const list = table([
    { t: 'الاسم', v: (w) => [h('a', { href: '#workers/' + w.id }, w.name), h('div', { class: 'sub' }, [w.job, w.phone].filter(Boolean).join('، ')), w.active ? null : h('div', { class: 'sub' }, 'موقوف')] },
    { t: 'النوع', v: (w) => W_CATEGORY[w.category] },
    { t: 'الأجر', v: (w) => [wRate(w), h('div', { class: 'sub' }, 'حسابه ' + W_PAY[w.pay])] },
    { t: 'أيام الحضور', num: true, v: (w) => w.total.days },
    { t: 'المستحق', num: true, v: (w) => money(w.total.earned, 'EGP') },
    { t: 'الباقي', num: true, v: (w) => wBalance(w.total.balance) },
    { t: '', act: true, v: (w) => h('div', { class: 'actions' },
      h('button', { class: 'small', onclick: () => (location.hash = 'workers/' + w.id) }, 'فتح الحساب'),
      edit && h('button', { class: 'small ghost', onclick: () => paymentForm(workers, w.id) }, 'قبض / سلفة'),
      edit && h('button', { class: 'small ghost', onclick: () => workerForm(w) }, 'تعديل')) },
  ], workers, { emptyText: 'لا يوجد عمال بعد. اضغط «+ عامل جديد»' });

  const paymentsTable = table([
    { t: 'التاريخ', num: true, v: (x) => x.date },
    { t: 'العامل', v: (x) => h('a', { href: '#workers/' + x.worker_id }, names.get(x.worker_id)) },
    { t: 'النوع', v: (x) => [W_KIND[x.kind], x.notes && h('div', { class: 'sub' }, x.notes)] },
    { t: 'المبلغ', num: true, v: (x) => money(x.amount, 'EGP') },
    ...(edit ? [{ t: '', act: true, v: (x) => h('button', { class: 'small danger', onclick: () => voidModal('/worker-payments/' + x.id) }, 'حذف') }] : []),
  ], payments, { emptyText: 'لا يوجد قبض أو سلف بعد' });

  const exportAllWorkers = () => exporting(async () => saveWorkbook('العمال والأجور ' + today(), await allWorkerSheets()));
  return [
    head('العمال والأجور', edit && h('button', { onclick: () => workerForm() }, '+ عامل جديد'),
      edit && workers.length ? h('button', { class: 'ghost', onclick: () => paymentForm(active) }, '+ قبض / سلفة') : null,
      h('button', { class: 'ghost', onclick: exportAllWorkers }, 'تصدير إكسيل')),
    h('div', { class: 'cards' }, card('عمال شغالين', active.length), card('مستحق للعمال', money(due, 'EGP'), true), card('سلف زيادة عند العمال', money(advances, 'EGP'))),
    tabbed('workers', [
      ['list', 'العمال', list],
      ['day', 'الحضور والانصراف', await attendanceBoard(active, edit)],
      ['payments', 'القبض والسلف', paymentsTable],
    ]),
  ];
}

// كشف الحضور ليوم كامل: سطر لكل عامل وزرار حفظ واحد
async function attendanceBoard(workers, edit) {
  if (!workers.length) return h('div', { class: 'tablebox empty' }, 'ضيف العمال الأول');
  const day = h('input', { type: 'date', value: today(), 'aria-label': 'تاريخ الكشف' });
  const box = h('div', { class: 'attendance' });
  let lines = [], asked = 0, ready = false;
  const load = async () => {
    const turn = ++asked, wanted = day.value;
    ready = false;
    const saved = new Map((await api('/attendance?date=' + wanted)).map((a) => [a.worker_id, a]));
    if (turn !== asked) return; // التاريخ اتغير والطلب ده بقى قديم
    lines = workers.map((w) => {
      const a = saved.get(w.id) || {};
      const input = (label, attrs) => h('label', null, label, h('input', { ...attrs, disabled: !edit }));
      const status = h('select', { disabled: !edit, 'aria-label': 'حالة ' + w.name }, h('option', { value: '', disabled: !!a.id }, 'لم يسجل'), wOptions(W_STATUS).map(([v, t]) => h('option', { value: v, selected: v === a.status }, t)));
      const checkIn = h('input', { type: 'time', value: a.check_in || '', disabled: !edit });
      const checkOut = h('input', { type: 'time', value: a.check_out || '', disabled: !edit });
      const overtime = input('ساعات إضافية', { type: 'number', step: 'any', min: 0, value: a.overtime || '' });
      const trips = input('طلعات', { type: 'number', step: 'any', min: 0, value: a.trips || '' });
      // اللي حسابه بالطلعة: الحضور من غير عدد طلعات قيمته صفر، فبنحط طلعة واحدة وهو يغيرها
      const present = () => { status.value ||= 'present'; const t = trips.querySelector('input'); if (w.pay === 'trip' && status.value === 'present' && !t.value) t.value = 1; };
      status.addEventListener('change', present);
      const stamp = (target, label) => edit && h('button', { type: 'button', class: 'small ghost', onclick: () => { target.value = wNow(); present(); } }, label);
      const el = h('div', { class: 'att-row' + (a.id ? ' saved' : '') },
        h('b', null, w.name, h('span', { class: 'sub' }, `${W_CATEGORY[w.category]} · ${W_PAY[w.pay]}`)),
        h('label', null, 'الحالة', status),
        h('label', null, 'حضور', checkIn), h('label', null, 'انصراف', checkOut), overtime, trips,
        h('div', { class: 'actions' }, stamp(checkIn, 'حضر دلوقتي'), stamp(checkOut, 'انصرف دلوقتي')));
      const value = () => status.value && {
        worker_id: w.id, status: status.value, check_in: checkIn.value, check_out: checkOut.value,
        overtime: overtime.querySelector('input').value, trips: trips.querySelector('input').value, notes: a.notes || '',
      };
      return { el, present, value };
    });
    box.replaceChildren(...lines.map((l) => l.el));
    ready = true;
  };
  day.addEventListener('change', () => load().catch((e) => toast(e.message)));
  await load();
  const save = async (ev) => {
    if (!ready) return toast('استنى الكشف يحمل');
    const rows = lines.map((l) => l.value()).filter(Boolean);
    if (!rows.length) return toast('اختار حالة عامل واحد على الأقل');
    ev.target.disabled = true;
    try { await api('/attendance/bulk', 'POST', { date: day.value, rows }); toast(`تم حفظ حضور ${rows.length} عامل`); render(); } catch (e) { toast(e.message); ev.target.disabled = false; }
  };
  return [
    h('div', { class: 'filters' }, h('label', null, 'كشف يوم', day),
      edit && h('button', { type: 'button', class: 'ghost', onclick: () => lines.forEach((l) => l.present()) }, 'الكل حاضر'),
      edit && h('button', { type: 'button', onclick: save }, 'حفظ كشف اليوم')),
    box,
  ];
}

// ---------- حساب عامل ----------
async function workerPage(id) {
  const edit = can('workers', 'edit');
  const data = await api('/workers/' + id);
  const w = data.worker;
  const from = h('input', { type: 'date' }), to = h('input', { type: 'date' });
  const box = h('div'), period = h('span');
  let shown;
  const draw = () => {
    const inRange = (x) => (!from.value || x.date >= from.value) && (!to.value || x.date <= to.value);
    const attendance = data.attendance.filter(inRange), payments = data.payments.filter(inRange);
    const sum = (kind) => payments.filter((x) => x.kind === kind).reduce((t, x) => t + x.amount, 0);
    const t = {
      days: attendance.reduce((n, a) => n + a.days, 0), earned: attendance.reduce((n, a) => n + a.value, 0),
      bonus: sum('bonus'), deduction: sum('deduction'), advance: sum('advance'), paid: sum('pay'),
    };
    t.balance = t.earned + t.bonus - t.deduction - t.advance - t.paid;
    shown = { attendance, payments, total: t };
    period.textContent = from.value || to.value ? `الفترة: ${from.value ? 'من ' + from.value : ''} ${to.value ? 'إلى ' + to.value : ''}` : '';
    box.replaceChildren(
      h('div', { class: 'cards' }, card('أيام الحضور', t.days), card('المستحق عن الشغل', money(t.earned, 'EGP')), card('مكافآت', money(t.bonus, 'EGP')),
        card('خصومات', money(t.deduction, 'EGP')), card('سلف', money(t.advance, 'EGP')), card('المقبوض', money(t.paid, 'EGP')),
        card(from.value || to.value ? 'صافي الفترة' : 'الباقي', wText(t.balance), true)),
      h('h3', null, 'الحضور والانصراف'),
      table([
        { t: 'التاريخ', num: true, v: (a) => a.date },
        { t: 'الحالة', v: (a) => [W_STATUS[a.status], a.notes && h('div', { class: 'sub' }, a.notes)] },
        { t: 'الحضور', num: true, v: (a) => a.check_in || '—' }, { t: 'الانصراف', num: true, v: (a) => a.check_out || '—' },
        { t: 'ساعات إضافية', num: true, v: (a) => a.overtime || '' }, { t: 'الطلعات', num: true, v: (a) => a.trips || '' },
        { t: 'القيمة', num: true, v: (a) => money(a.value, 'EGP') },
        ...(edit ? [{ t: '', act: true, v: (a) => h('div', { class: 'actions' },
          h('button', { class: 'small ghost', onclick: () => attendanceForm(w, a, data.attendance) }, 'تعديل'),
          h('button', { class: 'small danger', onclick: () => voidModal('/attendance/' + a.id) }, 'حذف')) }] : []),
      ], attendance, { emptyText: 'لا يوجد حضور مسجل', latest: 'last' }),
      h('h3', null, 'القبض والسلف والمكافآت والخصومات'),
      table([
        { t: 'التاريخ', num: true, v: (x) => x.date },
        { t: 'النوع', v: (x) => [W_KIND[x.kind], x.notes && h('div', { class: 'sub' }, x.notes)] },
        { t: 'المبلغ', num: true, v: (x) => money(x.amount, 'EGP') },
        ...(edit ? [{ t: '', act: true, v: (x) => h('button', { class: 'small danger', onclick: () => voidModal('/worker-payments/' + x.id) }, 'حذف') }] : []),
      ], payments, { emptyText: 'لا يوجد قبض أو سلف', latest: 'last' }));
  };
  [from, to].forEach((i) => i.addEventListener('change', draw));
  draw();
  // التصدير للعامل المفتوح بس وللفترة المختارة
  const download = () => saveWorkbook(`حساب العامل ${w.name} ${today()}`, workerSheets([{ ...w, period: shown.total }], shown.attendance, shown.payments));
  return [
    letterhead(period),
    head('حساب العامل ' + w.name,
      edit && h('button', { onclick: () => attendanceForm(w, null, data.attendance) }, '+ حضور'),
      edit && h('button', { class: 'ghost', onclick: () => paymentForm([w], w.id) }, '+ قبض / سلفة'),
      h('button', { class: 'ghost', onclick: () => print() }, 'طباعة / PDF'),
      h('button', { class: 'ghost', onclick: download }, 'تصدير إكسيل'),
      h('button', { class: 'ghost', onclick: () => (location.hash = 'workers') }, 'كل العمال'),
      edit && !data.attendance.length && !data.payments.length && h('button', { class: 'danger', onclick: async () => {
        if (!confirm(`تحذف العامل ${w.name}؟`)) return;
        try { await api(`/workers/${w.id}/delete`, 'POST'); toast('تم الحذف'); location.hash = 'workers'; } catch (e) { toast(e.message); }
      } }, 'حذف العامل')),
    h('p', { class: 'sub' }, [w.job, W_CATEGORY[w.category], wRate(w), w.phone].filter(Boolean).join('، ')),
    h('div', { class: 'filters' }, h('label', null, 'من تاريخ', from), h('label', null, 'إلى تاريخ', to),
      h('button', { type: 'button', class: 'ghost', onclick: () => { from.value = monthStart(); to.value = today(); draw(); } }, 'الشهر ده')),
    box,
  ];
}

// ---------- سلة المحذوفات ----------
const TRASH_NAMES = { entries: 'حركة حسابات', shipments: 'جرار دولار', truck_movements: 'حركة جرار', warehouse_pending: 'مخزن تحت الإنشاء', truck_expenses: 'مصروف جرار',
  custody: 'عهدة الاستيراد', stock: 'مخزن', memos: 'خارج الحسبة', attendance: 'حضور عامل', worker_payments: 'قبض / سلفة عامل' };
async function trashPage() {
  const rows = await api('/trash');
  const act = async (r, action) => {
    try { await api(`/trash/${r.table}/${r.id}/${action}`, 'POST'); toast(action === 'restore' ? 'تم الاسترجاع' : 'تم الحذف النهائي'); render(); } catch (e) { toast(e.message); }
  };
  const forever = (list) => modal(list.length > 1 ? `حذف ${list.length} سطر نهائياً؟` : 'حذف نهائي؟',
    h('p', null, 'مش هتقدر ترجعه تاني من هنا. سجل العمليات هيحتفظ بنسخة من البيانات.'),
    () => (list.length > 1 ? api('/trash/empty', 'POST') : api(`/trash/${list[0].table}/${list[0].id}/delete`, 'POST')));
  return [
    head('سلة المحذوفات', rows.length ? h('button', { class: 'danger', onclick: () => forever(rows) }, 'تفريغ السلة') : null),
    h('p', { class: 'sub' }, 'أي حاجة بتحذفها بتختفي من الكشوف والحسابات وتيجي هنا. تقدر ترجعها أو تحذفها نهائياً.'),
    table([
      { t: 'القسم', v: (r) => TRASH_NAMES[r.table] },
      { t: 'البيان', v: (r) => [String(r.title || '—'), r.who && h('div', { class: 'sub' }, r.who), h('div', { class: 'sub' }, 'سبب الحذف: ' + r.reason)] },
      { t: 'التاريخ', num: true, v: (r) => r.date || '—' },
      { t: 'المبلغ', num: true, v: (r) => (r.amount === null ? '' : money(r.amount, r.currency)) },
      { t: '', act: true, v: (r) => h('div', { class: 'actions' },
        h('button', { class: 'small ghost', onclick: () => act(r, 'restore') }, 'استرجاع'),
        h('button', { class: 'small danger', onclick: () => forever([r]) }, 'حذف نهائي')) },
    ], rows, { emptyText: 'السلة فاضية' }),
  ];
}

PAGES.splice(PAGES.findIndex((p) => p[0] === 'stock'), 0, ['workers', 'العمال والأجور', () => can('workers'), workersPage, 'متابعة']);
PAGES.splice(PAGES.findIndex((p) => p[0] === 'audit') + 1, 0, ['trash', 'سلة المحذوفات', () => me.role === 'admin', trashPage, 'الإدارة']);
