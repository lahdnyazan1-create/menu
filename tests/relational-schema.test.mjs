// ============================================================
//  المخطط العلائقي — اختبارات التحويل والاسترجاع والفصل عن JSON
//  ------------------------------------------------------------
//  يثبت أن الحقول التشغيلية (بما فيها المصفوفات المتداخلة والخرائط
//  والقيم المنطقية وnull الصريحة) تعود مطابقة تماماً عبر view docs،
//  وأن docs للقراءة فقط، وأن المخازن غير المعروفة تُرفض.
// ============================================================

import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

import {
    createRelationalTables,
    createDocsView,
    writeDoc,
    readDoc,
    isRelationalStore
} from '../platform-service/relational-schema.mjs';

function freshDb() {
    const db = new DatabaseSync(':memory:');
    createRelationalTables(db);
    createDocsView(db);
    return db;
}

function roundTrip(store, payload, id = `${store}_1`) {
    const db = freshDb();
    writeDoc(db, store, id, payload, { version: 2, seq: 7 });
    return readDoc(db, store, id);
}

test('علائقي: فاتورة كاملة بمصفوفات متداخلة ورسوم وخرائط تعود مطابقة', () => {
    const sale = {
        number: 'INV-T-1', branchId: 'br_main', sessionId: 's1', channel: 'delivery',
        table: null, guestCount: 2, customerId: 'c1', customerName: 'عميل',
        subtotal: 5000, discountTotal: 500,
        discountBreakdown: { orderPct: 200, manual: 100, coupon: 200, loyalty: 0 },
        couponCode: 'WELCOME', serviceCharge: 0, deliveryFee: 1500, tip: 300,
        feeTotal: 1500, costFeeTotal: 0, taxRate: 17, taxMode: 'inclusive',
        taxTotal: 700, total: 6300, costTotal: 2100, paid: 6300, change: 0, due: 0,
        status: 'paid', loyaltyEarned: 63, loyaltyRedeemedPoints: 0, loyaltyRedeemedValue: 0,
        notes: '', cashier: 'mem_1', createdAt: '2026-12-21T10:00:00.000Z',
        paidAt: '2026-12-21T10:01:00.000Z', journalId: 'j1',
        items: [{
            productId: 'p1', name: 'برجر', qty: 2, unitPrice: 2500, size: 'large',
            gross: 5000, discount: 500, total: 4500, cost: 2100, note: 'بلا بصل',
            modifiers: [
                { name: 'جبنة', price: 300, qty: 2, group: 'إضافات', id: 'm1' },
                { name: 'حار', price: 0, qty: 1, group: null, id: 'm2' }
            ]
        }],
        payments: [{ method: 'cash', amount: 6300, tendered: 7000, change: 700, ref: null, status: 'ok', at: '2026-12-21T10:01:00.000Z' }],
        fees: [{ id: 'fee_delivery', code: 'DELIVERY', name: 'توصيل', kind: 'collected', method: 'fixed', value: 1500, amount: 1500, taxable: false, builtin: true, account: '4010', taxAmount: 0 }],
        costFees: [{ id: 'fee_pack', code: 'PACK', name: 'تغليف', kind: 'cost', method: 'fixed', value: 200, amount: 200, taxable: false, builtin: true, account: '5040', taxAmount: 0 }],
        waivedFees: [{ id: 'fee_service', code: 'SERVICE', name: 'خدمة', kind: 'collected', method: 'fixed', value: 300, amount: 300, taxable: true, builtin: false, account: '4020', taxAmount: 0 }]
    };
    const result = roundTrip('sales', sale);
    assert.deepEqual(result.data, sale);
    assert.equal(result.version, 2);
    const db = freshDb();
    writeDoc(db, 'sales', 'sale_1', sale);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sale_line_modifiers').get().n, 2);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sale_lines').get().n, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sale_fees').get().n, 3);
    assert.equal(db.prepare("SELECT taxable FROM sale_fees WHERE bucket = 'waivedFees'").get().taxable, 1);
});

test('علائقي: جلسة صندوق — totals أعمدة صريحة وbyMethod لا يضيع', () => {
    const session = {
        branchId: 'br_main', cashier: 'mem_1', openedAt: '2026-12-21T08:00:00.000Z',
        closedAt: '2026-12-21T18:00:00.000Z', openingFloat: 20000, countedCash: 42000,
        expectedCash: 42000, variance: 0, status: 'closed', salesCount: 3, cashIn: 0, cashOut: 0,
        notes: '', createdAt: '2026-12-21T08:00:00.000Z', updatedAt: '2026-12-21T18:00:00.000Z',
        totals: {
            count: 3, gross: 10000, refunds: 0, cashRefunds: 0, netSales: 10000,
            byMethod: { cash: 8000, card: 2000 }, cashSales: 8000, driverCash: 0, changeGiven: 200,
            expectedCash: 42000, avgTicket: 3333, cashIn: 0, cashOut: 0, net: 10000, stored: false
        }
    };
    const result = roundTrip('sessions', session);
    assert.deepEqual(result.data, session);
    const db = freshDb();
    writeDoc(db, 'sessions', 'sh1', session);
    const row = db.prepare('SELECT totals_count, totals_gross, totals_stored, totals_extra FROM sessions').get();
    assert.equal(row.totals_count, 3);
    assert.equal(row.totals_gross, 10000);
    assert.equal(row.totals_stored, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM session_payment_methods').get().n, 2);
    const empty = { ...session, totals: { ...session.totals, byMethod: {} } };
    assert.deepEqual(roundTrip('sessions', empty, 'sh2').data, empty);
});

test('علائقي: خرائط العميل وحجوزات التاريخ وnull الصريحة', () => {
    const customer = {
        name: 'سارة', phone: '0599', points: 10, totalSpend: 5000, visits: 1,
        ordersCount: 1, totalSaved: 0, tier: 'bronze', createdAt: '2026-01-01T00:00:00.000Z',
        lastVisitAt: '2026-12-21T00:00:00.000Z', lastEarnAt: '2026-12-21T00:00:00.000Z',
        source: 'pos', notes: '', couponUses: { WELCOME: 2, EID: 1 }
    };
    assert.deepEqual(roundTrip('customers', customer).data, customer);

    const member = { name: 'مستخدم', role: 'cashier', active: true, email: null, phone: '', branchIds: [] };
    const memberResult = roundTrip('members', member);
    assert.deepEqual(memberResult.data, member);
    assert.equal(memberResult.data.email, null);

    const reservation = {
        number: 'RSV-1', branchId: 'br_main', tableId: 't1', tableNumber: '1',
        customerName: 'خالد', phone: '0598', date: '2026-12-22', time: '20:00',
        durationMinutes: 90, partySize: 4, status: 'confirmed', notes: '', source: 'pos',
        createdAt: '2026-12-21T00:00:00.000Z', createdBy: 'mem_1',
        history: [{ action: 'reservation.create', by: 'mem_1', at: '2026-12-21T00:00:00.000Z' }]
    };
    assert.deepEqual(roundTrip('reservations', reservation).data, reservation);
});


test('علائقي: تعريف الرسم وفروعه وقنواته وتاريخه', () => {
    const fee = {
        id: 'fee_service', code: 'SERVICE', name: 'رسم خدمة', description: 'خدمة صالة',
        kind: 'collected', method: 'percent', value: 2.5, active: true,
        startDate: '2026-01-01', endDate: null, account: '4020', offsetAccount: '1020',
        branches: ['br_main', 'br_balou'], channels: ['pos'], minSubtotal: 0,
        maxSubtotal: 100000, minAmount: 0, maxAmount: 5000, order: 10,
        waivable: true, autoApply: true, taxable: true, system: false,
        updatedAt: '2026-12-21T00:00:00.000Z',
        history: [{ action: 'fee.create', by: 'manager', at: '2026-12-21T00:00:00.000Z' }]
    };
    const expectedFee = { ...fee }; delete expectedFee.id;
    assert.deepEqual(roundTrip('fees', fee).data, expectedFee);
});

test('علائقي: مطابقة بنكية — رؤوس وصفوف وحركات داخلية', () => {
    const rec = {
        id: 'rec1', accountId: 'fa_bank', accountName: 'البنك', from: '2026-12-01', to: '2026-12-21',
        openingBalance: 100000, status: 'in_progress', notes: '', createdBy: 'accountant',
        createdAt: '2026-12-21T00:00:00.000Z', updatedAt: '2026-12-21T00:00:00.000Z',
        closedAt: null, closedBy: null,
        rows: [{ id: 'ext1', date: '2026-12-02', description: 'إيداع', amount: 5000, direction: 'debit',
            balance: 105000, ref: 'R1', externalId: null, status: 'matched', internalIds: ['j1:0'],
            matchType: 'auto', matchReason: '', matchedBy: 'system', matchedAt: '2026-12-21T00:00:00.000Z',
            difference: 0, varianceId: null }],
        internals: [{ id: 'j1:0', journalId: 'j1', date: '2026-12-02', description: 'إيداع', amount: 5000,
            direction: 'debit', ref: 'j1', refType: 'sale', status: 'matched' }],
        variances: [{ id: 'v1', externalRowId: 'ext1', type: 'amount', value: 0, status: 'resolved' }],
        closeReport: null, importErrors: []
    };
    const expectedRec = { ...rec }; delete expectedRec.id;
    assert.deepEqual(roundTrip('reconciliations', rec).data, expectedRec);
});

test('علائقي: توزيع مراكز التكلفة بأهداف رقمية', () => {
    const allocation = {
        id: 'alloc1', sourceCenterId: 'cc_main', method: 'percent',
        from: '2026-12-01', to: '2026-12-31', notes: '',
        createdAt: '2026-12-21T00:00:00.000Z', createdBy: 'manager',
        targets: [
            { costCenterId: 'cc_kitchen', value: 6000, weight: 1 },
            { costCenterId: 'cc_hall', value: 4000, weight: 1 }
        ]
    };
    const expectedAllocation = { ...allocation }; delete expectedAllocation.id;
    assert.deepEqual(roundTrip('costAllocations', allocation).data, expectedAllocation);
});

test('علائقي: docs view للقراءة فقط ولا يقبل الكتابة المباشرة', () => {
    const db = freshDb();
    writeDoc(db, 'products', 'p1', { name: 'شاي', prices: { small: 500 } });
    const type = db.prepare("SELECT type FROM sqlite_master WHERE name = 'docs'").get().type;
    assert.equal(type, 'view');
    assert.throws(() => db.prepare("INSERT INTO docs(store, id, data) VALUES('products', 'p2', '{}')").run(), /view/i);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM docs WHERE store = 'products'").get().n, 1);
});

test('علائقي: المخازن غير المعروفة تُرفض بوضوح', () => {
    assert.equal(isRelationalStore('sales'), true);
    assert.equal(isRelationalStore('settings'), true);
    assert.equal(isRelationalStore('nonexistent'), false);
    assert.throws(() => writeDoc(freshDb(), 'nonexistent', 'x', {}), error => error.code === 'UNKNOWN_STORE');
});
