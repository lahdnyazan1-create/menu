// ============================================================
//  السائقون والتوصيل — لوحة إسناد، أداء، عهد نقدية وعمولات
// ============================================================
import {
    DELIVERY_STATUS, DRIVER_STATUS, driverPerformance, reconcileDriverCash
} from '../../domain/delivery.js';
import { kpiCard, panel, table, badge, button, esc, num, tabs, emptyState, avatar, progressBar } from '../components.js';
import { bindActs } from '../dom.js';
import { relativeTime } from '../../core/dates.js';
import { sum } from '../../core/money.js';

const STATUS_TONE = { delivered: 'ok', failed: 'danger', cancelled: 'danger', pending: 'warn', assigned: 'info', picked_up: 'info', on_the_way: 'accent' };
const DRIVER_TONE = { available: 'ok', busy: 'warn', offline: 'default', break: 'info' };
const NEXT_ACTION = {
    assigned: { to: 'picked_up', label: 'تم الاستلام' },
    picked_up: { to: 'on_the_way', label: 'في الطريق' },
    on_the_way: { to: 'delivered', label: 'تم التسليم' }
};

export default {
    title: 'السائقون والتوصيل',
    subtitle: 'إسناد ذكي، متابعة لحظية، تسوية عهد نقدية، وعمولات',

    render(ctx) {
        const state = ctx.state;
        const branchId = ctx.branchId;
        const drivers = (state.drivers || []).filter(d => d.active !== false);
        const deliveries = (state.deliveries || []).filter(d => branchId === 'all' || d.branchId === branchId);
        const active = deliveries.filter(d => ['pending', 'assigned', 'picked_up', 'on_the_way'].includes(d.status));
        const todayDelivered = deliveries.filter(d => d.status === 'delivered' && new Date(d.deliveredAt || d.createdAt).toDateString() === new Date().toDateString());
        const cashOnHand = sum(drivers.map(d => d.cashOnHand || 0));
        const commissionDue = sum(drivers.map(d => d.earningsPending || 0));
        const tab = ctx.vs.tab || 'board';

        ctx.vs.pageActions = [
            button({ label: 'سائق جديد', act: 'new-driver', tone: 'primary', icon: 'user-plus' }),
            button({ label: 'تسوية عهد', act: 'settle-all', tone: 'ghost', icon: 'money-bill-transfer' })
        ].join('');

        return `
        <div class="grid grid-4">
            ${kpiCard({ label: 'سائقون متاحون', value: num(drivers.filter(d => d.status === 'available').length), icon: 'user-check', tone: 'ok', hint: `من ${num(drivers.length)} سائق` })}
            ${kpiCard({ label: 'توصيلات نشطة', value: num(active.length), icon: 'truck-fast', tone: active.length ? 'warn' : 'default', hint: `تم تسليم ${num(todayDelivered.length)} اليوم` })}
            ${kpiCard({ label: 'نقد بعهدة السائقين', value: ctx.fmt(cashOnHand), icon: 'money-bill-wave', tone: cashOnHand ? 'info' : 'default', hint: 'يجب تسويته يومياً' })}
            ${kpiCard({ label: 'عمولات مستحقة', value: ctx.fmt(commissionDue), icon: 'hand-holding-dollar', tone: commissionDue ? 'warn' : 'default', hint: 'مستحقات غير مصروفة' })}
        </div>

        ${panel({
            className: 'mt-16',
            title: 'مركز التوصيل',
            body: tabs({
                items: [
                    { id: 'board', label: 'لوحة التوصيل', count: active.length, icon: 'table-columns' },
                    { id: 'drivers', label: 'السائقون', count: drivers.length, icon: 'users' },
                    { id: 'performance', label: 'الأداء', icon: 'chart-line' },
                    { id: 'settlements', label: 'العهد والعمولات', icon: 'money-bill-transfer' }
                ],
                active: tab,
                act: 'tab'
            }) + renderTab(ctx, { tab, drivers, deliveries, active })
        })}`;
    },

    mount(ctx, root) {
        const state = () => ctx.app.store.getState();

        function openAssign(deliveryId) {
            const st = state();
            const delivery = st.deliveries.find(d => d.id === deliveryId);
            if (!delivery) return;
            const drivers = st.drivers.filter(d => d.active !== false);
            const sorted = [...drivers].sort((a, b) => {
                const score = d => (d.status === 'available' ? 100 : 0) + (Number(d.rating) || 0) * 5 - (d.activeDeliveries || 0) * 10;
                return score(b) - score(a);
            });
            ctx.app.openModal({
                title: `إسناد توصيل ${delivery.number}`,
                body: `<div class="stack">
                    <dl class="kv">
                        <div><dt>العميل</dt><dd>${esc(delivery.customerName || '—')}</dd></div>
                        <div><dt>الهاتف</dt><dd dir="ltr">${esc(delivery.customerPhone || '—')}</dd></div>
                        <div><dt>العنوان</dt><dd>${esc(delivery.address || '—')}</dd></div>
                        <div><dt>قيمة الطلب</dt><dd>${ctx.fmt(delivery.orderTotal)}</dd></div>
                        <div><dt>الدفع</dt><dd>${delivery.cod ? 'نقداً عند التسليم' : 'مدفوع مسبقاً'}</dd></div>
                    </dl>
                    <div class="stack">
                        ${sorted.map((d, i) => `<label class="insight ${d.status === 'available' ? '' : 'warning'}" style="cursor:pointer">
                            ${avatar(d.name, { size: 34, tone: i })}
                            <div style="flex:1"><b>${esc(d.name)} ${i === 0 && d.status === 'available' ? '<span class="badge ok">مقترح</span>' : ''}</b>
                                <p>${esc(DRIVER_STATUS[d.status] || d.status)} • ${num(d.activeDeliveries || 0)} توصيل نشط • تقييم ${(d.rating || 4.5).toFixed(1)}</p></div>
                            <input type="radio" name="driver" value="${d.id}" ${i === 0 && d.status === 'available' ? 'checked' : ''}>
                        </label>`).join('')}
                    </div>
                </div>`,
                footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="assign">إسناد</button>`,
                onMount(modalRoot) {
                    bindActs(modalRoot, {
                        assign: () => {
                            const selected = modalRoot.querySelector('[name=driver]:checked');
                            if (!selected) return ctx.app.toast('اختر سائقاً', 'warn');
                            const result = ctx.actions.assignDelivery(deliveryId, selected.value);
                            if (result) ctx.app.closeModal();
                        }
                    });
                }
            });
        }

        function openSettle(driverId) {
            const driver = state().drivers.find(d => d.id === driverId);
            if (!driver) return;
            ctx.app.openModal({
                title: `تسوية عهدة ${driver.name}`,
                size: 'narrow',
                body: `<div class="stack">
                    <dl class="kv">
                        <div><dt>نقد بعهدته</dt><dd>${ctx.fmt(driver.cashOnHand || 0)}</dd></div>
                        <div><dt>عمولات مستحقة</dt><dd>${ctx.fmt(driver.earningsPending || 0)}</dd></div>
                    </dl>
                    <label class="field"><span class="field-label">المبلغ المسلَّم للمطعم</span>
                        <input name="amount" type="number" min="0" step="0.01" value="${((driver.cashOnHand || 0) / 100).toFixed(2)}"></label>
                    <div class="notice">سيُنشأ قيد: مدين الصندوق / دائن عهدة السائق.</div>
                </div>`,
                footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="confirm">تسوية</button>`,
                onMount(modalRoot) {
                    bindActs(modalRoot, {
                        confirm: () => {
                            const amount = Math.round((Number(modalRoot.querySelector('[name=amount]').value) || 0) * 100);
                            if (amount <= 0) return ctx.app.toast('أدخل مبلغاً صحيحاً', 'warn');
                            const result = ctx.actions.settleDriverCash(driver.id, amount);
                            if (result) ctx.app.closeModal();
                        }
                    });
                }
            });
        }

        function openPayCommission(driverId) {
            const driver = state().drivers.find(d => d.id === driverId);
            if (!driver) return;
            ctx.app.openModal({
                title: `صرف عمولات ${driver.name}`,
                size: 'narrow',
                body: `<div class="stack">
                    <dl class="kv"><div><dt>المستحق</dt><dd>${ctx.fmt(driver.earningsPending || 0)}</dd></div></dl>
                    <label class="field"><span class="field-label">المبلغ المصروف</span>
                        <input name="amount" type="number" min="0" step="0.01" value="${((driver.earningsPending || 0) / 100).toFixed(2)}"></label>
                </div>`,
                footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="confirm">صرف</button>`,
                onMount(modalRoot) {
                    bindActs(modalRoot, {
                        confirm: () => {
                            const amount = Math.round((Number(modalRoot.querySelector('[name=amount]').value) || 0) * 100);
                            const result = ctx.actions.payDriverCommission(driver.id, amount);
                            if (result) ctx.app.closeModal();
                        }
                    });
                }
            });
        }

        function openDriverForm(driverId = null) {
            const st = state();
            const driver = driverId ? st.drivers.find(d => d.id === driverId) : null;
            const zones = st.zones || [];
            ctx.app.openModal({
                title: driver ? `تعديل ${driver.name}` : 'سائق جديد',
                body: `<div class="form-grid">
                    <label class="field"><span class="field-label">الاسم</span><input name="name" value="${esc(driver?.name || '')}"></label>
                    <label class="field"><span class="field-label">الهاتف</span><input name="phone" dir="ltr" value="${esc(driver?.phone || '')}"></label>
                    <label class="field"><span class="field-label">المركبة</span><select name="vehicle">
                        ${['دراجة نارية', 'سيارة', 'سيارة تبريد'].map(v => `<option ${driver?.vehicle === v ? 'selected' : ''}>${v}</option>`).join('')}
                    </select></label>
                    <label class="field"><span class="field-label">الحالة</span><select name="status">
                        ${Object.entries(DRIVER_STATUS).map(([id, label]) => `<option value="${id}" ${driver?.status === id ? 'selected' : ''}>${label}</option>`).join('')}
                    </select></label>
                    <label class="field"><span class="field-label">الحد الأقصى للتوصيلات المتزامنة</span><input name="maxConcurrent" type="number" min="1" max="10" value="${driver?.maxConcurrent || 3}"></label>
                    <label class="field"><span class="field-label">المناطق</span>
                        <select name="zoneIds" multiple size="3">${zones.map(z => `<option value="${z.id}" ${(driver?.zoneIds || []).includes(z.id) ? 'selected' : ''}>${esc(z.name)}</option>`).join('')}</select></label>
                </div>`,
                footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="save">حفظ</button>`,
                onMount(modalRoot) {
                    bindActs(modalRoot, {
                        save: () => {
                            const rootEl = modalRoot;
                            const data = {
                                name: rootEl.querySelector('[name=name]').value,
                                phone: rootEl.querySelector('[name=phone]').value,
                                vehicle: rootEl.querySelector('[name=vehicle]').value,
                                status: rootEl.querySelector('[name=status]').value,
                                maxConcurrent: Number(rootEl.querySelector('[name=maxConcurrent]').value) || 3,
                                zoneIds: [...rootEl.querySelector('[name=zoneIds]').selectedOptions].map(o => o.value)
                            };
                            if (!data.name) return ctx.app.toast('الاسم مطلوب', 'warn');
                            ctx.actions.saveDriver(driver ? { ...data, id: driver.id } : data);
                            ctx.app.closeModal();
                        }
                    });
                }
            });
        }

        bindActs(root, {
            tab: el => {
                ctx.vs.tab = el.dataset.tab;
                ctx.app.rerender();
            },
            'new-driver': () => openDriverForm(),
            'edit-driver': el => openDriverForm(el.dataset.id),
            assign: el => openAssign(el.dataset.id),
            'auto-assign': el => {
                const result = ctx.actions.assignDelivery(el.dataset.id, null);
                if (!result) ctx.app.toast('تعذر الإسناد التلقائي', 'warn');
            },
            advance: el => {
                const status = el.dataset.status;
                const next = NEXT_ACTION[status];
                if (!next) return;
                ctx.actions.updateDeliveryStatus(el.dataset.id, next.to);
            },
            fail: el => ctx.actions.updateDeliveryStatus(el.dataset.id, 'failed'),
            settle: el => openSettle(el.dataset.id),
            'pay-commission': el => openPayCommission(el.dataset.id),
            'settle-all': () => {
                const drivers = state().drivers.filter(d => (d.cashOnHand || 0) > 0);
                if (!drivers.length) return ctx.app.toast('لا عهد نقدية للتسوية', 'info');
                ctx.app.openModal({
                    title: 'تسوية عهد جميع السائقين',
                    body: table({
                        columns: [
                            { label: 'السائق', render: d => esc(d.name) },
                            { label: 'النقد بعهدته', align: 'num', render: d => ctx.fmt(d.cashOnHand || 0) },
                            { label: '', align: 'left', render: d => `<button class="btn sm primary" data-act="settle" data-id="${d.id}">تسوية</button>` }
                        ],
                        rows: drivers
                    })
                });
            },
            'goto-sales': () => { location.hash = '#/sales'; }
        });
    }
};

function renderTab(ctx, { tab, drivers, deliveries, active }) {
    if (tab === 'drivers') {
        return `<div class="driver-grid">
            ${drivers.map((d, i) => {
                const driverActive = deliveries.filter(x => x.driverId === d.id && ['assigned', 'picked_up', 'on_the_way'].includes(x.status));
                const loadPct = ((d.activeDeliveries || 0) / (d.maxConcurrent || 3)) * 100;
                return `<div class="driver-card">
                    <div class="driver-head">
                        ${avatar(d.name, { size: 40, tone: i })}
                        <div style="flex:1"><b>${esc(d.name)}</b><small>${esc(d.vehicle || '')} • ${esc(d.phone || '')}</small></div>
                        ${badge(DRIVER_STATUS[d.status] || d.status, DRIVER_TONE[d.status] || 'default')}
                    </div>
                    <div class="driver-stats">
                        <div><span>توصيلات نشطة</span><b>${num(d.activeDeliveries || 0)} / ${num(d.maxConcurrent || 3)}</b></div>
                        <div><span>تقييم</span><b>★ ${(d.rating || 4.5).toFixed(1)}</b></div>
                        <div><span>نقد بعهدته</span><b>${ctx.fmt(d.cashOnHand || 0)}</b></div>
                        <div><span>مستحقات</span><b>${ctx.fmt(d.earningsPending || 0)}</b></div>
                    </div>
                    ${progressBar(loadPct, { tone: loadPct > 80 ? 'danger' : loadPct > 50 ? 'warn' : 'ok' })}
                    <div class="driver-actions">
                        <button class="btn sm ghost" data-act="settle" data-id="${d.id}">تسوية نقد</button>
                        <button class="btn sm ghost" data-act="pay-commission" data-id="${d.id}">صرف عمولة</button>
                        <button class="icon-btn ghost" data-act="edit-driver" data-id="${d.id}" title="تعديل"><i class="fa-solid fa-pen"></i></button>
                    </div>
                </div>`;
            }).join('') || emptyState('user-group', 'لا سائقين', 'أضف سائقاً لبدء التوصيل')}
        </div>`;
    }

    if (tab === 'performance') {
        const rows = drivers.map(d => ({ driver: d, perf: driverPerformance(d, deliveries) }));
        return table({
            columns: [
                { label: 'السائق', render: r => `<div class="cell-main">${esc(r.driver.name)}</div><span class="cell-sub">${esc(r.driver.vehicle || '')}</span>` },
                { label: 'تم التسليم', align: 'center', render: r => num(r.perf.delivered) },
                { label: 'فشل', align: 'center', render: r => r.perf.failed ? `<span class="text-danger">${num(r.perf.failed)}</span>` : '0' },
                { label: 'نسبة النجاح', align: 'center', render: r => `${progressBar(r.perf.successRate, { tone: r.perf.successRate >= 90 ? 'ok' : 'warn' })} <span class="small">${r.perf.successRate}%</span>` },
                { label: 'متوسط الوقت', align: 'center', render: r => r.perf.avgMinutes ? `${num(r.perf.avgMinutes)} د` : '—' },
                { label: 'العمولات', align: 'num', render: r => ctx.fmt(r.perf.earnings) },
                { label: 'البقشيش', align: 'num', render: r => ctx.fmt(r.perf.tips) }
            ],
            rows,
            emptyText: 'لا بيانات أداء'
        });
    }

    if (tab === 'settlements') {
        const rows = drivers.map(d => {
            const cashDeliveries = deliveries.filter(x => x.driverId === d.id && x.status === 'delivered' && x.cod);
            const recon = reconcileDriverCash({
                deliveries: cashDeliveries,
                handovers: [],
                openingFloat: 0
            });
            return { driver: d, recon };
        });
        return `${table({
            columns: [
                { label: 'السائق', render: r => `<div class="cell-main">${esc(r.driver.name)}</div><span class="cell-sub">${num(r.recon.orders)} طلب نقدي</span>` },
                { label: 'محصّل', align: 'num', render: r => ctx.fmt(r.recon.collected) },
                { label: 'نقد بعهدته', align: 'num', render: r => `<b>${ctx.fmt(r.driver.cashOnHand || 0)}</b>` },
                { label: 'عمولات مستحقة', align: 'num', render: r => ctx.fmt(r.driver.earningsPending || 0) },
                { label: 'آخر تسوية', render: r => r.driver.lastSettlementAt ? relativeTime(r.driver.lastSettlementAt) : 'لم تتم' },
                { label: '', align: 'left', render: r => `<div class="actions">
                    <button class="btn sm ghost" data-act="settle" data-id="${r.driver.id}">تسوية</button>
                    <button class="btn sm primary" data-act="pay-commission" data-id="${r.driver.id}">صرف</button>
                </div>` }
            ],
            rows,
            emptyText: 'لا سائقين'
        })}
        <div class="banner info mt-16"><i class="fa-solid fa-circle-info"></i><div class="banner-text">
            <b>سياسة العهدة</b><p>كل طلب دفع عند الاستلام يبقى في ذمة السائق (حساب عهدة) حتى التسوية — لا يُعتبر نقداً في الصندوق قبل استلامه فعلياً.</p>
        </div></div>`;
    }

    // board
    const columns = ['pending', 'assigned', 'on_the_way', 'delivered'];
    return `<div class="row between mb-16">
            <span class="notice">اسند التوصيلات، تابع الحالة، وسجّل التسليم — كل تسليم ينشئ عمولة وقيداً محاسبياً.</span>
            <button class="btn sm ghost" data-act="auto-assign-all" style="display:none"></button>
        </div>
        <div class="kanban">
            ${columns.map(status => {
                const items = deliveries.filter(d => d.status === status || (status === 'on_the_way' && d.status === 'picked_up')).slice(0, 12);
                return `<div class="kanban-col">
                    <h4>${esc(DELIVERY_STATUS[status])}<span>${num(items.length)}</span></h4>
                    ${items.map(d => `<div class="delivery-card">
                        <div class="row between"><b>${esc(d.number || '')}</b>${badge(DELIVERY_STATUS[d.status] || d.status, STATUS_TONE[d.status] || 'default')}</div>
                        <span>${esc(d.customerName || 'عميل')} • ${ctx.fmt(d.orderTotal)}</span>
                        <div class="dc-foot"><span>${d.driverId ? esc(drivers.find(x => x.id === d.driverId)?.name || 'سائق') : 'بدون سائق'}</span><span>${relativeTime(d.createdAt)}</span></div>
                        <div class="row" style="gap:4px;margin-top:4px">
                            ${d.status === 'pending' ? `<button class="btn sm primary" data-act="auto-assign" data-id="${d.id}">إسناد تلقائي</button><button class="btn sm ghost" data-act="assign" data-id="${d.id}">اختيار</button>` : ''}
                            ${NEXT_ACTION[d.status] ? `<button class="btn sm primary" data-act="advance" data-status="${d.status}" data-id="${d.id}">${NEXT_ACTION[d.status].label}</button>` : ''}
                            ${['assigned', 'picked_up', 'on_the_way'].includes(d.status) ? `<button class="btn sm danger" data-act="fail" data-id="${d.id}">فشل</button>` : ''}
                            ${d.status === 'assigned' ? `<button class="btn sm ghost" data-act="assign" data-id="${d.id}">تغيير السائق</button>` : ''}
                        </div>
                    </div>`).join('') || '<div class="notice" style="padding:14px;text-align:center">لا توصيلات</div>'}
                </div>`;
            }).join('')}
        </div>`;
}
