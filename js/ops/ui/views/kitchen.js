// ============================================================
//  شاشة المطبخ (KDS) — تذاكر حسب الحالة والمحطة، بأزمنة انتظار
// ============================================================
import { kitchenBoard, DEFAULT_KITCHEN_STATIONS } from '../../domain/tables.js';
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
    const stations = ctx.state.settings?.kitchenStations || DEFAULT_KITCHEN_STATIONS;
    return stations.find(row => row.id === id)?.name || id || 'main';
}

function ticketCard(ctx, ticket) {
    const next = NEXT[ticket.status];
    const canUpdate = ctx.app.canWrite?.('kitchen.update') ?? true;
    const cancellable = ['new', 'preparing', 'ready'].includes(ticket.status);
    return `<article class="kds-ticket ${ticket.status} ${ticket.late ? 'late' : ''}">
        <header>
            <div><b>${esc(ticket.number)}</b><span>${esc(ticket.tableNumber ? `طاولة ${ticket.tableNumber}` : ticket.tableName || '—')}</span></div>
            <div class="kds-age ${ticket.late ? 'danger' : ''}">${num(ticket.ageMinutes)} د</div>
        </header>
        <div class="kds-items">
            ${(ticket.items || []).map(item => `<div class="kds-item">
                <b>${num(item.qty)}×</b><span>${esc(item.name)}</span>
                ${item.note ? `<em>${esc(item.note)}</em>` : ''}
            </div>`).join('')}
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
    subtitle: 'تذاكر الطاولات حسب المحطة مع حالة التحضير وأزمنة الانتظار',

    render(ctx) {
        const stations = ctx.state.settings?.kitchenStations || DEFAULT_KITCHEN_STATIONS;
        const station = ctx.vs.station || 'all';
        const board = kitchenBoard(ctx.state, { branchId: ctx.branchId, station: station === 'all' ? null : station });
        ctx.vs.pageActions = [
            button({ label: 'تحديث', act: 'refresh-kds', tone: 'ghost', icon: 'rotate' }),
            button({ label: 'شاشة النادل', act: 'goto-waiter', tone: 'ghost', icon: 'user-group' })
        ].join('');
        return `
        <div class="grid grid-4">
            ${kpiCard({ label: 'تذاكر مفتوحة', value: num(board.stats.open), icon: 'kitchen-set', tone: board.stats.open ? 'accent' : 'ok', hint: `جديدة ${num(board.stats.new)} • تحضير ${num(board.stats.preparing)}` })}
            ${kpiCard({ label: 'جاهزة للتقديم', value: num(board.stats.ready), icon: 'bell-concierge', tone: board.stats.ready ? 'ok' : 'default', hint: 'بانتظار النادل' })}
            ${kpiCard({ label: 'متأخرة', value: num(board.stats.late), icon: 'clock', tone: board.stats.late ? 'danger' : 'ok', hint: `الحد ${num(ctx.settings.kitchenLateMinutes || 15)} دقيقة` })}
            ${kpiCard({ label: 'المحطة', value: station === 'all' ? 'الكل' : esc(stations.find(row => row.id === station)?.name || station), icon: 'filter', hint: `${num(stations.length)} محطات معرّفة` })}
        </div>

        ${panel({
            className: 'mt-16',
            title: 'لوحة المطبخ',
            subtitle: 'التذكرة تنتقل جديد ← تحضير ← جاهز ← تقديم، ولا يمكن تجاوز الترتيب — تحديث تلقائي كل ١٠ ثوانٍ',
            actions: `<div style="min-width:190px">${selectField({ label: '', name: 'kdsStation', value: station, options: [{ value: 'all', label: 'كل المحطات' }, ...stations.map(row => ({ value: row.id, label: row.name }))] })}</div>`,
            body: `<div class="kds-board">
                ${column(ctx, 'جديدة', 'new', board.byStatus.new, 'inbox')}
                ${column(ctx, 'قيد التحضير', 'preparing', board.byStatus.preparing, 'fire')}
                ${column(ctx, 'جاهزة', 'ready', board.byStatus.ready, 'bell-concierge')}
            </div>`
        })}`;
    },

    mount(ctx, root) {
        // تحديث تلقائي دوري بدل SSE: شاشة المطبخ لا تعتمد على ضغط «تحديث».
        if (typeof window !== 'undefined' && ctx.app.store?.reload) {
            clearInterval(ctx.app._kdsTimer);
            ctx.app._kdsTimer = setInterval(async () => {
                if (ctx.app.route !== 'kitchen') { clearInterval(ctx.app._kdsTimer); ctx.app._kdsTimer = null; return; }
                if (document.hidden) return;
                try { await ctx.app.store.reload(); } catch (err) { console.error('[ops] KDS refresh failed', err); }
            }, 10000);
        }
        root.addEventListener('change', event => {
            const target = event.target.closest('[name=kdsStation]');
            if (!target) return;
            ctx.vs.station = target.value;
            ctx.app.rerender();
        });
        bindActs(root, {
            'refresh-kds': async () => { const result = ctx.app.store.reload?.(); if (result?.then) await result; ctx.app.rerender(); },
            'goto-waiter': () => { location.hash = '#/waiter'; },
            'ticket-next': async el => {
                await ctx.actions.tableAction('ticket.status', { id: el.dataset.id, status: el.dataset.status });
            },
            'ticket-cancel': async el => {
                if (!ask('إلغاء تذكرة المطبخ؟')) return;
                await ctx.actions.tableAction('ticket.status', {
                    id: el.dataset.id, status: 'cancelled', reason: 'إلغاء من شاشة المطبخ'
                });
            }
        });
    }
};
