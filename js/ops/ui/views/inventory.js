// ============================================================
//  المخزون — أصناف، أرصدة، استلام، تالف، جرد، أوامر شراء، موردون
// ============================================================
import * as ops from '../../domain/operations.js';
import { UNITS, MOVE_TYPES, stockStatus } from '../../domain/inventory.js';
import { kpiCard, panel, table, badge, button, esc, num, tabs, money } from '../components.js';
import { bindActs, downloadCsv } from '../dom.js';
import { formatDate, formatTime } from '../../core/dates.js';
import { sum } from '../../core/money.js';

const PO_STATUS = {
    draft: { label: 'مسودة', tone: 'default' },
    sent: { label: 'مُرسل', tone: 'info' },
    received: { label: 'مستلم', tone: 'ok' },
    partially_received: { label: 'مستلم جزئياً', tone: 'warn' },
    cancelled: { label: 'ملغى', tone: 'danger' }
};

const MOVE_TONE = { receipt: 'ok', sale: 'info', waste: 'danger', count: 'warn', transfer_in: 'ok', transfer_out: 'warn', issue: 'default', adjustment: 'info' };

function levelsFor(state, branchId, itemId) {
    return (state.levels || []).filter(l => l.itemId === itemId && (branchId === 'all' || l.branchId === branchId));
}

function onHand(state, branchId, itemId) {
    return sum(levelsFor(state, branchId, itemId).map(l => l.qty));
}

function avgCost(state, branchId, itemId) {
    const levels = levelsFor(state, branchId, itemId);
    const qty = sum(levels.map(l => l.qty));
    if (qty <= 0) return levels[0]?.avgCost || (state.items || []).find(i => i.id === itemId)?.unitCost || 0;
    return Math.round(sum(levels.map(l => l.qty * l.avgCost)) / qty);
}

export default {
    title: 'المخزون',
    subtitle: 'أرصدة لكل فرع، متوسط تكلفة مرجّح، أوامر شراء، وجرد دوري',

    render(ctx) {
        const state = ctx.state;
        const branchId = ctx.branchId;
        const tab = ctx.vs.tab || 'items';
        const items = (state.items || []).filter(i => i.active !== false);

        const stockValue = sum(items.map(i => onHand(state, branchId, i.id) * avgCost(state, branchId, i.id)));
        const low = items.filter(i => {
            const q = onHand(state, branchId, i.id);
            return i.reorderPoint && q <= i.reorderPoint;
        });
        const out = items.filter(i => onHand(state, branchId, i.id) <= 0);
        const openPOs = (state.purchaseOrders || []).filter(p => p.status !== 'received' && p.status !== 'cancelled');

        ctx.vs.pageActions = [
            button({ label: 'أمر شراء', act: 'new-po', tone: 'primary', icon: 'file-invoice' }),
            button({ label: 'استلام سريع', act: 'quick-receive', tone: 'ghost', icon: 'truck-ramp-box' }),
            button({ label: 'مادة جديدة', act: 'new-item', tone: 'ghost', icon: 'plus' }),
            button({ label: 'تصدير', act: 'export-items', tone: 'ghost', icon: 'file-csv' })
        ].join('');

        return `
        <div class="grid grid-4">
            ${kpiCard({ label: 'قيمة المخزون', value: ctx.fmt(stockValue), icon: 'boxes-stacked', hint: `${num(items.length)} مادة • ${num((state.levels || []).length)} رصيد فرعي` })}
            ${kpiCard({ label: 'تحت حد الطلب', value: num(low.length), icon: 'triangle-exclamation', tone: low.length ? 'warn' : 'ok', hint: low.length ? 'أنشئ أمر شراء مجمّع' : 'كل المواد بمستوى آمن' })}
            ${kpiCard({ label: 'مواد نافدة', value: num(out.length), icon: 'ban', tone: out.length ? 'danger' : 'default', hint: out.length ? 'قد توقف أصنافاً عن البيع' : 'لا نواقص' })}
            ${kpiCard({ label: 'أوامر شراء معلّقة', value: num(openPOs.length), icon: 'file-invoice', tone: 'info', hint: ctx.fmt(sum(openPOs.map(p => p.total))) })}
        </div>

        ${panel({
            className: 'mt-16',
            title: 'إدارة المخزون',
            body: tabs({
                items: [
                    { id: 'items', label: 'المواد والأرصدة', count: items.length, icon: 'boxes-stacked' },
                    { id: 'po', label: 'أوامر الشراء', count: (state.purchaseOrders || []).length, icon: 'file-invoice' },
                    { id: 'suppliers', label: 'الموردون', count: (state.suppliers || []).length, icon: 'truck' },
                    { id: 'moves', label: 'حركات المخزون', count: (state.stockMoves || []).length, icon: 'right-left' }
                ],
                active: tab,
                act: 'tab'
            }) + renderTab(ctx, { tab, items, branchId, state })
        })}`;
    },

    mount(ctx, root) {
        const state = () => ctx.app.store.getState();
        const branchForAction = () => ctx.branchId === 'all'
            ? (state().branches.find(b => b.active !== false)?.id || 'main')
            : ctx.branchId;

        const itemOptions = () => state().items.map(i => ({ value: i.id, label: `${i.name} (${i.unit})` }));
        const supplierOptions = () => state().suppliers.map(s => ({ value: s.id, label: s.name }));
        const branchOptions = () => state().branches.map(b => ({ value: b.id, label: b.name }));

        function openNewItem() {
            ctx.app.openModal({
                title: 'مادة مخزون جديدة',
                body: `<form data-form="item" class="stack">
                    <div class="form-grid">
                        <label class="field"><span class="field-label">اسم المادة <b>*</b></span><input name="name" required placeholder="مثال: دجاج طازج"></label>
                        <label class="field"><span class="field-label">الرمز SKU</span><input name="sku" placeholder="CHK-001" dir="ltr"></label>
                        <label class="field"><span class="field-label">الوحدة</span><select name="unit">${Object.values(UNITS).map(u => `<option value="${u.id}">${u.label}</option>`).join('')}</select></label>
                        <label class="field"><span class="field-label">الفئة</span><input name="category" value="عام"></label>
                        <label class="field"><span class="field-label">تكلفة الوحدة</span><input name="unitCost" type="number" min="0" step="0.01" value="0"></label>
                        <label class="field"><span class="field-label">حد إعادة الطلب</span><input name="reorderPoint" type="number" min="0" step="0.01" value="0"></label>
                        <label class="field"><span class="field-label">الكمية المستهدفة (par)</span><input name="parLevel" type="number" min="0" step="0.01" value="0"></label>
                        <label class="field"><span class="field-label">المورد</span><select name="supplierId"><option value="">بدون</option>${supplierOptions().map(o => `<option value="${o.value}">${esc(o.label)}</option>`).join('')}</select></label>
                        <label class="field"><span class="field-label">الفرع للرصيد الافتتاحي</span><select name="branchId">${branchOptions().map(o => `<option value="${o.value}" ${o.value === branchForAction() ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select></label>
                        <label class="field"><span class="field-label">الرصيد الافتتاحي</span><input name="openingQty" type="number" min="0" step="0.001" value="0"></label>
                    </div>
                </form>`,
                footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="save-item">حفظ المادة</button>`,
                onMount(modalRoot) {
                    bindActs(modalRoot, {
                        'save-item': () => {
                            const form = modalRoot.querySelector('form');
                            const data = Object.fromEntries(new FormData(form).entries());
                            if (!data.name) return ctx.app.toast('اسم المادة مطلوب', 'warn');
                            const item = {
                                name: data.name, sku: data.sku, unit: data.unit, category: data.category || 'عام',
                                unitCost: Math.round(Number(data.unitCost) * 100) || 0,
                                reorderPoint: Number(data.reorderPoint) || 0,
                                parLevel: Number(data.parLevel) || 0,
                                supplierId: data.supplierId || null
                            };
                            const result = ctx.actions.addItem(item, data.branchId, Number(data.openingQty) || 0);
                            if (result) ctx.app.closeModal();
                        }
                    });
                }
            });
        }

        function openQuickReceive(itemId = '') {
            ctx.app.openModal({
                title: 'استلام مخزون',
                body: `<div class="stack">
                    <label class="field"><span class="field-label">المادة <b>*</b></span>
                        <select name="itemId">${itemOptions().map(o => `<option value="${o.value}" ${o.value === itemId ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select></label>
                    <div class="form-grid">
                        <label class="field"><span class="field-label">الكمية</span><input name="qty" type="number" min="0" step="0.001" value="1"></label>
                        <label class="field"><span class="field-label">تكلفة الوحدة</span><input name="unitCost" type="number" min="0" step="0.01" value="0"></label>
                        <label class="field"><span class="field-label">الفرع</span><select name="branchId">${branchOptions().map(o => `<option value="${o.value}" ${o.value === branchForAction() ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select></label>
                        <label class="field"><span class="field-label">رقم فاتورة المورد</span><input name="invoiceNo" placeholder="اختياري"></label>
                    </div>
                    <div class="notice" id="receiveHint">سيُحدَّث متوسط التكلفة المرجّح تلقائياً ويُنشأ قيد مشتريات.</div>
                </div>`,
                footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="confirm">استلام</button>`,
                onMount(modalRoot) {
                    const itemSelect = modalRoot.querySelector('[name=itemId]');
                    const costInput = modalRoot.querySelector('[name=unitCost]');
                    const syncCost = () => {
                        const item = state().items.find(i => i.id === itemSelect.value);
                        if (item) costInput.value = (item.unitCost / 100).toFixed(2);
                    };
                    itemSelect.addEventListener('change', syncCost);
                    syncCost();
                    bindActs(modalRoot, {
                        confirm: () => {
                            const qty = Number(modalRoot.querySelector('[name=qty]').value);
                            const unitCost = Math.round(Number(costInput.value) * 100);
                            if (!qty || qty <= 0) return ctx.app.toast('أدخل كمية صحيحة', 'warn');
                            const result = ctx.actions.quickReceive({
                                itemId: itemSelect.value,
                                qty,
                                unitCost,
                                branchId: modalRoot.querySelector('[name=branchId]').value,
                                invoiceNo: modalRoot.querySelector('[name=invoiceNo]').value
                            });
                            if (result) ctx.app.closeModal();
                        }
                    });
                }
            });
        }

        function openWaste(itemId = '') {
            ctx.app.openModal({
                title: 'تسجيل تالف / هدر',
                body: `<div class="stack">
                    <label class="field"><span class="field-label">المادة</span>
                        <select name="itemId">${itemOptions().map(o => `<option value="${o.value}" ${o.value === itemId ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select></label>
                    <div class="form-grid">
                        <label class="field"><span class="field-label">الكمية التالفة</span><input name="qty" type="number" min="0" step="0.001" value="1"></label>
                        <label class="field"><span class="field-label">الفرع</span><select name="branchId">${branchOptions().map(o => `<option value="${o.value}" ${o.value === branchForAction() ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select></label>
                    </div>
                    <label class="field"><span class="field-label">السبب</span>
                        <select name="reason"><option>انتهاء صلاحية</option><option>تلف أثناء التخزين</option><option>خطأ تحضير</option><option>كسر/سكب</option><option>أخرى</option></select></label>
                    <div class="banner warn"><i class="fa-solid fa-triangle-exclamation"></i><div class="banner-text"><p>سيُخصم من المخزون ويُسجّل كمصروف هدر في المحاسبة.</p></div></div>
                </div>`,
                footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn danger" data-act="confirm">تسجيل التالف</button>`,
                onMount(modalRoot) {
                    bindActs(modalRoot, {
                        confirm: () => {
                            const data = Object.fromEntries(new FormData(modalRoot.querySelector('.modal-body')).entries());
                            const result = ctx.actions.recordWaste({
                                itemId: modalRoot.querySelector('[name=itemId]').value,
                                qty: Number(modalRoot.querySelector('[name=qty]').value),
                                reason: modalRoot.querySelector('[name=reason]').value,
                                branchId: modalRoot.querySelector('[name=branchId]').value
                            });
                            if (result) ctx.app.closeModal();
                        }
                    });
                }
            });
        }

        function openCount() {
            const st = state();
            const branchId = branchForAction();
            const rows = st.items.filter(i => i.active !== false).map(i => {
                const q = onHand(st, branchId, i.id);
                return { item: i, current: q };
            });
            ctx.app.openModal({
                title: 'جرد المخزون',
                size: 'wide',
                body: `<div class="banner info mb-16"><i class="fa-solid fa-clipboard-check"></i><div class="banner-text"><b>الفرع: ${esc(st.branches.find(b => b.id === branchId)?.name || branchId)}</b><p>أدخل الكميات المعدودة فعلياً — تُسوّى الفروقات تلقائياً بقيد محاسبي.</p></div></div>
                <div class="table-wrap" style="max-height:400px;overflow-y:auto">
                    <table class="tbl"><thead><tr><th>المادة</th><th>الرصيد الحالي</th><th>الكمية المعدودة</th><th>الفرق</th></tr></thead>
                    <tbody>${rows.map(r => `<tr>
                        <td>${esc(r.item.name)} <span class="cell-sub">${esc(r.item.unit)}</span></td>
                        <td class="num">${num(r.current, 2)}</td>
                        <td><input type="number" step="0.001" min="0" value="${r.current}" data-item="${r.item.id}" data-current="${r.current}" style="width:100px;border:1px solid var(--line);border-radius:8px;padding:5px 7px;background:var(--surface-2)"></td>
                        <td class="num" data-diff="${r.item.id}">0</td>
                    </tr>`).join('')}</tbody></table>
                </div>`,
                footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="confirm">حفظ الجرد</button>`,
                onMount(modalRoot) {
                    modalRoot.addEventListener('input', (event) => {
                        const input = event.target.closest('[data-item]');
                        if (!input) return;
                        const diff = (Number(input.value) || 0) - Number(input.dataset.current);
                        const cell = modalRoot.querySelector(`[data-diff="${input.dataset.item}"]`);
                        if (cell) {
                            cell.textContent = num(diff, 2);
                            cell.className = `num ${diff === 0 ? '' : diff > 0 ? 'text-ok' : 'text-danger'}`;
                        }
                    });
                    bindActs(modalRoot, {
                        confirm: () => {
                            const counts = [...modalRoot.querySelectorAll('[data-item]')]
                                .map(input => ({ itemId: input.dataset.item, countedQty: Number(input.value) || 0 }))
                                .filter(row => Math.abs(row.countedQty - Number(modalRoot.querySelector(`[data-item="${row.itemId}"]`).dataset.current)) > 0.0001);
                            if (!counts.length) return ctx.app.toast('لا فروقات للتسوية', 'info');
                            const result = ctx.actions.stockCount(counts, branchId);
                            if (result) ctx.app.closeModal();
                        }
                    });
                }
            });
        }

        function openItemHistory(itemId) {
            const st = state();
            const item = st.items.find(i => i.id === itemId);
            const moves = (st.stockMoves || []).filter(m => m.itemId === itemId).sort((a, b) => new Date(b.at) - new Date(a.at)).slice(0, 60);
            const prices = ops.itemSupplierPrices(st, itemId);
            ctx.app.openModal({
                title: `حركات ${item?.name || ''}`,
                size: 'wide',
                body: `${table({
                    columns: [
                        { label: 'التاريخ', render: m => formatDate(m.at, { withTime: true }) },
                        { label: 'النوع', render: m => badge(MOVE_TYPES[m.type] || m.type, MOVE_TONE[m.type] || 'default') },
                        { label: 'الكمية', align: 'num', render: m => `<b class="${m.qty < 0 ? 'text-danger' : 'text-ok'}">${m.qty > 0 ? '+' : ''}${num(m.qty, 2)}</b>` },
                        { label: 'تكلفة الوحدة', align: 'num', render: m => ctx.fmt(m.unitCost) },
                        { label: 'القيمة', align: 'num', render: m => ctx.fmt(m.value) },
                        { label: 'المرجع', render: m => esc(m.note || m.refType || '—') }
                    ],
                    rows: moves,
                    emptyText: 'لا حركات مسجلة'
                })}
                <h4 style="margin:16px 0 8px">مقارنة أسعار الموردين</h4>
                ${table({
                    columns: [
                        { label: 'المورد', render: row => `<b>${esc(row.supplierName)}</b>` },
                        { label: 'آخر تكلفة', align: 'num', render: row => ctx.fmt(row.lastCost) },
                        { label: 'آخر استلام', render: row => row.lastAt ? formatDate(row.lastAt) : '—' },
                        { label: 'أقل/أعلى', align: 'num', render: row => `${ctx.fmt(row.minCost)} / ${ctx.fmt(row.maxCost)}` },
                        { label: 'الكمية', align: 'num', render: row => num(row.qty, 2) },
                        { label: 'التقييم', align: 'center', render: row => row === prices[0] ? badge('الأفضل سعراً', 'ok') : badge('أعلى', 'default') }
                    ],
                    rows: prices,
                    emptyText: 'لا استلامات مسعّرة لهذه المادة'
                })}`
            });
        }

        function openNewPO() {
            const lines = [{ itemId: state().items[0]?.id || '', qty: 1, unitCost: 0 }];
            const branchId = branchForAction();
            const renderLines = () => lines.map((line, idx) => `<tr>
                <td><select data-line="itemId" data-idx="${idx}" style="width:100%;border:1px solid var(--line);border-radius:8px;padding:5px;background:var(--surface-2)">
                    ${itemOptions().map(o => `<option value="${o.value}" ${o.value === line.itemId ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}
                </select></td>
                <td><input data-line="qty" data-idx="${idx}" type="number" min="0" step="0.001" value="${line.qty}" style="width:90px;border:1px solid var(--line);border-radius:8px;padding:5px;background:var(--surface-2)"></td>
                <td><input data-line="unitCost" data-idx="${idx}" type="number" min="0" step="0.01" value="${(line.unitCost / 100).toFixed(2)}" style="width:100px;border:1px solid var(--line);border-radius:8px;padding:5px;background:var(--surface-2)"></td>
                <td class="num" data-line-total="${idx}">${ctx.fmt(Math.round(line.qty * line.unitCost))}</td>
                <td><button class="icon-btn danger ghost" data-remove-line="${idx}"><i class="fa-solid fa-trash"></i></button></td>
            </tr>`).join('');

            ctx.app.openModal({
                title: 'أمر شراء جديد',
                size: 'wide',
                body: `<div class="form-grid mb-16">
                        <label class="field"><span class="field-label">المورد</span>
                            <select name="supplierId"><option value="">بدون مورد</option>${supplierOptions().map(o => `<option value="${o.value}">${esc(o.label)}</option>`).join('')}</select></label>
                        <label class="field"><span class="field-label">الفرع المستلم</span>
                            <select name="branchId">${branchOptions().map(o => `<option value="${o.value}" ${o.value === branchId ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select></label>
                        <label class="field"><span class="field-label">تاريخ التوريد المتوقع</span><input name="expectedAt" type="date" value="${new Date().toISOString().slice(0, 10)}"></label>
                    </div>
                    <div class="table-wrap"><table class="tbl"><thead><tr><th>المادة</th><th>الكمية</th><th>تكلفة الوحدة</th><th>الإجمالي</th><th></th></tr></thead>
                    <tbody id="poLines">${renderLines()}</tbody></table></div>
                    <button class="btn sm ghost mt-16" data-act="add-line"><i class="fa-solid fa-plus"></i> إضافة سطر</button>
                    <div class="row between mt-16" style="border-top:1px solid var(--line);padding-top:10px">
                        <span class="notice">ضريبة القيمة المضافة ${ctx.settings.vatRate}% تُحتسب عند الاستلام</span>
                        <b id="poTotal">${ctx.fmt(0)}</b>
                    </div>`,
                footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button>
                         <button class="btn ghost" data-act="save-send">حفظ وإرسال</button>
                         <button class="btn primary" data-act="save">حفظ كمسودة</button>`,
                onMount(modalRoot) {
                    const syncLine = (idx, key, value) => {
                        if (key === 'itemId') {
                            lines[idx].itemId = value;
                            const item = state().items.find(i => i.id === value);
                            if (item) {
                                lines[idx].unitCost = item.unitCost;
                                const costInput = modalRoot.querySelector(`[data-line="unitCost"][data-idx="${idx}"]`);
                                if (costInput) costInput.value = (item.unitCost / 100).toFixed(2);
                            }
                        } else if (key === 'qty') lines[idx].qty = Number(value) || 0;
                        else if (key === 'unitCost') lines[idx].unitCost = Math.round((Number(value) || 0) * 100);
                        const cell = modalRoot.querySelector(`[data-line-total="${idx}"]`);
                        if (cell) cell.textContent = ctx.fmt(Math.round(lines[idx].qty * lines[idx].unitCost));
                        modalRoot.querySelector('#poTotal').textContent = ctx.fmt(sum(lines.map(l => Math.round(l.qty * l.unitCost))));
                    };

                    modalRoot.addEventListener('change', (event) => {
                        const input = event.target.closest('[data-line]');
                        if (input) syncLine(Number(input.dataset.idx), input.dataset.line, input.value);
                    });
                    modalRoot.addEventListener('input', (event) => {
                        const input = event.target.closest('[data-line]');
                        if (input && input.dataset.line !== 'itemId') syncLine(Number(input.dataset.idx), input.dataset.line, input.value);
                    });
                    modalRoot.addEventListener('click', (event) => {
                        const remove = event.target.closest('[data-remove-line]');
                        if (remove) {
                            if (lines.length <= 1) return;
                            lines.splice(Number(remove.dataset.removeLine), 1);
                            modalRoot.querySelector('#poLines').innerHTML = renderLines();
                        }
                    });
                    bindActs(modalRoot, {
                        'add-line': () => {
                            lines.push({ itemId: state().items[0]?.id || '', qty: 1, unitCost: state().items[0]?.unitCost || 0 });
                            modalRoot.querySelector('#poLines').innerHTML = renderLines();
                        },
                        save: () => {
                            const result = ctx.actions.createPO({
                                supplierId: modalRoot.querySelector('[name=supplierId]').value || null,
                                branchId: modalRoot.querySelector('[name=branchId]').value,
                                expectedAt: modalRoot.querySelector('[name=expectedAt]').value,
                                lines: lines.filter(l => l.itemId && l.qty > 0),
                                createdBy: ctx.app.user.name
                            });
                            if (result) ctx.app.closeModal();
                        },
                        'save-send': () => {
                            const result = ctx.actions.createPO({
                                supplierId: modalRoot.querySelector('[name=supplierId]').value || null,
                                branchId: modalRoot.querySelector('[name=branchId]').value,
                                expectedAt: modalRoot.querySelector('[name=expectedAt]').value,
                                lines: lines.filter(l => l.itemId && l.qty > 0),
                                createdBy: ctx.app.user.name
                            });
                            if (result) {
                                ctx.actions.sendPO(result.purchaseOrder.id);
                                ctx.app.closeModal();
                            }
                        }
                    });
                }
            });
        }

        function openReceivePO(poId) {
            const po = state().purchaseOrders.find(p => p.id === poId);
            if (!po) return;
            const remainingFor = line => Math.max(0, (Number(line.qty) || 0) - (Number(line.receivedQty) || 0));
            const pending = po.lines.reduce((total, line) => total + remainingFor(line), 0);
            const receivedTotal = (po.receipts || []).reduce((total, receipt) => total + (Number(receipt.total) || 0), 0);
            const body = () => `<div class="stack">
                <dl class="kv">
                    <div><dt>المورد</dt><dd>${esc(state().suppliers.find(s => s.id === po.supplierId)?.name || '—')}</dd></div>
                    <div><dt>الفرع</dt><dd>${esc(state().branches.find(b => b.id === po.branchId)?.name || po.branchId)}</dd></div>
                    <div><dt>إجمالي الاستلامات السابقة</dt><dd>${ctx.fmt(receivedTotal)}</dd></div>
                    <div><dt>الكميات المتبقية</dt><dd>${num(pending, 2)}</dd></div>
                </dl>
                <div class="table-wrap"><table class="tbl"><thead><tr><th>المادة</th><th>المطلوب</th><th>مستلم سابقاً</th><th>المستلم الآن</th><th>التكلفة</th></tr></thead>
                <tbody>${po.lines.map((l, idx) => {
                    const left = remainingFor(l);
                    return `<tr>
                    <td>${esc(state().items.find(i => i.id === l.itemId)?.name || l.itemId)}</td>
                    <td class="num">${num(l.qty, 2)}</td>
                    <td class="num">${num(l.receivedQty || 0, 2)}</td>
                    <td><input data-receive="${idx}" type="number" min="0" max="${left}" step="0.001" value="${left}" ${left ? '' : 'disabled'} style="width:90px;border:1px solid var(--line);border-radius:8px;padding:5px;background:var(--surface-2)"></td>
                    <td class="num">${ctx.fmt(l.unitCost)}</td>
                </tr>`;
                }).join('')}</tbody></table></div>
                <div class="form-grid">
                    <label class="field"><span class="field-label">فاتورة المورد</span><input name="invoiceNo" placeholder="INV-…"></label>
                    <label class="field"><span class="field-label">المبلغ المدفوع الآن</span><input name="paid" type="number" min="0" step="0.01" value="0"><span class="field-hint">لا يتجاوز قيمة هذا الاستلام شامل الضريبة</span></label>
                    <label class="field"><span class="field-label">طريقة الدفع</span>
                        <select name="paymentMethod"><option value="cash">نقداً</option><option value="bank">بنك</option><option value="credit">آجل (ذمم)</option></select></label>
                </div>
                <div class="banner info"><i class="fa-solid fa-circle-info"></i><div class="banner-text"><p>سيُحدَّث متوسط التكلفة، ويُنشأ قيد مخزون/ضريبة مشتريات/ذمم موردين. الاستلام الجزئي يبقي الأمر مفتوحاً للمتبقي.</p></div></div>
            </div>`;

            ctx.app.openModal({
                title: `استلام ${po.number}`,
                size: 'wide',
                body: body(),
                footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="confirm">تأكيد الاستلام</button>`,
                onMount(modalRoot) {
                    const methodInput = modalRoot.querySelector('[name=paymentMethod]');
                    const paidInput = modalRoot.querySelector('[name=paid]');
                    const syncPaid = () => {
                        if (methodInput.value === 'credit') {
                            paidInput.value = '0';
                            paidInput.disabled = true;
                        } else {
                            paidInput.disabled = false;
                        }
                    };
                    methodInput.addEventListener('change', syncPaid);
                    syncPaid();
                    bindActs(modalRoot, {
                        confirm: () => {
                            const receivedLines = po.lines.map((l, idx) => {
                                const input = modalRoot.querySelector(`[data-receive="${idx}"]`);
                                return {
                                    itemId: l.itemId,
                                    qty: Number(input?.value) || 0,
                                    unitCost: l.unitCost
                                };
                            }).filter(l => l.qty > 0);
                            if (!receivedLines.length) return ctx.app.toast('أدخل كميات مستلمة', 'warn');
                            const result = ctx.actions.receivePO(po.id, {
                                receivedLines,
                                paid: Math.round((Number(modalRoot.querySelector('[name=paid]').value) || 0) * 100),
                                paymentMethod: modalRoot.querySelector('[name=paymentMethod]').value,
                                invoiceNo: modalRoot.querySelector('[name=invoiceNo]').value
                            });
                            if (result) ctx.app.closeModal();
                        }
                    });
                }
            });
        }

        function openAddSupplier() {
            ctx.app.openModal({
                title: 'مورد جديد',
                body: `<div class="form-grid">
                    <label class="field"><span class="field-label">اسم المورد</span><input name="name" required></label>
                    <label class="field"><span class="field-label">الهاتف</span><input name="phone" dir="ltr"></label>
                    <label class="field"><span class="field-label">شروط الدفع</span><input name="terms" placeholder="نقدي / 30 يوم"></label>
                    <label class="field"><span class="field-label">مهلة السداد (أيام)</span><input name="paymentTermsDays" type="number" min="0" max="365" step="1" value="30"><span class="field-hint">تُحسب منها أعمار مستحقات كل استلام.</span></label>
                    <label class="field"><span class="field-label">الرصيد الافتتاحي</span><input name="openingBalance" type="number" min="0" step="0.01" value="0" placeholder="0.00"><span class="field-hint">المبلغ المستحق للمورد قبل بدء الحركات (اختياري)</span></label>
                    <label class="field"><span class="field-label">ملاحظات</span><input name="notes"></label>
                </div>`,
                footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="save">حفظ</button>`,
                onMount(modalRoot) {
                    bindActs(modalRoot, {
                        save: () => {
                            const data = Object.fromEntries(new FormData(modalRoot.querySelector('.modal-body')).entries());
                            if (!data.name) return ctx.app.toast('اسم المورد مطلوب', 'warn');
                            ctx.actions.addSupplier(data);
                            ctx.app.closeModal();
                        }
                    });
                }
            });
        }

        function openSupplierPayment(supplierId) {
            const supplier = state().suppliers.find(entry => entry.id === supplierId);
            if (!supplier) return;
            const balance = ops.supplierBalance(state(), supplierId);
            if (balance <= 0) {
                ctx.app.toast('لا يوجد رصيد مستحق لهذا المورد', 'info');
                return;
            }
            const today = new Date().toISOString().slice(0, 10);
            ctx.app.openModal({
                title: `سداد للمورد — ${supplier.name}`,
                size: 'narrow',
                body: `<form id="supplierPayForm" class="form-grid">
                    <label class="field"><span class="field-label">المبلغ</span><input name="amount" type="number" min="0.01" step="0.01" max="${(balance / 100).toFixed(2)}" required value="${(balance / 100).toFixed(2)}"></label>
                    <label class="field"><span class="field-label">التاريخ</span><input name="date" type="date" value="${today}" required></label>
                    <label class="field"><span class="field-label">طريقة السداد</span><select name="paymentAccount">
                        <option value="1000">نقداً — الصندوق</option>
                        <option value="1010">بنك</option>
                        <option value="1020">محفظة إلكترونية</option>
                    </select></label>
                    <label class="field"><span class="field-label">ملاحظة</span><input name="memo" placeholder="رقم شيك / حوالة"></label>
                    <input type="hidden" name="branchId" value="${esc(ctx.branchId === 'all' ? '' : ctx.branchId)}">
                </form>
                <div class="notice mt-16">الرصيد الحالي: <b>${ctx.fmt(balance)}</b> • سيُنشأ قيد سداد مرتبط بالمورد ويُخصم من الذمم الدائنة.</div>`,
                footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="save-supplier-payment">ترحيل السداد</button>`,
                onMount(modalRoot) {
                    const form = modalRoot.querySelector('#supplierPayForm');
                    let paymentToken = globalThis.crypto?.randomUUID?.()
                        || `supplier-payment-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
                    // أي تعديل بعد فشل الشبكة يغيّر الطلب فيأخذ مفتاحاً جديداً؛ إعادة الإرسال بلا تعديل تبقى idempotent.
                    form.addEventListener('input', () => {
                        paymentToken = globalThis.crypto?.randomUUID?.()
                            || `supplier-payment-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
                    });
                    bindActs(modalRoot, {
                        'save-supplier-payment': async () => {
                            const data = Object.fromEntries(new FormData(form).entries());
                            const cents = Math.round((Number(data.amount) || 0) * 100);
                            if (cents <= 0) return ctx.app.toast('أدخل مبلغاً صحيحاً', 'warn');
                            const result = await ctx.actions.paySupplier({
                                supplierId,
                                amount: cents,
                                paymentAccount: data.paymentAccount,
                                date: data.date,
                                memo: data.memo || `سداد مورد: ${supplier.name}`,
                                branchId: data.branchId || null,
                                idempotencyKey: paymentToken
                            });
                            if (result) ctx.app.closeModal();
                        }
                    });
                }
            });
        }

        function openSupplierPrepay(supplier) {
            const today = new Date().toISOString().slice(0, 10);
            ctx.app.openModal({
                title: `دفعة مقدمة — ${supplier.name}`,
                size: 'narrow',
                body: `<div class="stack">
                    <div class="notice">تُقيَّد الدفعة كأصل «سلف ومقدمات» (1150) ولا تُخفّض ذمة المورد حتى تُخصم على مستحقات قائمة.</div>
                    <label class="field"><span class="field-label">المبلغ (${esc(ctx.state.settings?.currency || 'ILS')})</span><input name="amount" type="number" min="0.01" step="0.01" required></label>
                    <label class="field"><span class="field-label">حساب الدفع</span>
                        <select name="paymentAccount"><option value="1000">نقدية الصندوق</option><option value="1010">البنك</option><option value="1020">محفظة إلكترونية</option></select></label>
                    <label class="field"><span class="field-label">التاريخ</span><input name="date" type="date" value="${today}"></label>
                    <label class="field"><span class="field-label">ملاحظة</span><input name="memo" maxlength="200" placeholder="دفعة مقدمة / عربون توريد"></label>
                </div>`,
                footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="save"><i class="fa-solid fa-check"></i> ترحيل الدفعة</button>`,
                onMount(modalRoot) {
                    bindActs(modalRoot, {
                        save: async () => {
                            const amount = Math.round((Number(modalRoot.querySelector('[name=amount]').value) || 0) * 100);
                            if (amount <= 0) return ctx.app.toast('أدخل مبلغاً صالحاً', 'warn');
                            const result = await ctx.actions.recordSupplierPrepayment(supplier.id, {
                                amount,
                                paymentAccount: modalRoot.querySelector('[name=paymentAccount]').value,
                                date: modalRoot.querySelector('[name=date]').value || null,
                                memo: modalRoot.querySelector('[name=memo]').value.trim(),
                                branchId: branchForAction(),
                                idempotencyKey: `prepay-${supplier.id}-${Date.now().toString(36)}`
                            });
                            if (!result) return;
                            ctx.app.closeModal();
                            const fresh = state().suppliers.find(entry => entry.id === supplier.id) || supplier;
                            openSupplierLedger(fresh.id);
                        }
                    });
                }
            });
        }

        function openSupplierPrepayApply(supplier) {
            const st = state();
            const balance = Math.max(0, Math.round(Number(supplier.prepaidBalance) || 0));
            const payable = ops.supplierBalance(st, supplier.id);
            if (!balance || !payable) return ctx.app.toast('لا دفعة مقدمة أو مستحقات قابلة للخصم', 'warn');
            const today = new Date().toISOString().slice(0, 10);
            ctx.app.openModal({
                title: `خصم دفعة مقدمة — ${supplier.name}`,
                size: 'narrow',
                body: `<div class="stack">
                    <div class="notice">المتاح ${ctx.fmt(balance)} • المستحق ${ctx.fmt(payable)}. يُخصم من الأقدم أولاً وفق أعمار المستحقات.</div>
                    <label class="field"><span class="field-label">المبلغ (${esc(ctx.state.settings?.currency || 'ILS')})</span><input name="amount" type="number" min="0.01" step="0.01" max="${(Math.min(balance, payable) / 100).toFixed(2)}" value="${(Math.min(balance, payable) / 100).toFixed(2)}"></label>
                    <label class="field"><span class="field-label">التاريخ</span><input name="date" type="date" value="${today}"></label>
                    <label class="field"><span class="field-label">ملاحظة</span><input name="memo" maxlength="200" placeholder="خصم دفعة مقدمة"></label>
                </div>`,
                footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="save"><i class="fa-solid fa-check"></i> ترحيل الخصم</button>`,
                onMount(modalRoot) {
                    bindActs(modalRoot, {
                        save: async () => {
                            const amount = Math.round((Number(modalRoot.querySelector('[name=amount]').value) || 0) * 100);
                            if (amount <= 0) return ctx.app.toast('أدخل مبلغاً صالحاً', 'warn');
                            if (amount > Math.min(balance, payable)) return ctx.app.toast('المبلغ يتجاوز المتاح', 'warn');
                            const result = await ctx.actions.applySupplierPrepayment(supplier.id, {
                                amount,
                                date: modalRoot.querySelector('[name=date]').value || null,
                                memo: modalRoot.querySelector('[name=memo]').value.trim(),
                                branchId: branchForAction(),
                                idempotencyKey: `prepay-apply-${supplier.id}-${Date.now().toString(36)}`
                            });
                            if (!result) return;
                            ctx.app.closeModal();
                            const fresh = state().suppliers.find(entry => entry.id === supplier.id) || supplier;
                            openSupplierLedger(fresh.id);
                        }
                    });
                }
            });
        }

        function openSupplierLedger(supplierId) {
            const supplier = state().suppliers.find(entry => entry.id === supplierId);
            if (!supplier) return;
            const payments = ops.supplierPayments(state(), supplierId);
            const orders = (state().purchaseOrders || []).filter(po => po.supplierId === supplierId);
            const due = ops.supplierDueRows(state(), supplierId);
            ctx.app.openModal({
                title: `كشف حساب — ${supplier.name}`,
                size: 'wide',
                body: `<div class="grid grid-4">
                    ${kpiCard({ label: 'الرصيد المستحق', value: ctx.fmt(ops.supplierBalance(state(), supplierId)), icon: 'file-invoice-dollar', tone: due.totals.outstanding ? 'warn' : 'ok' })}
                    ${kpiCard({ label: 'المتأخر', value: ctx.fmt(due.totals.overdue), icon: 'triangle-exclamation', tone: due.totals.overdue ? 'danger' : 'ok', hint: `${num(due.rows.filter(row => row.isOverdue).length)} استلام متأخر` })}
                    ${kpiCard({ label: 'أوامر الشراء', value: num(orders.length), icon: 'cart-flatbed', hint: `${num(payments.length)} سداد` })}
                    ${kpiCard({ label: 'شروط السداد', value: `${num(due.terms)} يوم`, icon: 'calendar-days', hint: 'تخصيص السدادات FIFO' })}
                    ${kpiCard({ label: 'دفعات مقدمة', value: ctx.fmt(supplier.prepaidBalance || 0), icon: 'wallet', tone: supplier.prepaidBalance ? 'info' : 'default', hint: 'أصل 1150 — لا تخفض الذمة قبل الخصم' })}
                </div>
                <div class="notice mt-16">أعمار المستحقات تخصّص السدادات على الأقدم أولاً. الرصيد الافتتاحي ودفعات الاستلام المسبقة لا تُحتسب مستحقة.</div>
                <h4 style="margin:16px 0 8px">المستحقات حسب الاستلام</h4>
                ${table({
                    columns: [
                        { label: 'المرجع', render: row => `<b>${esc(row.ref)}</b>${row.invoiceNo ? `<span class="cell-sub">فاتورة ${esc(row.invoiceNo)}</span>` : ''}` },
                        { label: 'تاريخ الاستلام', render: row => row.at ? formatDate(row.at) : '—' },
                        { label: 'الاستحقاق', render: row => row.dueDate ? formatDate(row.dueDate) : '—' },
                        { label: 'الحالة', align: 'center', render: row => row.isOverdue ? badge(`متأخر ${num(row.overdueDays)} يوم`, 'danger') : badge('ضمن المهلة', 'ok') },
                        { label: 'المتبقي', align: 'num', render: row => `<b>${ctx.fmt(row.due)}</b>` }
                    ],
                    rows: due.rows,
                    emptyText: 'لا مستحقات قائمة'
                })}
                <h4 style="margin:16px 0 8px">أوامر الشراء</h4>
                ${table({
                    columns: [
                        { label: 'الرقم', render: po => esc(po.number) },
                        { label: 'التاريخ', render: po => formatDate(po.createdAt) },
                        { label: 'الحالة', align: 'center', render: po => badge(PO_STATUS[po.status]?.label || po.status, PO_STATUS[po.status]?.tone || 'default') },
                        { label: 'الإجمالي', align: 'num', render: po => ctx.fmt(po.total) },
                        { label: 'المسدد', align: 'num', render: po => ctx.fmt(po.paid || 0) },
                        { label: 'المتبقي', align: 'num', render: po => ['received', 'partially_received'].includes(po.status)
                            ? ctx.fmt(Math.max(0, (po.total || 0) - (po.paid || 0)))
                            : '<span class="muted">—</span>' }
                    ],
                    rows: orders,
                    emptyText: 'لا أوامر شراء'
                })}
                <h4 style="margin:16px 0 8px">السدادات</h4>
                ${table({
                    columns: [
                        { label: 'القيد', render: entry => esc(entry.journalId) },
                        { label: 'التاريخ', render: entry => formatDate(entry.at) },
                        { label: 'المبلغ', align: 'num', render: entry => ctx.fmt(entry.amount) },
                        { label: 'البيان', render: entry => esc(entry.memo || '—') }
                    ],
                    rows: payments,
                    emptyText: 'لا سدادات مسجلة'
                })}
                <h4 style="margin:16px 0 8px">الدفعات المقدمة</h4>
                ${table({
                    columns: [
                        { label: 'النوع', render: entry => badge(entry.type === 'apply' ? 'خصم' : 'دفعة', entry.type === 'apply' ? 'info' : 'ok') },
                        { label: 'التاريخ', render: entry => entry.at ? formatDate(entry.at) : '—' },
                        { label: 'المبلغ', align: 'num', render: entry => ctx.fmt(entry.amount) },
                        { label: 'الرصيد بعد', align: 'num', render: entry => ctx.fmt(entry.balance) },
                        { label: 'البيان', render: entry => esc(entry.memo || '—') }
                    ],
                    rows: [...(supplier.prepaidLedger || [])].reverse(),
                    emptyText: 'لا دفعات مقدمة'
                })}`,
                footer: `<button class="btn ghost" data-act="export-supplier"><i class="fa-solid fa-file-csv"></i> تصدير كشف الحساب</button>
                         <button class="btn ghost" data-act="prepay"><i class="fa-solid fa-circle-plus"></i> دفعة مقدمة</button>
                         ${Number(supplier.prepaidBalance) > 0 ? '<button class="btn ghost" data-act="prepay-apply"><i class="fa-solid fa-wallet"></i> خصم دفعة مقدمة</button>' : ''}
                         <button class="btn ghost" data-act="print-supplier"><i class="fa-solid fa-print"></i> طباعة</button>
                         <button class="btn primary" data-act="close-modal">إغلاق</button>`,
                onMount(modalRoot) {
                    bindActs(modalRoot, {
                        prepay: () => openSupplierPrepay(supplier),
                        'prepay-apply': () => openSupplierPrepayApply(supplier),
                        'print-supplier': () => ctx.app.printReceipt(supplierStatementPrintHtml(ctx, supplier, orders, payments)),
                        'export-supplier': () => {
                            const rows = [['النوع', 'التاريخ', 'المرجع', 'المبلغ', 'البيان']];
                            for (const po of orders) {
                                rows.push(['أمر شراء', po.createdAt || '', po.number || po.id, ((po.total || 0) / 100).toFixed(2), `مسدد ${((po.paid || 0) / 100).toFixed(2)}`]);
                            }
                            for (const entry of payments) {
                                rows.push(['سداد', entry.at || '', entry.journalId, (entry.amount / 100).toFixed(2), entry.memo || '']);
                            }
                            downloadCsv(`supplier-${supplier.id}-${new Date().toISOString().slice(0, 10)}.csv`, rows);
                            ctx.app.toast('تم تصدير كشف حساب المورد', 'ok');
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
            'new-item': openNewItem,
            'quick-receive': () => openQuickReceive(),
            'new-po': openNewPO,
            'add-supplier': openAddSupplier,
            'pay-supplier': el => openSupplierPayment(el.dataset.id),
            'supplier-ledger': el => openSupplierLedger(el.dataset.id),
            history: el => openItemHistory(el.dataset.id),
            waste: el => openWaste(el.dataset.id),
            count: openCount,
            'move-filter': el => {
                ctx.vs.moveType = el.dataset.id;
                ctx.app.rerender();
            },
            'po-status': el => {
                ctx.vs.poStatus = el.dataset.id;
                ctx.app.rerender();
            },
            'supplier-due-filter': () => {
                ctx.vs.supplierDueOnly = !ctx.vs.supplierDueOnly;
                ctx.app.rerender();
            },
            'receive-item': el => openQuickReceive(el.dataset.id),
            receive: el => openReceivePO(el.dataset.id),
            send: el => ctx.actions.sendPO(el.dataset.id),
            'po-details': el => {
                const po = state().purchaseOrders.find(p => p.id === el.dataset.id);
                if (!po) return;
                ctx.app.openModal({
                    title: `أمر الشراء ${po.number}`,
                    size: 'wide',
                    body: `<dl class="kv">
                        <div><dt>الحالة</dt><dd>${esc(PO_STATUS[po.status]?.label || po.status)}</dd></div>
                        <div><dt>المورد</dt><dd>${esc(state().suppliers.find(s => s.id === po.supplierId)?.name || '—')}</dd></div>
                        <div><dt>المجموع</dt><dd>${ctx.fmt(po.subtotal)}</dd></div>
                        <div><dt>الضريبة</dt><dd>${ctx.fmt(po.vat || 0)}</dd></div>
                        <div><dt>الإجمالي</dt><dd>${ctx.fmt(po.total)}</dd></div>
                    </dl>
                    ${table({
                        columns: [
                            { label: 'المادة', render: l => esc(state().items.find(i => i.id === l.itemId)?.name || l.itemId) },
                            { label: 'الكمية', align: 'num', render: l => num(l.qty, 2) },
                            { label: 'التكلفة', align: 'num', render: l => ctx.fmt(l.unitCost) },
                            { label: 'الإجمالي', align: 'num', render: l => ctx.fmt(Math.round(l.qty * l.unitCost)) }
                        ],
                        rows: po.lines
                    })}`,
                    footer: `<button class="btn ghost" data-act="close-modal">إغلاق</button>
                        <button class="btn primary" data-act="print-po"><i class="fa-solid fa-print"></i> طباعة أمر الشراء</button>`,
                    onMount(modalRoot) {
                        bindActs(modalRoot, {
                            'print-po': () => ctx.app.printReceipt(purchaseOrderPrintHtml(ctx, po))
                        });
                    }
                });
            },
            'export-items': () => {
                const rows = [['المادة', 'SKU', 'الوحدة', 'الفئة', 'الرصيد', 'متوسط التكلفة', 'قيمة المخزون', 'حد الطلب']];
                for (const item of state().items) {
                    const q = onHand(state(), ctx.branchId, item.id);
                    const cost = avgCost(state(), ctx.branchId, item.id);
                    rows.push([item.name, item.sku, item.unit, item.category, q, (cost / 100).toFixed(2), ((q * cost) / 100).toFixed(2), item.reorderPoint]);
                }
                downloadCsv(`inventory-${new Date().toISOString().slice(0, 10)}.csv`, rows);
                ctx.app.toast('تم تصدير المخزون', 'ok');
            }
        });
    }
};

function renderTab(ctx, { tab, items, branchId, state }) {
    if (tab === 'po') {
        const statusFilter = ctx.vs.poStatus || 'all';
        const allRows = [...(state.purchaseOrders || [])].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
        const rows = statusFilter === 'all' ? allRows : allRows.filter(p => p.status === statusFilter);
        const statusCounts = Object.keys(PO_STATUS).reduce((acc, key) => {
            acc[key] = allRows.filter(p => p.status === key).length;
            return acc;
        }, {});
        return `<div class="chip-row mb-16">
                <button class="chip ${statusFilter === 'all' ? 'active' : ''}" data-act="po-status" data-id="all">الكل (${num(allRows.length)})</button>
                ${Object.entries(PO_STATUS).map(([id, meta]) => `<button class="chip ${statusFilter === id ? 'active' : ''}" data-act="po-status" data-id="${id}">${esc(meta.label)} (${num(statusCounts[id] || 0)})</button>`).join('')}
            </div>
            <div class="toolbar">
            <div class="search-box" style="max-width:320px"><i class="fa-solid fa-magnifying-glass"></i>
                <input type="search" placeholder="رقم الأمر أو المورد…" data-filter-scope="#poTable"></div>
            <span class="notice" style="margin-inline-start:auto">${num(rows.length)} أمر شراء</span>
        </div>
        <div id="poTable">${table({
            columns: [
                { label: 'الأمر', render: p => `<div class="cell-main">${esc(p.number)}</div><span class="cell-sub">${formatDate(p.createdAt)}</span>` },
                { label: 'المورد', render: p => esc(state.suppliers.find(s => s.id === p.supplierId)?.name || '—') },
                { label: 'الفرع', render: p => esc(state.branches.find(b => b.id === p.branchId)?.name || p.branchId) },
                { label: 'الأسطر', align: 'center', render: p => num(p.lines.length) },
                { label: 'الإجمالي', align: 'num', render: p => `<b>${ctx.fmt(p.total)}</b>` },
                { label: 'المتبقي', align: 'num', render: p => {
                    if (!['received', 'partially_received'].includes(p.status)) return '<span class="muted">—</span>';
                    const remaining = Math.max(0, (p.total || 0) - (p.paid || 0));
                    return remaining ? `<span class="text-danger">${ctx.fmt(remaining)}</span>` : badge('مسدد', 'ok');
                } },
                { label: 'الحالة', align: 'center', render: p => badge(PO_STATUS[p.status]?.label || p.status, PO_STATUS[p.status]?.tone || 'default') },
                { label: '', align: 'left', render: p => `<div class="actions">
                    <button class="icon-btn ghost" data-act="po-details" data-id="${p.id}" title="تفاصيل"><i class="fa-solid fa-eye"></i></button>
                    ${p.status === 'draft' ? `<button class="icon-btn ghost" data-act="send" data-id="${p.id}" title="إرسال"><i class="fa-solid fa-paper-plane"></i></button>` : ''}
                    ${p.status !== 'received' && p.status !== 'cancelled' ? `<button class="icon-btn ghost" data-act="receive" data-id="${p.id}" title="استلام"><i class="fa-solid fa-truck-ramp-box"></i></button>` : ''}
                </div>` }
            ],
            rows,
            emptyText: 'لا أوامر شراء — أنشئ أمراً من زر «أمر شراء»',
            rowAttrs: p => `data-filter-item data-filter-text="${esc(p.number)} ${esc(state.suppliers.find(s => s.id === p.supplierId)?.name || '')} ${esc(p.status)}"`
        })}<div class="empty-inline hidden" data-filter-empty><i class="fa-regular fa-face-frown"></i><span>لا نتائج</span></div></div>`;
    }

    if (tab === 'suppliers') {
        const dueOnly = ctx.vs.supplierDueOnly === true;
        const allSuppliers = state.suppliers || [];
        const dueCount = allSuppliers.filter(s => ops.supplierBalance(state, s.id) > 0).length;
        const suppliers = dueOnly ? allSuppliers.filter(s => ops.supplierBalance(state, s.id) > 0) : allSuppliers;
        return `<div class="toolbar">
            <div class="search-box" style="max-width:320px"><i class="fa-solid fa-magnifying-glass"></i>
                <input type="search" placeholder="ابحث باسم المورد أو الهاتف…" data-filter-scope="#suppliersTable"></div>
            <button class="chip ${dueOnly ? 'active' : ''}" data-act="supplier-due-filter" title="عرض الموردين الذين عليهم مستحقات فقط"><i class="fa-solid fa-hand-holding-dollar"></i> مستحق عليهم (${num(dueCount)})</button>
            <button class="btn sm primary" data-act="add-supplier" style="margin-inline-start:auto"><i class="fa-solid fa-plus"></i> مورد جديد</button>
        </div>
        <div id="suppliersTable">` + table({
                columns: [
                    { label: 'المورد', render: s => `<div class="cell-main">${esc(s.name)}</div><span class="cell-sub">${esc(s.phone || '')}</span>` },
                    { label: 'شروط الدفع', render: s => `${esc(s.terms || '—')}<span class="cell-sub">${num(s.paymentTermsDays ?? 30)} يوم</span>` },
                    { label: 'المتأخر', align: 'num', render: s => {
                        const overdue = ops.supplierDueRows(state, s.id).totals.overdue;
                        return overdue ? `<span class="text-danger">${ctx.fmt(overdue)}</span>` : '<span class="muted">—</span>';
                    } },
                    { label: 'التقييم', align: 'center', render: s => `${'★'.repeat(Math.round(s.rating || 4))}<span class="cell-sub">${(s.rating || 4).toFixed(1)}</span>` },
                    { label: 'أوامر الشراء', align: 'center', render: s => num(state.purchaseOrders.filter(p => p.supplierId === s.id).length) },
                    { label: 'الرصيد المستحق', align: 'num', render: s => {
                        const balance = ops.supplierBalance(state, s.id);
                        const payments = ops.supplierPayments(state, s.id);
                        const prepaid = Math.max(0, Math.round(Number(s.prepaidBalance) || 0));
                        return `<div class="cell-main" style="${balance > 0 ? 'color:var(--danger)' : ''}">${ctx.fmt(balance)}</div><span class="cell-sub">${num(payments.length)} سداد${payments.length ? ` • آخرها ${formatDate(payments[payments.length - 1].at)}` : ''}${prepaid ? ` • مقدم ${ctx.fmt(prepaid)}` : ''}</span>`;
                    } },
                    { label: 'الإجراءات', align: 'center', render: s => {
                        const due = ops.supplierBalance(state, s.id) > 0;
                        return `<div style="display:flex;gap:4px;justify-content:center">
                            <button class="btn sm ghost" data-act="supplier-ledger" data-id="${esc(s.id)}" title="كشف الحساب"><i class="fa-solid fa-file-lines"></i></button>
                            <button class="btn sm primary" data-act="pay-supplier" data-id="${esc(s.id)}" title="${due ? 'سداد للمورد' : 'لا يوجد رصيد مستحق'}" ${due ? '' : 'disabled'}><i class="fa-solid fa-money-bill-transfer"></i></button>
                        </div>`;
                    } }
                ],
                rows: suppliers,
                emptyText: dueOnly ? 'لا موردين عليهم مستحقات' : 'لا موردين',
                rowAttrs: s => `data-filter-item data-filter-text="${esc(s.name)} ${esc(s.phone || '')} ${esc(s.terms || '')}"`
            }) + `<div class="empty-inline hidden" data-filter-empty><i class="fa-regular fa-face-frown"></i><span>لا نتائج</span></div></div>`;
    }

    if (tab === 'moves') {
        const typeFilter = ctx.vs.moveType || 'all';
        const moves = [...(state.stockMoves || [])]
            .filter(m => branchId === 'all' || m.branchId === branchId)
            .filter(m => typeFilter === 'all' || m.type === typeFilter)
            .sort((a, b) => new Date(b.at) - new Date(a.at)).slice(0, 200);
        return `<div class="chip-row mb-16">
                <button class="chip ${typeFilter === 'all' ? 'active' : ''}" data-act="move-filter" data-id="all">الكل</button>
                ${Object.entries(MOVE_TYPES).map(([id, label]) => `<button class="chip ${typeFilter === id ? 'active' : ''}" data-act="move-filter" data-id="${id}">${label}</button>`).join('')}
            </div>` +
            table({
                columns: [
                    { label: 'التاريخ', render: m => `<div class="cell-main">${formatTime(m.at)}</div><span class="cell-sub">${formatDate(m.at)}</span>` },
                    { label: 'المادة', render: m => esc(state.items.find(i => i.id === m.itemId)?.name || m.itemId) },
                    { label: 'الفرع', render: m => esc(state.branches.find(b => b.id === m.branchId)?.code || m.branchId) },
                    { label: 'النوع', render: m => badge(MOVE_TYPES[m.type] || m.type, MOVE_TONE[m.type] || 'default') },
                    { label: 'الكمية', align: 'num', render: m => `<b class="${m.qty < 0 ? 'text-danger' : 'text-ok'}">${m.qty > 0 ? '+' : ''}${num(m.qty, 2)}</b>` },
                    { label: 'القيمة', align: 'num', render: m => ctx.fmt(Math.abs(m.value || 0)) },
                    { label: 'ملاحظة', render: m => `<span class="small muted">${esc(m.note || '—')}</span>` }
                ],
                rows: moves,
                emptyText: 'لا حركات'
            });
    }

    // الأصناف
    const rows = items.map(item => {
        const q = onHand(state, branchId, item.id);
        const cost = avgCost(state, branchId, item.id);
        const status = stockStatus(item, { qty: q });
        const barPct = Math.min(100, item.parLevel ? (q / item.parLevel) * 100 : q > 0 ? 100 : 0);
        const color = status.status === 'out' ? 'var(--danger)' : status.status === 'low' ? 'var(--warn)' : 'var(--ok)';
        return { item, q, cost, status, barPct, color };
    });

    return `<div class="toolbar">
            <div class="search-box" style="max-width:300px"><i class="fa-solid fa-magnifying-glass"></i>
                <input type="search" placeholder="ابحث بالاسم أو الرمز…" data-filter-scope="#itemsTable"></div>
            <span class="notice" style="margin-inline-start:auto">القيم بالمتوسط المرجّح لكل فرع</span>
        </div>
        <div id="itemsTable">${table({
            columns: [
                { label: 'المادة', render: r => `<div class="cell-main">${esc(r.item.name)}</div><span class="cell-sub">${esc(r.item.sku || '')} • ${esc(r.item.category)}</span>` },
                { label: 'المتوفر', render: r => `<div class="row" style="gap:6px"><b class="mono">${num(r.q, 2)}</b><span class="small muted">${esc(r.item.unit)}</span>
                    <span class="stock-bar"><i style="width:${r.barPct}%;background:${r.color}"></i></span></div>
                    <span class="cell-sub">حد الطلب ${num(r.item.reorderPoint, 2)}</span>` },
                { label: 'متوسط التكلفة', align: 'num', render: r => ctx.fmt(r.cost) },
                { label: 'قيمة الرصيد', align: 'num', render: r => `<b>${ctx.fmt(Math.round(r.q * r.cost))}</b>` },
                { label: 'الحالة', align: 'center', render: r => badge(r.status.label, r.status.color) },
                { label: '', align: 'left', render: r => `<div class="actions">
                    <button class="icon-btn ghost" data-act="receive-item" data-id="${r.item.id}" title="استلام"><i class="fa-solid fa-plus"></i></button>
                    <button class="icon-btn ghost" data-act="waste" data-id="${r.item.id}" title="تالف"><i class="fa-solid fa-trash-can"></i></button>
                    <button class="icon-btn ghost" data-act="history" data-id="${r.item.id}" title="الحركات"><i class="fa-solid fa-clock-rotate-left"></i></button>
                </div>` }
            ],
            rows,
            emptyText: 'لا مواد مخزون',
            rowAttrs: r => `data-filter-item data-filter-text="${esc(r.item.name)} ${esc(r.item.sku || '')} ${esc(r.item.category)}"`
        })}<div class="empty-inline hidden" data-filter-empty><i class="fa-regular fa-face-frown"></i><span>لا نتائج</span></div></div>
        <div class="row between mt-16">
            <span class="notice">آخر تحديث ${formatDate(new Date(), { withTime: true })}</span>
            <button class="btn sm ghost" data-act="count"><i class="fa-solid fa-clipboard-check"></i> جرد المخزون</button>
        </div>`;
}

function purchaseOrderPrintHtml(ctx, po) {
    const state = ctx.state;
    const tenant = state.tenant || {};
    const supplier = (state.suppliers || []).find(entry => entry.id === po.supplierId);
    const branch = (state.branches || []).find(entry => entry.id === po.branchId);
    const money = value => `${(Number(value || 0) / 100).toFixed(2)} ${state.settings?.currency || 'ILS'}`;
    const rows = (po.lines || []).map(line => {
        const item = (state.items || []).find(entry => entry.id === line.itemId);
        return `<tr>
            <td style="padding:6px 8px;border-bottom:1px solid #e5e0d6">${esc(item?.name || line.itemId)}</td>
            <td style="padding:6px 8px;border-bottom:1px solid #e5e0d6;text-align:center">${num(line.qty, 2)}</td>
            <td style="padding:6px 8px;border-bottom:1px solid #e5e0d6;text-align:left">${money(line.unitCost)}</td>
            <td style="padding:6px 8px;border-bottom:1px solid #e5e0d6;text-align:left">${money(Math.round(line.qty * line.unitCost))}</td>
        </tr>`;
    }).join('');
    return `<div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;color:#121a21;max-width:190mm;margin:0 auto">
        <div style="display:flex;justify-content:space-between;border-bottom:2px solid #b08d4f;padding-bottom:10px;margin-bottom:12px">
            <div><h1 style="margin:0;font-size:19px">${esc(tenant.name || 'المطعم')}</h1>
                <div style="font-size:12px;color:#6f7b86">أمر شراء ${esc(po.number)}${branch ? ` • ${esc(branch.name)}` : ''}</div></div>
            <div style="text-align:left;font-size:11px;color:#6f7b86">${esc(formatDate(po.createdAt || new Date()))}</div>
        </div>
        <div style="font-size:12px;margin-bottom:10px">المورد: <b>${esc(supplier?.name || '—')}</b>${supplier?.phone ? ` • ${esc(supplier.phone)}` : ''} • الحالة: ${esc(PO_STATUS[po.status]?.label || po.status)}</div>
        <table style="width:100%;border-collapse:collapse;font-size:11px">
            <thead><tr>${['المادة', 'الكمية', 'التكلفة', 'الإجمالي'].map(h => `<th style="text-align:right;padding:6px 8px;background:#f4f1eb">${h}</th>`).join('')}</tr></thead>
            <tbody>${rows || '<tr><td colspan="4" style="padding:8px;color:#6f7b86">لا بنود</td></tr>'}</tbody>
        </table>
        <table style="width:45%;margin-top:12px;margin-inline-start:auto;border-collapse:collapse;font-size:12px">
            <tr><td style="padding:5px 8px">المجموع</td><td style="padding:5px 8px;text-align:left">${money(po.subtotal)}</td></tr>
            <tr><td style="padding:5px 8px">الضريبة</td><td style="padding:5px 8px;text-align:left">${money(po.vat)}</td></tr>
            <tr><td style="padding:5px 8px;font-weight:800;border-top:1px solid #b08d4f">الإجمالي</td><td style="padding:5px 8px;text-align:left;font-weight:800;border-top:1px solid #b08d4f">${money(po.total)}</td></tr>
        </table>
        <div style="margin-top:22px;display:flex;gap:40px;font-size:11px;color:#6f7b86"><span>توقيع المورد: ____________</span><span>توقيع المستلم: ____________</span></div>
    </div>`;
}

function supplierStatementPrintHtml(ctx, supplier, orders, payments) {
    const state = ctx.state;
    const tenant = state.tenant || {};
    const money = value => `${(Number(value || 0) / 100).toFixed(2)} ${state.settings?.currency || 'ILS'}`;
    const row = cells => `<tr>${cells.map(cell => `<td style="padding:6px 8px;border-bottom:1px solid #e5e0d6">${esc(cell)}</td>`).join('')}</tr>`;
    return `<div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;color:#121a21;max-width:190mm;margin:0 auto">
        <div style="display:flex;justify-content:space-between;border-bottom:2px solid #b08d4f;padding-bottom:10px;margin-bottom:12px">
            <div><h1 style="margin:0;font-size:19px">${esc(tenant.name || 'المطعم')}</h1>
                <div style="font-size:12px;color:#6f7b86">كشف حساب مورد — ${esc(supplier.name)}${supplier.phone ? ` • ${esc(supplier.phone)}` : ''}</div></div>
            <div style="text-align:left;font-size:11px;color:#6f7b86">${esc(new Date().toLocaleString('ar-EG'))}</div>
        </div>
        <table style="width:100%;border-collapse:collapse;font-size:12px;margin-bottom:12px">
            ${row(['الرصيد المستحق', money(ops.supplierBalance(state, supplier.id))])}
            ${row(['أوامر الشراء', `${orders.length} أمر`])}
            ${row(['السدادات', `${payments.length} سداد`])}
        </table>
        <h2 style="font-size:13px;margin:10px 0 5px">أوامر الشراء</h2>
        <table style="width:100%;border-collapse:collapse;font-size:11px">
            <tbody>${orders.map(po => row([po.number, formatDate(po.createdAt), PO_STATUS[po.status]?.label || po.status, money(po.total), money(po.paid)])).join('') || '<tr><td colspan="5" style="padding:8px;color:#6f7b86">لا أوامر</td></tr>'}</tbody>
        </table>
        <h2 style="font-size:13px;margin:12px 0 5px">السدادات</h2>
        <table style="width:100%;border-collapse:collapse;font-size:11px">
            <tbody>${payments.map(entry => row([entry.journalId, formatDate(entry.at), money(entry.amount), entry.memo || ''])).join('') || '<tr><td colspan="4" style="padding:8px;color:#6f7b86">لا سدادات</td></tr>'}</tbody>
        </table>
    </div>`;
}
