import test from 'node:test';
import assert from 'node:assert/strict';
import { bootTenant } from './support/tenant-fixture.mjs';

const PHONE = '0599-123-456';

async function seed(t, tag = 'a', count = 3) {
    const ops = [];
    for (let i = 0; i < count; i += 1) {
        ops.push({ type: 'set', store: 'customers', id: `${tag}-c${i}`, payload: { name: `عميل ${tag} ${i}`, phone: PHONE } });
    }
    const result = await t.call('POST', '/api/commit', { idempotencyKey: `seed-${tag}-${Date.now()}`, ops });
    assert.equal(result.status, 200, JSON.stringify(result.body));
}

async function addUser(t, { email, role }) {
    const created = await t.call('POST', '/api/users', { name: email, email, role, password: 'user-pass-1234' });
    assert.ok([200, 201].includes(created.status), JSON.stringify(created.body));
    const login = await t.rawCall('POST', '/api/auth/login', { email, password: 'user-pass-1234' });
    assert.ok(login.body.token, JSON.stringify(login.body));
    return login.body.token;
}

test('sync: settings.view وحدها لا تكفي لقراءة العمليات المعلّقة', async () => {
    const t = await bootTenant();
    try {
        await seed(t);
        const accountantToken = await addUser(t, { email: 'acc-sync@example.com', role: 'accountant' }); // settings.view فقط
        const cashierToken = await addUser(t, { email: 'cash-sync@example.com', role: 'cashier' });
        t.setToken(accountantToken);
        const denied = await t.call('GET', '/api/ops/pending');
        assert.equal(denied.status, 403);
        assert.equal(denied.body.error, 'PERMISSION_DENIED');
        t.setToken(cashierToken);
        assert.equal((await t.call('GET', '/api/ops/pending')).status, 403);
        assert.equal((await t.call('POST', '/api/ops/ack', { keys: ['x'] })).status, 403);
    } finally { await t.stop(); }
});

test('sync: البيانات الوصفية فقط افتراضياً بلا حمولات أو هاتف/مبالغ', async () => {
    const t = await bootTenant();
    try {
        await seed(t, 'meta', 2);
        const response = await t.call('GET', '/api/ops/pending?limit=50');
        assert.equal(response.status, 200);
        assert.equal(response.body.view, 'metadata');
        assert.equal(response.body.redacted, true);
        assert.ok(response.body.ops.length >= 2);
        const raw = JSON.stringify(response.body);
        assert.equal(raw.includes(PHONE), false, 'لا يُسرَّب هاتف العميل');
        assert.equal(raw.includes('"payload"'), false, 'لا توجد حمولات');
        for (const op of response.body.ops) {
            assert.equal(op.payload, undefined);
            assert.equal(typeof op.store, 'string');
            assert.equal(typeof op.id, 'string');
            assert.equal(typeof op.hasPayload, 'boolean');
        }
    } finally { await t.stop(); }
});

test('sync: sync.manage يكشف الحمولات ويُسجّل تدقيقاً بلا كشف المحتوى', async () => {
    const t = await bootTenant();
    try {
        await seed(t, 'full', 1);
        const managerToken = await addUser(t, { email: 'mgr-sync@example.com', role: 'manager' });
        t.setToken(managerToken);
        const meta = await t.call('GET', '/api/ops/pending?limit=50');
        assert.equal(meta.status, 200, 'المدير يرى البيانات الوصفية');
        const full = await t.call('GET', '/api/ops/pending?limit=50&view=payload');
        assert.equal(full.status, 200, JSON.stringify(full.body));
        assert.equal(full.body.redacted, false);
        assert.ok(full.body.ops.some(op => op.payload?.phone === PHONE));

        const audit = t.service.db().listAudit({ limit: 20 });
        const entry = audit.find(item => item.action === 'sync.payload.view');
        assert.ok(entry);
        assert.equal(entry.actor, 'mgr-sync@example.com');
        assert.equal(JSON.stringify(entry).includes(PHONE), false);
    } finally { await t.stop(); }
});

test('sync: الصفحات متقدمة بلا تكرار أو فقدان', async () => {
    const t = await bootTenant();
    try {
        await seed(t, 'page', 5);
        const seen = [];
        let cursor = 0;
        for (let page = 0; page < 10; page += 1) {
            const response = await t.call('GET', `/api/ops/pending?limit=2&cursor=${cursor}`);
            assert.equal(response.status, 200);
            seen.push(...response.body.ops.map(op => op.key));
            cursor = response.body.nextCursor;
            if (!response.body.hasMore) break;
        }
        assert.equal(seen.length, 5);
        assert.equal(new Set(seen).size, 5);
    } finally { await t.stop(); }
});

test('sync: ACK مصرّح ومُدقَّق ويُزيل العمليات من القائمة', async () => {
    const t = await bootTenant();
    try {
        await seed(t, 'ack', 2);
        const before = await t.call('GET', '/api/ops/pending?limit=50');
        const keys = before.body.ops.map(op => op.key);
        const managerToken = await addUser(t, { email: 'ack-mgr@example.com', role: 'manager' });
        t.setToken(managerToken);
        const ack = await t.call('POST', '/api/ops/ack', { keys });
        assert.equal(ack.status, 200);
        assert.equal(ack.body.updated, keys.length);
        const after = await t.call('GET', '/api/ops/pending?limit=50');
        assert.equal(after.body.ops.length, 0);
        const audit = t.service.db().listAudit({ limit: 20 }).find(item => item.action === 'sync.ack');
        assert.ok(audit);
        assert.equal(audit.meta.updated, keys.length);
        assert.equal(JSON.stringify(audit).includes(keys[0]), false, 'لا تُسجَّل المفاتيح');
    } finally { await t.stop(); }
});

test('sync: مدخلات الصفحة والوضع غير الصالحة تُرفض', async () => {
    const t = await bootTenant();
    try {
        await seed(t, 'bad', 1);
        for (const route of [
            '/api/ops/pending?limit=0', '/api/ops/pending?limit=1001', '/api/ops/pending?limit=abc',
            '/api/ops/pending?cursor=-1', '/api/ops/pending?cursor=abc', '/api/ops/pending?view=raw'
        ]) {
            const response = await t.call('GET', route);
            assert.equal(response.status, 400, route);
        }
        const badAck = await t.call('POST', '/api/ops/ack', { keys: 'nope' });
        assert.equal(badAck.status, 400);
        assert.equal(badAck.body.error, 'INVALID_KEYS');
    } finally { await t.stop(); }
});

test('sync: عزل المستأجرين — لا تُرى عمليات مطعم آخر', async () => {
    const a = await bootTenant({ tenantId: 'tenant-sync-a' });
    const b = await bootTenant({ tenantId: 'tenant-sync-b' });
    try {
        await seed(a, 'only-a', 2);
        await seed(b, 'only-b', 1);
        const aOps = await a.call('GET', '/api/ops/pending?limit=50');
        const bOps = await b.call('GET', '/api/ops/pending?limit=50');
        assert.ok(aOps.body.ops.length > 0);
        assert.ok(bOps.body.ops.length > 0);
        assert.equal(JSON.stringify(aOps.body).includes('only-b'), false);
        assert.equal(JSON.stringify(bOps.body).includes('only-a'), false);
        assert.equal(aOps.body.ops.every(op => op.store !== '_commit'), true);
    } finally { await a.stop(); await b.stop(); }
});
