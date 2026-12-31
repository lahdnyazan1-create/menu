import test from 'node:test';
import assert from 'node:assert/strict';
import { bootTenant, tenantConfig, DEVICE_KEY } from './support/tenant-fixture.mjs';

const CLIENT = { 'x-lamsa-client': 'ops' };

async function callWith(base, key, method, route, body, headers = {}) {
    const response = await fetch(base + route, {
        method,
        headers: { 'content-type': 'application/json', 'x-device-key': key, ...CLIENT, ...headers },
        body: body === undefined ? undefined : JSON.stringify(body)
    });
    return { status: response.status, body: await response.json().catch(() => ({})) };
}

async function loginWith(base, key, email, password) {
    return callWith(base, key, 'POST', '/api/auth/login', { email, password });
}

test('أجهزة: القائمة تُظهر الجهاز الحالي وآخر اتصال وإصدار التطبيق', async () => {
    const t = await bootTenant({ serviceOptions: { allowedOrigins: '' } });
    try {
        const list = await t.call('GET', '/api/devices');
        assert.equal(list.status, 200);
        assert.equal(list.body.devices.length, 1);
        assert.equal(list.body.currentId, list.body.devices[0].id);
        assert.equal(list.body.devices[0].status, 'active');
        assert.equal(list.body.devices[0].appVersion, '1.1.0');
        assert.ok(list.body.devices[0].lastSeenAt, 'آخر اتصال غير مسجل');
        assert.equal(list.body.devices[0].keyHash, undefined, 'لا يجوز كشف بصمة المفتاح');
        assert.equal(list.body.limit, 6);
        assert.equal(list.body.remaining, 5);
        assert.equal(list.body.tenantId, t.service.db().tenantId);
        assert.ok(list.body.installationId);
        assert.ok(['active', 'grace'].includes(list.body.license.state));
        assert.equal(list.body.registration, null, 'لا تسجيل سحابي في الاختبار');
        assert.ok(Array.isArray(list.body.history));
    } finally { await t.stop(); }
});

test('أجهزة: حد الباقة يُفرض عند إنشاء جهاز جديد', async () => {
    const config = tenantConfig({ tenantId: 'test-restaurant', limits: { devices: 2 } });
    const t = await bootTenant({ config });
    try {
        const first = await t.call('POST', '/api/devices', { name: 'كاشير 2' });
        assert.equal(first.status, 201);
        assert.ok(first.body.deviceKey.length > 30, 'المفتاح يجب أن يكون طويلاً وعشوائياً');
        assert.equal(first.body.device.id.startsWith('dev-'), true);
        assert.equal(first.body.device.keyHint, first.body.deviceKey.slice(-4));

        const second = await t.call('POST', '/api/devices', { name: 'كاشير 3' });
        assert.equal(second.status, 409);
        assert.equal(second.body.error, 'LIMIT_EXCEEDED');
        assert.equal(second.body.resource, 'devices');
        assert.equal(second.body.limit, 2);
    } finally { await t.stop(); }
});

test('أجهزة: مفتاح الجهاز الجديد يعمل، ولا يمكن تزوير جلسة جهاز على جهاز آخر', async () => {
    const t = await bootTenant();
    try {
        const created = await t.call('POST', '/api/devices', { name: 'جهاز الكاشير' });
        const key = created.body.deviceKey;

        const login = await loginWith(t.base, key, 'owner@example.com', 'owner-test-password-123');
        assert.equal(login.status, 200);
        assert.ok(login.body.token);

        const own = await callWith(t.base, key, 'GET', '/api/me', undefined, { authorization: `Bearer ${login.body.token}` });
        assert.equal(own.status, 200);

        // نفس الرمز مع مفتاح جهاز آخر → مرفوض (الجلسة مربوطة بالجهاز)
        const stolen = await t.call('GET', '/api/me', undefined, { authorization: `Bearer ${login.body.token}` });
        assert.equal(stolen.status, 401);
        assert.equal(stolen.body.error, 'SESSION_EXPIRED');
    } finally { await t.stop(); }
});

test('أجهزة: الإلغاء يمنع إعادة الاتصال فوراً ويُبقي السجل للتدقيق', async () => {
    const t = await bootTenant();
    try {
        const created = await t.call('POST', '/api/devices', { name: 'جهاز مسروق' });
        const id = created.body.device.id;
        const key = created.body.deviceKey;
        assert.equal((await loginWith(t.base, key, 'owner@example.com', 'owner-test-password-123')).status, 200);

        const revoked = await t.call('PATCH', '/api/devices', { id, revoke: true, reason: 'فُقد الجهاز' });
        assert.equal(revoked.status, 200);
        assert.equal(revoked.body.device.status, 'revoked');
        assert.equal(revoked.body.device.revokedReason, 'فُقد الجهاز');

        const blocked = await callWith(t.base, key, 'GET', '/api/state');
        assert.equal(blocked.status, 403);
        assert.equal(blocked.body.error, 'DEVICE_REVOKED');

        const list = await t.call('GET', '/api/devices');
        const entry = list.body.devices.find(device => device.id === id);
        assert.equal(entry.status, 'revoked');
        assert.equal(entry.revokedReason, 'فُقد الجهاز');
        assert.equal(list.body.activeCount, 1);
        assert.ok(list.body.history.some(item => item.action === 'device.revoke' && item.detail === id), 'سجل الإلغاء محفوظ');

        // إعادة التفعيل تعيد قبول المفتاح نفسه وتُسجّل الإجراء.
        const reactivated = await t.call('PATCH', '/api/devices', { id, reactivate: true });
        assert.equal(reactivated.status, 200, JSON.stringify(reactivated.body));
        assert.equal(reactivated.body.device.status, 'active');
        assert.equal(reactivated.body.device.revokedReason, null);
        const accepted = await callWith(t.base, key, 'GET', '/api/state');
        assert.equal(accepted.status, 401, 'المفتاح عاد مقبولاً لكن بلا جلسة');
        assert.notEqual(accepted.body.error, 'DEVICE_REVOKED');
        const again = await t.call('PATCH', '/api/devices', { id, reactivate: true });
        assert.equal(again.body.duplicate, true);
    } finally { await t.stop(); }
});

test('أجهزة: لا يمكن إلغاء الجهاز الحالي، والتدوير يبطل المفتاح القديم', async () => {
    const t = await bootTenant();
    try {
        const current = await t.call('GET', '/api/devices');
        const currentId = current.body.currentId;

        const selfRevoke = await t.call('PATCH', '/api/devices', { id: currentId, revoke: true });
        assert.equal(selfRevoke.status, 403);
        assert.equal(selfRevoke.body.error, 'CURRENT_DEVICE');

        const rotated = await t.call('POST', '/api/devices/rotate', {});
        assert.equal(rotated.status, 200);
        assert.notEqual(rotated.body.deviceKey, DEVICE_KEY);
        assert.equal(rotated.body.device.keyHint, rotated.body.deviceKey.slice(-4));
        assert.ok(rotated.body.token, 'يجب إصدار جلسة جديدة بعد التدوير');

        const oldKey = await callWith(t.base, DEVICE_KEY, 'GET', '/api/state');
        assert.equal(oldKey.status, 401);

        // الرمز القديم أُبطل أيضاً (إصدار مفتاح الجهاز تغيّر)
        const oldSession = await callWith(t.base, rotated.body.deviceKey, 'GET', '/api/state', undefined,
            { authorization: `Bearer ${t.token}` });
        assert.equal(oldSession.status, 401);
        assert.equal(oldSession.body.error, 'SESSION_EXPIRED');

        const newSession = await callWith(t.base, rotated.body.deviceKey, 'GET', '/api/state', undefined,
            { authorization: `Bearer ${rotated.body.token}` });
        assert.equal(newSession.status, 200);
    } finally { await t.stop(); }
});

test('أجهزة: تغيير كلمة المرور يبطل الجلسات القديمة ويعطي جلسة جديدة', async () => {
    const t = await bootTenant();
    try {
        const before = t.token;
        const changed = await t.call('POST', '/api/auth/password', {
            currentPassword: 'owner-test-password-123',
            newPassword: 'new-owner-password-456'
        });
        assert.equal(changed.status, 200);
        assert.ok(changed.body.token);

        const oldToken = await t.call('GET', '/api/me', undefined, { authorization: `Bearer ${before}` });
        assert.equal(oldToken.status, 401);
        assert.equal(oldToken.body.error, 'SESSION_EXPIRED');

        const fresh = await t.call('GET', '/api/me', undefined, { authorization: `Bearer ${changed.body.token}` });
        assert.equal(fresh.status, 200);

        const oldPassword = await loginWith(t.base, DEVICE_KEY, 'owner@example.com', 'owner-test-password-123');
        assert.equal(oldPassword.status, 401);
    } finally { await t.stop(); }
});
