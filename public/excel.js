'use strict';
// تصدير إكسيل (xlsx) من غير مكتبات، بنفس تقسيمة ملفي الشركة: ملف الحساب وملف حركة الجرارات

const CRC = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
const crc32 = (bytes) => { let c = 0xffffffff; for (const b of bytes) c = CRC[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
// ملف zip من غير ضغط
function zip(files) {
  const enc = new TextEncoder(), parts = [], dir = [];
  const le = (size, ...fields) => { const v = new DataView(new ArrayBuffer(size)); for (const [at, n, bytes] of fields) v[bytes === 2 ? 'setUint16' : 'setUint32'](at, n, true); return new Uint8Array(v.buffer); };
  let offset = 0;
  for (const [name, text] of files) {
    const n = enc.encode(name), data = enc.encode(text), crc = crc32(data);
    const meta = (at) => [[at, 20, 2], [at + 2, 0x800, 2], [at + 8, 0x5b99, 2], [at + 10, crc, 4], [at + 14, data.length, 4], [at + 18, data.length, 4], [at + 22, n.length, 2]];
    parts.push(le(30, [0, 0x04034b50, 4], ...meta(4)), n, data);
    dir.push(le(46, [0, 0x02014b50, 4], [4, 20, 2], ...meta(6), [42, offset, 4]), n);
    offset += 30 + n.length + data.length;
  }
  const size = dir.reduce((a, b) => a + b.length, 0);
  return new Blob([...parts, ...dir, le(22, [0, 0x06054b50, 4], [8, files.length, 2], [10, files.length, 2], [12, size, 4], [16, offset, 4])],
    { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
const xml = (v) => String(v ?? '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// أنماط الخلايا (الترتيب مهم: رقم النمط = مكانه في cellXfs)
const ST = { text: 1, num: 2, title: 3, head: 4, total: 5, totalNum: 6, section: 7, green: 8, blue: 9, orange: 10, yellow: 11, int: 12 };
const STYLES = (() => {
  const c = globalThis.BRAND?.excel || { main: '0E3B30', head: 'DCE8E2', section: 'E9EFEC' };
  const fills = [c.main, c.head, 'FDE9B8', c.section, 'C6EFCE', 'BDD7EE', 'F8CBAD', 'FFF2A8'];
  const xf = (font, fill, numFmt = 0) => `<xf numFmtId="${numFmt}" fontId="${font}" fillId="${fill}" borderId="1" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>`;
  const side = (n) => `<${n} style="thin"><color rgb="FFB7C4BE"/></${n}>`;
  return '<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
    + '<fonts count="4"><font><sz val="11"/><name val="Arial"/></font><font><b/><sz val="11"/><name val="Arial"/></font><font><b/><sz val="13"/><color rgb="FFFFFFFF"/><name val="Arial"/></font><font><b/><sz val="11"/><color rgb="FF' + c.main + '"/><name val="Arial"/></font></fonts>'
    + `<fills count="${fills.length + 2}"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${fills.map((c) => `<fill><patternFill patternType="solid"><fgColor rgb="FF${c}"/></patternFill></fill>`).join('')}</fills>`
    + `<borders count="2"><border/><border>${side('left')}${side('right')}${side('top')}${side('bottom')}</border></borders><cellStyleXfs count="1"><xf/></cellStyleXfs>`
    + `<cellXfs count="13"><xf/>${xf(0, 0)}${xf(0, 0, 4)}${xf(2, 2)}${xf(3, 3)}${xf(1, 4)}${xf(1, 4, 4)}${xf(3, 5)}${xf(0, 6)}${xf(0, 7)}${xf(0, 8)}${xf(0, 9)}${xf(0, 0, 3)}</cellXfs></styleSheet>`;
})();

const colName = (i) => (i < 26 ? '' : String.fromCharCode(64 + Math.floor(i / 26))) + String.fromCharCode(65 + (i % 26));

// الخلية: نص أو رقم أو { v, s: نمط, f: معادلة, span: عدد الأعمدة المدموجة }
// النصوص بتتكتب inlineStr فمستحيل تتنفذ كمعادلات، والمعادلات بيكتبها الكود بس
function worksheet({ rows, widths, freeze = 1 }, strings, first) {
  const merges = [], auto = [];
  const shared = (text) => { if (!strings.has(text)) strings.set(text, strings.size); return strings.get(text); };
  const body = rows.map((row, r) => `<row r="${r + 1}">` + row.map((cell, c) => {
    if (cell === null || cell === undefined) return '';
    const o = typeof cell === 'object' ? cell : { v: cell };
    const ref = colName(c) + (r + 1);
    const number = typeof o.v === 'number' && Number.isFinite(o.v);
    const s = o.s ?? (number ? (Number.isInteger(o.v) ? ST.int : ST.num) : ST.text);
    if (o.span > 1) merges.push(`${ref}:${colName(c + o.span - 1)}${r + 1}`);
    else auto[c] = Math.min(55, Math.max(auto[c] || 8, String(o.v ?? '').length + (number ? 6 : 3)));
    if (o.f) return `<c r="${ref}" s="${s}"${number ? '' : ' t="str"'}><f>${xml(o.f)}</f><v>${xml(o.v)}</v></c>`;
    if (number) return `<c r="${ref}" s="${s}"><v>${o.v}</v></c>`;
    return `<c r="${ref}" s="${s}" t="s"><v>${shared(String(o.v ?? ''))}</v></c>`;
  }).join('') + '</row>').join('');
  const cols = Array.from({ length: Math.max(auto.length, widths?.length || 0) }, (_, i) => widths?.[i] || auto[i] || 10);
  return '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
    + `<dimension ref="A1:${colName(Math.max(1, ...rows.map((r) => r.length)) - 1)}${rows.length || 1}"/><sheetViews><sheetView workbookViewId="0" rightToLeft="1"${first ? ' tabSelected="1"' : ''}>${freeze ? `<pane ySplit="${freeze}" topLeftCell="A${freeze + 1}" state="frozen"/>` : ''}</sheetView></sheetViews>`
    + (cols.length ? '<cols>' + cols.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('') + '</cols>' : '')
    + `<sheetData>${body}</sheetData>`
    + (merges.length ? `<mergeCells count="${merges.length}">${merges.map((m) => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>` : '')
    + '<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.2" footer="0.2"/><pageSetup paperSize="9" orientation="landscape" fitToHeight="0"/></worksheet>';
}
// اسم الشيت في إكسيل: 31 حرف بالكتير ومن غير رموز معينة
const sheetName = (name) => name.replace(/[\[\]:*?/\\']/g, ' ').slice(0, 31).trim();
function workbook(sheets) {
  const used = new Set();
  const names = sheets.map((s) => { let n = sheetName(s.name); while (used.has(n)) n = n.slice(0, 28) + ' ' + used.size; used.add(n); return n; });
  const head = '<?xml version="1.0" encoding="UTF-8"?>';
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const type = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
  const strings = new Map();
  const pages = sheets.map((s, i) => worksheet(s, strings, i === 0));
  const app = `${head}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Application>Microsoft Excel</Application><HeadingPairs><vt:vector size="2" baseType="variant"><vt:variant><vt:lpstr>Worksheets</vt:lpstr></vt:variant><vt:variant><vt:i4>${names.length}</vt:i4></vt:variant></vt:vector></HeadingPairs><TitlesOfParts><vt:vector size="${names.length}" baseType="lpstr">${names.map((n) => `<vt:lpstr>${xml(n)}</vt:lpstr>`).join('')}</vt:vector></TitlesOfParts></Properties>`;
  const override = (part, kind) => `<Override PartName="/${part}" ContentType="${kind}"/>`;
  const rid = (i, kind, target) => `<Relationship Id="rId${i}" Type="${rel}/${kind}" Target="${target}"/>`;
  const relations = (list) => `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list}</Relationships>`;
  return zip([
    ['[Content_Types].xml', `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${override('xl/workbook.xml', type + 'sheet.main+xml')}${override('xl/styles.xml', type + 'styles+xml')}${override('xl/sharedStrings.xml', type + 'sharedStrings+xml')}${override('docProps/app.xml', 'application/vnd.openxmlformats-officedocument.extended-properties+xml')}${names.map((_, i) => override(`xl/worksheets/sheet${i + 1}.xml`, type + 'worksheet+xml')).join('')}</Types>`],
    ['_rels/.rels', relations(rid(1, 'officeDocument', 'xl/workbook.xml') + rid(2, 'extended-properties', 'docProps/app.xml'))],
    ['docProps/app.xml', app],
    ['xl/workbook.xml', `${head}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${rel}"><bookViews><workbookView xWindow="0" yWindow="0" windowWidth="28800" windowHeight="15000" tabRatio="850" activeTab="0"/></bookViews><sheets>${names.map((n, i) => `<sheet name="${xml(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets><calcPr fullCalcOnLoad="1"/></workbook>`],
    ['xl/_rels/workbook.xml.rels', relations(names.map((_, i) => rid(i + 1, 'worksheet', `worksheets/sheet${i + 1}.xml`)).join('') + rid(names.length + 1, 'styles', 'styles.xml') + rid(names.length + 2, 'sharedStrings', 'sharedStrings.xml'))],
    ['xl/styles.xml', STYLES],
    ['xl/sharedStrings.xml', `${head}<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" uniqueCount="${strings.size}">${[...strings.keys()].map((t) => `<si><t xml:space="preserve">${xml(t)}</t></si>`).join('')}</sst>`],
    ...pages.map((p, i) => [`xl/worksheets/sheet${i + 1}.xml`, p]),
  ]);
}
function saveWorkbook(name, sheets) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(workbook(sheets));
  a.download = name.replace(/[\\/:*?"<>|]/g, ' ') + '.xlsx';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000); // الموبايل بيتأخر في التحميل
}

// ---------- أدوات بناء الشيتات ----------
const toPounds = (c) => c / 100;
const slash = (d) => String(d || '').replaceAll('-', '/');
const titleRow = (text, span) => [{ v: text, s: ST.title, span }];
const headRow = (...names) => names.map((v) => (v === null ? null : { v, s: ST.head }));
const sumOf = (col, first, last, value) => ({ v: value, s: ST.totalNum, ...(last >= first ? { f: `SUM(${col}${first}:${col}${last})` } : {}) });
const total = (v) => ({ v, s: ST.total });
const refTo = (sheet, cell, value) => ({ v: value, f: `'${sheet}'!${cell}` });
// ترتيب الإكسيل: برقم البند «م»، والجديد اللي من غير رقم في الآخر بترتيب إضافته
const byRef = (a, b) => (parseFloat(a.ref) || Infinity) - (parseFloat(b.ref) || Infinity) || a.id - b.id;
const serial = (e, i) => (e.ref ? (Number.isFinite(Number(e.ref)) ? Number(e.ref) : e.ref) : i + 1);

// ---------- الفواتير ----------
const round3 = (v) => Math.round(v * 1000) / 1000;
const lineWeight = (l) => round3(l.qty * (l.unit_weight || 0)); // كيلو
const weightText = (kg) => (kg >= 1000 ? `${round3(kg / 1000)} طن` : `${round3(kg)} كيلو`);
// إجمالي وزن الفاتورة، ولو فيه أصناف من غير وزن بنقول إنه ناقص
const invoiceWeight = (s) => {
  const lines = s.lines || [], kg = lines.reduce((t, l) => t + lineWeight(l), 0);
  return kg ? weightText(kg) + (lines.some((l) => !l.unit_weight) ? ' (فيه أصناف من غير وزن)' : '') : '';
};
const invoiceLines = (s) => (s.lines || []).map((l) => `${l.item}${l.pallets ? ' (' + l.pallets + ')' : ''}: ${l.qty}${l.unit ? ' ' + l.unit : ''} × ${l.price}`).join('، ')
  + (invoiceWeight(s) ? ' — إجمالي الوزن: ' + invoiceWeight(s) : '');
const truckText = (x) => (x.trucks?.length ? 'على جرار: ' + x.trucks.map((t) => `${t.truck} (${t.tons} طن)`).join(' + ') : '');
// العنوان التلقائي هو أسماء الأصناف، فمنكررهوش
const invoiceTitle = (name, s) => (name === (s.lines || []).map((l) => l.item).join(' + ') ? invoiceLines(s) : `${name}: ${invoiceLines(s)}`);
// فاتورة الجنيه بتتعرض وتتصدر مع سطور البضائع / المشتريات
const asEntry = (s) => ({ id: s.id, invoice: true, raw: s, date: s.date, kind: s.direction === 'sale' ? 'goods' : 'purchase', currency: 'EGP', amount: s.total,
  party: s.party, party_id: s.party_id, description: invoiceTitle(s.name, s), notes: s.notes, method: '', ref: '', trucks: s.trucks });

// ---------- ملف الحساب ----------
const JOURNAL_SHEETS = [
  { key: 'freight', name: 'النولون والبياتات', title: 'كشف حساب النولون والبياتات والمصاريف التشغيلية', kinds: ['freight'], label: 'إجمالي النولون والبياتات', running: true },
  { key: 'goods', name: 'فواتير البضائع', title: 'كشف فواتير البضائع والشحنات', kinds: ['goods'], label: 'إجمالي فواتير البضائع والشحنات', notes: true },
  { key: 'expense', name: 'المصروفات النثرية', title: 'كشف المصروفات النثرية والإيجارات والتشغيل', kinds: ['expense'], label: 'إجمالي المصروفات النثرية والإيجارات' },
  { key: 'receipt', name: 'المبيعات والتحويلات', title: 'كشف المبيعات والتحويلات الواردة', kinds: ['receipt'], label: 'إجمالي ما وصل / الوارد الكلي', money: true },
  { key: 'supplier', name: 'مشتريات وسداد الموردين', title: 'مشتريات الموردين والمبالغ المسددة لهم', kinds: ['purchase', 'paid'], supplier: true },
];
// بيرجع الشيت ومكان خلية الإجمالي عشان الملخص يشاور عليها
function journalSheet(j, list, { party, stamp }) {
  const rows = [...list].sort(byRef);
  const showParty = !party && new Set(rows.map((e) => e.party || '')).size > 1;
  const dates = !j.money && rows.some((e) => e.date);
  const notes = j.notes || rows.some((e) => e.notes);
  const columns = [
    { t: 'م', v: serial },
    j.money && { t: 'نوع الوارد / الدفعة', v: (e) => e.method || '' },
    j.supplier && { t: 'النوع', v: (e) => (e.kind === 'paid' ? 'سداد' : 'مشتريات') },
    { t: j.key === 'goods' ? 'نوع البضاعة والتفاصيل' : 'البيان', v: (e) => e.description, w: 60 },
    { t: 'المبلغ (جنيه)', v: (e) => toPounds(e.amount), amount: true, w: 18 },
    j.running && { t: 'الإجمالي التراكمي', running: true, w: 18 },
    j.money && { t: 'التاريخ', v: (e) => slash(e.date) || '-' },
    notes && { t: 'ملاحظات وتفاصيل', v: (e) => e.notes || '', w: 45 },
    dates && { t: 'التاريخ', v: (e) => slash(e.date) },
    showParty && { t: 'العميل / المورد', v: (e) => e.party || '' },
  ].filter(Boolean);
  const at = columns.findIndex((c) => c.amount), col = colName(at);
  let sum = 0;
  const body = rows.map((e, i) => {
    sum += e.amount;
    const r = i + 3;
    return columns.map((c) => (c.running ? { v: toPounds(sum), f: i ? `${colName(at + 1)}${r - 1}+${col}${r}` : `${col}${r}` } : c.v(e, i)));
  });
  const last = rows.length + 2;
  const foot = columns.map((c, i) => (i === at ? sumOf(col, 3, last, toPounds(sum)) : c.running ? { v: toPounds(sum), s: ST.totalNum } : total(i === 0 ? '-' : i === at - 1 ? (j.supplier ? 'الإجمالي' : j.label) : '')));
  return {
    sheet: { name: j.name, freeze: 2, widths: columns.map((c) => c.w), rows: [titleRow(`${j.title} (تحديث ${stamp})`, columns.length), headRow(...columns.map((c) => c.t)), ...body, foot] },
    cell: col + (last + 1), value: toPounds(sum), count: rows.length,
  };
}

function dollarSheet({ shipments, usdEntries, custody, stamp }) {
  const rows = [titleRow(`حسابات الدولار الأمريكي ($) - منفصل تماماً عن الجنيه المصري (تحديث ${stamp})`, 6),
    headRow('الجرار / البيان', 'الصنف', 'عدد البالتات × الشرنك', 'إجمالي الشرنك', 'سعر الشرنك ($)', 'الإجمالي ($)')];
  const out = { rows };
  if (shipments) {
    const part = (direction, label) => {
      const list = shipments.filter((s) => s.direction === direction).sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
      const totals = [];
      let all = 0;
      for (const s of list) {
        const first = rows.length + 1;
        for (const l of s.lines) rows.push([s.name, l.item, l.pallets || '', l.qty, l.price, { v: toPounds(l.total), f: `D${rows.length + 1}*E${rows.length + 1}` }]);
        const last = rows.length;
        const qty = s.lines.reduce((a, l) => a + l.qty, 0), value = s.lines.reduce((a, l) => a + l.total, 0);
        all += value;
        rows.push([total('إجمالي ' + s.name + (invoiceWeight(s) ? ' — الوزن: ' + invoiceWeight(s) : '') + (truckText(s) ? ' — ' + truckText(s) : '')), total(''), total(''), sumOf('D', first, last, qty), total(''), sumOf('F', first, last, toPounds(value))]);
        totals.push({ row: rows.length, name: s.name, value: toPounds(value) });
      }
      if (!totals.length) return null;
      rows.push([total(label), total(''), total(''), total(''), total(''), { v: toPounds(all), s: ST.totalNum, f: totals.map((t) => 'F' + t.row).join('+') }]);
      return { row: rows.length, value: toPounds(all), totals };
    };
    out.sales = part('sale', 'الإجمالي العام (بالدولار)');
    out.imports = part('purchase', 'إجمالي جرارات الاستيراد (بالدولار)');
  }
  if (usdEntries) {
    const paid = (kind, label, shipped) => {
      const list = usdEntries.filter((e) => e.kind === kind).sort(byRef);
      const value = toPounds(list.reduce((a, e) => a + e.amount, 0));
      if (!list.length && !shipped) return null;
      const first = rows.length + 1;
      for (const e of list) rows.push([e.description, slash(e.date), e.notes || '', '', '', toPounds(e.amount)]);
      const last = rows.length;
      rows.push([total(label), total(''), total(''), total(''), total(''), list.length ? sumOf('F', first, last, value) : { v: 0, s: ST.totalNum }]);
      const row = rows.length;
      if (shipped) rows.push([total('الرصيد المتبقي من حساب الدولار'), total(''), total(''), total(''), total(''), { v: shipped.value - value, s: ST.totalNum, f: `F${shipped.row}-F${row}` }]);
      return { row, value, left: shipped ? rows.length : 0, rest: shipped ? shipped.value - value : 0 };
    };
    out.received = paid('receipt', 'إجمالي ما تم سداده فعلياً (بالدولار)', out.sales);
    out.paid = paid('paid', 'إجمالي المسدد للموردين (بالدولار)', out.imports);
  }
  if (custody) {
    rows.push([]);
    rows.push([{ v: 'تسوية حساب الاستيراد (عُهدة مستقلة تماماً)', s: ST.section, span: 6 }]);
    rows.push(headRow('البيان', 'المبلغ (جنيه)', 'التاريخ', 'سعر الصرف'));
    const block = (kinds, label) => {
      const list = custody.filter((r) => kinds.includes(r.kind)).sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
      const value = toPounds(list.reduce((a, r) => a + r.amount, 0));
      const first = rows.length + 1;
      for (const r of list) rows.push([r.description + (r.party ? ' — ' + r.party : ''), toPounds(r.amount), slash(r.date), r.rate || '']);
      const last = rows.length;
      rows.push([total(label), list.length ? sumOf('B', first, last, value) : { v: 0, s: ST.totalNum }, total(''), total('')]);
      return { row: rows.length, value };
    };
    const transfer = block(['transfer'], 'إجمالي ما تم تحويله (عُهدة الاستيراد)');
    const spent = block(['spend', 'fee'], 'إجمالي ما تم تدبيره وصرفه فعلياً');
    rows.push([total('الرصيد المتبقي من عُهدة الاستيراد'), { v: transfer.value - spent.value, s: ST.totalNum, f: `B${transfer.row}-B${spent.row}` }, total(''), total('')]);
    out.custody = { transfer, spent, left: rows.length, rest: transfer.value - spent.value };
  }
  out.sheet = { name: 'الدولار والاستيراد', freeze: 2, widths: [48, 22, 24, 16, 14, 18], rows };
  return out;
}

// data: { party?, entries?, shipments?, custody?, memos?, stock?, openingEgp?, openingUsd? } — والقسم اللي المستخدم ممنوع منه بيبقى مش موجود
function accountSheets(data) {
  const stamp = slash(today());
  const live = (list) => list?.filter((x) => !x.voided);
  const egpInvoices = (live(data.shipments) || []).filter((s) => s.currency === 'EGP').map(asEntry);
  const dollars = data.shipments && data.usd !== false ? live(data.shipments).filter((s) => s.currency !== 'EGP') : undefined;
  const entries = [...(live(data.entries) || []), ...egpInvoices]
    .map((e) => (e.trucks?.length ? { ...e, description: `${e.description} — ${truckText(e)}` } : e));
  const allowed = data.allowed || (() => true);
  const books = {};
  for (const j of JOURNAL_SHEETS) {
    const list = entries.filter((e) => e.currency !== 'USD' && j.kinds.includes(e.kind));
    if (j.supplier ? !list.length : !allowed(j.key)) continue;
    books[j.key] = journalSheet(j, list, { party: data.party, stamp });
  }
  const usd = dollars || data.custody ? dollarSheet({
    shipments: dollars, usdEntries: dollars && entries.filter((e) => e.currency === 'USD'), custody: live(data.custody), stamp,
  }) : null;

  const rows = [titleRow(`ملخص الموقف المالي العام${data.party ? ' - حساب ' + data.party : ''} (تحديث ${stamp})`, 3), headRow('البند / البيان', 'القيمة', 'ملاحظات وتفاصيل')];
  const add = (label, value, note = '', key) => {
    const cell = typeof value === 'object' ? { ...value } : { v: value };
    if (key) cell.s = ST.totalNum;
    rows.push([key ? total(label) : label, cell, key ? total(note) : note]);
    return rows.length;
  };
  const section = (text) => rows.push([{ v: text, s: ST.section, span: 3 }]);
  const linked = (key) => books[key] && refTo(books[key].sheet.name, books[key].cell, books[key].value);

  section('أولاً: الموقف المالي بالجنيه المصري (EGP)');
  const outgoing = [];
  if (data.openingEgp) outgoing.push({ row: add('رصيد أول المدة', toPounds(data.openingEgp)), value: toPounds(data.openingEgp) });
  for (const key of ['freight', 'goods', 'expense']) {
    if (!books[key]) continue;
    const j = JOURNAL_SHEETS.find((x) => x.key === key);
    outgoing.push({ row: add(`${j.label} (${books[key].count} بنداً)`, linked(key)), value: books[key].value });
  }
  const complete = ['freight', 'goods', 'expense', 'receipt'].every((k) => books[k]);
  const out = outgoing.reduce((a, o) => a + o.value, 0);
  const outRow = complete ? add('إجمالي الصادر العام المعتمد (بضائع + مصاريف + نولون)', { v: out, f: outgoing.map((o) => 'B' + o.row).join('+') }, '', true) : 0;
  const inRow = books.receipt ? add(`إجمالي ما وصل / الوارد الكلي (${books.receipt.count} بنداً)`, linked('receipt')) : 0;
  if (complete) add('إجمالي المطلوب (الرصيد المتبقي المستحق)', { v: out - books.receipt.value, f: `B${outRow}-B${inRow}` }, 'الصادر - الوارد', true);
  if (books.supplier) add('مشتريات وسداد الموردين', 'التفاصيل في شيت «مشتريات وسداد الموردين»', 'خارج الصادر العام');

  if (usd?.sheet && dollars) {
    const name = usd.sheet.name;
    section('ثانياً: الموقف المالي بالدولار الأمريكي ($ - مستقل تماماً)');
    if (data.openingUsd) add('رصيد أول المدة بالدولار', toPounds(data.openingUsd));
    for (const t of usd.sales?.totals || []) add('حساب ' + t.name, refTo(name, 'F' + t.row, t.value));
    if (usd.sales) add('إجمالي الشحنات بالدولار', refTo(name, 'F' + usd.sales.row, usd.sales.value), '', true);
    if (usd.received) add('إجمالي ما تم سداده فعلياً (بالدولار)', refTo(name, 'F' + usd.received.row, usd.received.value));
    if (usd.received?.left) add('الرصيد المتبقي من حساب الدولار', refTo(name, 'F' + usd.received.left, usd.received.rest), '', true);
    if (usd.imports) add('إجمالي جرارات الاستيراد', refTo(name, 'F' + usd.imports.row, usd.imports.value));
    if (usd.paid?.left) add('المتبقي علينا من الاستيراد', refTo(name, 'F' + usd.paid.left, usd.paid.rest), '', true);
  }
  if (usd?.custody) {
    const name = usd.sheet.name, c = usd.custody;
    section('ثالثاً: تسوية حساب الاستيراد (عُهدة مستقلة)');
    add('إجمالي ما تم تحويله (عُهدة الاستيراد)', refTo(name, 'B' + c.transfer.row, c.transfer.value));
    add('إجمالي ما تم تدبيره وصرفه فعلياً', refTo(name, 'B' + c.spent.row, c.spent.value));
    add('الرصيد المتبقي من عُهدة الاستيراد', refTo(name, 'B' + c.left, c.rest), '', true);
  }
  const inOrder = (list) => live(list)?.slice().sort((a, b) => a.id - b.id);
  const memos = inOrder(data.memos), stock = inOrder(data.stock);
  if (memos || stock) {
    section('رابعاً: بنود متابعة وجرد المخزن الحالي');
    for (const m of memos || []) add(m.description, toPounds(m.amount), m.currency === 'USD' ? 'بالدولار' : 'خارج الحسبة الرئيسية');
    if (stock) add('جرد المخزن الحالي المتبقي', stockLeft(stock).filter((s) => s.qty).map((s) => `${s.qty} ${s.unit} ${s.item}${s.party ? ' (' + s.party + ')' : ''}`).join(' + ') || 'المخزن فاضي');
  }
  const summary = { name: 'الملخص العام', freeze: 2, widths: [58, 22, 60], rows };
  const own = data.partyCustody?.length ? custodySheet(data.partyCustody, data.party, stamp) : null;
  return [summary, ...['freight', 'goods', 'expense', 'receipt', 'supplier'].map((k) => books[k]?.sheet), usd?.sheet, own].filter(Boolean);
}
// عهدة العميل: للمتابعة، مش داخلة في رصيده
function custodySheet(list, party, stamp) {
  const names = { transfer: 'تحويل للعهدة', spend: 'تدبير / صرف', fee: 'مصاريف تحويل' };
  const rows = [titleRow(`عهدة الاستيراد${party ? ' - ' + party : ''} (تحديث ${stamp})`, 6), headRow('م', 'النوع', 'التفاصيل', 'المبلغ (جنيه)', 'التاريخ', 'سعر الصرف')];
  list.forEach((r, i) => rows.push([i + 1, names[r.kind], r.description, toPounds(r.amount), slash(r.date), r.rate || '']));
  const end = rows.length;
  const part = (sign) => toPounds(list.filter((r) => (r.kind === 'transfer') === sign).reduce((a, r) => a + r.amount, 0));
  const line = (label, value, f) => rows.push([total(''), total(label), total(''), { v: value, s: ST.totalNum, f }, total(''), total('')]);
  line('إجمالي المحول للعهدة', part(true), `SUMIF(B3:B${end},"${names.transfer}",D3:D${end})`);
  line('إجمالي المصروف من العهدة', part(false), `SUM(D3:D${end})-D${end + 1}`);
  line('المتبقي من العهدة', part(true) - part(false), `D${end + 1}-D${end + 2}`);
  return { name: 'العهدة', freeze: 2, widths: [6, 20, 50, 18, 16, 12], rows };
}
function stockLeft(list) {
  const map = new Map();
  for (const r of list) {
    const key = r.item + '|' + r.unit + '|' + (r.party_id || '');
    const s = map.get(key) || { item: r.item, unit: r.unit, party: r.party, qty: 0 };
    s.qty = Math.round((s.qty + (r.kind === 'in' ? r.qty : -r.qty)) * 1000) / 1000;
    map.set(key, s);
  }
  return [...map.values()];
}

// ---------- ملف حركة الجرارات ----------
const STAGE_STYLE = { crossing: ST.green, sinai_store: ST.blue, sinai_wait: ST.orange, tunnel: ST.yellow };
const STAGE_LEGEND = [['crossing', 'تم التعتيق في المعبر'], ['sinai_store', 'مخزن أبناء سيناء'], ['sinai_wait', 'منتظر التعتيق في مخزن أبناء سيناء'], ['tunnel', 'منتظر نفق']];
function truckSheets({ movements, warehouse }, expenses = []) {
  const stamp = slash(today());
  const MAIN = 'حركة جرارات التصدير';
  const trucks = movements.filter((m) => !m.voided), pending = warehouse.filter((w) => !w.voided);
  const last = 4 + Math.max(trucks.length, 1);
  const rows = [
    titleRow('متابعة حركة جرارات التصدير - غزة (مخازن الشركة -> أبناء سيناء -> المعبر)', 13),
    [{ v: `آخر تحديث: ${stamp} | حالة الجرارات الفعلية + رصيد جرارات مخزن تحت الإنشاء`, span: 10 }],
    [null, null, null, null, null, null, null, null, null, null, null, { v: 'رصيد جرارات مخزن تحت الإنشاء', s: ST.section, span: 2 }],
    headRow('م', 'تاريخ وصول السيارة للتحميل (مخزن الشركة)', 'اسم السائق', 'نوع الحمولة', 'التنسيق', 'انتظار نفق', 'انتظار مخازن أبناء سيناء', 'تعتيق مخزن أبناء سيناء', 'تم التعتيق في المعبر', 'الموقف الحالي للسيارة (تلقائي)', null, 'م', 'بيان / نوع حمولة الجرار'),
  ];
  // العمودين L و M: رصيد المخزن وبعده الإجمالي ودليل الألوان، جنب جدول الجرارات زي الشيت الأصلي
  const side = pending.map((w, i) => [i + 1, w.cargo_type]);
  side.push([total('الإجمالي'), { v: pending.length, s: ST.totalNum, ...(pending.length ? { f: `COUNTA(M5:M${4 + pending.length})` } : {}) }]);
  side.push([], [{ v: 'دليل الألوان (الموقف الحالي)', s: ST.section, span: 2 }]);
  for (const [stage, label] of STAGE_LEGEND) side.push([{ v: label, s: STAGE_STYLE[stage], span: 2 }]);
  for (let i = 0; i < Math.max(trucks.length, side.length); i++) {
    const m = trucks[i], r = i + 5;
    const left = m ? [i + 1, slash(m.arrival_date), m.driver_name, m.cargo_type, m.coordination, m.tunnel_wait, m.sinai_wait, m.sinai_cleared, m.crossing_cleared,
      { v: m.current, s: STAGE_STYLE[m.stage], f: `IF(D${r}="","",IF(I${r}="تم","تم التعتيق في المعبر",IF(H${r}="تم","مخزن أبناء سيناء",IF(G${r}="انتظار","منتظر التعتيق في مخزن أبناء سيناء",IF(F${r}="انتظار","منتظر نفق","")))))` }]
      : Array(10).fill(null);
    rows.push([...left, null, ...(side[i] || [])]);
  }
  const main = { name: MAIN, freeze: 4, widths: [6, 22, 18, 46, 18, 13, 16, 16, 15, 34, 3, 16, 42], rows };

  const range = (col) => `'${MAIN}'!${col}5:${col}${last}`;
  const summary = [titleRow('ملخص موقف وحركة جرارات التصدير - غزة', 3), [{ v: 'إحصائية تلقائية محدثة بتاريخ ' + stamp, span: 3 }], headRow('الموقف / البيان', 'العدد', 'ملاحظات')];
  const count = (label, value, f, note = '') => summary.push([label, { v: value, f }, note]);
  for (const [stage, label] of STAGE_LEGEND) count(label, trucks.filter((m) => m.stage === stage).length, `COUNTIF(${range('J')},"${label}")`);
  count('إجمالي الجرارات في الحركة', trucks.length, `COUNTA(${range('D')})`, 'إجمالي الجرارات المسجلة بالجدول الرئيسي');
  for (const name of ['تنسيق هندي', 'تنسيق عمي أمين', 'يُحدد لاحقاً']) count(name, trucks.filter((m) => m.coordination === name).length, `COUNTIF(${range('E')},"${name}")`);
  count('رصيد جرارات مخزن تحت الإنشاء', pending.length, `'${MAIN}'!M${5 + pending.length}`);

  // مدة الانتظار والمصروفات (إضافة على ملف الإكسيل الأصلي)
  const hours = (ms) => Math.round((ms || 0) / 360000) / 10;
  const spent = expenses.filter((x) => !x.voided);
  const extra = [titleRow('مدة انتظار الجرارات ومصروفاتها', 10), headRow('م', 'نوع الحمولة', 'انتظار النفق (ساعة)', 'انتظار مخازن سيناء (ساعة)', 'مخزن سيناء (ساعة)', 'إجمالي الانتظار (ساعة)', 'طريق (جنيه)', 'موازين (جنيه)', 'أخرى (جنيه)', 'إجمالي المصروفات (جنيه)')];
  trucks.forEach((m, i) => {
    const r = i + 3, t = m.waiting?.times || {};
    const of = (kind) => toPounds(spent.filter((x) => x.truck_id === m.id && x.kind === kind).reduce((a, x) => a + x.amount, 0));
    const [road, scales, other] = ['road', 'scales', 'other'].map(of);
    extra.push([i + 1, m.cargo_type, hours(t.tunnel), hours(t.sinai_wait), hours(t.sinai_store), { v: hours(t.tunnel) + hours(t.sinai_wait) + hours(t.sinai_store), f: `C${r}+D${r}+E${r}` }, road, scales, other, { v: road + scales + other, f: `G${r}+H${r}+I${r}` }]);
  });
  const end = extra.length;
  const column = (col, i) => sumOf(col, 3, end, extra.slice(2, end).reduce((a, row) => a + (typeof row[i] === 'object' ? row[i].v : row[i]), 0));
  extra.push([total('-'), total('الإجمالي'), ...'CDEFGHIJ'.split('').map((col, i) => column(col, i + 2))]);
  const names = new Map(movements.map((m) => [m.id, m.cargo_type]));
  if (spent.length) {
    extra.push([], headRow('م', 'الجرار', 'التاريخ', 'النوع', 'بيان المصروف', 'المبلغ (جنيه)'));
    spent.forEach((x, i) => extra.push([i + 1, names.get(x.truck_id) || '', slash(x.date), { road: 'طريق', scales: 'موازين', other: 'أخرى' }[x.kind], x.note, toPounds(x.amount)]));
  }
  const cargo = [titleRow('الفواتير والأطنان على الجرارات', 6), headRow('م', 'الجرار', 'العميل / المورد', 'الفاتورة', 'الأطنان', 'التنسيق')];
  trucks.forEach((m, i) => {
    const items = (l) => (l.items?.length ? ' — ' + l.items.map((x) => `${x.item}: ${x.qty} ${x.unit}`).join('، ') : '');
    for (const l of m.loads || []) cargo.push([i + 1, m.cargo_type, l.party || '', (l.name || '') + items(l), l.tons, m.coordination]);
    for (const x of m.stock || []) cargo.push([i + 1, m.cargo_type, x.party || '', `من المخزن — ${x.item}: ${x.qty} ${x.unit}`, round3(x.qty * x.unit_weight / 1000) || '', m.coordination]);
    if (!m.loads?.length && !m.stock?.length) cargo.push([i + 1, m.cargo_type, '', 'من غير فاتورة', '', m.coordination]);
  });
  const lastLoad = cargo.length;
  cargo.push([total('-'), total('الإجمالي'), total(''), total(''), sumOf('E', 3, lastLoad, round3(trucks.reduce((a, m) => a + tonsOf(m), 0))), total('')]);
  return [main, { name: 'الفواتير والأطنان', freeze: 2, widths: [6, 42, 24, 50, 12, 18], rows: cargo }, { name: 'ملخص موقف وحركة جرارات التصدير', freeze: 3, widths: [40, 12, 50], rows: summary },
    { name: 'مدة الانتظار والمصروفات', freeze: 2, widths: [6, 42, 16, 20, 16, 18, 16, 14, 14, 20], rows: extra }];
}

// جدول عادي (قسم لوحده) مع سطر إجمالي للأعمدة المطلوبة
function plainSheet(name, header, data, sums = []) {
  const rows = [headRow(...header), ...data];
  if (sums.length && data.length) {
    const value = (i) => data.reduce((a, row) => a + (typeof row[i] === 'number' ? row[i] : 0), 0);
    rows.push(header.map((_, i) => (sums.includes(i) ? sumOf(colName(i), 2, data.length + 1, Math.round(value(i) * 100) / 100) : total(i ? '' : 'الإجمالي'))));
  }
  return { name, rows };
}
