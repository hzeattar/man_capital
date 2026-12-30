'use strict';

// نفس القراءة والتقريب في الفاتورة والمخزن والسيرفر.
const Quantity = (() => {
  const error = 'اكتب عددًا موجبًا واحدًا، مثل ٣ كراتين أو ٢٫٥ طن';
  const digits = (s) => s.replace(/[٠-٩۰-۹]/g, (d) => d.charCodeAt(0) & 15);
  const token = /[0-9٠-٩۰-۹.,٫٬]+/;
  const decimal = (value) => {
    if (typeof value === 'number') return value;
    if (typeof value !== 'string') return NaN;
    const s = digits(value.trim()).replace('٫', '.').replaceAll('٬', ',');
    if (!/^(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)$/.test(s)) return NaN;
    return Number(s.replaceAll(',', ''));
  };

  // نقبل رقمًا واحدًا مع وصف قبله أو بعده. البيانات القديمة فيها خانة وحدة منفصلة.
  function parse(value, oldUnit = '') {
    if (typeof value !== 'string' && typeof value !== 'number') return null;
    const text = String(value).trim();
    if (!text || text.length > 100) return null;
    const match = token.exec(text);
    if (!match) return null;
    const qty = decimal(match[0]);
    if (!(qty > 0 && qty <= 1e11) || Math.round(qty * 1000) / 1000 !== qty) return null;
    const before = text.slice(0, match.index).trim(), after = text.slice(match.index + match[0].length).trim();
    if (before && after) return null;
    const label = before || after;
    // وحدة محفوظة في خانة مستقلة ممكن تحتوي مقاس زي «شيكارة 50 كيلو».
    if (label && (oldUnit ? label !== oldUnit : !/^\p{L}[\p{L}\p{M}\s()/-]*$/u.test(label))) return null;
    const unit = label || oldUnit;
    if (unit.length > 60) return null;
    return { qty, unit, qty_text: !label && unit ? text + ' ' + unit : text };
  }

  // في الترحيل الجزئي نغيّر الرقم بس ونحافظ على وصف الوحدة وشكل الأرقام.
  function display(row, amount = row.qty) {
    const original = row.qty_text || [row.qty, row.unit].filter((v) => v != null && v !== '').join(' ');
    if (amount === row.qty) return original;
    return original.replace(token, (n) => {
      const base = /[٠-٩]/.test(n) ? 0x660 : /[۰-۹]/.test(n) ? 0x6f0 : 0;
      const value = String(amount);
      return base ? value.replace(/\d/g, (d) => String.fromCharCode(base + Number(d))).replace('.', '٫') : value;
    });
  }

  const lineCents = (qty, price) => Math.round(Number((qty * price * 100).toFixed(6)));
  return { parse, decimal, display, lineCents, error };
})();

if (typeof module !== 'undefined') module.exports = Quantity;
