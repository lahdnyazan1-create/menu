// ============================================================
//  عامل طابور الطباعة — يسحب مهمة واحدة في كل دورة
//  ------------------------------------------------------------
//  fail-open: أي خطأ طباعة يُسجّل على المهمة ولا يصل إلى البيع.
// ============================================================

export function createPrintWorker({
    queue,
    getPrinters,
    adapter,
    intervalMs = 3000,
    onJob = null,
    baseDelayMs = 30000
} = {}) {
    let timer = null;
    let running = false;
    let stopped = true;
    let lastRun = null;

    async function runOnce() {
        if (running) return { skipped: true };
        running = true;
        const processed = [];
        try {
            let job = null;
            while ((job = queue.claimNext())) {
                try {
                    const printers = typeof getPrinters === 'function' ? await getPrinters() : (getPrinters || []);
                    const printer = (printers || []).find(entry => entry.id === job.printerId);
                    if (!printer) {
                        queue.markFailed(job.id, { error: 'PRINTER_NOT_FOUND', baseDelayMs });
                        processed.push({ id: job.id, ok: false, error: 'PRINTER_NOT_FOUND' });
                        continue;
                    }
                    await adapter.print(job, printer);
                    const done = queue.markPrinted(job.id);
                    const confirmed = done?.status === 'printed';
                    processed.push({ id: job.id, ok: confirmed, ...(confirmed ? {} : { error: 'JOB_NOT_PRINTED' }) });
                    // استدعاء الإشعار لا ينتمي إلى نتيجة الطباعة: لو رمى
                    // خطأً فلا يجوز تحويل مهمة مطبوعة إلى failed/queued.
                    try { onJob?.({ job: done, ok: confirmed }); } catch { /* لا يفشل الطباعة */ }
                } catch (error) {
                    const failed = queue.markFailed(job.id, {
                        error: error?.message || 'PRINT_FAILED',
                        baseDelayMs
                    });
                    processed.push({ id: job.id, ok: false, error: error?.message || 'PRINT_FAILED' });
                    try { onJob?.({ job: failed, ok: false, error }); } catch { /* لا يفشل الطباعة */ }
                }
            }
            lastRun = { at: new Date().toISOString(), processed: processed.length };
            return { ok: true, processed };
        }finally {
            running = false;
        }
    }

    function start() {
        if (!stopped) return;
        stopped = false;
        timer = setInterval(() => { runOnce().catch(error => console.warn('[print] worker', error?.message)); }, intervalMs);
        timer.unref?.();
        runOnce().catch(error => console.warn('[print] worker', error?.message));
    }

    function stop() {
        stopped = true;
        if (timer) clearInterval(timer);
        timer = null;
    }

    return { runOnce, start, stop, lastRun: () => lastRun };
}
