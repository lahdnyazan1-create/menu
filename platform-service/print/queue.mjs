// ============================================================
//  طابور طباعة المطبخ الدائم (SQLite)
//  ------------------------------------------------------------
//  * حالات: queued/printing/printed/failed/cancelled.
//  * إعادة المحاولة تلقائية بعدّاد وتراجع أسّي، مع سجل خطأ.
//  * الطباعة الفيزيائية ليست exactly-once: انقطاع بعد الإرسال قد
//    يكرر الورقة. إعادة الطباعة اليدوية تظهر كتنبيه صريح للمستخدم.
// ============================================================
import crypto from 'node:crypto';
import { kitchenTicketText } from '../../js/ops/domain/kitchen-print.js';
import { printerForStation } from '../../js/ops/domain/printers.js';

function nowIso() { return new Date().toISOString(); }
function jobId() { return `pj_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`; }

function mapJob(row) {
    if (!row) return null;
    return {
        id: row.id,
        ticketId: row.ticket_id,
        ticketNumber: row.ticket_number,
        printerId: row.printer_id,
        printerType: row.printer_type,
        station: row.station,
        branchId: row.branch_id,
        kind: row.kind,
        status: row.status,
        attempts: Number(row.attempts) || 0,
        maxAttempts: Number(row.max_attempts) || 3,
        lastError: row.last_error || null,
        payload: row.payload,
        createdBy: row.created_by,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        lastAttemptAt: row.last_attempt_at,
        printedAt: row.printed_at,
        nextAttemptAt: row.next_attempt_at
    };
}

export function createPrintQueue({ db, tenantId = '' } = {}) {
    if (!db?.raw) throw new Error('print queue requires db.raw');
    const raw = db.raw;

    const insert = raw.prepare(`
        INSERT INTO kitchen_print_jobs(
            id, tenant_id, ticket_id, ticket_number, printer_id, printer_type, station, branch_id,
            kind, status, attempts, max_attempts, last_error, payload, idempotency_key, created_by,
            created_at, updated_at, next_attempt_at
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `);
    const byId = raw.prepare('SELECT * FROM kitchen_print_jobs WHERE id = ?');
    const byKey = raw.prepare('SELECT * FROM kitchen_print_jobs WHERE idempotency_key = ?');

    function insertJob({
        ticketId, ticketNumber = null, printerId, printerType, station = null, branchId = null,
        kind = 'print', payload, idempotencyKey, createdBy = 'system', maxAttempts = 3
    }) {
        const existing = byKey.get(idempotencyKey);
        if (existing) return { job: mapJob(existing), duplicate: true };
        const at = nowIso();
        const id = jobId();
        insert.run(
            id, String(tenantId || ''), String(ticketId), ticketNumber, String(printerId), String(printerType),
            station, branchId, kind, 'queued', 0, Math.max(1, Number(maxAttempts) || 3), null,
            String(payload), String(idempotencyKey), createdBy, at, at, at
        );
        return { job: mapJob(byId.get(id)), duplicate: false };
    }

    /**
     * إنشاء مهام الطباعة لتذاكر جديدة. لا يرمي أخطاء إلى مسار البيع:
     * المتصل يغلّفها fail-open. الطابعة الأساسية فقط لكل محطة.
     */
    function enqueueTickets(tickets = [], {
        printers = [], branchName = '', branchNames = null, tenantName = '', createdBy = 'system', kind = 'print'
    } = {}) {
        const jobs = [];
        for (const ticket of tickets) {
            const printer = printerForStation({ kitchenPrinters: printers }, ticket.station, ticket.branchId);
            if (!printer) continue;
            const seq = Math.max(1, Number(ticket.printSeq) || 1);
            const delta = ticket.lastAppend && Number(ticket.lastAppend.seq) === seq ? ticket.lastAppend : null;
            const cancelDelta = Boolean(delta?.items?.length)
                && delta.items.every(item => item.cancelled || item.change === 'cancelled');
            const printTicket = delta ? {
                ...ticket,
                number: `${ticket.number} • ${cancelDelta ? 'إلغاء' : `إضافة ${seq - 1}`}`,
                items: delta.items,
                notes: [ticket.notes, cancelDelta ? 'إلغاء أصناف' : 'إضافة أصناف'].filter(Boolean).join(' — ')
            } : ticket;
            const payload = kitchenTicketText(printTicket, {
                tenantName,
                branchName: branchNames?.[ticket.branchId] || branchName,
                width: printer.charsPerLine || 42
            });
            const idempotencyKey = `ticket:${ticket.id}:${seq}:${printer.id}:${kind}`;
            const result = insertJob({
                ticketId: ticket.id,
                ticketNumber: ticket.number || null,
                printerId: printer.id,
                printerType: printer.connectionType || 'network',
                station: ticket.station,
                branchId: ticket.branchId || null,
                kind,
                payload,
                idempotencyKey,
                createdBy
            });
            if (!result.duplicate) jobs.push(result.job);
        }
        if (jobs.length) {
            try {
                db.audit({ actor: createdBy, action: 'kitchen.print.enqueue', detail: `${jobs.length} مهمة` });
            } catch { /* fail-open */ }
        }
        return jobs;
    }

    function enqueueTest(printer, { createdBy = 'system', text = '' } = {}) {
        const payload = text || [
            'اختبار طابعة المطبخ',
            `الطابعة: ${printer.name}`,
            `المحطة: ${printer.station}`,
            `الوقت: ${new Date().toLocaleString('ar-PS', { hour12: false })}`,
            'إذا ظهرت هذه الورقة فالطباعة تعمل.',
            '', '', ''
        ].join('\n');
        return insertJob({
            ticketId: `test_${Date.now()}`,
            ticketNumber: 'TEST',
            printerId: printer.id,
            printerType: printer.connectionType || 'network',
            station: printer.station,
            branchId: printer.branchId,
            kind: 'test',
            payload,
            idempotencyKey: `test:${printer.id}:${Date.now()}:${crypto.randomUUID().slice(0, 8)}`,
            createdBy
        }).job;
    }

    function list({ status = null, branchId = null, branchIds = null, limit = 100, offset = 0 } = {}) {
        const capped = Math.max(1, Math.min(500, Number(limit) || 100));
        const skip = Math.max(0, Number(offset) || 0);
        const where = [];
        const args = [];
        if (status) { where.push('status = ?'); args.push(status); }
        if (branchId) {
            where.push('branch_id = ?'); args.push(String(branchId));
        } else if (Array.isArray(branchIds)) {
            // قائمة فروع مصرّح بها من السيرفر؛ [] تعني لا صفوف، لا «كل الفروع».
            if (!branchIds.length) return [];
            where.push(`branch_id IN (${branchIds.map(() => '?').join(', ')})`);
            args.push(...branchIds.map(String));
        }
        const rows = raw.prepare(`
            SELECT * FROM kitchen_print_jobs
            ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
            ORDER BY created_at DESC LIMIT ? OFFSET ?
        `).all(...args, capped, skip);
        return rows.map(mapJob);
    }

    function get(id) { return mapJob(byId.get(id)); }

    /** حجز مهمة واحدة للعامل؛ لا يلتقط طابعات المتصفح. */
    function claimNext({ now = nowIso() } = {}) {
        const row = raw.prepare(`
            SELECT * FROM kitchen_print_jobs
            WHERE status = 'queued'
              AND printer_type IN ('network','file')
              AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
            ORDER BY created_at ASC LIMIT 1
        `).get(now);
        if (!row) return null;
        const claimed = raw.prepare(`
            UPDATE kitchen_print_jobs SET status='printing', last_attempt_at=?, updated_at=?
            WHERE id=? AND status='queued'
        `).run(now, now, row.id);
        if (!claimed.changes) return null;
        return mapJob(byId.get(row.id));
    }

    function markPrinted(id, { at = nowIso() } = {}) {
        // لا نقلب مهمة أُلغيت أو طُبعت بالفعل إلى printed من عامل متأخر.
        raw.prepare(`
            UPDATE kitchen_print_jobs SET status='printed', printed_at=?, updated_at=?, last_error=NULL
            WHERE id=? AND status='printing'
        `).run(at, at, id);
        return get(id);
    }

    function markFailed(id, { error = 'PRINT_FAILED', at = nowIso(), baseDelayMs = 30000 } = {}) {
        const job = get(id);
        if (!job) return null;
        if (['printed', 'cancelled'].includes(job.status)) return job;
        const attempts = job.attempts + 1;
        const terminal = attempts >= job.maxAttempts;
        const next = terminal ? null : new Date(new Date(at).getTime() + baseDelayMs * Math.pow(2, attempts - 1)).toISOString();
        raw.prepare(`
            UPDATE kitchen_print_jobs
            SET status=?, attempts=?, last_error=?, updated_at=?, next_attempt_at=?
            WHERE id=?
        `).run(terminal ? 'failed' : 'queued', attempts, String(error).slice(0, 500), at, next, id);
        return get(id);
    }

    function retry(id, { by = 'manager', at = nowIso() } = {}) {
        const job = get(id);
        if (!job) throw Object.assign(new Error('مهمة الطباعة غير موجودة'), { status: 404 });
        if (job.status === 'printed') throw new Error('المهمة مطبوعة؛ استخدم إعادة الطباعة');
        if (job.status === 'printing') throw new Error('المهمة قيد الطباعة الآن');
        raw.prepare(`
            UPDATE kitchen_print_jobs
            SET status='queued', attempts=0, last_error=NULL, next_attempt_at=?, updated_at=?
            WHERE id=?
        `).run(at, at, id);
        db.audit({ actor: by, action: 'kitchen.print.retry', detail: id, meta: { ticketId: job.ticketId } });
        return get(id);
    }

    function cancel(id, { by = 'manager', at = nowIso() } = {}) {
        const job = get(id);
        if (!job) throw Object.assign(new Error('مهمة الطباعة غير موجودة'), { status: 404 });
        if (job.status === 'printed') throw new Error('لا يمكن إلغاء مهمة مطبوعة');
        raw.prepare(`UPDATE kitchen_print_jobs SET status='cancelled', updated_at=? WHERE id=?`).run(at, id);
        db.audit({ actor: by, action: 'kitchen.print.cancel', detail: id, meta: { ticketId: job.ticketId } });
        return get(id);
    }

    /** إعادة طباعة يدوية = مهمة جديدة، مع تنبيه أن الورقة قد تتكرر. */
    function reprint(id, { by = 'manager', at = nowIso() } = {}) {
        const job = get(id);
        if (!job) throw Object.assign(new Error('مهمة الطباعة غير موجودة'), { status: 404 });
        const created = insertJob({
            ticketId: job.ticketId,
            ticketNumber: job.ticketNumber,
            printerId: job.printerId,
            printerType: job.printerType,
            station: job.station,
            branchId: job.branchId,
            kind: 'reprint',
            payload: job.payload,
            idempotencyKey: `reprint:${job.id}:${at}:${crypto.randomUUID().slice(0, 8)}`,
            createdBy: by
        }).job;
        db.audit({ actor: by, action: 'kitchen.print.reprint', detail: `${job.id} → ${created.id}`, meta: { ticketId: job.ticketId } });
        return created;
    }

    function markBrowserPrinted(id, { by = 'client', at = nowIso() } = {}) {
        const job = get(id);
        if (!job) throw Object.assign(new Error('مهمة الطباعة غير موجودة'), { status: 404 });
        if (job.printerType !== 'browser') throw new Error('هذه المهمة ليست لطابعة متصفح');
        raw.prepare(`
            UPDATE kitchen_print_jobs SET status='printed', printed_at=?, updated_at=?, attempts=attempts+1
            WHERE id=?
        `).run(at, at, id);
        db.audit({ actor: by, action: 'kitchen.print.browser', detail: id, meta: { ticketId: job.ticketId } });
        return get(id);
    }

    /** بعد إعادة تشغيل الخدمة: أي مهمة عالقة في printing تُعاد للطابور. */
    function recoverStale({ now = nowIso() } = {}) {
        const result = raw.prepare(`
            UPDATE kitchen_print_jobs
            SET status='queued', last_error='RECOVERED_AFTER_RESTART', next_attempt_at=?, updated_at=?
            WHERE status='printing'
        `).run(now, now);
        return Number(result.changes) || 0;
    }

    /** إلغاء المهام المعلّقة لطابعة حُذفت — لا تبقى مهام معلقة بلا طابعة. */
    function cancelByPrinter(printerId, { by = 'manager', at = nowIso(), branchId = null } = {}) {
        // حصر الإلغاء بالفرع إن أُرسل، حتى لا تتأثر مهام فرع آخر بنفس معرّف الطابعة.
        const result = branchId
            ? raw.prepare(`
                UPDATE kitchen_print_jobs
                SET status='cancelled', last_error='PRINTER_DELETED', updated_at=?
                WHERE printer_id = ? AND branch_id = ? AND status IN ('queued','printing')
            `).run(at, String(printerId), String(branchId))
            : raw.prepare(`
                UPDATE kitchen_print_jobs
                SET status='cancelled', last_error='PRINTER_DELETED', updated_at=?
                WHERE printer_id = ? AND status IN ('queued','printing')
            `).run(at, String(printerId));
        const count = Number(result.changes) || 0;
        if (count) db.audit({ actor: by, action: 'kitchen.print.cancel_printer', detail: `${printerId} • ${count}` });
        return count;
    }

    function stats({ branchId = null, branchIds = null } = {}) {
        let rows;
        if (branchId) {
            rows = raw.prepare('SELECT status, COUNT(*) AS n FROM kitchen_print_jobs WHERE branch_id = ? GROUP BY status').all(String(branchId));
        } else if (Array.isArray(branchIds)) {
            if (!branchIds.length) return { queued: 0, printing: 0, printed: 0, failed: 0, cancelled: 0 };
            rows = raw.prepare(`SELECT status, COUNT(*) AS n FROM kitchen_print_jobs WHERE branch_id IN (${branchIds.map(() => '?').join(', ')}) GROUP BY status`).all(...branchIds.map(String));
        } else {
            rows = raw.prepare('SELECT status, COUNT(*) AS n FROM kitchen_print_jobs GROUP BY status').all();
        }
        const counts = { queued: 0, printing: 0, printed: 0, failed: 0, cancelled: 0 };
        for (const row of rows) counts[row.status] = Number(row.n);
        return counts;
    }

    return {
        enqueueTickets, enqueueTest, list, get, claimNext, markPrinted, markFailed,
        retry, cancel, cancelByPrinter, reprint, markBrowserPrinted, recoverStale, stats
    };
}
