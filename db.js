'use strict';
const { DatabaseSync } = require('node:sqlite');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS parties (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL CHECK (type IN ('client','trader','supplier')),
  phone TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  opening_egp INTEGER NOT NULL DEFAULT 0,  -- بالقروش، موجب = عليه لينا
  opening_usd INTEGER NOT NULL DEFAULT 0,  -- بالسنت
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','staff','party')),
  perms TEXT NOT NULL DEFAULT '{}',
  party_id INTEGER REFERENCES parties(id),
  pass TEXT NOT NULL,
  must_change INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,           -- sha256 للتوكن، مش التوكن نفسه
  user_id INTEGER NOT NULL REFERENCES users(id),
  expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS entries (
  id INTEGER PRIMARY KEY,
  date TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('goods','freight','expense','receipt','paid','purchase')),
  currency TEXT NOT NULL CHECK (currency IN ('EGP','USD')),
  amount INTEGER NOT NULL CHECK (amount > 0),
  party_id INTEGER REFERENCES parties(id),
  description TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',      -- يظهر للعميل
  internal TEXT NOT NULL DEFAULT '',   -- داخلي فقط
  method TEXT NOT NULL DEFAULT '',
  created_by INTEGER NOT NULL REFERENCES users(id),
  voided TEXT                          -- سبب الإلغاء
);
CREATE INDEX IF NOT EXISTS entries_party ON entries(party_id, date);
CREATE TABLE IF NOT EXISTS shipments (
  id INTEGER PRIMARY KEY,
  date TEXT NOT NULL,
  name TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('sale','purchase')),
  party_id INTEGER REFERENCES parties(id),
  notes TEXT NOT NULL DEFAULT '',
  total INTEGER NOT NULL,
  created_by INTEGER NOT NULL REFERENCES users(id),
  voided TEXT
);
CREATE TABLE IF NOT EXISTS shipment_lines (
  id INTEGER PRIMARY KEY,
  shipment_id INTEGER NOT NULL REFERENCES shipments(id) ON DELETE CASCADE,
  item TEXT NOT NULL,
  pallets TEXT NOT NULL DEFAULT '',
  qty REAL NOT NULL,
  price REAL NOT NULL,
  total INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS truck_movements (
  id INTEGER PRIMARY KEY,
  arrival_date TEXT NOT NULL DEFAULT '',
  driver_name TEXT NOT NULL DEFAULT '',
  cargo_type TEXT NOT NULL,
  coordination TEXT NOT NULL DEFAULT '',
  stage TEXT NOT NULL DEFAULT '' CHECK (stage IN ('','tunnel','sinai_wait','sinai_store','crossing')),
  notes TEXT NOT NULL DEFAULT '',
  created_by INTEGER NOT NULL REFERENCES users(id),
  voided TEXT
);
CREATE INDEX IF NOT EXISTS truck_movements_live ON truck_movements(voided, id);
CREATE TABLE IF NOT EXISTS truck_expenses (
  id INTEGER PRIMARY KEY,
  truck_id INTEGER NOT NULL REFERENCES truck_movements(id),
  date TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('road','scales','other')),
  amount INTEGER NOT NULL CHECK (amount > 0),
  note TEXT NOT NULL,
  created_by INTEGER NOT NULL REFERENCES users(id),
  voided TEXT
);
CREATE TABLE IF NOT EXISTS warehouse_pending (
  id INTEGER PRIMARY KEY,
  cargo_type TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  created_by INTEGER NOT NULL REFERENCES users(id),
  voided TEXT
);
CREATE TABLE IF NOT EXISTS custody (
  id INTEGER PRIMARY KEY,
  date TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('transfer','spend','fee')),
  amount INTEGER NOT NULL CHECK (amount > 0),
  rate REAL,
  description TEXT NOT NULL,
  created_by INTEGER NOT NULL REFERENCES users(id),
  voided TEXT
);
CREATE TABLE IF NOT EXISTS stock (
  id INTEGER PRIMARY KEY,
  date TEXT NOT NULL,
  item TEXT NOT NULL,
  unit TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL CHECK (kind IN ('in','out')),
  qty REAL NOT NULL CHECK (qty > 0),
  notes TEXT NOT NULL DEFAULT '',
  created_by INTEGER NOT NULL REFERENCES users(id),
  voided TEXT
);
CREATE TABLE IF NOT EXISTS memos (
  id INTEGER PRIMARY KEY,
  date TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('off_books','third_party')),
  currency TEXT NOT NULL CHECK (currency IN ('EGP','USD')),
  amount INTEGER NOT NULL,
  description TEXT NOT NULL,
  created_by INTEGER NOT NULL REFERENCES users(id),
  voided TEXT
);
CREATE TABLE IF NOT EXISTS workers (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  job TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL CHECK (category IN ('fixed','seasonal','trip')),
  pay TEXT NOT NULL CHECK (pay IN ('daily','weekly','monthly','trip')),
  rate INTEGER NOT NULL CHECK (rate > 0),
  work_days REAL NOT NULL DEFAULT 1,
  overtime_rate INTEGER NOT NULL DEFAULT 0,
  start_date TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER NOT NULL REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS attendance (
  id INTEGER PRIMARY KEY,
  worker_id INTEGER NOT NULL REFERENCES workers(id),
  date TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('present','half','absent','leave')),
  check_in TEXT NOT NULL DEFAULT '',
  check_out TEXT NOT NULL DEFAULT '',
  overtime REAL NOT NULL DEFAULT 0,
  trips REAL NOT NULL DEFAULT 0,
  pay TEXT NOT NULL,                 -- طريقة الحساب والأجر وقت التسجيل
  rate INTEGER NOT NULL,
  work_days REAL NOT NULL,
  overtime_rate INTEGER NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  created_by INTEGER NOT NULL REFERENCES users(id),
  voided TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS attendance_day ON attendance(worker_id, date) WHERE voided IS NULL;
CREATE TABLE IF NOT EXISTS worker_payments (
  id INTEGER PRIMARY KEY,
  worker_id INTEGER NOT NULL REFERENCES workers(id),
  date TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('pay','advance','bonus','deduction')),
  amount INTEGER NOT NULL CHECK (amount > 0),
  notes TEXT NOT NULL DEFAULT '',
  created_by INTEGER NOT NULL REFERENCES users(id),
  voided TEXT
);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL,
  user_id INTEGER,
  action TEXT NOT NULL,
  target TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT ''
);`;

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  return salt.toString('hex') + ':' + crypto.scryptSync(password, salt, 32).toString('hex');
}
function checkPassword(password, stored) {
  const [salt, hash] = stored.split(':');
  const test = crypto.scryptSync(password, Buffer.from(salt, 'hex'), 32);
  return crypto.timingSafeEqual(test, Buffer.from(hash, 'hex'));
}

function open(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(SCHEMA);
  // ترقية القواعد القديمة: رقم البند زي عمود «م» في الإكسيل
  if (!db.prepare('PRAGMA table_info(entries)').all().some((c) => c.name === 'ref')) db.exec("ALTER TABLE entries ADD COLUMN ref TEXT NOT NULL DEFAULT ''");
  // مدة انتظار الجرارات: الجرارات القديمة العداد بتاعها بيبدأ من وقت الترقية
  if (!db.prepare('PRAGMA table_info(truck_movements)').all().some((c) => c.name === 'stage_since')) {
    db.exec("ALTER TABLE truck_movements ADD COLUMN stage_since TEXT NOT NULL DEFAULT ''");
    db.exec("ALTER TABLE truck_movements ADD COLUMN stage_times TEXT NOT NULL DEFAULT '{}'");
    db.prepare("UPDATE truck_movements SET stage_since=? WHERE stage IN ('tunnel','sinai_wait','sinai_store')").run(new Date().toISOString());
  }
  // الفواتير: بالجنيه أو الدولار، وممكن تتحمل على جرار أو أكتر بالأطنان
  if (!db.prepare('PRAGMA table_info(shipments)').all().some((c) => c.name === 'currency')) db.exec("ALTER TABLE shipments ADD COLUMN currency TEXT NOT NULL DEFAULT 'USD'");
  db.exec(`CREATE TABLE IF NOT EXISTS truck_loads (
    id INTEGER PRIMARY KEY,
    truck_id INTEGER NOT NULL REFERENCES truck_movements(id),
    entry_id INTEGER REFERENCES entries(id),
    shipment_id INTEGER REFERENCES shipments(id),
    tons REAL NOT NULL CHECK (tons > 0),
    CHECK ((entry_id IS NULL) <> (shipment_id IS NULL))
  )`);
  // أوزان الأصناف (كيلو للوحدة، صفر = مش معروف)، والعهدة على عميل، وحركات المخزن المربوطة بفاتورة أو جرار
  const column = (table, name, type) => {
    if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
  };
  column('shipment_lines', 'unit', "TEXT NOT NULL DEFAULT ''");
  column('shipment_lines', 'unit_weight', 'REAL NOT NULL DEFAULT 0');
  column('shipment_lines', 'qty_text', "TEXT NOT NULL DEFAULT ''");
  column('custody', 'party_id', 'INTEGER REFERENCES parties(id)');
  column('stock', 'unit_weight', 'REAL NOT NULL DEFAULT 0');
  column('stock', 'qty_text', "TEXT NOT NULL DEFAULT ''");
  // السعر اليدوي اختياري. الحركات المترحلة بتقرأ السعر والعملة من الفاتورة نفسها.
  column('stock', 'price', 'REAL');
  column('stock', 'currency', 'TEXT');
  column('stock', 'party_id', 'INTEGER REFERENCES parties(id)');
  column('stock', 'source_shipment_id', 'INTEGER');
  column('stock', 'source_line_id', 'INTEGER');
  column('stock', 'truck_id', 'INTEGER');
  db.exec(`CREATE TABLE IF NOT EXISTS truck_load_lines (
    id INTEGER PRIMARY KEY,
    load_id INTEGER NOT NULL REFERENCES truck_loads(id) ON DELETE CASCADE,
    shipment_line_id INTEGER NOT NULL REFERENCES shipment_lines(id) ON DELETE CASCADE,
    qty REAL NOT NULL CHECK (qty > 0)
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS shipment_items ON shipment_lines(shipment_id);
    CREATE INDEX IF NOT EXISTS loads_by_line ON truck_load_lines(shipment_line_id);
    CREATE INDEX IF NOT EXISTS stock_by_line ON stock(source_line_id);`);
  if (!db.prepare('SELECT 1 FROM users').get()) {
    const password = process.env.ADMIN_PASSWORD || crypto.randomBytes(6).toString('base64url');
    db.prepare("INSERT INTO users (username,name,role,pass) VALUES ('admin','المدير','admin',?)").run(hashPassword(password));
    console.log(process.env.ADMIN_PASSWORD ? '\nFirst run: user "admin" created with the password in the .env file.\n' : `\nFirst run\n  user: admin\n  password: ${password}\n`);
  }
  return db;
}

module.exports = { open, hashPassword, checkPassword };
