'use strict';
// العمالة: بيانات العمال، الحضور والانصراف، الأجور والسلف والقبض

const CATEGORIES = ['fixed', 'seasonal', 'trip']; // ثابت، موسمي، بالطلعة
const PAY = ['daily', 'weekly', 'monthly', 'trip'];
const STATUS = ['present', 'half', 'absent', 'leave'];
const PAYMENT_KINDS = ['pay', 'advance', 'bonus', 'deduction']; // قبض، سلفة، مكافأة، خصم
const DEFAULT_DAYS = { weekly: 6, monthly: 26 };

// الأسبوع بيبدأ السبت
function period(date, pay) {
  if (pay === 'monthly') return date.slice(0, 7);
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 1) % 7));
  return d.toISOString().slice(0, 10);
}

// بيحسب قيمة كل يوم حضور. السعر وطريقة الحساب محفوظين مع اليوم نفسه، فتغيير أجر العامل مبيغيرش القديم.
// الأسبوعي والشهري: اليوم = الأجر ÷ أيام العمل، ومجموع الأسبوع أو الشهر ميعديش الأجر (الزيادة تتسجل ساعات إضافية أو مكافأة)
function valued(rows) {
  const used = new Map(); // فترة → الأيام والقيمة اللي اتحسبت
  return [...rows].sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id).map((a) => {
    const leave = a.status === 'leave' && (a.pay === 'weekly' || a.pay === 'monthly');
    const days = a.status === 'present' || leave ? 1 : a.status === 'half' ? 0.5 : 0;
    let base;
    if (a.pay === 'trip') base = Math.round(a.trips * a.rate);
    else if (a.pay === 'daily') base = Math.round(days * a.rate);
    else {
      const key = a.pay + period(a.date, a.pay);
      const p = used.get(key) || { days: 0, exact: 0, paid: 0 };
      const counted = Math.max(0, Math.min(days, a.work_days - p.days));
      p.days += counted;
      p.exact += (counted * a.rate) / a.work_days;
      base = Math.round(p.exact) - p.paid; // التقريب على مجموع الفترة عشان الشهر الكامل يطلع بالأجر بالظبط
      p.paid += base;
      used.set(key, p);
    }
    const extra = Math.round(a.overtime * a.overtime_rate);
    return { ...a, days, value: base + extra, extra };
  });
}

function totals(attendance, payments, from = '', to = '9999-99-99') {
  const inRange = (x) => !x.voided && x.date >= from && x.date <= to;
  const rows = valued(attendance.filter((a) => !a.voided)).filter(inRange);
  const sum = (kind) => payments.filter((p) => p.kind === kind && inRange(p)).reduce((t, p) => t + p.amount, 0);
  const t = {
    days: rows.reduce((n, r) => n + r.days, 0), absent: rows.filter((r) => r.status === 'absent').length,
    overtime: rows.reduce((n, r) => n + r.overtime, 0), trips: rows.reduce((n, r) => n + r.trips, 0),
    earned: rows.reduce((n, r) => n + r.value, 0), bonus: sum('bonus'), deduction: sum('deduction'), advance: sum('advance'), paid: sum('pay'),
  };
  t.balance = t.earned + t.bonus - t.deduction - t.advance - t.paid; // موجب = مستحق للعامل
  return t;
}

function register(c) {
  const { route, all, get, run, insert, update, need, fail, str, num, date, cents, positiveCents, log, tx } = c;
  const oneOf = (v, list, label) => (list.includes(v) ? v : fail(400, `${label} غير صحيح`));
  const amountOrZero = (v, label) => { const n = v === '' || v === undefined || v === null ? 0 : cents(v, label); return n < 0 ? fail(400, `${label} غير صحيح`) : n; };
  const count = (v, label, max) => { const n = v === '' || v === undefined || v === null ? 0 : num(v, label); return n < 0 || n > max ? fail(400, `${label} غير صحيح`) : n; };
  const time = (v, label) => { const s = str(v, label, { max: 5 }); return !s || /^([01]\d|2[0-3]):[0-5]\d$/.test(s) ? s : fail(400, `${label} غير صحيح`); };

  const parseWorker = (b) => {
    const pay = oneOf(b.pay, PAY, 'طريقة الحساب');
    const workDays = count(b.work_days, 'أيام العمل', 31);
    return {
      name: str(b.name, 'اسم العامل', { required: true, max: 100 }), phone: str(b.phone, 'التليفون', { max: 30 }), job: str(b.job, 'الوظيفة', { max: 100 }),
      category: oneOf(b.category, CATEGORIES, 'نوع العمالة'), pay, rate: positiveCents(b.rate, 'الأجر'),
      work_days: DEFAULT_DAYS[pay] ? workDays || DEFAULT_DAYS[pay] : 1, overtime_rate: amountOrZero(b.overtime_rate, 'أجر الساعة الإضافية'),
      start_date: b.start_date ? date(b.start_date) : '', notes: str(b.notes, 'الملاحظات'), active: b.active === false || b.active === 0 || b.active === '0' ? 0 : 1,
    };
  };
  const worker = (id) => get('SELECT * FROM workers WHERE id=?', Number(id) || 0) || fail(404, 'العامل غير موجود');
  const attendanceOf = (id) => all('SELECT * FROM attendance WHERE worker_id=? AND voided IS NULL', id);
  const paymentsOf = (id) => all('SELECT * FROM worker_payments WHERE worker_id=? AND voided IS NULL ORDER BY date, id', id);

  function list(from, to) {
    const attendance = all('SELECT * FROM attendance WHERE voided IS NULL');
    const payments = all('SELECT * FROM worker_payments WHERE voided IS NULL');
    return all('SELECT * FROM workers ORDER BY active DESC, name').map((w) => {
      const a = attendance.filter((x) => x.worker_id === w.id), p = payments.filter((x) => x.worker_id === w.id);
      return { ...w, period: totals(a, p, from, to), total: totals(a, p) };
    });
  }

  route('GET', '/workers', ({ user, url }) => {
    need(user, 'workers');
    const from = url.searchParams.get('from') ? date(url.searchParams.get('from')) : '';
    const to = url.searchParams.get('to') ? date(url.searchParams.get('to')) : '9999-99-99';
    return list(from, to);
  });
  route('GET', '/workers/(\\d+)', ({ user, id }) => {
    need(user, 'workers');
    const w = worker(id), attendance = attendanceOf(w.id), payments = paymentsOf(w.id);
    return { worker: w, attendance: valued(attendance), payments, total: totals(attendance, payments) };
  });
  route('POST', '/workers', ({ user, body }) => {
    need(user, 'workers', 'edit');
    const row = parseWorker(body);
    const id = insert('workers', { ...row, created_by: user.id });
    log(user, 'create', 'workers:' + id, row);
    return { id };
  });
  route('PUT', '/workers/(\\d+)', ({ user, body, id }) => {
    need(user, 'workers', 'edit');
    const before = worker(id);
    const row = parseWorker(body);
    // لو طريقة الحساب اتغيرت وأيام العمل لسه القديمة، بنرجع للرقم المعتاد للطريقة الجديدة
    if (row.pay !== before.pay && (body.work_days === undefined || body.work_days === '' || Number(body.work_days) === before.work_days)) row.work_days = DEFAULT_DAYS[row.pay] || 1;
    update('workers', before.id, row);
    log(user, 'update', 'workers:' + before.id, { before, after: row });
    return {};
  });

  // حذف عامل متضاف بالغلط: بس لو ملوش أي حضور أو قبض (غير كده يتوقف من «تعديل»)
  route('POST', '/workers/(\\d+)/delete', ({ user, id }) => {
    need(user, 'workers', 'edit');
    const w = worker(id);
    if (get('SELECT 1 x FROM attendance WHERE worker_id=? UNION SELECT 1 FROM worker_payments WHERE worker_id=?', w.id, w.id)) fail(409, 'العامل ليه حضور أو قبض متسجل، وقفه من «تعديل» بدل ما تحذفه');
    run('DELETE FROM workers WHERE id=?', w.id);
    log(user, 'delete', 'workers:' + w.id, w);
    return {};
  });

  // ---------- الحضور والانصراف ----------
  // سطر واحد للعامل في اليوم: التسجيل تاني بيعدل اللي اتبعت بس والباقي بيفضل زي ما هو
  function saveAttendance(user, input) {
    const w = worker(input.worker_id);
    const day = date(input.date);
    const before = get('SELECT * FROM attendance WHERE worker_id=? AND date=? AND voided IS NULL', w.id, day);
    const b = { ...before, ...Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)) };
    const status = oneOf(b.status || 'present', STATUS, 'الحالة');
    const row = {
      worker_id: w.id, date: day, status, check_in: time(b.check_in, 'وقت الحضور'), check_out: time(b.check_out, 'وقت الانصراف'),
      overtime: count(b.overtime, 'الساعات الإضافية', 24),
      trips: status === 'absent' || status === 'leave' ? 0 : count(b.trips, 'عدد الطلعات', 100), notes: str(b.notes, 'الملاحظات'),
    };
    if ((before?.pay || w.pay) === 'trip' && (status === 'present' || status === 'half') && !row.trips) fail(400, `اكتب عدد طلعات ${w.name}`);
    if (before) {
      const same = Object.keys(row).every((k) => before[k] === row[k]);
      if (same) return before.id;
      update('attendance', before.id, row);
      log(user, 'update', 'attendance:' + before.id, { before, after: { ...row, worker: w.name } });
      return before.id;
    }
    const id = insert('attendance', { ...row, pay: w.pay, rate: w.rate, work_days: w.work_days, overtime_rate: w.overtime_rate, created_by: user.id });
    log(user, 'create', 'attendance:' + id, { ...row, worker: w.name });
    return id;
  }
  route('GET', '/attendance', ({ user, url }) => {
    need(user, 'workers');
    const day = url.searchParams.get('date');
    return day ? all('SELECT * FROM attendance WHERE date=? AND voided IS NULL', date(day)) : all('SELECT * FROM attendance WHERE voided IS NULL ORDER BY date, id');
  });
  route('POST', '/attendance', ({ user, body }) => {
    need(user, 'workers', 'edit');
    return tx(() => ({ id: saveAttendance(user, body) }));
  });
  route('POST', '/attendance/bulk', ({ user, body }) => {
    need(user, 'workers', 'edit');
    if (!Array.isArray(body.rows) || !body.rows.length || body.rows.length > 500) fail(400, 'مفيش حضور للحفظ');
    return tx(() => ({ saved: body.rows.map((r) => saveAttendance(user, { ...r, date: body.date })).length }));
  });

  // ---------- القبض والسلف والمكافآت والخصومات ----------
  route('GET', '/worker-payments', ({ user }) => {
    need(user, 'workers');
    return all('SELECT * FROM worker_payments WHERE voided IS NULL ORDER BY date, id');
  });
  route('POST', '/worker-payments', ({ user, body }) => {
    need(user, 'workers', 'edit');
    const w = worker(body.worker_id);
    const row = { worker_id: w.id, date: date(body.date), kind: oneOf(body.kind, PAYMENT_KINDS, 'النوع'), amount: positiveCents(body.amount, 'المبلغ'), notes: str(body.notes, 'الملاحظات') };
    const id = insert('worker_payments', { ...row, created_by: user.id });
    log(user, 'create', 'worker_payments:' + id, { ...row, worker: w.name });
    return { id };
  });
  for (const [path, table] of [['attendance', 'attendance'], ['worker-payments', 'worker_payments']]) {
    route('POST', `/${path}/(\\d+)/void`, ({ user, body, id }) => {
      need(user, 'workers', 'edit');
      const x = get(`SELECT * FROM ${table} WHERE id=?`, id) || fail(404, 'غير موجود');
      if (x.voided) fail(409, 'محذوف بالفعل');
      const reason = str(body.reason, 'السبب', { max: 200 }) || 'بدون سبب';
      update(table, id, { voided: reason });
      log(user, 'void', `${table}:${id}`, { reason });
      return {};
    });
  }

  // تكلفة العمالة في فترة (لحاسبة الأرباح)
  return {
    list,
    cost: (from, to) => list(from, to).reduce((t, w) => t + w.period.earned + w.period.bonus - w.period.deduction, 0),
  };
}

module.exports = { register, valued, totals };
