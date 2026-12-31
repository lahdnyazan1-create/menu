// ============================================================
//  إدارة الطباعة — محطات، طابعات، ربط، طابور وأخطاء
//  ------------------------------------------------------------
//  منفصلة عن KDS: KDS يعمل، وهذا مكان الإعداد والتشخيص.
// ============================================================
import { DEFAULT_KITCHEN_STATIONS } from '../../domain/tables.js';
import { kitchenStations } from '../../domain/kitchen.js';
import { PRINTER_TYPES } from '../../domain/printers.js';
import { kitchenTicketHtml } from '../../domain/kitchen-print.js';
import { kpiCard, panel, button, badge, esc, num, emptyState, field } from '../components.js';
import { bindActs } from '../dom.js';

const STATUS_TONE = { queued: 'warn', printing: 'info', printed: 'ok', failed: 'danger', cancelled: 'default' };
const STATUS_LABEL = { queued: 'في الانتظار', printing: 'قيد الطباعة', printed: 'تمت', failed: 'فشلت', cancelled: 'ملغاة' };

function ask(message) {
    return typeof window !== 'undefined' && typeof window.confirm === 'function' ? window.confirm(message) : true;
}

function openPrinterModal(ctx, printer = null) {
    const branches = ctx.state.branches || [];
    const stations = kitchenStations(ctx.state, { branchId: ctx.branchId === 'all' ? null : ctx.branchId, includeInactive: true });
    const value = printer || {
        name: '', branchId: ctx.branchId !== 'all' ? ctx.branchId : (branches[0]?.id || ''),
        station: stations[0]?.id || '', connectionType: 'network', host: '', port: 9100,
        charsPerLine: 42, active: true, isDefault: true
    };
    const body = `<div class="form-grid">
        ${field({ label: 'اسم الطابعة', name: 'name', value: value.name, required: true, placeholder: 'طابعة المشاوي' })}
        <label class="field"><span class="field-label">الفرع</span>
            <select name="branchId">${branches.map(branch => `<option value="${esc(branch.id)}" ${branch.id === value.branchId ? 'selected' : ''}>${esc(branch.name)}</option>`).join('')}</select>
        </label>
        <label class="field"><span class="field-label">المحطة المرتبطة</span>
            <select name="station">${stations.map(station => `<option value="${esc(station.id)}" ${station.id === value.station ? 'selected' : ''}>${esc(station.name)}</option>`).join('')}</select>
        </label>
        <label class="field"><span class="field-label">نوع الاتصال</span>
            <select name="connectionType">${Object.entries(PRINTER_TYPES).map(([id, label]) => `<option value="${id}" ${id === value.connectionType ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select>
        </label>
        ${field({ label: 'العنوان / المسار / اسم الطابعة', name: 'host', value: value.host || '', hint: 'IP للشبكة، مسار ملف، أو اسم الطابعة في نظام سطح المكتب', dir: 'ltr' })}
        ${field({ label: 'المنفذ', name: 'port', type: 'number', value: String(value.port || 9100), min: 1, max: 65535 })}
        ${field({ label: 'عدد الحروف بالسطر', name: 'charsPerLine', type: 'number', value: String(value.charsPerLine || 42), min: 32, max: 64 })}
        <label class="field"><span class="field-label">الحالة</span>
            <label class="row" style="gap:8px"><input type="checkbox" name="active" ${value.active !== false ? 'checked' : ''}> فعّالة</label>
        </label>
    </div>
    <div class="notice">الطباعة الشبكية ترسل ESC/POS مباشرة. «طابعة النظام» تستخدم طابور ويندوز/CUPS وتعمل في نسخة سطح المكتب فقط. طابعة المتصفح تبقى في الطابور حتى يطبعها موظف من هذه الشاشة. إعادة الطباعة قد تكرر الورقة.</div>`;
    ctx.app.openModal({
        title: printer ? `تعديل ${printer.name}` : 'طابعة مطبخ جديدة',
        size: 'wide',
        body,
        footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="save">حفظ</button>`,
        onMount(root) {
            bindActs(root, {
                save: async () => {
                    const read = name => root.querySelector(`[name=${name}]`)?.value ?? '';
                    const payload = {
                        ...(printer ? { id: printer.id, createdAt: printer.createdAt, isDefault: printer.isDefault } : {}),
                        name: read('name').trim(),
                        branchId: read('branchId'),
                        station: read('station'),
                        connectionType: read('connectionType'),
                        host: read('host').trim(),
                        port: Number(read('port')),
                        charsPerLine: Number(read('charsPerLine')),
                        active: root.querySelector('[name=active]')?.checked !== false
                    };
                    if (!payload.name) return ctx.app.toast('اسم الطابعة مطلوب', 'warn');
                    const saved = await ctx.actions.saveKitchenPrinter(payload);
                    if (saved) ctx.app.closeModal();
                }
            });
        }
    });
}

function openStationsModal(ctx) {
    const stations = kitchenStations(ctx.state, { branchId: ctx.branchId === 'all' ? null : ctx.branchId, includeInactive: true });
    ctx.app.openModal({
        title: 'محطات المطبخ',
        size: 'wide',
        body: `<div class="notice">المعرّف ثابت ويُستخدم في ربط الأصناف والطابعات (مثال: hot، cold، grill). تعطيل المحطة يخفيها من شاشة المطبخ ولا يمنع طباعتها إن كانت طابعة نشطة.</div>
        <div class="table-wrap"><table class="table compact"><thead><tr><th>المعرّف</th><th>الاسم</th><th>الترتيب</th><th>فعّالة</th></tr></thead><tbody>
        ${stations.map((station, index) => `<tr data-station-row="${index}">
            <td><input class="input mono" name="sid-${index}" value="${esc(station.id)}" dir="ltr"></td>
            <td><input class="input" name="sname-${index}" value="${esc(station.name)}"></td>
            <td><input class="input" type="number" name="sorder-${index}" value="${Number(station.order) || (index + 1) * 10}"></td>
            <td><input type="checkbox" name="sactive-${index}" ${station.active !== false ? 'checked' : ''}></td>
        </tr>`).join('')}
        </tbody></table></div>`,
        footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="save-stations">حفظ المحطات</button>`,
        onMount(root) {
            bindActs(root, {
                'save-stations': async () => {
                    const next = stations.map((station, index) => ({
                        id: root.querySelector(`[name="sid-${index}"]`).value,
                        name: root.querySelector(`[name="sname-${index}"]`).value,
                        order: Number(root.querySelector(`[name="sorder-${index}"]`).value),
                        active: root.querySelector(`[name="sactive-${index}"]`).checked
                    }));
                    const ok = await ctx.actions.saveKitchenStations(next);
                    if (ok) ctx.app.closeModal();
                }
            });
        }
    });
}

function openBrowserPrint(ctx, job) {
    const ticket = (ctx.state.kitchenTickets || []).find(entry => entry.id === job.ticketId);
    const branch = (ctx.state.branches || []).find(entry => entry.id === job.branchId);
    const html = ticket
        ? kitchenTicketHtml(ticket, { tenantName: ctx.state.tenant?.name || '', branchName: branch?.name || '' })
        : `<!doctype html><html dir="rtl"><meta charset="utf-8"><body><pre style="font-family:monospace;direction:rtl;white-space:pre-wrap">${esc(job.payload || '')}</pre></body></html>`;
    ctx.app.openModal({
        title: `طباعة ${job.ticketNumber || job.ticketId}`,
        size: 'narrow',
        body: `<div class="notice">اطبع من المتصفح ثم أكّد. إن أُغلقت النافذة قبل التأكيد تبقى المهمة في الانتظار.</div><pre class="mono" style="white-space:pre-wrap;max-height:340px;overflow:auto;background:var(--surface-2);padding:10px;border-radius:8px">${esc(job.payload || '')}</pre>`,
        footer: `<button class="btn ghost" data-act="close-modal">إغلاق</button><button class="btn primary" data-act="do-print">طباعة الآن</button>`,
        onMount(root) {
            bindActs(root, {
                'do-print': async () => {
                    if (typeof ctx.app.printReceipt === 'function') ctx.app.printReceipt(html);
                    else if (typeof window.print === 'function') window.print();
                    await ctx.actions.printerJobAction('mark-printed', job.id, { branchId: ctx.branchId === 'all' ? null : ctx.branchId });
                    ctx.app.closeModal();
                    refreshJobs(ctx);
                }
            });
        }
    });
}

async function refreshJobs(ctx) {
    if (ctx.app.store.mode !== 'service' || !ctx.app.transport) return;
    try {
        const status = ctx.vs.jobStatus || '';
        const branchQuery = ctx.branchId && ctx.branchId !== 'all' ? `&branchId=${encodeURIComponent(ctx.branchId)}` : '';
        const result = await ctx.app.transport.request('GET', `/api/v1/kitchen/print-jobs?limit=150${status ? `&status=${status}` : ''}${branchQuery}`);
        const signature = JSON.stringify({ jobs: result?.jobs || [], stats: result?.stats || null });
        if (ctx.app._printJobsSig === signature && !ctx.app._printJobsError) return;
        ctx.app._printJobsSig = signature;
        ctx.app._printJobs = result?.jobs || [];
        ctx.app._printStats = result?.stats || null;
        ctx.app._printJobsError = null;
        if (ctx.app.route === 'printers') ctx.app.rerender();
    } catch (error) {
        ctx.app._printJobsError = error?.message || 'تعذر تحميل الطابور';
        if (ctx.app.route === 'printers') ctx.app.rerender();
    }
}

function renderPrinters(ctx) {
    const stations = kitchenStations(ctx.state, { branchId: ctx.branchId === 'all' ? null : ctx.branchId, includeInactive: true });
    const canManage = ctx.app.canWrite?.('kitchen.printers.manage');
    const printers = (ctx.state.kitchenPrinters || []).filter(printer => ctx.branchId === 'all' || printer.branchId === ctx.branchId);
    if (!printers.length) return emptyState('print', 'لا طابعات', canManage ? 'أضف طابعة واربطها بمحطة حتى تصل تذاكرها للطباعة.' : 'لا توجد طابعات معرّفة لهذا الفرع.', canManage ? `<button class="btn primary" data-act="new-printer">إضافة طابعة</button>` : '');
    return `<div class="table-wrap"><table class="table"><thead><tr><th>الطابعة</th><th>الفرع</th><th>المحطة</th><th>الاتصال</th><th>آخر مهمة</th><th></th></tr></thead><tbody>
    ${printers.map(printer => {
        const branch = (ctx.state.branches || []).find(entry => entry.id === printer.branchId);
        const station = stations.find(entry => entry.id === printer.station);
        const last = printer.lastJob;
        return `<tr>
            <td><b>${esc(printer.name)}</b><div class="small muted">${esc(printer.id)} ${printer.isDefault ? '<span class="badge ok">أساسية</span>' : ''} ${printer.active === false ? '<span class="badge">معطلة</span>' : ''}</div></td>
            <td>${esc(branch?.name || printer.branchId)}</td>
            <td>${esc(station?.name || printer.station)}</td>
            <td>${esc(PRINTER_TYPES[printer.connectionType] || printer.connectionType)}<div class="small muted mono" dir="ltr">${esc(printer.host || '')}${printer.port ? `:${printer.port}` : ''}</div></td>
            <td>${last ? `${badge(STATUS_LABEL[last.status] || last.status, STATUS_TONE[last.status] || 'default')}<div class="small muted">${esc(last.ticketNumber || last.ticketId)}</div>` : '<span class="muted">—</span>'}</td>
            <td class="row" style="gap:4px;justify-content:flex-end">
                ${canManage ? button({ label: 'اختبار', act: 'test-printer', tone: 'ghost', size: 'sm', icon: 'plug', attrs: `data-id="${esc(printer.id)}"` }) : ''}
                ${canManage ? button({ label: 'تعديل', act: 'edit-printer', tone: 'ghost', size: 'sm', icon: 'pen', attrs: `data-id="${esc(printer.id)}"` }) : ''}
                ${canManage ? button({ label: 'حذف', act: 'delete-printer', tone: 'ghost', size: 'sm', icon: 'trash', attrs: `data-id="${esc(printer.id)}"` }) : ''}
            </td>
        </tr>`;
    }).join('')}
    </tbody></table></div>`;
}

function renderJobs(ctx) {
    if (ctx.app.store.mode !== 'service') {
        return `<div class="notice">طابور الطباعة الدائم يعمل عند تشغيل لوحة التشغيل عبر خدمة المطعم المحلية (SQLite). في الوضع المحلي تبقى الطباعة عبر زر طباعة المتصفح، ولا يوجد ضمان بعد إعادة التحميل.</div>`;
    }
    if (ctx.app._printJobsError) return `<div class="notice danger">${esc(ctx.app._printJobsError)}</div>`;
    const jobs = (ctx.app._printJobs || []).filter(job => ctx.branchId === 'all' || job.branchId === ctx.branchId);
    if (!jobs.length) return emptyState('print', 'الطابور فارغ', 'ستظهر مهام التذاكر فور إنشائها.');
    const canReprint = ctx.app.canWrite?.('kitchen.reprint');
    const canPrint = ctx.app.canWrite?.('kitchen.print');
    const canCancel = ctx.app.canWrite?.('kitchen.printers.manage');
    return `<div class="table-wrap"><table class="table compact"><thead><tr><th>المهمة</th><th>التذكرة</th><th>الطابعة</th><th>الحالة</th><th>المحاولات</th><th>الخطأ</th><th></th></tr></thead><tbody>
    ${jobs.map(job => `<tr>
        <td class="mono small" dir="ltr">${esc(job.id)}<div class="muted">${esc(new Date(job.createdAt).toLocaleString('ar-PS', { hour12: false }))}</div></td>
        <td>${esc(job.ticketNumber || job.ticketId)}<div class="small muted">${esc(job.station || '')}</div></td>
        <td class="small">${esc(job.printerId)}<div class="muted">${esc(PRINTER_TYPES[job.printerType] || job.printerType)}</div></td>
        <td>${badge(STATUS_LABEL[job.status] || job.status, STATUS_TONE[job.status] || 'default')}</td>
        <td>${num(job.attempts)} / ${num(job.maxAttempts)}</td>
        <td class="small danger" style="max-width:220px">${esc(job.lastError || '—')}</td>
        <td class="row" style="gap:4px;justify-content:flex-end">
            ${canPrint && job.printerType === 'browser' && job.status === 'queued' ? button({ label: 'طباعة', act: 'browser-print', tone: 'primary', size: 'sm', icon: 'print', attrs: `data-id="${esc(job.id)}"` }) : ''}
            ${canPrint && ['failed', 'cancelled'].includes(job.status) ? button({ label: 'إعادة محاولة', act: 'retry-job', tone: 'ghost', size: 'sm', icon: 'rotate', attrs: `data-id="${esc(job.id)}"` }) : ''}
            ${canCancel && job.status !== 'printed' && job.status !== 'cancelled' ? button({ label: 'إلغاء', act: 'cancel-job', tone: 'ghost', size: 'sm', icon: 'ban', attrs: `data-id="${esc(job.id)}"` }) : ''}
            ${canReprint ? button({ label: 'إعادة طباعة', act: 'reprint-job', tone: 'ghost', size: 'sm', icon: 'print', attrs: `data-id="${esc(job.id)}"` }) : ''}
        </td>
    </tr>`).join('')}
    </tbody></table></div>`;
}

export default {
    title: 'الطباعة والمحطات',
    subtitle: 'إعداد محطات المطبخ، ربط الطابعات، ومراقبة طابور الطباعة',

    render(ctx) {
        const stations = kitchenStations(ctx.state, { branchId: ctx.branchId === 'all' ? null : ctx.branchId, includeInactive: true });
        const printers = (ctx.state.kitchenPrinters || []).filter(printer => ctx.branchId === 'all' || printer.branchId === ctx.branchId);
        const stats = ctx.app._printStats || (ctx.app._kdsPrintStats || null);
        const canManage = ctx.app.canWrite?.('kitchen.printers.manage');
        const tab = ctx.vs.printTab || (canManage ? 'printers' : 'queue');
        ctx.vs.pageActions = [
            canManage ? button({ label: 'محطة جديدة/تعديل', act: 'manage-stations', tone: 'ghost', icon: 'layer-group' }) : '',
            button({ label: 'تحديث الطابور', act: 'refresh-jobs', tone: 'ghost', icon: 'rotate' }),
            canManage ? button({ label: 'طابعة جديدة', act: 'new-printer', tone: 'primary', icon: 'plus' }) : ''
        ].join('');
        return `
        <div class="grid grid-4">
            ${kpiCard({ label: 'طابعات نشطة', value: num(printers.filter(printer => printer.active !== false).length), icon: 'print', tone: 'ok', hint: `${num(printers.length)} معرّفة` })}
            ${kpiCard({ label: 'في الانتظار', value: num(stats?.queued || 0), icon: 'hourglass-half', tone: stats?.queued ? 'warn' : 'default', hint: 'مهام لم تُطبع بعد' })}
            ${kpiCard({ label: 'فشلت', value: num(stats?.failed || 0), icon: 'triangle-exclamation', tone: stats?.failed ? 'danger' : 'ok', hint: 'تحتاج مراجعة أو إعادة محاولة' })}
            ${kpiCard({ label: 'مطبوعة', value: num(stats?.printed || 0), icon: 'check', tone: 'ok', hint: 'من بداية تشغيل الخدمة' })}
        </div>
        ${panel({
            className: 'mt-16',
            title: 'ربط المحطات والطابعات',
            subtitle: 'محطة واحدة ← طابعة أساسية واحدة لكل فرع. تعطيل الطابعة يوقف مهامها الجديدة فقط.',
            body: `<div class="tabs" style="margin-bottom:10px">
                <button class="tab ${tab === 'printers' ? 'active' : ''}" data-act="print-tab" data-tab="printers">الطابعات</button>
                ${canManage ? `<button class="tab ${tab === 'stations' ? 'active' : ''}" data-act="print-tab" data-tab="stations">المحطات (${num(stations.length)})</button>` : ''}
                <button class="tab ${tab === 'queue' ? 'active' : ''}" data-act="print-tab" data-tab="queue">طابور الطباعة (${num(stats?.queued || 0)})</button>
            </div>
            ${tab === 'printers' ? renderPrinters(ctx) : tab === 'stations' ? `<div class="table-wrap"><table class="table compact"><thead><tr><th>المعرّف</th><th>الاسم</th><th>الترتيب</th><th>الحالة</th><th>الطابعة المرتبطة</th></tr></thead><tbody>
                ${stations.map(station => {
                    const bound = printers.find(printer => printer.station === station.id && printer.active !== false);
                    return `<tr><td class="mono" dir="ltr">${esc(station.id)}</td><td>${esc(station.name)}</td><td>${num(station.order)}</td><td>${station.active !== false ? badge('فعّالة', 'ok') : badge('معطلة', 'default')}</td><td>${bound ? esc(bound.name) : '<span class="muted">غير مربوطة</span>'}</td></tr>`;
                }).join('')}
            </tbody></table></div>` : renderJobs(ctx)}
        `})}`;
    },

    mount(ctx, root) {
        if (ctx.app._printBranch !== ctx.branchId) {
            ctx.app._printBranch = ctx.branchId;
            ctx.app._printStats = null;
            ctx.app._printJobs = [];
            ctx.app._printJobsSig = null;
        }
        refreshJobs(ctx);
        clearInterval(ctx.app._printTimer);
        ctx.app._printTimer = setInterval(() => {
            if (ctx.app.route !== 'printers') { clearInterval(ctx.app._printTimer); ctx.app._printTimer = null; return; }
            if (!document.hidden) refreshJobs(ctx);
        }, 5000);
        bindActs(root, {
            'print-tab': el => { ctx.vs.printTab = el.dataset.tab; ctx.app.rerender(); },
            'refresh-jobs': async () => { await refreshJobs(ctx); ctx.app.toast('حُدّث الطابور', 'ok'); },
            'new-printer': () => openPrinterModal(ctx),
            'edit-printer': el => {
                const printer = (ctx.state.kitchenPrinters || []).find(entry => entry.id === el.dataset.id);
                if (printer) openPrinterModal(ctx, printer);
            },
            'delete-printer': async el => {
                if (!ask('حذف الطابعة؟ ستبقى مهامها السابقة في السجل.')) return;
                if (await ctx.actions.deleteKitchenPrinter(el.dataset.id)) refreshJobs(ctx);
            },
            'test-printer': async el => { await ctx.actions.testKitchenPrinter(el.dataset.id, { branchId: ctx.branchId === 'all' ? null : ctx.branchId }); refreshJobs(ctx); },
            'manage-stations': () => openStationsModal(ctx),
            'retry-job': async el => { await ctx.actions.printerJobAction('retry', el.dataset.id, { branchId: ctx.branchId === 'all' ? null : ctx.branchId }); refreshJobs(ctx); },
            'cancel-job': async el => {
                if (!ask('إلغاء مهمة الطباعة؟')) return;
                await ctx.actions.printerJobAction('cancel', el.dataset.id, { branchId: ctx.branchId === 'all' ? null : ctx.branchId });
                refreshJobs(ctx);
            },
            'reprint-job': async el => {
                if (!ask('إعادة الطباعة قد تُخرج ورقة مكررة. متابعة؟')) return;
                await ctx.actions.printerJobAction('reprint', el.dataset.id, { branchId: ctx.branchId === 'all' ? null : ctx.branchId });
                refreshJobs(ctx);
            },
            'browser-print': el => {
                const job = (ctx.app._printJobs || []).find(entry => entry.id === el.dataset.id);
                if (job) openBrowserPrint(ctx, job);
            }
        });
    }
};
