// ============================================================
//  الصالة والطاولات — تخطيط بصري، فتح/إغلاق، وحجوزات
//  كل زر مربوط بعملية في domain/tables.js (لا واجهة بلا منطق).
// ============================================================
import {
    TABLE_STATUS, RESERVATION_STATUS, floorSnapshot, reservationWindow, upcomingReservations,
    tableStatusAt
} from '../../domain/tables.js';
import { kpiCard, panel, table, badge, button, esc, num, tabs, emptyState, field, selectField, textareaField } from '../components.js';
import { bindActs } from '../dom.js';

const STATUS_TONE = {
    available: 'ok', occupied: 'warn', billing: 'accent', reserved: 'info', dirty: 'default', blocked: 'danger'
};
const RES_TONE = {
    pending: 'warn', confirmed: 'info', seated: 'accent', completed: 'ok', cancelled: 'danger', no_show: 'danger'
};
const SHAPES = { square: 'مربعة', round: 'دائرية', rect: 'مستطيلة' };

function ask(message) {
    return typeof window !== 'undefined' && typeof window.confirm === 'function' ? window.confirm(message) : true;
}

function activeBranch(ctx) {
    const branches = ctx.state.branches || [];
    if (ctx.branchId !== 'all') return ctx.branchId;
    return branches[0]?.id || 'main';
}

function money(ctx, minor) {
    return ctx.fmt(Math.round(Number(minor) || 0));
}

function timeLabel(value) {
    if (!value) return '—';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '—' : date.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
}

function dateTimeLabel(reservation) {
    try {
        const { start, end } = reservationWindow(reservation);
        return `${start.toLocaleDateString('ar-EG', { weekday: 'short', day: '2-digit', month: '2-digit' })} • ${start.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' })}–${end.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' })}`;
    } catch {
        return `${reservation.date || '—'} ${reservation.time || ''}`.trim();
    }
}

function tableCard(ctx, row) {
    const session = row.session;
    const tone = STATUS_TONE[row.status] || 'default';
    const line = session ? `${num(session.lines?.length || 0)} سطر • ${money(ctx, row.total)}` : row.nextReservation ? `${row.nextReservation.time} • ${row.nextReservation.customerName}` : `سعة ${row.capacity}`;
    return `<button class="dining-table ${tone}" data-act="table-open" data-id="${esc(row.id)}"
        style="left:${Number(row.x) || 0}px;top:${Number(row.y) || 0}px;width:${Number(row.w) || 120}px;height:${Number(row.h) || 120}px"
        title="${esc(row.name)} — ${esc(TABLE_STATUS[row.status] || row.status)}">
        <span class="dt-number">${esc(row.number)}</span>
        <span class="dt-name">${esc(row.name)}</span>
        <span class="dt-meta">${esc(line)}</span>
        ${row.guests ? `<span class="dt-guests"><i class="fa-solid fa-user-group"></i>${num(row.guests)}</span>` : ''}
        ${session?.status === 'billing' ? '<span class="dt-flag">فاتورة</span>' : ''}
        ${row.status === 'dirty' ? '<span class="dt-flag danger">تنظيف</span>' : ''}
    </button>`;
}

function floorByZone(ctx, snapshot, branchId) {
    if (!snapshot.tables.length) {
        return emptyState('chair', 'لا توجد طاولات بعد', 'أضف مناطق وطاولات من تبويب الإعداد، ثم ستظهر هنا خريطة الصالة.',
            button({ label: 'إعداد الصالة', act: 'go-setup', tone: 'primary', icon: 'plus' }));
    }
    return snapshot.zones.map(zone => {
        const rows = snapshot.tables.filter(row => row.zoneId === zone.id);
        if (!rows.length) return '';
        const maxY = rows.reduce((max, row) => Math.max(max, (Number(row.y) || 0) + (Number(row.h) || 120)), 240);
        const maxX = rows.reduce((max, row) => Math.max(max, (Number(row.x) || 0) + (Number(row.w) || 120)), 360);
        return `<section class="floor-zone">
            <div class="floor-zone-head">
                <b><span class="zone-dot" style="background:${esc(zone.color || '#c8a24a')}"></span>${esc(zone.name)}</b>
                <span class="notice">${num(rows.length)} طاولة • ${num(rows.filter(row => ['occupied', 'billing'].includes(row.status)).length)} مشغولة</span>
            </div>
            <div class="floor-canvas" style="min-width:${Math.min(980, maxX + 24)}px;min-height:${Math.min(640, maxY + 24)}px">
                ${rows.map(row => tableCard(ctx, row)).join('')}
            </div>
        </section>`;
    }).join('');
}

function reservationRows(ctx, rows) {
    return table({
        columns: [
            { label: 'الحجز', render: row => `<b>${esc(row.number || row.id)}</b><div class="small muted">${esc(row.customerName)}</div>` },
            { label: 'الموعد', render: row => `${esc(dateTimeLabel(row))}<div class="small muted">${esc(row.tableNumber || '')}</div>` },
            { label: 'الضيوف', align: 'center', render: row => num(row.partySize) },
            { label: 'الهاتف', render: row => `<span dir="ltr">${esc(row.phone || '—')}</span>` },
            { label: 'الحالة', render: row => badge(RESERVATION_STATUS[row.status] || row.status, RES_TONE[row.status] || 'default') },
            {
                label: 'إجراءات', align: 'end', render: row => {
                    const acts = [];
                    if (row.status === 'pending') acts.push(button({ label: 'تأكيد', act: 'res-confirm', tone: 'primary', size: 'sm', attrs: `data-id="${esc(row.id)}"` }));
                    if (['pending', 'confirmed'].includes(row.status)) acts.push(button({ label: 'جلوس', act: 'res-seat', tone: 'ghost', size: 'sm', attrs: `data-id="${esc(row.id)}"` }));
                    if (['pending', 'confirmed', 'seated'].includes(row.status)) acts.push(button({ label: 'إلغاء', act: 'res-cancel', tone: 'ghost', size: 'sm', attrs: `data-id="${esc(row.id)}"` }));
                    if (row.status === 'confirmed') acts.push(button({ label: 'لم يحضر', act: 'res-noshow', tone: 'ghost', size: 'sm', attrs: `data-id="${esc(row.id)}"` }));
                    if (row.status === 'seated') acts.push(button({ label: 'إكمال', act: 'res-complete', tone: 'ghost', size: 'sm', attrs: `data-id="${esc(row.id)}"` }));
                    return `<div class="row" style="gap:4px;justify-content:flex-end">${acts.join('') || '<span class="muted small">—</span>'}</div>`;
                }
            }
        ],
        rows,
        emptyText: 'لا حجوزات في هذا اليوم'
    });
}

function setupTab(ctx, snapshot) {
    const zones = (ctx.state.diningZones || []).filter(zone => ctx.branchId === 'all' || zone.branchId === ctx.branchId);
    const branchName = id => (ctx.state.branches || []).find(branch => branch.id === id)?.name || id;
    return `<div class="stack" style="gap:14px">
        ${panel({
            title: 'مناطق الصالة',
            subtitle: 'كل منطقة تجمع طاولاتها وترتيبها في خريطة مستقلة',
            icon: 'layer-group',
            actions: button({ label: 'منطقة جديدة', act: 'zone-new', tone: 'primary', icon: 'plus' }),
            body: table({
                columns: [
                    { label: 'المنطقة', render: zone => `<b>${esc(zone.name)}</b><div class="small muted">${esc(branchName(zone.branchId))}</div>` },
                    { label: 'الترتيب', align: 'center', key: 'order' },
                    { label: 'الطاولات', align: 'center', render: zone => num((ctx.state.diningTables || []).filter(row => row.zoneId === zone.id).length) },
                    { label: 'الحالة', render: zone => badge(zone.active === false ? 'معطلة' : 'نشطة', zone.active === false ? 'default' : 'ok') },
                    {
                        label: 'إجراءات', align: 'end', render: zone => `<div class="row" style="gap:4px;justify-content:flex-end">
                            ${button({ label: 'تعديل', act: 'zone-edit', tone: 'ghost', size: 'sm', attrs: `data-id="${esc(zone.id)}"` })}
                            ${button({ label: zone.active === false ? 'تفعيل' : 'تعطيل', act: 'zone-toggle', tone: 'ghost', size: 'sm', attrs: `data-id="${esc(zone.id)}"` })}
                            ${button({ label: 'حذف', act: 'zone-delete', tone: 'ghost', size: 'sm', attrs: `data-id="${esc(zone.id)}"` })}
                        </div>`
                    }
                ],
                rows: zones,
                emptyText: 'لا مناطق — أضف منطقة أولاً'
            })
        })}
        ${panel({
            title: 'الطاولات',
            subtitle: 'السعة والتخطيط والحالة التشغيلية',
            icon: 'chair',
            actions: button({ label: 'طاولة جديدة', act: 'table-new', tone: 'primary', icon: 'plus' }),
            body: table({
                columns: [
                    { label: 'الطاولة', render: row => `<b>${esc(row.number)}</b> — ${esc(row.name)}` },
                    { label: 'المنطقة', render: row => esc((ctx.state.diningZones || []).find(zone => zone.id === row.zoneId)?.name || '—') },
                    { label: 'السعة', align: 'center', render: row => num(row.capacity) },
                    { label: 'الشكل', render: row => esc(SHAPES[row.shape] || row.shape || '—') },
                    { label: 'الحالة', render: row => badge(TABLE_STATUS[row.status] || row.status, STATUS_TONE[row.status] || 'default') },
                    {
                        label: 'إجراءات', align: 'end', render: row => `<div class="row" style="gap:4px;justify-content:flex-end">
                            ${button({ label: 'تعديل', act: 'table-edit', tone: 'ghost', size: 'sm', attrs: `data-id="${esc(row.id)}"` })}
                            ${button({ label: 'حذف', act: 'table-delete', tone: 'ghost', size: 'sm', attrs: `data-id="${esc(row.id)}"` })}
                        </div>`
                    }
                ],
                rows: (ctx.state.diningTables || []).filter(row => ctx.branchId === 'all' || row.branchId === ctx.branchId),
                emptyText: 'لا طاولات — أضف أول طاولة'
            })
        })}
    </div>`;
}

export default {
    title: 'الصالة والطاولات',
    subtitle: 'خريطة الصالة، فتح الطاولات، الحجوزات، وربطها بفواتير نقطة البيع',

    render(ctx) {
        const state = ctx.state;
        const canManage = ctx.app.canWrite?.('tables.manage') ?? true;
        const canOperate = ctx.app.canWrite?.('tables.operate') ?? true;
        const canReserve = ctx.app.canWrite?.('reservations.manage') ?? true;
        const tab = (ctx.vs.tab === 'setup' && !canManage) ? 'floor' : (ctx.vs.tab || 'floor');
        const branchId = activeBranch(ctx);
        const snapshot = floorSnapshot(state, { branchId: ctx.branchId, now: new Date() });
        const upcoming = upcomingReservations(state, { branchId: ctx.branchId, days: 7 });

        ctx.vs.pageActions = [
            button({ label: 'حجز جديد', act: 'res-new', tone: 'primary', icon: 'calendar-plus', disabled: !canReserve }),
            button({ label: 'فتح طاولة', act: 'session-new', tone: 'ghost', icon: 'chair', disabled: !canOperate }),
            canManage ? button({ label: 'إعداد الصالة', act: 'go-setup', tone: 'ghost', icon: 'gear' }) : ''
        ].join('');

        return `
        <div class="grid grid-4">
            ${kpiCard({ label: 'طاولات مشغولة', value: `${num(snapshot.stats.occupied)} / ${num(snapshot.stats.total)}`, icon: 'chair', tone: snapshot.stats.occupied ? 'warn' : 'ok', hint: `ضيوف الآن ${num(snapshot.stats.guests)}` })}
            ${kpiCard({ label: 'متاحة', value: num(snapshot.stats.available), icon: 'circle-check', tone: 'ok', hint: `محجوزة ${num(snapshot.stats.reserved)} • تنظيف ${num(snapshot.stats.dirty)}` })}
            ${kpiCard({ label: 'طلبات مفتوحة', value: money(ctx, snapshot.stats.salesOpen), icon: 'receipt', tone: 'info', hint: 'قبل الضريبة والخدمة — تُسعَّر عند الدفع' })}
            ${kpiCard({ label: 'حجوزات ٧ أيام', value: num(upcoming.length), icon: 'calendar-days', tone: upcoming.length ? 'accent' : 'default', hint: `اليوم ${num(snapshot.reservations.length)} حجز` })}
        </div>

        ${panel({
            className: 'mt-16',
            title: 'مركز الصالة',
            subtitle: 'الحالة مستخرجة من الجلسات والحجوزات الفعلية، لا من أزرار منفصلة',
            body: tabs({
                items: [
                    { id: 'floor', label: 'خريطة الصالة', count: snapshot.stats.total, icon: 'table-cells-large' },
                    { id: 'reservations', label: 'حجوزات اليوم', count: snapshot.reservations.length, icon: 'calendar-check' },
                    { id: 'upcoming', label: 'القادمة', count: upcoming.length, icon: 'calendar-days' },
                    ...(canManage ? [{ id: 'setup', label: 'الإعداد', icon: 'sliders' }] : [])
                ],
                active: tab,
                act: 'tab'
            }) + `<div class="mt-16">${
                tab === 'reservations' ? reservationRows(ctx, snapshot.reservations.map(row => ({ ...row, window: reservationWindow(row) })))
                : tab === 'upcoming' ? reservationRows(ctx, upcoming)
                : tab === 'setup' ? setupTab(ctx, snapshot)
                : floorByZone(ctx, snapshot, branchId)
            }</div>`
        })}
        <div class="notice" style="margin-top:10px">
            <i class="fa-solid fa-circle-info"></i>
            فتح الطاولة ينشئ جلسة تشغيلية؛ إرسال الطلب للمطبخ ينشئ تذاكر حسب المحطة؛ التسوية تمر عبر نقطة البيع والمحاسبة تلقائياً.
        </div>`;
    },

    mount(ctx, root) {
        const state = () => ctx.app.store.getState();
        const branchId = () => activeBranch(ctx);
        const tables = () => (state().diningTables || []).filter(row => ctx.branchId === 'all' || row.branchId === ctx.branchId);
        const zones = () => (state().diningZones || []).filter(zone => ctx.branchId === 'all' || zone.branchId === ctx.branchId);

        function goWaiter(sessionId) {
            ctx.app.viewState.waiter = { ...(ctx.app.viewState.waiter || {}), sessionId };
            location.hash = '#/waiter';
        }

        function openSessionModal(tableId = null) {
            const available = tables().filter(row => row.active !== false && row.status !== 'blocked'
                && !(state().tableSessions || []).some(session => session.tableId === row.id && ['open', 'billing'].includes(session.status)));
            if (!available.length) return ctx.app.toast('لا طاولات متاحة — أضف طاولة أو أغلق جلسة قائمة', 'warn');
            const selected = available.find(row => row.id === tableId) || available[0];
            const now = new Date();
            const reservation = (state().reservations || []).find(row => {
                if (row.tableId !== selected.id || !['pending', 'confirmed'].includes(row.status)) return false;
                const win = reservationWindow(row);
                return now >= new Date(win.start.getTime() - 30 * 60000) && now <= win.end;
            });
            ctx.app.openModal({
                title: 'فتح طاولة',
                size: 'narrow',
                body: `<div class="stack">
                    ${selectField({ label: 'الطاولة', name: 'tableId', value: selected.id, required: true, options: available.map(row => ({ value: row.id, label: `${row.number} — ${row.name} (${row.capacity})` })) })}
                    ${field({ label: 'عدد الضيوف', name: 'guestCount', type: 'number', value: reservation?.partySize || selected.capacity || 2, min: 1, max: 100, required: true })}
                    ${field({ label: 'اسم النادل', name: 'waiter', value: ctx.app.user?.name || '' })}
                    ${reservation ? `<div class="banner info"><i class="fa-solid fa-calendar-check"></i><div class="banner-text"><b>حجز مرتبط</b><p>${esc(reservation.customerName)} • ${esc(reservation.time)} • ${num(reservation.partySize)} ضيوف</p></div></div>
                        <input type="hidden" name="reservationId" value="${esc(reservation.id)}">` : ''}
                    ${textareaField({ label: 'ملاحظات', name: 'notes', value: '', rows: 2 })}
                </div>`,
                footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="open-session">فتح الطاولة</button>`,
                onMount(modalRoot) {
                    bindActs(modalRoot, {
                        'open-session': async () => {
                            const form = modalRoot;
                            const tableIdValue = form.querySelector('[name=tableId]').value;
                            const result = await ctx.actions.tableAction('session.open', {
                                tableId: tableIdValue,
                                guestCount: Number(form.querySelector('[name=guestCount]').value) || 1,
                                waiter: form.querySelector('[name=waiter]')?.value || '',
                                notes: form.querySelector('[name=notes]')?.value || '',
                                reservationId: form.querySelector('[name=reservationId]')?.value || null
                            });
                            if (result?.session) {
                                ctx.app.closeModal();
                                ctx.app.toast(`تم فتح ${result.table?.number || 'الطاولة'}`, 'ok');
                                goWaiter(result.session.id);
                            }
                        }
                    });
                }
            });
        }

        function openTableModal(existing = null) {
            const branch = existing?.branchId || branchId();
            const branchZones = zones().filter(zone => zone.branchId === branch);
            if (!branchZones.length) return ctx.app.toast('أضف منطقة صالة أولاً', 'warn');
            ctx.app.openModal({
                title: existing ? `تعديل ${existing.number}` : 'طاولة جديدة',
                body: `<div class="grid grid-2" style="gap:10px">
                    ${selectField({ label: 'الفرع', name: 'branchId', value: branch, options: (ctx.state.branches || []).map(row => ({ value: row.id, label: row.name })) })}
                    ${selectField({ label: 'المنطقة', name: 'zoneId', value: existing?.zoneId || branchZones[0].id, options: branchZones.map(zone => ({ value: zone.id, label: zone.name })) })}
                    ${field({ label: 'رقم الطاولة', name: 'number', value: existing?.number || '', required: true })}
                    ${field({ label: 'الاسم الظاهر', name: 'name', value: existing?.name || '' })}
                    ${field({ label: 'السعة', name: 'capacity', type: 'number', value: existing?.capacity || 4, min: 1, max: 100, required: true })}
                    ${selectField({ label: 'الشكل', name: 'shape', value: existing?.shape || 'square', options: [{ value: 'square', label: SHAPES.square }, { value: 'round', label: SHAPES.round }, { value: 'rect', label: SHAPES.rect }] })}
                    ${field({ label: 'الموضع X', name: 'x', type: 'number', value: existing?.x ?? 24, min: 0, max: 4000 })}
                    ${field({ label: 'الموضع Y', name: 'y', type: 'number', value: existing?.y ?? 24, min: 0, max: 4000 })}
                    ${field({ label: 'العرض', name: 'w', type: 'number', value: existing?.w ?? 120, min: 60, max: 600 })}
                    ${field({ label: 'الارتفاع', name: 'h', type: 'number', value: existing?.h ?? 120, min: 60, max: 600 })}
                    ${selectField({ label: 'الحالة التشغيلية', name: 'status', value: existing?.status || 'available', options: [
                        { value: 'available', label: 'متاحة' }, { value: 'dirty', label: 'تحتاج تنظيفاً' }, { value: 'blocked', label: 'مغلقة' }
                    ] })}
                </div>
                <div class="notice">الموضع يحدد مكان الطاولة داخل خريطة المنطقة. يمكن تغيير الإحداثيات لاحقاً لإعادة ترتيب الصالة.</div>`,
                footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="save-table">حفظ</button>`,
                onMount(modalRoot) {
                    const branchSelect = modalRoot.querySelector('[name=branchId]');
                    const zoneSelect = modalRoot.querySelector('[name=zoneId]');
                    branchSelect?.addEventListener('change', () => {
                        const rows = zones().filter(zone => zone.branchId === branchSelect.value);
                        zoneSelect.innerHTML = rows.map(zone => `<option value="${esc(zone.id)}">${esc(zone.name)}</option>`).join('');
                    });
                    bindActs(modalRoot, {
                        'save-table': async () => {
                            const result = await ctx.actions.tableAction('table.save', {
                                id: existing?.id || null,
                                branchId: modalRoot.querySelector('[name=branchId]').value,
                                zoneId: modalRoot.querySelector('[name=zoneId]').value,
                                number: modalRoot.querySelector('[name=number]').value,
                                name: modalRoot.querySelector('[name=name]').value,
                                capacity: Number(modalRoot.querySelector('[name=capacity]').value) || 4,
                                shape: modalRoot.querySelector('[name=shape]').value,
                                x: Number(modalRoot.querySelector('[name=x]').value) || 0,
                                y: Number(modalRoot.querySelector('[name=y]').value) || 0,
                                w: Number(modalRoot.querySelector('[name=w]').value) || 120,
                                h: Number(modalRoot.querySelector('[name=h]').value) || 120,
                                status: modalRoot.querySelector('[name=status]').value
                            });
                            if (result?.table) { ctx.app.closeModal(); ctx.app.toast('تم حفظ الطاولة', 'ok'); }
                        }
                    });
                }
            });
        }

        function openZoneModal(existing = null) {
            ctx.app.openModal({
                title: existing ? `تعديل ${existing.name}` : 'منطقة صالة جديدة',
                size: 'narrow',
                body: `<div class="stack">
                    ${selectField({ label: 'الفرع', name: 'branchId', value: existing?.branchId || branchId(), options: (ctx.state.branches || []).map(row => ({ value: row.id, label: row.name })) })}
                    ${field({ label: 'اسم المنطقة', name: 'name', value: existing?.name || '', required: true })}
                    ${field({ label: 'لون المنطقة', name: 'color', type: 'color', value: existing?.color || '#c8a24a' })}
                    ${field({ label: 'الترتيب', name: 'order', type: 'number', value: existing?.order ?? zones().length, min: 0 })}
                </div>`,
                footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="save-zone">حفظ</button>`,
                onMount(modalRoot) {
                    bindActs(modalRoot, {
                        'save-zone': async () => {
                            const result = await ctx.actions.tableAction('zone.save', {
                                id: existing?.id || null,
                                branchId: modalRoot.querySelector('[name=branchId]').value,
                                name: modalRoot.querySelector('[name=name]').value,
                                color: modalRoot.querySelector('[name=color]').value,
                                order: Number(modalRoot.querySelector('[name=order]').value) || 0
                            });
                            if (result?.zone) { ctx.app.closeModal(); ctx.app.toast('تم حفظ المنطقة', 'ok'); }
                        }
                    });
                }
            });
        }

        function openReservationModal(tableId = null) {
            const date = new Date();
            date.setMinutes(date.getMinutes() + 60);
            const defaultDate = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
            const defaultTime = `${String(date.getHours()).padStart(2, '0')}:00`;
            const available = tables();
            if (!available.length) return ctx.app.toast('أضف طاولات أولاً', 'warn');
            const selected = available.find(row => row.id === tableId) || available[0];
            ctx.app.openModal({
                title: 'حجز طاولة',
                body: `<div class="grid grid-2" style="gap:10px">
                    ${selectField({ label: 'الطاولة', name: 'tableId', value: selected.id, options: available.map(row => ({ value: row.id, label: `${row.number} — ${row.name} (${row.capacity})` })) })}
                    ${field({ label: 'اسم العميل', name: 'customerName', required: true, value: '' })}
                    ${field({ label: 'الهاتف', name: 'phone', value: '', dir: 'ltr' })}
                    ${field({ label: 'التاريخ', name: 'date', type: 'date', value: defaultDate, required: true })}
                    ${field({ label: 'الوقت', name: 'time', type: 'time', value: defaultTime, required: true })}
                    ${field({ label: 'عدد الضيوف', name: 'partySize', type: 'number', value: 2, min: 1, max: 100, required: true })}
                    ${field({ label: 'المدة (دقيقة)', name: 'durationMinutes', type: 'number', value: 90, min: 15, max: 360 })}
                    ${selectField({ label: 'الحالة', name: 'status', value: 'confirmed', options: [{ value: 'confirmed', label: 'مؤكد' }, { value: 'pending', label: 'بانتظار التأكيد' }] })}
                    <div class="grid-span-2">${textareaField({ label: 'ملاحظات', name: 'notes', value: '', rows: 2 })}</div>
                </div>`,
                footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="save-reservation">حفظ الحجز</button>`,
                onMount(modalRoot) {
                    bindActs(modalRoot, {
                        'save-reservation': async () => {
                            const result = await ctx.actions.tableAction('reservation.create', {
                                tableId: modalRoot.querySelector('[name=tableId]').value,
                                customerName: modalRoot.querySelector('[name=customerName]').value,
                                phone: modalRoot.querySelector('[name=phone]').value,
                                date: modalRoot.querySelector('[name=date]').value,
                                time: modalRoot.querySelector('[name=time]').value,
                                partySize: Number(modalRoot.querySelector('[name=partySize]').value) || 2,
                                durationMinutes: Number(modalRoot.querySelector('[name=durationMinutes]').value) || 90,
                                status: modalRoot.querySelector('[name=status]').value,
                                notes: modalRoot.querySelector('[name=notes]').value
                            });
                            if (result?.reservation) { ctx.app.closeModal(); ctx.app.toast('تم حفظ الحجز', 'ok'); }
                        }
                    });
                }
            });
        }

        function reservationAction(reservationId, status) {
            const reservation = (ctx.state.reservations || []).find(row => row.id === reservationId);
            if (status === 'cancelled' && !ask('إلغاء الحجز؟')) return;
            return ctx.actions.tableAction('reservation.status', {
                id: reservationId,
                status,
                reason: status === 'no_show' ? 'لم يحضر العميل' : status === 'cancelled' ? 'إلغاء من الاستقبال' : ''
            }).then(result => {
                if (result?.session) {
                    ctx.app.toast(`تم جلوس ${reservation?.customerName || 'العميل'}`, 'ok');
                    goWaiter(result.session.id);
                }
            });
        }

        bindActs(root, {
            'tab': el => { ctx.vs.tab = el.dataset.tab; ctx.app.rerender(); },
            'go-setup': () => { ctx.vs.tab = 'setup'; ctx.app.rerender(); },
            'session-new': () => openSessionModal(),
            'res-new': () => openReservationModal(),
            'zone-new': () => openZoneModal(),
            'zone-edit': el => openZoneModal((ctx.state.diningZones || []).find(row => row.id === el.dataset.id)),
            'zone-toggle': el => ctx.actions.tableAction('zone.toggle', { id: el.dataset.id }),
            'zone-delete': el => {
                if (!ask('حذف المنطقة؟')) return;
                ctx.actions.tableAction('zone.delete', { id: el.dataset.id });
            },
            'table-new': () => openTableModal(),
            'table-edit': el => openTableModal((ctx.state.diningTables || []).find(row => row.id === el.dataset.id)),
            'table-delete': el => {
                if (!ask('حذف الطاولة؟')) return;
                ctx.actions.tableAction('table.delete', { id: el.dataset.id });
            },
            'table-open': el => {
                const tableIdValue = el.dataset.id;
                const row = (ctx.state.diningTables || []).find(entry => entry.id === tableIdValue);
                if (!row) return;
                const session = (ctx.state.tableSessions || []).find(entry => entry.tableId === tableIdValue && ['open', 'billing'].includes(entry.status));
                if (session) return goWaiter(session.id);
                const status = tableStatusAt(ctx.state, row, { now: new Date() });
                if (status === 'dirty') {
                    ctx.app.openModal({
                        title: `تنظيف ${row.number}`,
                        size: 'narrow',
                        body: `<p class="notice">الطاولة تحتاج تنظيفاً بعد آخر جلسة. لا يمكن فتحها قبل تأكيد الجاهزية.</p>`,
                        footer: `<button class="btn ghost" data-act="close-modal">لاحقاً</button><button class="btn primary" data-act="clean-table">تم التنظيف</button>`,
                        onMount(modalRoot) {
                            bindActs(modalRoot, { 'clean-table': () => ctx.actions.tableAction('table.clean', { id: row.id }).then(result => { if (result) ctx.app.closeModal(); }) });
                        }
                    });
                    return;
                }
                if (status === 'blocked') return ctx.app.toast('الطاولة مغلقة — عدّلها من الإعداد', 'warn');
                openSessionModal(row.id);
            },
            'res-confirm': el => reservationAction(el.dataset.id, 'confirmed'),
            'res-seat': el => reservationAction(el.dataset.id, 'seated'),
            'res-cancel': el => reservationAction(el.dataset.id, 'cancelled'),
            'res-noshow': el => reservationAction(el.dataset.id, 'no_show'),
            'res-complete': el => reservationAction(el.dataset.id, 'completed')
        });
    }
};
