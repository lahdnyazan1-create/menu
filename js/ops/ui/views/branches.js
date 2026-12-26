// ============================================================
//  الفروع المتقدمة — أداء مقارن، تحويل مخزون، إعدادات كل فرع
// ============================================================
import * as ops from '../../domain/operations.js';
import { kpiCard, panel, table, badge, button, esc, num, svgBars, emptyState, progressBar } from '../components.js';
import { bindActs } from '../dom.js';
import { sum } from '../../core/money.js';
import { getPlan } from '../../domain/subscription.js';

export default {
    title: 'الفروع',
    subtitle: 'مقارنة الأداء، تحويل المخزون بين الفروع، وحدود كل فرع',
    needsPeriod: true,

    render(ctx) {
        const state = ctx.state;
        const perf = ops.branchPerformance(state, { from: ctx.period.from, to: ctx.period.to });
        const totalRevenue = sum(perf.map(p => p.revenue));
        const totalProfit = sum(perf.map(p => p.profit));
        const totalStock = sum(perf.map(p => p.stockValue));
        const planInfo = ctx.actions.planInfo();
        const limit = planInfo.branchLimit;

        ctx.vs.pageActions = [
            button({ label: 'فرع جديد', act: 'new-branch', tone: 'primary', icon: 'plus', disabled: limit.exceeded }),
            button({ label: 'تحويل مخزون', act: 'transfer', tone: 'ghost', icon: 'right-left' })
        ].join('');

        return `
        <div class="grid grid-4">
            ${kpiCard({ label: 'إيراد كل الفروع', value: ctx.fmt(totalRevenue), icon: 'building', hint: `${ctx.period.label}` })}
            ${kpiCard({ label: 'ربح إجمالي', value: ctx.fmt(totalProfit), icon: 'chart-line', tone: 'ok', hint: totalRevenue ? `هامش ${((totalProfit / totalRevenue) * 100).toFixed(1)}%` : '—' })}
            ${kpiCard({ label: 'قيمة مخزون الفروع', value: ctx.fmt(totalStock), icon: 'boxes-stacked', tone: 'info', hint: `${num(perf.length)} فرع` })}
            ${kpiCard({ label: 'حد الفروع في خطتك', value: `${num(state.branches.length)} / ${num(limit.limit)}`, icon: 'code-branch', tone: limit.exceeded ? 'danger' : limit.nearLimit ? 'warn' : 'default', hint: planInfo.plan.name })}
        </div>

        ${panel({
            className: 'mt-16',
            title: 'مقارنة الفروع',
            subtitle: `الفترة: ${ctx.period.label} — كل فرع بمخزونه ووردياته`,
            body: perf.length ? `${svgBars(perf.map(p => ({ label: p.branch.code || p.branch.name.slice(0, 9), value: p.revenue, color: p.profit >= 0 ? '#0f7a5a' : '#bf3b31' })), { currencyCode: ctx.currency, height: 150 })}
            <div style="margin-top:14px">${table({
                columns: [
                    { label: 'الفرع', render: p => `<div class="cell-main">${esc(p.branch.name)}</div><span class="cell-sub">${esc(p.branch.address || '')} • ${esc(p.branch.code || '')}</span>` },
                    { label: 'الإيراد', align: 'num', render: p => `<b>${ctx.fmt(p.revenue)}</b>` },
                    { label: 'الحصة', render: p => totalRevenue ? progressBar((p.revenue / totalRevenue) * 100, { tone: 'accent' }) : '—' },
                    { label: 'الفواتير', align: 'center', render: p => num(p.orders) },
                    { label: 'متوسط الفاتورة', align: 'num', render: p => ctx.fmt(p.avgTicket) },
                    { label: 'الهامش', align: 'center', render: p => badge(`${p.marginPct.toFixed(0)}%`, p.marginPct >= 60 ? 'ok' : p.marginPct >= 45 ? 'warn' : 'danger') },
                    { label: 'المخزون', align: 'num', render: p => ctx.fmt(p.stockValue) },
                    { label: 'الوردية', align: 'center', render: p => p.openSessions ? badge('مفتوحة', 'ok') : badge('مغلقة', 'default') },
                    { label: '', align: 'left', render: p => `<button class="icon-btn ghost" data-act="edit-branch" data-id="${p.branch.id}" title="تعديل"><i class="fa-solid fa-pen"></i></button>` }
                ],
                rows: perf,
                emptyText: 'لا فروع'
            })}</div>` : emptyState('building', 'لا فروع', 'أضف أول فرع')
        })}

        <div class="grid grid-2 mt-16">
            ${panel({
                title: 'بطاقات الفروع',
                body: `<div class="driver-grid">
                    ${perf.map((p, i) => `<div class="driver-card">
                        <div class="driver-head">
                            <span class="avatar" style="width:38px;height:38px;background:${['#b08d4f', '#2f7d76', '#4a6fa5', '#8a5a44'][i % 4]}">${esc((p.branch.code || p.branch.name).slice(0, 2))}</span>
                            <div style="flex:1"><b>${esc(p.branch.name)}</b><small>${esc(p.branch.phone || '')}</small></div>
                            ${badge(p.branch.active === false ? 'موقوف' : 'نشط', p.branch.active === false ? 'danger' : 'ok')}
                        </div>
                        <div class="driver-stats">
                            <div><span>إيراد الفترة</span><b>${ctx.fmt(p.revenue)}</b></div>
                            <div><span>فواتير</span><b>${num(p.orders)}</b></div>
                            <div><span>مخزون</span><b>${ctx.fmt(p.stockValue)}</b></div>
                            <div><span>توصيلات</span><b>${num(p.deliveryOrders)}</b></div>
                        </div>
                        <button class="btn sm ghost" data-act="edit-branch" data-id="${p.branch.id}"><i class="fa-solid fa-pen"></i> إعدادات الفرع</button>
                    </div>`).join('')}
                </div>`
            })}
            ${panel({
                title: 'حدود الخطة والترقية',
                subtitle: `${planInfo.plan.name} • ${getPlan(state.subscription?.planId || 'trial').tagline}`,
                body: `<div class="stack">
                    ${limitRow('الفروع', state.branches.length, limit.limit)}
                    ${limitRow('المستخدمون', state.members.length, planInfo.userLimit.limit)}
                    ${limitRow('الأصناف', state.products.length, planInfo.productLimit.limit)}
                    <div class="banner info"><i class="fa-solid fa-circle-info"></i><div class="banner-text">
                        <b>كل فرع = مخزون ووردية ونطاق مستقل</b><p>التقارير المجمّعة تُحسب من قيود كل فرع، ويمكن تصدير كل فرع على حدة.</p>
                    </div></div>
                </div>`
            })}
        </div>`;
    },

    mount(ctx, root) {
        const state = () => ctx.app.store.getState();
        const branchForAction = () => ctx.branchId === 'all' ? (state().branches[0]?.id || 'main') : ctx.branchId;

        function openBranchForm(branchId = null) {
            const branch = branchId ? state().branches.find(b => b.id === branchId) : null;
            ctx.app.openModal({
                title: branch ? `إعدادات ${branch.name}` : 'فرع جديد',
                body: `<div class="form-grid">
                    <label class="field"><span class="field-label">اسم الفرع</span><input name="name" value="${esc(branch?.name || '')}"></label>
                    <label class="field"><span class="field-label">الاسم بالإنجليزية</span><input name="nameEn" dir="ltr" value="${esc(branch?.nameEn || '')}"></label>
                    <label class="field"><span class="field-label">الرمز</span><input name="code" dir="ltr" maxlength="5" value="${esc(branch?.code || '')}"></label>
                    <label class="field"><span class="field-label">المدينة</span><input name="city" value="${esc(branch?.city || '')}"></label>
                    <label class="field"><span class="field-label">العنوان</span><input name="address" value="${esc(branch?.address || '')}"></label>
                    <label class="field"><span class="field-label">الهاتف</span><input name="phone" dir="ltr" value="${esc(branch?.phone || '')}"></label>
                    <label class="field"><span class="field-label">هاتف ثانٍ</span><input name="phone2" dir="ltr" value="${esc(branch?.phone2 || '')}"></label>
                    <label class="field"><span class="field-label">البريد الإلكتروني</span><input name="email" type="email" dir="ltr" value="${esc(branch?.email || '')}"></label>
                    <label class="field"><span class="field-label">الرقم الضريبي للفرع</span><input name="taxNumber" dir="ltr" value="${esc(branch?.taxNumber || '')}"></label>
                    <label class="field"><span class="field-label">المدير</span><select name="managerId"><option value="">بدون</option>${state().members.map(m => `<option value="${m.id}" ${branch?.managerId === m.id ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}</select></label>
                    <label class="field"><span class="field-label">الحالة</span><select name="active"><option value="true" ${branch?.active !== false ? 'selected' : ''}>نشط</option><option value="false" ${branch?.active === false ? 'selected' : ''}>موقوف</option></select></label>
                </div>`,
                footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="save">حفظ</button>`,
                onMount(modalRoot) {
                    bindActs(modalRoot, {
                        save: () => {
                            const el = modalRoot;
                            const data = {
                                name: el.querySelector('[name=name]').value,
                                nameEn: el.querySelector('[name=nameEn]').value,
                                code: el.querySelector('[name=code]').value,
                                city: el.querySelector('[name=city]').value,
                                address: el.querySelector('[name=address]').value,
                                phone: el.querySelector('[name=phone]').value,
                                phone2: el.querySelector('[name=phone2]').value,
                                email: el.querySelector('[name=email]').value,
                                taxNumber: el.querySelector('[name=taxNumber]').value,
                                managerId: el.querySelector('[name=managerId]').value || null,
                                active: el.querySelector('[name=active]').value === 'true'
                            };
                            if (!data.name) return ctx.app.toast('اسم الفرع مطلوب', 'warn');
                            ctx.actions.saveBranch(branch ? { ...data, id: branch.id } : data);
                            ctx.app.closeModal();
                        }
                    });
                }
            });
        }

        function openTransfer() {
            const st = state();
            const branches = st.branches;
            if (branches.length < 2) return ctx.app.toast('تحتاج فرعين على الأقل', 'warn');
            const lines = [{ itemId: st.items[0]?.id || '', qty: 1 }];
            const itemOptions = st.items.map(i => `<option value="${i.id}">${esc(i.name)} (${esc(i.unit)})</option>`).join('');

            const renderLines = () => lines.map((line, idx) => `<tr>
                <td><select data-tline="itemId" data-idx="${idx}" style="width:100%;border:1px solid var(--line);border-radius:8px;padding:5px;background:var(--surface-2)">${itemOptions}</select></td>
                <td><input data-tline="qty" data-idx="${idx}" type="number" min="0" step="0.001" value="${line.qty}" style="width:95px;border:1px solid var(--line);border-radius:8px;padding:5px;background:var(--surface-2)"></td>
                <td class="num" data-available="${idx}">—</td>
                <td><button class="icon-btn danger ghost" data-remove-tline="${idx}" style="width:26px;height:26px"><i class="fa-solid fa-xmark"></i></button></td>
            </tr>`).join('');

            ctx.app.openModal({
                title: 'تحويل مخزون بين الفروع',
                size: 'wide',
                body: `<div class="form-grid mb-16">
                        <label class="field"><span class="field-label">من فرع</span><select name="from">${branches.map(b => `<option value="${b.id}" ${b.id === branchForAction() ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select></label>
                        <label class="field"><span class="field-label">إلى فرع</span><select name="to">${branches.map((b, i) => `<option value="${b.id}" ${i === 1 ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select></label>
                        <label class="field"><span class="field-label">ملاحظة</span><input name="note" placeholder="طلب فرع / إعادة توزيع"></label>
                    </div>
                    <div class="table-wrap"><table class="tbl"><thead><tr><th>المادة</th><th>الكمية</th><th>المتاح بالمصدر</th><th></th></tr></thead>
                    <tbody id="transferLines">${renderLines()}</tbody></table></div>
                    <button class="btn sm ghost mt-16" data-act="add-line"><i class="fa-solid fa-plus"></i> إضافة مادة</button>`,
                footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="confirm">تنفيذ التحويل</button>`,
                onMount(modalRoot) {
                    const fromSelect = modalRoot.querySelector('[name=from]');
                    const available = (itemId) => sum((state().levels || []).filter(l => l.branchId === fromSelect.value && l.itemId === itemId).map(l => l.qty));
                    const refresh = () => {
                        lines.forEach((line, idx) => {
                            const cell = modalRoot.querySelector(`[data-available="${idx}"]`);
                            if (cell) cell.textContent = num(available(line.itemId), 2);
                        });
                    };
                    modalRoot.addEventListener('change', (event) => {
                        const input = event.target.closest('[data-tline]');
                        if (!input) return;
                        const idx = Number(input.dataset.idx);
                        const key = input.dataset.tline;
                        lines[idx][key] = key === 'itemId' ? input.value : Number(input.value) || 0;
                        refresh();
                    });
                    fromSelect.addEventListener('change', refresh);
                    modalRoot.addEventListener('click', (event) => {
                        const remove = event.target.closest('[data-remove-tline]');
                        if (remove) {
                            if (lines.length <= 1) return;
                            lines.splice(Number(remove.dataset.removeTline), 1);
                            modalRoot.querySelector('#transferLines').innerHTML = renderLines();
                            refresh();
                        }
                    });
                    refresh();
                    bindActs(modalRoot, {
                        'add-line': () => {
                            lines.push({ itemId: state().items[0]?.id || '', qty: 1 });
                            modalRoot.querySelector('#transferLines').innerHTML = renderLines();
                            refresh();
                        },
                        confirm: () => {
                            const from = fromSelect.value;
                            const to = modalRoot.querySelector('[name=to]').value;
                            if (from === to) return ctx.app.toast('اختر فرعين مختلفين', 'warn');
                            const result = ctx.actions.transferStock({
                                fromBranchId: from,
                                toBranchId: to,
                                lines: lines.filter(l => l.itemId && l.qty > 0),
                                note: modalRoot.querySelector('[name=note]').value
                            });
                            if (result) ctx.app.closeModal();
                        }
                    });
                }
            });
        }

        bindActs(root, {
            'new-branch': () => openBranchForm(),
            'edit-branch': el => openBranchForm(el.dataset.id),
            transfer: openTransfer
        });
    }
};

function limitRow(label, used, limit) {
    const pctUsed = limit ? Math.min(100, (used / limit) * 100) : 0;
    return `<div><div class="row between"><span class="notice">${esc(label)}</span><span class="small"><b>${num(used)}</b> / ${num(limit)}</span></div>
        ${progressBar(pctUsed, { tone: pctUsed > 90 ? 'danger' : pctUsed > 75 ? 'warn' : 'ok' })}</div>`;
}
