'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { valued, totals } = require('../workers');

const day = (date, extra = {}) => ({ id: Number(date.slice(-2)), date, status: 'present', overtime: 0, trips: 0, pay: 'daily', rate: 20000, work_days: 1, overtime_rate: 0, ...extra });

test('اليومي ونص اليوم والإضافي والطلعة', () => {
  const rows = valued([day('2026-12-01'), day('2026-12-02', { status: 'half' }), day('2026-12-03', { status: 'absent' }),
    day('2026-12-04', { overtime: 2, overtime_rate: 3000 }), day('2026-12-05', { pay: 'trip', rate: 15000, trips: 3 })]);
  assert.deepStrictEqual(rows.map((r) => r.value), [20000, 10000, 0, 26000, 45000]);
});

test('الأسبوعي والشهري ميعديش الأجر والشهر الكامل يطلع بالظبط', () => {
  const month = Array.from({ length: 30 }, (_, i) => day(`2026-11-${String(i + 1).padStart(2, '0')}`, { pay: 'monthly', rate: 700000, work_days: 26 }));
  assert.strictEqual(totals(month, []).earned, 700000);
  // أسبوع من السبت للجمعة: 7 أيام حضور بأجر 6
  const week = Array.from({ length: 7 }, (_, i) => day(`2026-12-${String(5 + i).padStart(2, '0')}`, { pay: 'weekly', rate: 120000, work_days: 6 }));
  assert.strictEqual(totals(week, []).earned, 120000);
});

test('الباقي = المستحق + مكافأة - خصم - سلفة - قبض', () => {
  const p = (kind, amount) => ({ date: '2026-12-02', kind, amount });
  const t = totals([day('2026-12-01'), day('2026-12-02')], [p('bonus', 5000), p('deduction', 1000), p('advance', 10000), p('pay', 20000)]);
  assert.strictEqual(t.balance, 14000);
});
