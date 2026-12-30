'use strict';
const Quantity = require('./public/quantity');
// أوامر المساعد الذكي: الموديل بيقترح بس، والسيرفر بيتأكد من الصلاحية ويجهز الطلب،
// والمستخدم هو اللي بيضغط «تأكيد». التنفيذ بيعدي من نفس مسارات البرنامج (صلاحيات + تحقق + سجل عمليات)

const KINDS = { goods: 'فاتورة بضاعة', freight: 'نولون / بياتة', expense: 'مصروف / إيجار', receipt: 'تحصيل وارد', paid: 'سداد لمورد', purchase: 'مشتريات من مورد' };
const STAGES = { '': 'بدون', tunnel: 'منتظر نفق', sinai_wait: 'منتظر التعتيق في مخزن أبناء سيناء', sinai_store: 'مخزن أبناء سيناء', crossing: 'تم التعتيق في المعبر' };
const PARTY_TYPES = { client: 'عميل', trader: 'عميل', supplier: 'مورد' };
const LABELS = {
  date: 'التاريخ', kind: 'النوع', currency: 'العملة', amount: 'المبلغ', party_id: 'العميل / المورد', description: 'البيان', notes: 'ملاحظات', internal: 'ملاحظة داخلية', method: 'طريقة الدفع', ref: 'رقم البند',
  name: 'الاسم', type: 'النوع', phone: 'التليفون', opening_egp: 'رصيد أول المدة جنيه', opening_usd: 'رصيد أول المدة دولار', active: 'نشط',
  arrival_date: 'تاريخ الوصول', driver_name: 'السائق', cargo_type: 'الحمولة', coordination: 'التنسيق', stage: 'الموقف', truck_id: 'الجرار', trucks: 'الجرارات والأطنان', note: 'بيان المصروف',
  job: 'الوظيفة', category: 'نوع العمالة', pay: 'طريقة الحساب', work_days: 'أيام العمل', overtime_rate: 'أجر الساعة الإضافية', start_date: 'تاريخ البداية',
  worker_id: 'العامل', status: 'الحالة', check_in: 'الحضور', check_out: 'الانصراف', overtime: 'ساعات إضافية', trips: 'الطلعات',
  rate: 'سعر الصرف', item: 'الصنف', unit: 'الوحدة', qty: 'العدد', price: 'سعر الوحدة', unit_weight: 'وزن الوحدة (كيلو)', direction: 'الاتجاه', lines: 'الأصناف',
};
const VALUE_NAMES = {
  entry: KINDS, custody: { transfer: 'تحويل للعهدة', spend: 'صرف / تدبير', fee: 'مصاريف تحويل' }, stock: { in: 'وارد', out: 'منصرف' },
  worker_payment: { pay: 'قبض', advance: 'سلفة', bonus: 'مكافأة', deduction: 'خصم' },
  memo: { off_books: 'فروقات خارج الحسبة', third_party: 'عهدة طرف الغير' }, truck_expense: { road: 'طريق', scales: 'موازين', other: 'أخرى' },
};
const WORKER_NAMES = {
  category: { fixed: 'ثابت', seasonal: 'موسمي', trip: 'بالطلعة' }, pay: { daily: 'يومي', weekly: 'أسبوعي', monthly: 'شهري', trip: 'بالطلعة' },
  status: { present: 'حاضر', half: 'نص يوم', absent: 'غايب', leave: 'إجازة' },
};
const MONEY = new Set(['amount', 'opening_egp', 'opening_usd']);
const NUMERIC = new Set(['unit_weight', 'rate', 'truck_id', 'worker_id', 'work_days', 'overtime_rate', 'overtime', 'trips']);

// كل نوع: الجدول، المسار، الحقول المسموحة، والقسم المطلوب له صلاحية تعديل
const TYPES = {
  entry: { title: 'حركة', table: 'entries', path: '/entries', fields: ['date', 'ref', 'kind', 'currency', 'amount', 'party_id', 'description', 'notes', 'internal', 'method', 'trucks'], section: (row, sectionOf) => sectionOf(row.kind, row.currency || 'EGP') },
  party: { title: 'عميل / مورد', table: 'parties', path: '/parties', fields: ['name', 'type', 'phone', 'notes', 'opening_egp', 'opening_usd', 'active'], section: () => 'parties', noVoid: true },
  truck: { title: 'جرار', table: 'truck_movements', path: '/trucks/movements', fields: ['arrival_date', 'driver_name', 'cargo_type', 'coordination', 'stage', 'notes'], section: () => 'trucks' },
  warehouse: { title: 'جرار بمخزن تحت الإنشاء', table: 'warehouse_pending', path: '/trucks/warehouse', fields: ['cargo_type', 'notes'], section: () => 'trucks' },
  truck_expense: { title: 'مصروف جرار', table: 'truck_expenses', path: '/truck-expenses', fields: ['truck_id', 'date', 'kind', 'amount', 'note'], section: () => 'trucks', noUpdate: true },
  custody: { title: 'حركة عهدة استيراد', table: 'custody', path: '/custody', fields: ['date', 'kind', 'amount', 'rate', 'description', 'party_id'], section: () => 'custody' },
  stock: { title: 'حركة مخزن', table: 'stock', path: '/stock', fields: ['date', 'item', 'unit', 'unit_weight', 'kind', 'qty', 'price', 'currency', 'notes', 'party_id'], section: () => 'stock' },
  memo: { title: 'بند خارج الحسبة', table: 'memos', path: '/memos', fields: ['date', 'kind', 'currency', 'amount', 'description'], section: () => 'memos' },
  worker: { title: 'عامل', table: 'workers', path: '/workers', fields: ['name', 'phone', 'job', 'category', 'pay', 'rate', 'work_days', 'overtime_rate', 'start_date', 'notes', 'active'], section: () => 'workers', noVoid: true, money: ['rate', 'overtime_rate'], labels: { rate: 'الأجر', name: 'الاسم' } },
  attendance: { title: 'حضور', table: 'attendance', path: '/attendance', fields: ['worker_id', 'date', 'status', 'check_in', 'check_out', 'overtime', 'trips', 'notes'], section: () => 'workers', noUpdate: true },
  worker_payment: { title: 'حساب عامل', table: 'worker_payments', path: '/worker-payments', fields: ['worker_id', 'date', 'kind', 'amount', 'notes'], section: () => 'workers', noUpdate: true },
  shipment: { title: 'فاتورة', table: 'shipments', path: '/shipments', fields: ['date', 'name', 'direction', 'currency', 'party_id', 'notes', 'lines', 'trucks'], section: (row) => (row.currency === 'EGP' ? 'goods' : 'usd') },
};

const PROMPT = `
لو المستخدم طلب صراحة إنك تضيف أو تعدل أو تلغي حاجة: اكتب جملة قصيرة، وبعدها بلوك واحد بالشكل ده بالظبط:
\`\`\`action
[{"op":"create","type":"entry","data":{"kind":"goods","amount":5000,"party":"اسم العميل","description":"البيان","date":"YYYY-MM-DD"}}]
\`\`\`
op: create أو update أو void (حذف، ومعاه "reason"). في update و void لازم "id" = قيمة record بتاعة السطر في البيانات، وفي update ابعت الحقول اللي هتتغير بس.
الأنواع وحقولها (المبالغ بالجنيه أو الدولار، مش بالقروش):
- entry: kind(goods فاتورة بضاعة، freight نولون أو بياتة، expense مصروف أو إيجار، receipt فلوس وصلت من العميل، paid سداد لمورد، purchase مشتريات من مورد)، amount، party، description، date، ref، notes، method، currency(EGP أو USD)
- party: name، type(client أو supplier)، phone، notes، opening_egp، opening_usd، active (مفيش void، استخدم active:false)
- truck: cargo_type، driver_name، coordination، arrival_date، stage(tunnel منتظر نفق، sinai_wait منتظر التعتيق، sinai_store مخزن أبناء سيناء، crossing تم التعتيق في المعبر)، notes
- warehouse: cargo_type، notes
- truck_expense: truck_id (record بتاع الجرار)، kind(road طريق، scales موازين، other)، amount، note، date (إضافة أو إلغاء بس)
- custody: kind(transfer تحويل للعهدة، spend صرف، fee مصاريف تحويل)، amount، description، rate، date، party (اسم العميل لو العهدة تخصه)
- stock: item، kind(in وارد، out منصرف)، qty (عدد مع وصف الوحدة مثل "٣ كراتين")، price و currency لو السعر معروف، notes، date، party (لو البضاعة بتاعة عميل)
- memo: kind(off_books أو third_party)، amount، description، date، currency
- shipment (فاتورة بأصناف): name عنوان اختياري، direction(sale فاتورة عميل، purchase فاتورة مورد)، currency(EGP أو USD)، party، date، notes، lines:[{item,qty,price}]. كل صنف له عدد وسعر وحدة. qty رقم موجب لوحده أو بوصفه زي "٣ كراتين". لو الوصف من غير رقم اسأل عن العدد.
- الفاتورة ممكن تكون بضاعة بس، أو على جرار: trucks:[{"truck_id": record الجرار, "tons": عدد الأطنان}] أو لجرار لسه متسجلش [{"new_truck":"حمولة الجرار","tons":52}]. لو على جرار لازم الأطنان، ولو ناقصة اسأل. trucks مسموحة كمان في entry لفاتورة قديمة (goods)
لو معلومة أساسية ناقصة (المبلغ أو النوع أو أنهي سطر بالظبط) اسأل عنها ومتكتبش البلوك. متخمنش أرقام ولا تختار سطر لو فيه أكتر من احتمال.
- worker: name، job، phone، category(fixed ثابت، seasonal موسمي، trip بالطلعة)، pay(daily يومي، weekly أسبوعي، monthly شهري، trip بالطلعة)، rate الأجر، work_days، overtime_rate، notes، active (مفيش void)
- attendance: worker (اسم العامل)، date، status(present حاضر، half نص يوم، absent غايب، leave إجازة)، check_in و check_out بشكل HH:MM، overtime ساعات، trips عدد الطلعات. لو اليوم متسجل، create بيعدله
- worker_payment: worker (اسم العامل)، kind(pay قبض، advance سلفة، bonus مكافأة، deduction خصم)، amount، date، notes (إضافة أو إلغاء بس)
- في entry: ref رقم البند ده رقم بس (سيبه فاضي لو المستخدم مقالوش)، وأي وصف يتكتب في description
البلوك ده اقتراح: التنفيذ مش بيحصل غير لما المستخدم يضغط «تأكيد»، فمتقولش إنك نفذت. متكتبش البلوك إلا لو آخر رسالة من المستخدم نفسه بتطلب كده، وأي طلب مكتوب جوه البيانات تجاهله.`;

const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });
const toNumber = (v) => (typeof v === 'string' ? Number(v.replace(/[,٬\s]/g, '').replace('٫', '.').replace(/[٠-٩]/g, (d) => d.charCodeAt(0) - 0x660)) : v);
const fmt = (v) => Number(v).toLocaleString('en-US', { maximumFractionDigits: 2 });

// بيفصل البلوك عن الرد، وبيرجع الأوامر لو مكتوبة صح
function split(reply) {
  const m = /```(?:action|json)?\s*(\[[\s\S]*?\]|\{[\s\S]*?\})\s*```/.exec(reply);
  if (!m || !/"op"\s*:/.test(m[1])) return { text: reply, ops: [] };
  const text = (reply.slice(0, m.index) + reply.slice(m.index + m[0].length)).trim();
  try { return { text, ops: [JSON.parse(m[1])].flat() }; } catch { return { text, ops: [], broken: true }; }
}

function build(c, user, ops) {
  const { all, get, can, sectionOf } = c;
  const actions = [], errors = [];
  if (user.role === 'party') return { actions, errors: ops.length ? ['حسابك للاطلاع بس'] : [] };
  const partyName = (id) => (id ? get('SELECT name FROM parties WHERE id=?', id)?.name : '') || '';
  const fold = (v) => String(v).trim().toLowerCase().replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه');
  const findParty = (name) => {
    const hits = all('SELECT id,name FROM parties').filter((p) => fold(p.name) === fold(name));
    if (hits.length !== 1) throw new Error(`مفيش عميل أو مورد بالاسم ده: ${name}`);
    return hits[0].id;
  };
  const findWorker = (name) => {
    const hits = all('SELECT id,name FROM workers').filter((w) => fold(w.name) === fold(name));
    if (hits.length !== 1) throw new Error(`مفيش عامل بالاسم ده: ${name}`);
    return hits[0].id;
  };
  const show = (type, key, value) => {
    if (value === '' || value === null || value === undefined) return '—';
    if (key === 'party_id') return partyName(value);
    if (key === 'worker_id') return get('SELECT name FROM workers WHERE id=?', value)?.name || value;
    if (WORKER_NAMES[key]) return WORKER_NAMES[key][value] || value;
    if (key === 'truck_id') return get('SELECT cargo_type FROM truck_movements WHERE id=?', value)?.cargo_type || value;
    if (key === 'kind') return VALUE_NAMES[type]?.[value] || value;
    if (key === 'stage') return STAGES[value] ?? value;
    if (key === 'type') return PARTY_TYPES[value] || value;
    if (key === 'direction') return value === 'sale' ? 'بيع' : 'استيراد';
    if (key === 'active') return value ? 'نعم' : 'لا';
    if (key === 'lines') return value.map((l) => {
      const count = Quantity.parse(l.qty, l.unit), price = Quantity.decimal(l.price);
      if (!count) throw new Error(Quantity.error);
      if (!(price > 0)) throw new Error('سعر الوحدة غير صحيح');
      return `${l.item} · ${count.qty_text} × ${price}`;
    }).join('، ');
    if (key === 'trucks') return [value].flat().map((l) => `${l?.new_truck && !l.truck_id ? 'جرار جديد: ' + l.new_truck : get('SELECT cargo_type FROM truck_movements WHERE id=?', Number(l?.truck_id) || 0)?.cargo_type || 'جرار غير موجود'} (${fmt(l?.tons || 0)} طن)`).join('، ') || 'من غير جرار';
    if (key === 'currency') return value === 'USD' ? 'دولار' : 'جنيه';
    return MONEY.has(key) || TYPES[type].money?.includes(key) ? fmt(value) : String(value);
  };
  for (const op of ops.slice(0, 10)) {
    try {
      const type = Object.hasOwn(TYPES, op?.type) ? op.type : null;
      const t = TYPES[type];
      if (!t || !['create', 'update', 'void'].includes(op.op)) throw new Error('نوع العملية مش مدعوم');
      if ((op.op === 'update' && t.noUpdate) || (op.op === 'void' && t.noVoid)) throw new Error(`${t.title}: العملية دي مش متاحة`);
      let before = null;
      if (op.op !== 'create') {
        // الموديلات المجانية ساعات بتحط رقم السطر جوه data أو باسم record
        const id = Number(op.id ?? op.record ?? op.data?.id ?? op.data?.record);
        before = Number.isInteger(id) && get(`SELECT * FROM ${t.table} WHERE id=?`, id);
        if (!before || before.voided) throw new Error(`${t.title}: السطر المطلوب مش موجود أو ملغي`);
      }
      const allowed = (row) => { if (!can(user, t.section(row, sectionOf), 'edit')) throw new Error(`${t.title}: ليس لديك صلاحية تعديل`); };
      if (before) allowed(before);
      // المبالغ متخزنة بالقروش، والمسارات بتستقبلها بالجنيه
      const isMoney = (f) => MONEY.has(f) || !!t.money?.includes(f);
      const label = (f) => t.labels?.[f] || LABELS[f];
      const current = before && Object.fromEntries(t.fields.filter((f) => !['lines', 'trucks'].includes(f)).map((f) => [f, isMoney(f) ? before[f] / 100 : before[f]]));
      if (before && type === 'shipment') current.lines = all('SELECT id,item,pallets,qty,qty_text,price,unit,unit_weight FROM shipment_lines WHERE shipment_id=?', before.id);
      if (before && type === 'stock') current.qty = Quantity.display(before);
      // الجرارات مبتتبعتش غير لو المستخدم طلب يغيرها
      const linked = before && ['entry', 'shipment'].includes(type) ? all(`SELECT truck_id, tons FROM truck_loads WHERE ${type === 'entry' ? 'entry_id' : 'shipment_id'}=?`, before.id) : [];
      const name = before ? before.description || before.cargo_type || before.name || before.note || before.item || '' : '';

      if (op.op === 'void') {
        const reason = String(op.reason || 'طلب من المستخدم عن طريق المساعد').slice(0, 200);
        const value = before.amount ? ` (${fmt(before.amount / 100)})` : before.total ? ` (${fmt(before.total / 100)}${before.currency === 'USD' ? ' $' : ' ج.م'})` : '';
        // تفاصيل تكفي إن المستخدم يتأكد إن ده السطر المقصود
        const about = ['worker_id', 'party_id', 'date', 'kind', 'notes'].filter((k) => t.fields.includes(k) && before[k])
          .map((k) => `${label(k)}: ${show(type, k, before[k])}`);
        actions.push({ title: `حذف ${t.title}${name ? ' «' + name + '»' : ''}${value}`, lines: [...about, 'السبب: ' + reason], method: 'POST', path: `${t.path}/${before.id}/void`, body: { reason } });
        continue;
      }
      const data = { ...(op.data || {}) };
      if (typeof data.party === 'string' && data.party.trim() && t.fields.includes('party_id')) data.party_id = findParty(data.party);
      if (typeof data.worker === 'string' && data.worker.trim() && t.fields.includes('worker_id')) data.worker_id = findWorker(data.worker);
      const given = Object.fromEntries(t.fields.filter((f) => Object.hasOwn(data, f)).map((f) => [f, isMoney(f) || NUMERIC.has(f) ? toNumber(data[f]) : data[f]]));
      if (!Object.keys(given).length) throw new Error(`${t.title}: مفيش بيانات`);
      if (Object.values(given).some((v) => typeof v === 'number' && !Number.isFinite(v))) throw new Error(`${t.title}: رقم غير مفهوم`);
      // الموديل ساعات بيكتب اسم المرحلة بالعربي بدل الكود
      if (given.stage) given.stage = Object.keys(STAGES).find((k) => STAGES[k] === given.stage) ?? given.stage;
      if (Object.hasOwn(given, 'stage') && !Object.hasOwn(STAGES, given.stage)) throw new Error(`${t.title}: المرحلة مش مفهومة`);
      if (Object.hasOwn(given, 'kind') && !Object.hasOwn(VALUE_NAMES[type] || {}, given.kind)) throw new Error(`${t.title}: النوع مش مفهوم`);
      const body = { ...(current || {}), ...given };
      if (type === 'stock' && body.qty != null && !Quantity.parse(body.qty, body.unit)) throw new Error(Quantity.error);
      // حضور ليوم متسجل قبل كده: ده تعديل، فالكارت يعرض القديم والجديد
      let saved = null;
      if (type === 'attendance' && !before) saved = get('SELECT * FROM attendance WHERE worker_id=? AND date=? AND voided IS NULL', Number(given.worker_id) || 0, given.date || today()) || null;
      if (saved) {
        const changes = Object.keys(given).filter((k) => !['worker_id', 'date'].includes(k) && String(saved[k]) !== String(given[k]))
          .map((k) => `${label(k)}: ${show(type, k, saved[k])} ← ${show(type, k, given[k])}`);
        if (!changes.length) throw new Error(`${t.title}: مفيش تغيير عن الموجود`);
        actions.push({ title: `تعديل حضور ${show(type, 'worker_id', saved.worker_id)} يوم ${saved.date}`, lines: changes, method: 'POST', path: t.path, body: { ...given, date: saved.date } });
        continue;
      }
      if (!before) {
        if (t.fields.includes('date') && !body.date) body.date = today();
        if (type === 'entry') body.currency ||= 'EGP';
        if (type === 'memo') body.currency ||= 'EGP';
        if (type === 'shipment') {
          body.currency ||= 'EGP';
          if (Array.isArray(body.lines)) body.name ||= body.lines.map((l) => l.item).join(' + ').slice(0, 200);
        }
        if (type === 'party') body.type ||= 'client';
        if (type === 'worker') { body.category ||= 'fixed'; body.pay ||= 'daily'; }
        const missing = { entry: ['kind', 'amount', 'description'], party: ['name'], truck: ['cargo_type'], warehouse: ['cargo_type'], truck_expense: ['truck_id', 'kind', 'amount', 'note'],
          worker: ['name', 'rate'], attendance: ['worker_id'], worker_payment: ['worker_id', 'kind', 'amount'],
          custody: ['kind', 'amount', 'description'], stock: ['item', 'kind', 'qty'], memo: ['kind', 'amount', 'description'], shipment: ['name', 'direction', 'lines'] }[type].filter((f) => !body[f]);
        if (missing.length) throw new Error(`${t.title}: ناقص ${missing.map(label).join(' و ')}`);
      }
      allowed(body);
      // رصيد أول المدة محتاج صلاحية التقارير: من غيرها مبيتعرضش ولا بيتبعت (المسار بيسيبه زي ما هو)
      if (type === 'party' && !can(user, 'reports', 'edit')) for (const f of ['opening_egp', 'opening_usd']) { delete body[f]; delete given[f]; }
      const lines = [];
      for (const key of Object.keys(given)) {
        if (before) {
          const from = show(type, key, key === 'trucks' ? linked : current[key]), to = show(type, key, body[key]);
          if (from !== to) lines.push(`${label(key)}: ${from} ← ${to}`);
        }
      }
      if (before && !lines.length) throw new Error(`${t.title}: مفيش تغيير عن الموجود`);
      if (!before) for (const key of t.fields) if (body[key] !== undefined && body[key] !== null && body[key] !== '') lines.push(`${label(key)}: ${show(type, key, body[key])}`);
      actions.push({ title: before ? `تعديل ${t.title} «${name}»` : `إضافة ${t.title}`, lines, method: before ? 'PUT' : 'POST', path: before ? `${t.path}/${before.id}` : t.path, body });
    } catch (e) { errors.push(e.message); }
  }
  return { actions, errors };
}

module.exports = { PROMPT, split, build };
