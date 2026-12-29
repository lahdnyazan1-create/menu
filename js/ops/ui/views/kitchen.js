// ============================================================
//  شاشة المطبخ (KDS) — تذاكر حسب الحالة والمحطة، بأزمنة انتظار
// ============================================================
import { kitchenBoard } from '../../domain/tables.js';
import { sourceLabel, kitchenStations } from '../../domain/kitchen.js';
import { createEventStream } from '../../connect/event-stream.js';
import { kpiCard, panel, button, badge, esc, num, emptyState, selectField } from '../components.js';
import { bindActs } from '../dom.js';

const NEXT = {
    new: { status: 'preparing', label: 'بدء التحضير', icon: 'fire' },
    preparing: { status: 'ready', label: 'جاهز', icon: 'bell-concierge' },
    ready: { status: 'served', label: 'تم التقديم', icon: 'check' }
};

function ask(message) {
    return typeof window !== 'undefined' && typeof window.confirm === 'function' ? window.confirm(message) : true;
}

function stationLabel(ctx, id) {
    const stations = kitchenStations(ctx.state, {
        branchId: ctx.branchId === 'all' ? null : ctx.branchId,
        includeInactive: true
    });
    return stations.find(row => row.id === id)?.name || id || 'main';
}

function referenceLabel(ticket) {
    if (ticket.tableNumber || ticket.tableName) return `طاولة ${ticket.tableNumber || ticket.tableName}`;
    if (ticket.orderId) return `طلب ${ticket.orderId}`;
    if (ticket.saleId) return `فاتورة ${ticket.saleId}`;
    return '—';
}

function ticketCard(ctx, ticket) {
    const next = NEXT[ticket.status];
    const canUpdate = ctx.app.canWrite?.('kitchen.update') ?? true;
    const cancellable = ['new', 'preparing', 'ready'].includes(ticket.status);
    return `<article class="kds-ticket ${ticket.status} ${ticket.late ? 'late' : ''}">
        <header>
            <div><b>${esc(ticket.number)}</b><span>${esc(referenceLabel(ticket))}</span><span class="small muted">${esc(sourceLabel(ticket.source))}</span></div>
            <div class="kds-age ${ticket.late ? 'danger' : ''}">${num(ticket.ageMinutes)} د</div>
        </header>
        <div class="kds-items">
            ${(ticket.items || []).map((item, index) => `<div class="kds-item ${item.cancelled ? 'cancelled' : ''}">
                <b>${num(item.qty)}×</b><span>${esc(item.name)}</span>
                ${item.note ? `<em>${esc(item.note)}</em>` : ''}
                ${item.cancelled || item.change === 'cancelled' ? '<em class="danger">ملغى</em>' : item.change === 'updated' ? '<em>معدل</em>' : ''}
                ${canUpdate && !item.cancelled ? `<button class="icon-btn danger ghost" data-act="ticket-item-cancel" data-id="${esc(ticket.id)}" data-line="${esc(item.lineId || '')}" data-index="${index}" title="إلغاء الصنف"><i class="fa-solid fa-ban"></i></button>` : ''}
            </div>`).join('')}
            ${ticket.notes ? `<div class="kds-note">${esc(ticket.notes)}</div>` : ''}
        </div>
        <footer>
            <span class="badge">${esc(stationLabel(ctx, ticket.station))}</span>
            ${ticket.waiter ? `<span class="small muted">${esc(ticket.waiter)}</span>` : ''}
            ${cancellable && canUpdate ? button({ label: 'إلغاء', act: 'ticket-cancel', tone: 'ghost', size: 'sm', icon: 'ban', attrs: `data-id="${esc(ticket.id)}"` }) : ''}
            ${next ? button({ label: next.label, act: 'ticket-next', tone: ticket.status === 'ready' ? 'primary' : 'ghost', size: 'sm', icon: next.icon, disabled: !canUpdate, attrs: `data-id="${esc(ticket.id)}" data-status="${next.status}"` }) : ''}
        </footer>
    </article>`;
}

function column(ctx, title, status, tickets, icon) {
    return `<section class="kds-column ${status}">
        <header><h3><i class="fa-solid fa-${icon}"></i> ${esc(title)}</h3><span class="badge">${num(tickets.length)}</span></header>
        <div class="kds-list">${tickets.length ? tickets.map(ticket => ticketCard(ctx, ticket)).join('') : emptyState('utensils', 'لا تذاكر', 'ستظهر التذاكر هنا فور إرسالها من شاشة النادل.')}</div>
    </section>`;
}

export default {
    title: 'شاشة المطبخ',
    subtitle: 'كل المصادر في لوحة واحدة — تحديث لحظي عبر SSE مع استئناف بعد الانقطاع',

    render(ctx) {
        const stations = kitchenStations(ctx.state, { branchId: ctx.branchId === 'all' ? null : ctx.branchId });
        const station = ctx.vs.station || 'all';
        const stream = ctx.app._kdsStreamStatus || (ctx.app.transport ? 'connecting' : 'local');
        const streamLabel = stream === 'live' ? 'متصل مباشر' : stream === 'local' ? 'وضع محلي'
            : stream === 'denied' ? 'بلا صلاحية بث' : stream === 'closed' ? 'مغلق' : 'إعادة اتصال';
        const printStats = ctx.app._kdsPrintStats || null;
        const todayKey = new Date().toLocaleDateString('en-CA');
        const closed = (ctx.state.kitchenTickets || [])
            .filter(ticket => ['served', 'cancelled'].includes(ticket.status)
                && String(ticket.updatedAt || ticket.createdAt || '').slice(0, 10) === todayKey)
            .sort((a, b) => String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt)))
            .slice(0, 20);
        const canReopen = ctx.app.canWrite?.('kitchen.manage') ?? false;
        const board = kitchenBoard(ctx.state, { branchId: ctx.branchId, station: station === 'all' ? null : station });
        ctx.vs.pageActions = [
            button({ label: 'تحديث', act: 'refresh-kds', tone: 'ghost', icon: 'rotate' }),
            button({ label: 'شاشة النادل', act: 'goto-waiter', tone: 'ghost', icon: 'user-group' })
        ].join('');
        return `
        <div class="grid grid-4">
            ${kpiCard({ label: 'تذاكر مفتوحة', value: num(board.stats.open), icon: 'kitchen-set', tone: board.stats.open ? 'accent' : 'ok', hint: `جديدة ${num(board.stats.new)} • تحضير ${num(board.stats.preparing)} • متوسط ${num(board.stats.avgAge || 0)} د` })}
            ${kpiCard({ label: 'جاهزة للتقديم', value: num(board.stats.ready), icon: 'bell-concierge', tone: board.stats.ready ? 'ok' : 'default', hint: 'بانتظار النادل' })}
            ${kpiCard({ label: 'متأخرة', value: num(board.stats.late), icon: 'clock', tone: board.stats.late ? 'danger' : 'ok', hint: `الحد ${num(ctx.settings.kitchenLateMinutes || 15)} دقيقة` })}
            ${kpiCard({ label: 'المحطة', value: station === 'all' ? 'الكل' : esc(stations.find(row => row.id === station)?.name || station), icon: 'filter', hint: `${num(stations.length)} محطات معرّفة` })}
        </div>
        <div class="kds-connection ${esc(stream)}">
            <span class="badge ${stream === 'live' ? 'ok' : stream === 'denied' ? 'danger' : ''}">${esc(streamLabel)}</span>
            ${printStats ? `<span class="small muted">طباعة: ${num(printStats.queued)} انتظار • ${num(printStats.failed)} فشل • ${num(printStats.printed)} مطبوعة</span>` : ''}
            ${ctx.app.canWrite?.('kitchen.printers.manage') ? `<a href="#/printers" class="btn btn-ghost btn-sm">إدارة الطباعة</a>` : ''}
        </div>

        ${panel({
            className: 'mt-16',
            title: 'لوحة المطبخ',
            subtitle: 'التذكرة تنتقل جديد ← تحضير ← جاهز ← تقديم — تُطبَّق أحداث SSE فوراً، مع مصالحة احتياطية كل دقيقة',
            actions: `<div style="min-width:190px">${selectField({ label: '', name: 'kdsStation', value: station, options: [{ value: 'all', label: 'كل المحطات' }, ...stations.map(row => ({ value: row.id, label: row.name }))] })}</div>`,
            body: `<div class="kds-board">
                ${column(ctx, 'جديدة', 'new', board.byStatus.new, 'inbox')}
                ${column(ctx, 'قيد التحضير', 'preparing', board.byStatus.preparing, 'fire')}
                ${column(ctx, 'جاهزة', 'ready', board.byStatus.ready, 'bell-concierge')}
            </div>`
        })}`;
    },

    mount(ctx, root) {
        const app = ctx.app;
        const serviceMode = app.store?.mode === 'service' && app.transport;
        const streamBranch = ctx.branchId && ctx.branchId !== 'all' ? ctx.branchId : null;
        const branchChanged = app._kdsStreamBranch !== undefined && app._kdsStreamBranch !== streamBranch;
        if (app._kdsStream && branchChanged) {
            try { app._kdsStream.close(); } catch { /* ignore */ }
            app._kdsStream = null;
        }
        // لا نستأنف بمعرّف حدث من فرع آخر؛ أحداث الفرع الجديد الأقدم كانت ستُفقد.
        if (branchChanged) { app._kdsLastEventId = 0; app._kdsPrintStats = null; }
        if (serviceMode && !app._kdsStream) {
            app._kdsStreamStatus = 'connecting';
            app._kdsStreamBranch = streamBranch;
            app._kdsStream = createEventStream({
                transport: app.transport,
                channels: 'kitchen',
                branchId: streamBranch,
                initialLastEventId: app._kdsLastEventId || 0,
                onEvent: event => {
                    if (event.lastEventId) app._kdsLastEventId = event.lastEventId;
                    if (event.event === 'reset') {
                        app._kdsStreamStatus = 'live';
                        Promise.resolve(app.store.reload?.({ full: true })).catch(() => {}).finally(() => {
                            if (app.route === 'kitchen') app.rerender();
                        });
                        return;
                    }
                    if (event.event === 'kitchen.ticket.created' || event.event === 'kitchen.ticket.updated'
                        || event.event === 'kitchen.ticket.cancelled' || event.event === 'kitchen.ticket.ready') {
                        const ticket = event.data?.ticket;
                        if (ticket?.id) {
                            app.store.applyRemoteChanges?.([{ store: 'kitchenTickets', id: ticket.id, data: ticket }]);
                        }
                    } else if (event.event === 'kitchen.printer.status') {
                        app._kdsPrinterStatus = event.data || null;
                        loadPrintStats();
                    } else if (event.event === 'kitchen.station.updated' || event.event === 'kitchen.printer.updated') {
                        app.store.reload?.().catch?.(() => {});
                    }
                    if (app.route === 'kitchen') app.rerender();
                },
                onStatus: status => {
                    app._kdsStreamStatus = status.status;
                    if (status.status === 'denied' && status.error) app.toast?.(status.error, 'warn');
                    if (app.route === 'kitchen') app.rerender();
                }
            });
        }
        // مصالحة منخفضة التردد فقط عند غياب SSE (وليس المسار الأساسي).
        if (typeof window !== 'undefined' && app.store?.reload && !serviceMode) {
            clearInterval(app._kdsTimer);
            app._kdsTimer = setInterval(async () => {
                if (app.route !== 'kitchen') { clearInterval(app._kdsTimer); app._kdsTimer = null; return; }
                if (document.hidden) return;
                try { await app.store.reload(); } catch (err) { console.error('[ops] KDS refresh failed', err); }
            }, 30000);
        } else if (app.store?.reload) {
            clearInterval(app._kdsTimer);
            app._kdsTimer = setInterval(async () => {
                if (app.route !== 'kitchen') { clearInterval(app._kdsTimer); app._kdsTimer = null; return; }
                if (document.hidden) return;
                try { await app.store.reload(); } catch { /* SSE هو المسار الأساسي */ }
            }, 60000);
        }
        async function loadPrintStats() {
            if (!serviceMode || !app.can?.('kitchen.view')) return;
            try {
                const branchQuery = streamBranch ? `?branchId=${encodeURIComponent(streamBranch)}` : '';
                const result = await app.transport.request('GET', `/api/v1/kitchen/printers${branchQuery}`);
                app._kdsPrintStats = result?.stats || null;
                if (app.route === 'kitchen') app.rerender();
            } catch { /* الطباعة ليست شرطاً للعرض */ }
        }
        loadPrintStats();
        root.addEventListener('change', event => {
            const target = event.target.closest('[name=kdsStation]');
            if (!target) return;
            ctx.vs.station = target.value;
            app.rerender();
        });
        bindActs(root, {
            'refresh-kds': async () => { await app.store.reload?.(); await loadPrintStats(); app.rerender(); },
            'goto-waiter': () => { location.hash = '#/waiter'; },
            'ticket-next': async el => {
                await ctx.actions.tableAction('ticket.status', { id: el.dataset.id, status: el.dataset.status });
            },
            'ticket-cancel': async el => {
                if (!ask('إلغاء تذكرة المطبخ؟')) return;
                await ctx.actions.tableAction('ticket.status', {
                    id: el.dataset.id, status: 'cancelled', reason: 'إلغاء من شاشة المطبخ'
                });
            },
            'ticket-item-cancel': async el => {
                if (!ask('إلغاء هذا الصنف من التذكرة؟')) return;
                await ctx.actions.tableAction('ticket.item.cancel', {
                    id: el.dataset.id,
                    lineId: el.dataset.line || null,
                    index: Number(el.dataset.index),
                    reason: 'إلغاء صنف من شاشة المطبخ'
                });
            },
            'ticket-reopen': async el => {
                if (!ask('إعادة فتح التذكرة؟ ستظهر كجديدة في لوحة المطبخ.')) return;
                await ctx.actions.tableAction('ticket.reopen', { id: el.dataset.id, reason: 'إعادة فتح من KDS' });
            }
        });
    }
};
