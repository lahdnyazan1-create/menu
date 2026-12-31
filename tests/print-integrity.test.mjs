import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { bootTenant } from './support/tenant-fixture.mjs';
import { createPrintWorker } from '../platform-service/print/worker.mjs';

test('طباعة: لا يعمل عاملان على المهمة نفسها، والحجز ذرّي', async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'lamsa-print-integrity-'));
    const t = await bootTenant({ dataDir, serviceOptions: { autoStartPrint: false, cleanup: false } });
    try {
        const branch = await t.call('POST', '/api/v1/branches', { name: 'فرع', idempotencyKey: 'print-branch-key' });
        const branchId = branch.body.branch.id;
        const printer = await t.call('POST', '/api/v1/kitchen/printers', {
            action: 'save', idempotencyKey: 'print-printer-key',
            printer: {
                id: 'prn-integrity', name: 'طابعة', branchId, station: 'grill',
                connectionType: 'file', host: path.join(dataDir, 'out.txt'), port: 9100,
                charsPerLine: 42, active: true, isDefault: true
            }
        });
        assert.equal(printer.status, 200, JSON.stringify(printer.body));
        const testJob = await t.call('POST', '/api/v1/kitchen/printers', { action: 'test', id: 'prn-integrity' });
        assert.equal(testJob.status, 200, JSON.stringify(testJob.body));
        const jobId = testJob.body.job.id;

        const queue = t.service.printQueue();
        const first = queue.claimNext();
        assert.equal(first.id, jobId);
        assert.equal(first.status, 'printing');
        assert.equal(queue.claimNext(), null, 'لا يلتقط عامل ثانٍ المهمة نفسها');

        // إلغاء أثناء الطباعة ثم وصول تأكيد متأخر لا يحوّلها إلى printed.
        assert.equal(queue.cancel(jobId, { by: 'test' }).status, 'cancelled');
        assert.equal(queue.markPrinted(jobId).status, 'cancelled');

        // حذف الطابعة يلغي المهام المعلّقة ولا يتركها معلّقة بلا طابعة.
        const second = await t.call('POST', '/api/v1/kitchen/printers', { action: 'test', id: 'prn-integrity' });
        const pendingId = second.body.job.id;
        const del = await t.call('POST', '/api/v1/kitchen/printers', { action: 'delete', id: 'prn-integrity' });
        assert.equal(del.status, 200, JSON.stringify(del.body));
        assert.equal(del.body.cancelledJobs, 1);
        assert.equal(queue.get(pendingId).status, 'cancelled');

        // المهمة المطبوعة لا تُعاد إلى queued/failed بسبب خطأ في مستمع الإشعار.
        const printedId = second.body.job.id;
        const printed = queue.get(printedId);
        assert.equal(printed.status, 'cancelled');
        const fake = {
            status: 'queued',
            claimNext() {
                if (this.status !== 'queued') return null;
                this.status = 'printing';
                return { id: 'j1', printerId: 'p1' };
            },
            markPrinted() { this.status = 'printed'; return { id: 'j1', status: 'printed' }; },
            markFailed() { this.status = 'failed'; return { id: 'j1', status: 'failed' }; }
        };
        const worker = createPrintWorker({
            queue: fake,
            getPrinters: () => [{ id: 'p1' }],
            adapter: { print: async () => {} },
            onJob: () => { throw new Error('listener boom'); }
        });
        const run = await worker.runOnce();
        assert.equal(run.processed[0].ok, true);
        assert.equal(fake.status, 'printed', 'خطأ الإشعار لا يقلب نجاح الطباعة إلى فشل');
    } finally {
        await t.stop();
        rmSync(dataDir, { recursive: true, force: true });
    }
});
