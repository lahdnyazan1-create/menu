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
    isRelationalStore,
    relationalExtraAudit,
    hydrateNulls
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
        source: 'pos', notes: '', couponUses: { WELCOME: 2, EID: 1 },
        email: 'sara@example.com', address: 'رام الله', birthday: '1990-05-01',
        tags: ['vip', 'جملة'], creditLimit: 50000, creditBalance: 12000, paymentTermsDays: 15
    };
    assert.deepEqual(roundTrip('customers', customer).data, customer);

    const member = { name: 'مستخدم', role: 'cashier', active: true, email: null, phone: '', branchIds: [], salaryMonthly: 350000, salaryAllowances: 50000 };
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

    const supplier = {
        name: 'مورد', phone: '0597', terms: '30', rating: 4.5, email: null,
        address: 'نابلس', active: true, notes: '', balance: 9000, openingBalance: 2000,
        prepaidBalance: 1500,
        prepaidLedger: [
            { id: 'sp1', token: 't1', fingerprint: 'f1', type: 'advance', amount: 2000,
              balance: 2000, journalId: 'j1', at: '2026-12-01T00:00:00.000Z',
              date: '2026-12-01', memo: 'دفعة', by: 'manager' },
            { id: 'sp2', token: null, fingerprint: null, type: 'apply', amount: 500,
              balance: 1500, journalId: 'j2', at: '2026-12-02T00:00:00.000Z',
              date: '2026-12-02', memo: 'خصم', by: 'manager' }
        ]
    };
    const supplierResult = roundTrip('suppliers', supplier);
    assert.deepEqual(supplierResult.data, supplier);
    const sdb = freshDb();
    writeDoc(sdb, 'suppliers', 'sup1', supplier);
    assert.equal(sdb.prepare('SELECT COUNT(*) AS n FROM supplier_prepayments').get().n, 2);
    assert.equal(sdb.prepare('SELECT prepaid_balance FROM suppliers').get().prepaid_balance, 1500);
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

test('علائقي: set استبدال كامل — لا صفوف تابعة قديمة بعد الإفراغ أو الحذف', () => {
    const db = freshDb();
    const base = {
        number: 'INV-UPD-1', branchId: 'br1', status: 'open',
        items: [
            { productId: 'p1', name: 'أ', qty: 1, unitPrice: 100, modifiers: [{ name: 'ج', price: 10 }, { name: 'ح', price: 0 }] },
            { productId: 'p2', name: 'ب', qty: 2, unitPrice: 200, modifiers: [{ name: 'خ', price: 5 }] },
            { productId: 'p3', name: 'ج', qty: 3, unitPrice: 300, modifiers: [] }
        ],
        payments: [
            { method: 'cash', amount: 500, status: 'ok' },
            { method: 'card', amount: 700, status: 'ok' }
        ],
        fees: [{ code: 'DELIVERY', name: 'توصيل', amount: 500 }],
        costFees: [{ code: 'PACK', name: 'تغليف', amount: 100 }],
        waivedFees: [{ code: 'SERVICE', name: 'خدمة', amount: 200 }],
        discountBreakdown: { orderPct: 100, manual: 0, coupon: 50, loyalty: 0 }
    };
    const write = payload => writeDoc(db, 'sales', 'upd1', payload, { version: 1, seq: 1 });
    const counts = () => ({
        lines: db.prepare("SELECT COUNT(*) n FROM sale_lines WHERE parent_id='upd1'").get().n,
        modifiers: db.prepare("SELECT COUNT(*) n FROM sale_line_modifiers WHERE parent_id='upd1'").get().n,
        payments: db.prepare("SELECT COUNT(*) n FROM sale_payments WHERE parent_id='upd1'").get().n,
        fees: db.prepare("SELECT COUNT(*) n FROM sale_fees WHERE parent_id='upd1' AND bucket='fees'").get().n,
        costFees: db.prepare("SELECT COUNT(*) n FROM sale_fees WHERE parent_id='upd1' AND bucket='costFees'").get().n,
        waivedFees: db.prepare("SELECT COUNT(*) n FROM sale_fees WHERE parent_id='upd1' AND bucket='waivedFees'").get().n,
        discounts: db.prepare("SELECT COUNT(*) n FROM sale_discount_breakdown WHERE parent_id='upd1'").get().n
    });
    write(base);
    assert.deepEqual(counts(), { lines: 3, modifiers: 3, payments: 2, fees: 1, costFees: 1, waivedFees: 1, discounts: 4 });

    write({ ...base, items: [] });
    assert.equal(counts().lines, 0);
    assert.equal(counts().modifiers, 0);
    assert.equal(counts().payments, 2, 'إفراغ items لا يمس payments');
    assert.equal(counts().fees, 1, 'إفراغ items لا يمس fees');
    assert.deepEqual(readDoc(db, 'sales', 'upd1').data.items, []);

    write({ ...base, payments: [] });
    assert.equal(counts().payments, 0);
    assert.equal(counts().lines, 3, 'إعادة كتابة items تعيد صفوفها');

    write({ ...base, fees: [] });
    assert.equal(counts().fees, 0);
    assert.equal(counts().costFees, 1, 'إفراغ fees لا يمس costFees');
    assert.equal(counts().waivedFees, 1, 'إفراغ fees لا يمس waivedFees');

    write({ ...base, discountBreakdown: {} });
    assert.equal(counts().discounts, 0);
    assert.deepEqual(readDoc(db, 'sales', 'upd1').data.discountBreakdown, {});

    const withoutItems = { ...base };
    delete withoutItems.items;
    write(withoutItems);
    assert.equal(counts().lines, 0, 'غياب الحقل في set يعني استبداله بلا بنود');
    assert.equal(counts().modifiers, 0);
    assert.ok(!('items' in readDoc(db, 'sales', 'upd1').data));

    write({ ...base, items: null });
    assert.equal(counts().lines, 0);
    assert.equal(counts().modifiers, 0);
    assert.equal(readDoc(db, 'sales', 'upd1').data.items, null);

    const oneLine = { ...base, items: [{ ...base.items[0], modifiers: [] }] };
    write(oneLine);
    assert.equal(counts().lines, 1);
    assert.equal(counts().modifiers, 0, 'إفراغ modifiers داخل السطر يمسح صفوفه');

    const noModifiersField = { ...base, items: [{ productId: 'p1', name: 'أ', qty: 1, unitPrice: 100 }] };
    write(noModifiersField);
    assert.equal(counts().modifiers, 0, 'غياب modifiers من السطر يمسح صفوفه');
});

test('علائقي: set استبدال كامل — byMethod الخريطة المسطحة', () => {
    const db = freshDb();
    const base = {
        branchId: 'br1', cashier: 'm1', status: 'closed',
        totals: { count: 2, gross: 1000, byMethod: { cash: 600, card: 400 }, stored: true }
    };
    writeDoc(db, 'sessions', 's1', base, { version: 1, seq: 1 });
    assert.equal(db.prepare('SELECT COUNT(*) n FROM session_payment_methods').get().n, 2);
    assert.deepEqual(readDoc(db, 'sessions', 's1').data.totals.byMethod, { cash: 600, card: 400 });

    writeDoc(db, 'sessions', 's1', { ...base, totals: { ...base.totals, byMethod: {} } }, { version: 2, seq: 2 });
    assert.equal(db.prepare('SELECT COUNT(*) n FROM session_payment_methods').get().n, 0);
    assert.deepEqual(readDoc(db, 'sessions', 's1').data.totals.byMethod, {});

    const withoutTotals = { ...base };
    delete withoutTotals.totals;
    writeDoc(db, 'sessions', 's1', withoutTotals, { version: 3, seq: 3 });
    assert.ok(!('totals' in readDoc(db, 'sessions', 's1').data));
});

test('علائقي: تدقيق extra يكشف الحقول التشغيلية غير المصنفة', () => {
    const db = freshDb();
    writeDoc(db, 'products', 'p1', {
        name: 'شاي', prices: { small: 500 }, extras: {}, tags: [],
        active: true, history: [{ action: 'x' }]
    });
    assert.equal(relationalExtraAudit(db).clean, true, 'العلامات الفارغة وسجل التدقيق مسموحان');
    writeDoc(db, 'products', 'p2', { name: 'قهوة', mysteryOperationalField: 42 });
    const audit = relationalExtraAudit(db);
    assert.equal(audit.clean, false);
    assert.deepEqual(audit.findings[0].keys, ['mysteryOperationalField']);
    assert.equal(audit.findings[0].docId, 'p2');
});

test('علائقي: مصفوفة FK — لا يتيم ولا حذف أب يحمل مستنداً', () => {
    const db = freshDb();
    db.exec('PRAGMA foreign_keys = ON');
    writeDoc(db, 'sales', 'fk1', {
        number: 'FK-1', total: 100,
        items: [{ productId: 'p1', qty: 1, unitPrice: 100, modifiers: [{ name: 'جبنة', price: 10 }] }],
        payments: [{ method: 'cash', amount: 100 }],
        fees: [{ code: 'DELIVERY', amount: 10 }]
    });
    assert.equal(db.prepare("SELECT COUNT(*) n FROM sale_line_modifiers WHERE parent_id='fk1'").get().n, 1);
    assert.throws(() => db.prepare("INSERT INTO sale_lines(parent_id,pos,qty) VALUES('missing',0,1)").run(), /FOREIGN KEY/);
    assert.throws(() => db.prepare("INSERT INTO sale_line_modifiers(parent_id,parent_pos,pos,name) VALUES('fk1',99,0,'x')").run(), /FOREIGN KEY/);
    assert.throws(() => db.prepare("DELETE FROM sales WHERE doc_id='fk1'").run(), /FOREIGN KEY/);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM sales WHERE doc_id='fk1'").get().n, 1);
    // الاستبدال يحذف المتداخل قبل الأب التابع (RESTRICT) ثم يعيد الإدراج.
    writeDoc(db, 'sales', 'fk1', { number: 'FK-1', total: 100, items: [], payments: [], fees: [] });
    assert.equal(db.prepare("SELECT COUNT(*) n FROM sale_lines WHERE parent_id='fk1'").get().n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM sale_line_modifiers WHERE parent_id='fk1'").get().n, 0);
});

test('علائقي: الأعداد خارج النطاق واللانهائية تُرفض بلا صف جزئي', () => {
    const db = freshDb();
    assert.throws(() => writeDoc(db, 'sales', 'big1', { total: Number.MAX_SAFE_INTEGER + 10 }), /خارج نطاق/);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM sales WHERE doc_id='big1'").get().n, 0);
    assert.throws(() => writeDoc(db, 'sales', 'big2', { total: Number.POSITIVE_INFINITY }), /غير منتهية/);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM sales WHERE doc_id='big2'").get().n, 0);
});
