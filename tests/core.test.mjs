import test from 'node:test';
import assert from 'node:assert/strict';
import {
    toMinor, fromMinor, format, parseAmount, pct, allocate, roundTotal, sum, multiply
} from '../js/ops/core/money.js';
import { dayKey, addDays, periodRange, eachDay, diffDays, weekdayIndex } from '../js/ops/core/dates.js';
import { sequenceRef, isValidHostname, normalizeHostname, slugify } from '../js/ops/core/id.js';

test('money: التحويل بين الوحدات الصحيحة والعشرية', () => {
    assert.equal(toMinor(12.34), 1234);
    assert.equal(toMinor('12.345'), 1235);
    assert.equal(toMinor('abc'), 0);
    assert.equal(fromMinor(1234), 12.34);
    assert.equal(toMinor(1.005), 101); // تقريب غير متأثر بأخطاء الفاصلة العائمة
    assert.equal(format(123456), '1,234.56 ₪');
    assert.equal(format(123456, { currencyCode: 'USD' }), '1,234.56 $');
    assert.equal(parseAmount('₪ 45.50'), 4550);
});

test('money: النسب والتوزيع لا تُفقد أي قرش', () => {
    assert.equal(pct(1000, 17), 170);
    assert.equal(pct(333, 33.3), 111);
    const parts = allocate(100, [1, 1, 1]);
    assert.deepEqual(parts, [34, 33, 33]);
    assert.equal(sum(parts), 100);
    const parts2 = allocate(1000, [300, 700]);
    assert.equal(sum(parts2), 1000);
    assert.equal(roundTotal(1234, 25), 1225);
    assert.equal(multiply(1250, 3), 3750);
});

test('dates: مفاتيح اليوم والفترات', () => {
    const d = new Date(2026, 11, 21, 15, 30);
    assert.equal(dayKey(d), '2026-12-21');
    assert.equal(dayKey(addDays(d, 10)), '2026-12-31');
    assert.equal(diffDays(new Date(2026, 11, 1), new Date(2026, 11, 21)), 20);
    const p = periodRange('last7', d);
    assert.equal(dayKey(p.from), '2026-12-15');
    assert.equal(dayKey(p.to), '2026-12-21');
    assert.equal(eachDay(new Date(2026, 11, 1), new Date(2026, 11, 3)).length, 3);
    assert.equal(weekdayIndex(new Date(2026, 11, 21)), 1); // الاثنين
});

test('ids: المراجع والأسماء والنطاقات', () => {
    assert.equal(sequenceRef('INV', 7, 2026), 'INV-2026-000007');
    assert.equal(sequenceRef('po', 12), 'PO-000012');
    assert.ok(isValidHostname('menu.daralsham.ps'));
    assert.ok(!isValidHostname('not a domain'));
    assert.equal(normalizeHostname('https://Menu.Example.com/path'), 'menu.example.com');
    assert.equal(slugify('Dar Al-Sham'), 'dar-al-sham');
});
