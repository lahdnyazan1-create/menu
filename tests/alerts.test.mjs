import test from 'node:test';
import assert from 'node:assert/strict';
import { operationalAlerts, alertsSummary } from '../js/ops/domain/alerts.js';

const now = new Date('2026-06-30T12:00:00.000Z');
const daysAgo = days => new Date(now.getTime() - days * 86400000).toISOString();

function base(overrides = {}) {
    return {
        settings: { currency: 'ILS', shift: { requireOpen: true } },
        branches: [{ id: 'main', name: 'الرئيسي', active: true }],
        sessions: [{ id: 's1', branchId: 'main', status: 'open' }],
        suppliers: [],
        purchaseOrders: [],
        journals: [],
        accounts: [],
        items: [],
        levels: [],
        sales: [],
        ...overrides
    };
}

test('تنبيهات المخزون والذمم والموردين من نفس المصادر', () => {
    const state = base({
        items: [{ id: 'i1', name: 'لحم', unit: 'كغ', reorderPoint: 5, active: true }],
        levels: [{ id: 'l1', itemId: 'i1', branchId: 'main', qty: 2 }],
        suppliers: [{ id: 'sup1', name: 'مورد اللحوم' }],
        purchaseOrders: [{ id: 'po1', supplierId: 'sup1', status: 'received', total: 9000, paid: 0 }],
        sales: [{
            id: 'sale1', number: 'INV-1', branchId: 'main', status: 'open',
            createdAt: daysAgo(40), due: 5000, total: 5000
        }]
    });
    const alerts = operationalAlerts(state, { now, branchId: 'main' });
    assert.deepEqual(alerts.map(alert => alert.id).sort(), ['low-stock', 'overdue-receivables', 'supplier-dues']);
    assert.equal(alerts.find(alert => alert.id === 'low-stock').severity, 'warning');
    assert.equal(alerts.find(alert => alert.id === 'overdue-receivables').viewState.tab, 'open');
    assert.equal(alerts.find(alert => alert.id === 'supplier-dues').viewState.tab, 'suppliers');
});

test('تعارض/فشل المزامنة يتقدّم كتنبيه حرج', () => {
    const alerts = operationalAlerts(base(), {
        now,
        sync: { status: 'error', lastError: 'network down', queue: [{ key: 'op1' }], conflicts: [{ id: 'c1' }] }
    });
    const sync = alerts.find(alert => alert.id === 'sync-failure');
    assert.equal(sync.severity, 'danger');
    assert.equal(sync.action, 'sync-now');
    assert.equal(sync.count, 1);
});

test('وردية غير مفتوحة وانتهاء الترخيص', () => {
    const alerts = operationalAlerts(base({ sessions: [] }), {
        now,
        license: { active: false, daysLeft: 0, label: 'انتهى الترخيص' }
    });
    assert.ok(alerts.some(alert => alert.id === 'shift-open'));
    assert.equal(alerts.find(alert => alert.id === 'license').severity, 'danger');
    assert.deepEqual(alertsSummary(alerts), { total: alerts.length, danger: 1, warning: 1, info: 0 });
});

test('لا تنبيهات عند سلامة التشغيل', () => {
    assert.deepEqual(operationalAlerts(base(), { now }), []);
    assert.deepEqual(alertsSummary([]), { total: 0, danger: 0, warning: 0, info: 0 });
});
