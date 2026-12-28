// هوية النسخة: نفس الكود بيشتغل لأكتر من شركة، والاختيار من متغير البيئة BRAND
const fs = require('node:fs');
const path = require('node:path');

const BRANDS = {
  mancapital: { company: 'مان كابيتال للتجارة العامة و عموم الاستيراد و التصدير', short: 'مان كابيتال', theme: '#0e3b30' },
  greenfields: {
    company: 'الحقول الخضراء', short: 'الحقول الخضراء', theme: '#2f441d',
    excel: { main: '2F441D', head: 'E3EFC8', section: 'EEF5DF' },
  },
};

const id = BRANDS[process.env.BRAND] ? process.env.BRAND : 'mancapital';
const brand = BRANDS[id];

// ملف من فولدر النسخة لو موجود، وإلا الملف الأساسي
const asset = (name) => {
  const own = path.join(__dirname, 'public', 'brands', id, name);
  return fs.existsSync(own) ? own : path.join(__dirname, 'public', name);
};

const script = () => `window.BRAND=${JSON.stringify({ company: brand.company, excel: brand.excel })};\n`;
const css = () => { const own = asset('theme.css'); return fs.existsSync(own) ? fs.readFileSync(own) : ''; };
const html = (text) => text.replace('مان كابيتال | الحسابات', `${brand.short} | الحسابات`).replace('content="#0e3b30"', `content="${brand.theme}"`);

module.exports = { ...brand, asset, script, css, html };
