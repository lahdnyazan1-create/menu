import test from 'node:test';
import assert from 'node:assert/strict';
import { loyaltyLedger } from '../js/ops/domain/loyalty.js';

const at = n => new Date(Date.UTC(2026, 0, n, 10)).toISOString();

test('سجل النقاط يجمع الكسب والاستبدال وهدية الميلاد والاسترداد والتعديل الإداري', () => {
    const state = {
        customers: [{ id: 'c1', name: 'سارة', points: 120 }],
        sales: [{
            id: 's1', number: 'INV-1', customerId: 'c1', status: 'paid', createdAt: at(1),
            loyaltyEarned: 100, loyaltyBirthdayBonus: 50, loyaltyRedeemedPoints: 30,
            refunds: [{ id: 'r1', at: at(2), amount: 1000, loyaltyEarnedBack: 10, loyaltyRedeemedBack: 5 }]
        }],
        auditLog: [{ id: 'a1', at: at(3), action: 'loyalty.adjust', entity: 'customer', entityId: 'c1', by: 'مدير', detail: '+5 تصحيح', meta: { delta: 5 } }]
    };
    const ledger = loyaltyLedger(state, 'c1');
    // 100 + 50 - 30 = 120، ثم -10 +5 = -5، ثم +5
    assert.equal(ledger.computed, 120);
    assert.equal(ledger.stored, 120);
    assert.equal(ledger.mismatch, 0);
    assert.deepEqual(ledger.entries.map(e => e.type), ['adjustment', 'refund', 'sale']);
    assert.deepEqual(ledger.entries.map(e => e.delta), [5, -5, 120]);
});

test('الفرق التاريخي يظهر كسطر رصيد سابق دون تعديل البيانات', () => {
    const state = {
        customers: [{ id: 'c1', points: 90 }],
        sales: [{ id: 's1', customerId: 'c1', status: 'paid', createdAt: at(1), loyaltyEarned: 40 }]
    };
    const ledger = loyaltyLedger(state, 'c1');
    assert.equal(ledger.computed, 40);
    assert.equal(ledger.stored, 90);
    assert.equal(ledger.mismatch, 50);
    const opening = ledger.entries.find(entry => entry.type === 'opening');
    assert.equal(opening.delta, 50);
    assert.equal(opening.balance, 50);
    assert.equal(ledger.entries[0].type, 'sale');
});

test('الفاتورة الملغاة لا تدخل السجل', () => {
    const state = {
        customers: [{ id: 'c1', points: 0 }],
        sales: [{ id: 's1', customerId: 'c1', status: 'void', createdAt: at(1), loyaltyEarned: 40 }]
    };
    assert.deepEqual(loyaltyLedger(state, 'c1').entries, []);
});
