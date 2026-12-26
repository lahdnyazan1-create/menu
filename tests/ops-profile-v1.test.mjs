import test from 'node:test';
import assert from 'node:assert/strict';
import { bootTenant } from './support/tenant-fixture.mjs';

test('tenant profile v1: حفظ حقول المنشأة والتحقق منها', async () => {
    const t = await bootTenant();
    try {
        const saved = await t.call('PATCH', '/api/v1/tenant/profile', {
            idempotencyKey: 'tenant-profile-0001',
            patch: {
                name: 'شاورما العربي', nameEn: 'Al Arabi', city: 'رام الله',
                phone: '0599 123 456', phone2: '+970 2 295 0000', email: 'INFO@ALARABI.PS',
                taxNumber: '123456789', address: 'شارع ركب', logo: 'https://cdn.example.com/logo.png'
            }
        });
        assert.equal(saved.status, 200, JSON.stringify(saved.body));
        assert.equal(saved.body.tenant.name, 'شاورما العربي');
        assert.equal(saved.body.tenant.email, 'info@alarabi.ps');
        assert.equal(saved.body.tenant.phone, '0599123456');

        const state = await t.call('GET', '/api/state?since=0&limit=1000');
        const tenant = state.body.docs.find(doc => doc.store === 'tenant' && doc.id === 'ops');
        assert.equal(tenant.data.city, 'رام الله');

        assert.equal((await t.call('PATCH', '/api/v1/tenant/profile', {
            idempotencyKey: 'tenant-profile-0002', patch: { email: 'not-an-email' }
        })).status, 400);
        assert.equal((await t.call('PATCH', '/api/v1/tenant/profile', {
            idempotencyKey: 'tenant-profile-0003', patch: { logo: 'javascript:alert(1)' }
        })).status, 400);
        assert.equal((await t.call('PATCH', '/api/v1/tenant/profile', {
            idempotencyKey: 'tenant-profile-0004', patch: { name: '' }
        })).status, 400);
    } finally { await t.stop(); }
});

test('settings v1: ضريبة وفاتورة وولاء تُدمج بلا فقدان الحقول الأخرى', async () => {
    const t = await bootTenant();
    try {
        const saved = await t.call('PATCH', '/api/v1/settings', {
            idempotencyKey: 'settings-ops-0001',
            patch: {
                currency: 'ILS', vatRate: 17, taxMode: 'inclusive', roundTo: 50,
                receipt: { header: 'شاورما العربي', footer: 'شكراً', copies: 2, showQr: true },
                invoice: { title: 'فاتورة ضريبية', showLogo: true, autoPrint: true },
                loyalty: { enabled: true, pointsPerCurrency: 100, birthdayRewardEnabled: true, birthdayRewardPoints: 50 },
                shift: { requireOpen: true, autoOpen: false, openingFloat: 25000 }
            }
        });
        assert.equal(saved.status, 200, JSON.stringify(saved.body));
        assert.equal(saved.body.settings.vatRate, 17);
        assert.equal(saved.body.settings.receipt.showQr, true);
        assert.equal(saved.body.settings.invoice.title, 'فاتورة ضريبية');
        assert.equal(saved.body.settings.loyalty.birthdayRewardPoints, 50);
        assert.equal(saved.body.settings.shift.openingFloat, 25000);

        const merged = await t.call('PATCH', '/api/v1/settings', {
            idempotencyKey: 'settings-ops-0002',
            patch: { invoice: { footer: 'شكراً لزيارتكم' } }
        });
        assert.equal(merged.status, 200);
        assert.equal(merged.body.settings.invoice.footer, 'شكراً لزيارتكم');
        assert.equal(merged.body.settings.invoice.title, 'فاتورة ضريبية');
        assert.equal(merged.body.settings.receipt.copies, 2);

        assert.equal((await t.call('PATCH', '/api/v1/settings', {
            idempotencyKey: 'settings-ops-0003', patch: { vatRate: 99 }
        })).status, 400);
        assert.equal((await t.call('PATCH', '/api/v1/settings', {
            idempotencyKey: 'settings-ops-0004', patch: { taxMode: 'weird' }
        })).status, 400);
    } finally { await t.stop(); }
});

test('customers v1: إنشاء عميل ومنع التكرار برقم الهاتف', async () => {
    const t = await bootTenant();
    try {
        const created = await t.call('POST', '/api/v1/customers', {
            idempotencyKey: 'customer-create-0001',
            name: 'محمد', phone: '0599-111-222', email: 'm@example.com', birthday: '1990-05-01'
        });
        assert.equal(created.status, 200, JSON.stringify(created.body));
        const customer = created.body.customer;
        assert.match(customer.id, /^cust-/);
        assert.equal(customer.phone, '0599111222');
        assert.equal(customer.points, 0);

        const again = await t.call('POST', '/api/v1/customers', {
            idempotencyKey: 'customer-create-0002', name: 'محمد أحمد', phone: '+970599111222'
        });
        assert.equal(again.status, 200);
        assert.equal(again.body.customer.id, customer.id);
        assert.equal(again.body.customer.name, 'محمد أحمد');

        const list = await t.call('GET', '/api/state?since=0&limit=1000');
        assert.equal(list.body.docs.filter(doc => doc.store === 'customers').length, 1);

        assert.equal((await t.call('POST', '/api/v1/customers', {
            idempotencyKey: 'customer-create-0003', name: 'x', phone: '123'
        })).status, 400);
        assert.equal((await t.call('POST', '/api/v1/customers', {
            idempotencyKey: 'customer-create-0004', name: 'x', email: 'bad'
        })).status, 400);
        assert.equal((await t.call('POST', '/api/v1/customers', {
            idempotencyKey: 'customer-create-0005', name: 'x', birthday: '1990-02-31'
        })).status, 400);
    } finally { await t.stop(); }
});

test('branches v1: حقول الفرع الكاملة وربط المدير', async () => {
    const t = await bootTenant();
    try {
        const created = await t.call('POST', '/api/v1/branches', {
            idempotencyKey: 'branch-create-0001',
            name: 'فرع رام الله', nameEn: 'Ramallah', code: 'rml', city: 'رام الله',
            phone: '022950000', phone2: '0599000000', email: 'rml@example.com', taxNumber: '555'
        });
        assert.equal(created.status, 200, JSON.stringify(created.body));
        const branch = created.body.branch;
        assert.match(branch.id, /^br-/);
        assert.equal(branch.code, 'RML');
        assert.equal(branch.city, 'رام الله');

        const updated = await t.call('POST', '/api/v1/branches', {
            idempotencyKey: 'branch-update-0001', id: branch.id, name: 'فرع رام الله الرئيسي', code: 'RML'
        });
        assert.equal(updated.status, 200);
        assert.equal(updated.body.branch.name, 'فرع رام الله الرئيسي');
        assert.equal(updated.body.branch.email, 'rml@example.com');

        assert.equal((await t.call('POST', '/api/v1/branches', {
            idempotencyKey: 'branch-bad-0001', name: 'فرع تجريبي', managerId: 'ghost'
        })).body.error, 'MANAGER_NOT_FOUND');
    } finally { await t.stop(); }
});

test('backup download: ثنائي مصرّح مع رفض الأسماء غير الصالحة', async () => {
    const t = await bootTenant();
    try {
        const created = await t.call('POST', '/api/backup', {});
        assert.equal(created.status, 200, JSON.stringify(created.body));
        const list = await t.call('GET', '/api/backups');
        assert.equal(list.status, 200);
        const backup = list.body.backups[0];
        assert.ok(backup?.name);

        const response = await fetch(`${t.base}/api/backups/download?name=${encodeURIComponent(backup.name)}`, {
            headers: {
                'x-device-key': 'test-device-key-0123456789',
                'x-lamsa-client': 'ops',
                'x-app-version': '1.1.0',
                authorization: `Bearer ${t.token}`
            }
        });
        assert.equal(response.status, 200);
        assert.match(response.headers.get('content-type') || '', /application\/octet-stream/);
        const bytes = new Uint8Array(await response.arrayBuffer());
        assert.ok(bytes.length > 1000);

        assert.equal((await t.call('GET', '/api/backups/download?name=../secret.db')).status, 400);
        assert.equal((await t.call('GET', '/api/backups/download?name=missing.db')).status, 404);
    } finally { await t.stop(); }
});
