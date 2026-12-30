import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { bootTenant, DEVICE_KEY } from './support/tenant-fixture.mjs';

const PASSWORD = 'branch-test-password-123';

async function createBranch(t, name, key) {
    const result = await t.call('POST', '/api/v1/branches', { name, idempotencyKey: key });
    assert.ok([200, 201].includes(result.status), JSON.stringify(result.body));
    return result.body.branch.id;
}

async function createPrinter(t, branchId, id, filePath) {
    const result = await t.call('POST', '/api/v1/kitchen/printers', {
        action: 'save', idempotencyKey: `printer-${id}`,
        printer: {
            id, name: id, branchId, station: 'grill',
            connectionType: 'file', host: filePath, port: 9100,
            charsPerLine: 42, active: true, isDefault: true
        }
    });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    return result.body.printer;
}

async function createUser(t, { email, role, branchIds }) {
    const result = await t.call('POST', '/api/users', {
        email, name: email, role, password: PASSWORD,
        ...(branchIds !== undefined ? { branchIds } : {})
    });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    return result.body.user;
}

async function readSse(url, token, lastEventId = 0, { trigger = null, waitMs = 700 } = {}) {
    const controller = new AbortController();
    const response = await fetch(url, {
        headers: {
            'x-device-key': DEVICE_KEY, 'x-lamsa-client': 'ops',
            authorization: `Bearer ${token}`,
            'last-event-id': String(lastEventId)
        },
        signal: controller.signal
    });
    if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        controller.abort();
        return { status: response.status, body, text: '' };
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let text = '';
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline && !text.includes('event: ready')) {
        const { value, done } = await reader.read();
        if (done) break;
        text += decoder.decode(value, { stream: true });
    }
    if (trigger) {
        await trigger();
        const until = Date.now() + waitMs;
        while (Date.now() < until) {
            const { value, done } = await reader.read();
            if (done) break;
            text += decoder.decode(value, { stream: true });
        }
    }
    controller.abort();
    return { status: response.status, text };
}

test('عزل الفروع على السيرفر: الطابعات ومهام الطباعة وإجراءاتها', async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'lamsa-branch-acl-'));
    const t = await bootTenant({ dataDir, serviceOptions: { autoStartPrint: false, cleanup: false } });
    try {
        const b1 = await createBranch(t, 'الفرع الأول', 'b-acl-key-1');
        const b2 = await createBranch(t, 'الفرع الثاني', 'b-acl-key-2');
        await createPrinter(t, b1, 'prn-b1', path.join(dataDir, 'b1.txt'));
        await createPrinter(t, b2, 'prn-b2', path.join(dataDir, 'b2.txt'));
        await createUser(t, { email: 'manager@example.com', role: 'manager', branchIds: [b1] });
        await createUser(t, { email: 'cashier@example.com', role: 'cashier', branchIds: null });

        // مالك: كل الفروع.
        const ownerList = await t.call('GET', '/api/v1/kitchen/printers');
        assert.equal(ownerList.status, 200);
        assert.equal(ownerList.body.branchScope.all, true);
        assert.equal(ownerList.body.printers.length, 2);

        // مدير مقيّد بفرع واحد: لا يرى طابعة الفرع الآخر ولا يستعلم عنه.
        const loginManager = await t.login('manager@example.com', PASSWORD);
        assert.equal(loginManager.status, 200, JSON.stringify(loginManager.body));
        assert.equal(loginManager.body.user.branchAccess.all, false);
        assert.deepEqual(loginManager.body.user.branchAccess.ids, [b1]);
        const scoped = await t.call('GET', '/api/v1/kitchen/printers');
        assert.equal(scoped.status, 200);
        assert.deepEqual(scoped.body.printers.map(printer => printer.id), ['prn-b1']);
        assert.equal(scoped.body.branchScope.all, false);
        const otherBranch = await t.call('GET', '/api/v1/kitchen/printers?branchId=' + encodeURIComponent(b2));
        assert.equal(otherBranch.status, 403);
        assert.equal(otherBranch.body.error, 'BRANCH_FORBIDDEN');

        // مهمة طباعة في فرع آخر لا تظهر ولا تُعاد/تُلغى/تُطبع من هذا المدير.
        await t.login();
        const testJob = await t.call('POST', '/api/v1/kitchen/printers', {
            action: 'test', id: 'prn-b2', branchId: b2
        });
        assert.equal(testJob.status, 200, JSON.stringify(testJob.body));
        const jobId = testJob.body.job.id;
        await t.login('manager@example.com', PASSWORD);
        const jobs = await t.call('GET', '/api/v1/kitchen/print-jobs?branchId=' + encodeURIComponent(b2));
        assert.equal(jobs.status, 403);
        for (const action of ['retry', 'cancel', 'reprint']) {
            const result = await t.call('POST', '/api/v1/kitchen/print-jobs', { action, id: jobId, branchId: b2 });
            assert.equal(result.status, 404, `${action}: ${JSON.stringify(result.body)}`);
            assert.equal(result.body.error, 'JOB_NOT_FOUND');
        }

        // حفظ/حذف طابعة في فرع آخر مرفوض، حتى لو أرسل العميل branchId صحيحاً.
        const saveOther = await t.call('POST', '/api/v1/kitchen/printers', {
            action: 'save', idempotencyKey: 'printer-b2-evil',
            printer: {
                id: 'prn-evil', name: 'evil', branchId: b2, station: 'grill',
                connectionType: 'file', host: path.join(dataDir, 'evil.txt'), port: 9100,
                charsPerLine: 42, active: true, isDefault: true
            }
        });
        assert.equal(saveOther.status, 403);
        assert.equal(saveOther.body.error, 'BRANCH_FORBIDDEN');
        const deleteOther = await t.call('POST', '/api/v1/kitchen/printers', { action: 'delete', id: 'prn-b2', branchId: b2 });
        assert.equal(deleteOther.status, 403);

        // مستخدم تشغيلي قديم بلا نطاق صريح: الفرع الأساسي فقط، لا «كل الفروع».
        await t.login('cashier@example.com', PASSWORD);
        const legacy = await t.call('GET', '/api/v1/kitchen/printers');
        assert.equal(legacy.status, 200);
        assert.equal(legacy.body.branchScope.all, false);
        assert.ok(legacy.body.branchScope.primary);
        assert.ok(legacy.body.printers.every(printer => printer.branchId === legacy.body.branchScope.primary));
        const otherBranchId = [b1, b2].find(id => id !== legacy.body.branchScope.primary);
        const legacyOther = await t.call('GET', '/api/v1/kitchen/printers?branchId=' + encodeURIComponent(otherBranchId));
        assert.equal(legacyOther.status, 403);
    } finally {
        await t.stop();
        rmSync(dataDir, { recursive: true, force: true });
    }
});

test('SSE: قناة all لا تتلقى kitchen، والصلاحية تُفحص قبل الإعادة', async () => {
    const t = await bootTenant({ serviceOptions: { autoStartPrint: false } });
    try {
        const b1 = await createBranch(t, 'فرع SSE', 'b-sse-key-1');
        const b2 = await createBranch(t, 'فرع آخر', 'b-sse-key-2');
        const tenantId = t.service.db().tenantId;
        t.service.eventLog().append({ tenantId, type: 'kitchen.ticket.created', branchId: b1, data: { secret: 'kitchen-b1' } });
        t.service.eventLog().append({ tenantId, type: 'kitchen.ticket.created', branchId: b2, data: { secret: 'kitchen-b2' } });
        t.service.eventLog().append({ tenantId, type: 'order.public.test', branchId: b1, data: { ok: true } });

        await createUser(t, { email: 'accountant@example.com', role: 'accountant', branchIds: [] });
        const deniedLogin = await t.login('accountant@example.com', PASSWORD);
        assert.equal(deniedLogin.status, 200);
        // محاسب بلا kitchen.view: رفض القناة قبل كتابة أي رأس SSE.
        const denied = await fetch(`${t.base}/api/v1/events?channels=kitchen`, {
            headers: {
                'x-device-key': DEVICE_KEY, 'x-lamsa-client': 'ops',
                authorization: `Bearer ${t.token}`
            }
        });
        assert.equal(denied.status, 403);
        assert.equal((await denied.json()).error, 'PERMISSION_DENIED');

        // قناة all (كمالك) لا تعيد ولا تبث أحداث المطبخ.
        await t.login();
        const all = await readSse(`${t.base}/api/v1/events?channels=all`, t.token);
        assert.equal(all.status, 200);
        assert.match(all.text, /event: ready/);
        assert.doesNotMatch(all.text, /event: kitchen\./);
        assert.doesNotMatch(all.text, /kitchen-b1|kitchen-b2/);
        assert.match(all.text, /event: order\.public\.test/);

        // قناة kitchen تعيد أحداث المطبخ فقط، ولا تعيد الأحداث العامة.
        const kitchen = await readSse(`${t.base}/api/v1/events?channels=kitchen`, t.token);
        assert.equal(kitchen.status, 200);
        assert.match(kitchen.text, /event: kitchen\.ticket\.created/);
        assert.doesNotMatch(kitchen.text, /event: order\.public\.test/);
    } finally { await t.stop(); }
});

test('SSE: نطاق الفرع يُفرض على البث والإعادة', async () => {
    const t = await bootTenant({ serviceOptions: { autoStartPrint: false } });
    try {
        const b1 = await createBranch(t, 'الفرع أ', 'b-sse-b1');
        const b2 = await createBranch(t, 'الفرع ب', 'b-sse-b2');
        const tenantId = t.service.db().tenantId;
        t.service.eventLog().append({ tenantId, type: 'sale.created', branchId: b1, data: { marker: 'b1-event' } });
        t.service.eventLog().append({ tenantId, type: 'sale.created', branchId: b2, data: { marker: 'b2-event' } });
        await createUser(t, { email: 'manager-b1@example.com', role: 'manager', branchIds: [b1] });
        await t.login('manager-b1@example.com', PASSWORD);

        const other = await fetch(`${t.base}/api/v1/events?channels=all&branchId=${encodeURIComponent(b2)}`, {
            headers: {
                'x-device-key': DEVICE_KEY, 'x-lamsa-client': 'ops',
                authorization: `Bearer ${t.token}`
            }
        });
        assert.equal(other.status, 403);
        assert.equal((await other.json()).error, 'BRANCH_FORBIDDEN');

        const scoped = await readSse(`${t.base}/api/v1/events?channels=all`, t.token);
        assert.equal(scoped.status, 200);
        assert.match(scoped.text, /b1-event/);
        assert.doesNotMatch(scoped.text, /b2-event/);
        assert.match(scoped.text, new RegExp(`"branchId":"${b1}"`));
    } finally { await t.stop(); }
});
