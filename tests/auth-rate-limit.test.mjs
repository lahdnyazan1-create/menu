import test from 'node:test';
import assert from 'node:assert/strict';
import { bootTenant } from './support/tenant-fixture.mjs';

const attempt = (t, email, password = 'wrong-password-1') =>
    t.rawCall('POST', '/api/auth/login', { email, password });

test('auth limits: القفل بعد الحد، ويُرفض حتى مع كلمة مرور صحيحة', async () => {
    const t = await bootTenant({
        serviceOptions: { loginMaxAttempts: 3, loginIpMaxAttempts: 100, loginWindowMs: 60000 }
    });
    try {
        assert.equal((await attempt(t, 'owner@example.com')).status, 401);
        assert.equal((await attempt(t, 'owner@example.com')).status, 401);
        assert.equal((await attempt(t, 'owner@example.com')).status, 401);
        const blocked = await attempt(t, 'owner@example.com', 'owner-test-password-123');
        assert.equal(blocked.status, 429);
        assert.equal(blocked.body.error, 'TOO_MANY_ATTEMPTS');
    } finally { await t.stop(); }
});

test('auth limits: تغيير البريد لا يتجاوز حد الـIP', async () => {
    const t = await bootTenant({
        serviceOptions: { loginMaxAttempts: 100, loginIpMaxAttempts: 3, loginIpWindowMs: 60000 }
    });
    try {
        assert.equal((await attempt(t, 'a@example.com')).status, 401);
        assert.equal((await attempt(t, 'b@example.com')).status, 401);
        assert.equal((await attempt(t, 'c@example.com')).status, 401);
        const blocked = await attempt(t, 'd@example.com');
        assert.equal(blocked.status, 429);
    } finally { await t.stop(); }
});

test('auth limits: القفل يبقى بعد إعادة تشغيل الخدمة', async () => {
    const first = await bootTenant({
        cleanup: false,
        serviceOptions: { loginMaxAttempts: 2, loginIpMaxAttempts: 100, loginWindowMs: 60000 }
    });
    const dataDir = first.dataDir;
    try {
        assert.equal((await attempt(first, 'owner@example.com')).status, 401);
        assert.equal((await attempt(first, 'owner@example.com')).status, 401);
        assert.equal((await attempt(first, 'owner@example.com')).status, 429);
    } finally { await first.stop(); }

    const second = await bootTenant({
        dataDir,
        cleanup: true,
        serviceOptions: { loginMaxAttempts: 2, loginIpMaxAttempts: 100, loginWindowMs: 60000 }
    });
    try {
        const blocked = await attempt(second, 'owner@example.com', 'owner-test-password-123');
        assert.equal(blocked.status, 429, 'العدّاد محفوظ في SQLite لا في الذاكرة');
    } finally { await second.stop(); }
});

test('auth limits: النافذة تنتهي ويُسمح بالدخول، والنجاح يصفّر العدّاد', async () => {
    const t = await bootTenant({
        serviceOptions: { loginMaxAttempts: 3, loginIpMaxAttempts: 100, loginWindowMs: 250 }
    });
    try {
        assert.equal((await attempt(t, 'owner@example.com')).status, 401);
        assert.equal((await attempt(t, 'owner@example.com')).status, 401);
        assert.equal((await attempt(t, 'owner@example.com')).status, 401);
        assert.equal((await attempt(t, 'owner@example.com')).status, 429);
        await new Promise(resolve => setTimeout(resolve, 320));
        const good = await t.login();
        assert.equal(good.status, 200, 'النافذة انتهت والعدّاد أُعيد');
        assert.equal((await attempt(t, 'owner@example.com')).status, 401, 'النجاح صفّر العدّاد');
    } finally { await t.stop(); }
});

test('auth limits: جدول المحاولات محدود الحجم ولا ينمو بلا سقف', async () => {
    const t = await bootTenant();
    try {
        for (let i = 0; i < 40; i += 1) {
            t.service.db().hitRateLimit({
                scope: 'test-bounded',
                identifier: `id-${i}`,
                windowMs: 60000,
                max: 5,
                maxKeys: 10
            });
        }
        assert.ok(t.service.db().countRateLimits() <= 10);
    } finally { await t.stop(); }
});
