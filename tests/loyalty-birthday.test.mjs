import test from 'node:test';
import assert from 'node:assert/strict';
import { birthdayBonusFor, applyPurchaseToCustomer, DEFAULT_LOYALTY } from '../js/ops/domain/loyalty.js';

const settings = {
    ...DEFAULT_LOYALTY,
    enabled: true,
    birthdayRewardEnabled: true,
    birthdayRewardPoints: 150,
    birthdayRewardWindowDays: 0,
    pointsPerCurrency: 1,
    pointsPerCurrencyValue: 100
};

test('عيد الميلاد: تُمنح النقاط في اليوم نفسه مرة واحدة في السنة', () => {
    const customer = { id: 'c1', name: 'سارة', birthday: '1992-07-14', points: 10, totalSpend: 0 };
    assert.equal(birthdayBonusFor(customer, { settings, at: new Date('2026-07-14T12:00:00') }), 150);
    assert.equal(birthdayBonusFor(customer, { settings, at: new Date('2026-07-15T12:00:00') }), 0);
    assert.equal(birthdayBonusFor({ ...customer, lastBirthdayRewardYear: 2026 }, { settings, at: new Date('2026-07-14T12:00:00') }), 0);
    assert.equal(birthdayBonusFor({ ...customer, lastBirthdayRewardYear: 2025 }, { settings, at: new Date('2026-07-14T12:00:00') }), 150);
});

test('عيد الميلاد: متوقف أو بلا تاريخ لا يمنح شيئاً', () => {
    const customer = { id: 'c2', birthday: '1992-07-14', points: 0, totalSpend: 0 };
    assert.equal(birthdayBonusFor(customer, { settings: { ...settings, birthdayRewardEnabled: false }, at: new Date('2026-07-14T12:00:00') }), 0);
    assert.equal(birthdayBonusFor(customer, { settings: { ...settings, enabled: false }, at: new Date('2026-07-14T12:00:00') }), 0);
    assert.equal(birthdayBonusFor({ ...customer, birthday: '' }, { settings, at: new Date('2026-07-14T12:00:00') }), 0);
    assert.equal(birthdayBonusFor({ ...customer, birthday: 'not-a-date' }, { settings, at: new Date('2026-07-14T12:00:00') }), 0);
});

test('عيد الميلاد: يُضاف مع نقاط الفاتورة ويُسجّل سنة المنح', () => {
    const customer = { id: 'c3', name: 'خالد', birthday: '1990-12-25', points: 5, totalSpend: 0, visits: 0, ordersCount: 0 };
    const result = applyPurchaseToCustomer(customer, {
        sale: { total: 10000, createdAt: '2026-12-25T10:00:00.000Z', channel: 'dine_in' },
        settings
    });
    assert.equal(result.birthdayBonus, 150);
    assert.equal(result.customer.points, 255);
    assert.equal(result.customer.lastBirthdayRewardYear, 2026);

    const second = applyPurchaseToCustomer(result.customer, {
        sale: { total: 10000, createdAt: '2026-12-25T18:00:00.000Z', channel: 'dine_in' },
        settings
    });
    assert.equal(second.birthdayBonus, 0);
    assert.equal(second.customer.points, 355);
});

test('عيد الميلاد: نافذة الاستحقاق تمنح مرة واحدة فقط خلال السنة', () => {
    const settingsWithWindow = { ...settings, birthdayRewardWindowDays: 7 };
    const customer = { id: 'c4', name: 'ليان', birthday: '1993-03-10', points: 0, totalSpend: 0 };
    assert.equal(birthdayBonusFor(customer, { settings: settingsWithWindow, at: new Date('2026-03-09T12:00:00') }), 0);
    assert.equal(birthdayBonusFor(customer, { settings: settingsWithWindow, at: new Date('2026-03-10T09:00:00') }), 150);
    assert.equal(birthdayBonusFor({ ...customer, lastBirthdayRewardYear: 2026 }, { settings: settingsWithWindow, at: new Date('2026-03-15T12:00:00') }), 0);
    assert.equal(birthdayBonusFor({ ...customer, lastBirthdayRewardYear: 2025 }, { settings: settingsWithWindow, at: new Date('2026-03-15T12:00:00') }), 150);
    assert.equal(birthdayBonusFor(customer, { settings: settingsWithWindow, at: new Date('2026-03-18T12:00:00') }), 0);
});
