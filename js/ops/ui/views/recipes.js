// ============================================================
//  الوصفات والتكلفة — تكلفة دقيقة لكل طبق، هوامش، واقتراح أسعار
// ============================================================
import * as ops from '../../domain/operations.js';
import {
    computeRecipeCost, marginAnalysis, suggestPrice, recipeSummary,
    productPrice, foodCostPct, costImpact
} from '../../domain/recipes.js';
import { kpiCard, panel, table, badge, button, esc, num, emptyState, money } from '../components.js';
import { bindActs } from '../dom.js';
import { sum } from '../../core/money.js';

function marginTone(pct) {
    if (pct >= 65) return 'ok';
    if (pct >= 50) return 'warn';
    return 'danger';
}

export default {
    title: 'الوصفات والتكلفة',
    subtitle: 'ربط كل طبق بمكوناته لحساب التكلفة الحقيقية والهامش واقتراح السعر',

    render(ctx) {
        const state = ctx.state;
        const branchId = ctx.branchId === 'all' ? null : ctx.branchId;
        const vatRate = ctx.settings.vatRate;
        const summaries = recipeSummary(state.recipes, state.items, state.products, state.levels, branchId, { vatRate })
            .filter(r => r.product)
            .sort((a, b) => a.margin.marginPct - b.margin.marginPct);

        const unlinked = (state.products || []).filter(p => p.active !== false && !state.recipes.some(r => r.productId === p.id));
        const avgMargin = summaries.length ? sum(summaries.map(s => s.margin.marginPct)) / summaries.length : 0;
        const weak = summaries.filter(s => s.margin.marginPct < 50);
        const periodSales = (state.sales || []).filter(s => s.status !== 'void' && (ctx.branchId === 'all' || s.branchId === ctx.branchId));
        const cogs = sum(periodSales.map(s => s.costTotal || 0));
        const revenue = sum(periodSales.map(s => s.total));
        const foodCost = foodCostPct(revenue, cogs);
        const highest = summaries.slice().sort((a, b) => b.cost - a.cost)[0];

        ctx.vs.pageActions = [
            button({ label: 'وصفة جديدة', act: 'new-recipe', tone: 'primary', icon: 'plus' }),
            button({ label: 'تحليل حساسية', act: 'sensitivity', tone: 'ghost', icon: 'flask' })
        ].join('');

        return `
        <div class="grid grid-4">
            ${kpiCard({ label: 'متوسط هامش الأطباق', value: `${avgMargin.toFixed(1)}%`, icon: 'percent', tone: avgMargin >= 60 ? 'ok' : 'warn', hint: `${num(summaries.length)} وصفة مسجّلة` })}
            ${kpiCard({ label: 'تكلفة المواد / الإيراد', value: `${foodCost.toFixed(1)}%`, icon: 'scale-balanced', tone: foodCost <= 35 ? 'ok' : 'warn', hint: `الهدف أقل من 35% • COGS ${ctx.fmt(cogs)}` })}
            ${kpiCard({ label: 'أطباق بهامش ضعيف', value: num(weak.length), icon: 'triangle-exclamation', tone: weak.length ? 'danger' : 'ok', hint: 'هامش أقل من 50%' })}
            ${kpiCard({ label: 'أعلى تكلفة طبق', value: highest ? ctx.fmt(highest.cost) : '—', icon: 'utensils', tone: 'info', hint: highest ? esc(highest.product.name) : 'لا وصفات' })}
        </div>

        ${panel({
            className: 'mt-16',
            title: 'هوامش الأطباق',
            subtitle: 'مرتبة من الأقل ربحية — اضغط تعديل لضبط الوصفة أو السعر',
            actions: `<div class="search-box" style="min-width:220px"><i class="fa-solid fa-magnifying-glass"></i>
                <input type="search" placeholder="ابحث عن طبق…" data-filter-scope="#recipesTable"></div>`,
            body: `<div id="recipesTable">${table({
                columns: [
                    { label: 'الطبق', render: r => `<div class="cell-main">${esc(r.product.name)}</div><span class="cell-sub">${num(r.recipe.lines?.length || 0)} مكوّن • ${num(r.recipe.laborMinutes || 0)} دقيقة تحضير</span>` },
                    { label: 'مواد', align: 'num', render: r => ctx.fmt(r.breakdown.materialPerPortion) },
                    { label: 'عمالة', align: 'num', render: r => ctx.fmt(r.breakdown.laborPerPortion) },
                    { label: 'مصاريف', align: 'num', render: r => ctx.fmt(r.breakdown.overheadPerPortion) },
                    { label: 'التكلفة', align: 'num', render: r => `<b>${ctx.fmt(r.cost)}</b>` },
                    { label: 'سعر البيع', align: 'num', render: r => ctx.fmt(r.margin.price) },
                    { label: 'الهامش', align: 'center', render: r => badge(`${r.margin.marginPct.toFixed(0)}%`, marginTone(r.margin.marginPct)) },
                    { label: 'Food Cost', align: 'center', render: r => `<span class="small ${r.margin.foodCostPct > 40 ? 'text-danger' : 'text-ok'}">${r.margin.foodCostPct.toFixed(0)}%</span>` },
                    { label: '', align: 'left', render: r => `<div class="actions">
                        <button class="icon-btn ghost" data-act="edit" data-id="${r.product.id}" title="تعديل الوصفة"><i class="fa-solid fa-pen"></i></button>
                        <button class="icon-btn ghost" data-act="price" data-id="${r.product.id}" title="تعديل السعر"><i class="fa-solid fa-tag"></i></button>
                    </div>` }
                ],
                rows: summaries,
                emptyText: 'لا وصفات — أضف وصفة لربط الأطباق بالمخزون',
                rowAttrs: r => `data-filter-item data-filter-text="${esc(r.product.name)}"`
            })}<div class="empty-inline hidden" data-filter-empty><i class="fa-regular fa-face-frown"></i><span>لا نتائج</span></div></div>`
        })}

        <div class="grid grid-2 mt-16">
            ${panel({
                title: 'أصناف بلا وصفة',
                subtitle: 'تكلفتها لا تُحسب ولا تُخصم موادها من المخزون',
                body: unlinked.length ? table({
                    columns: [
                        { label: 'الصنف', render: p => esc(p.name) },
                        { label: 'السعر', align: 'num', render: p => ctx.fmt(Math.round(productPrice(p) * 100)) },
                        { label: '', align: 'left', render: p => `<button class="btn sm ghost" data-act="create-for" data-id="${p.id}">إنشاء وصفة</button>` }
                    ],
                    rows: unlinked.slice(0, 8),
                    emptyText: 'كل الأصناف مربوطة بوصفات'
                }) : emptyState('circle-check', 'كل الأصناف لها وصفات', 'التكلفة تُحسب تلقائياً لكل طبق')
            })}
            ${panel({
                title: 'اقتراحات تحسين الهامش',
                subtitle: 'مبنية على التكلفة والسعر الحالي',
                body: summaries.filter(r => r.margin.marginPct < 60).slice(0, 6).map(r => {
                    const suggestion = suggestPrice(r.cost, {
                        targetMarginPct: r.recipe.targetMarginPct || 65,
                        vatRate,
                        priceIncludesVat: ctx.settings.taxMode === 'inclusive'
                    });
                    const diff = suggestion.suggestedPrice - r.margin.price;
                    return `<div class="seg-metric">
                        <div><b>${esc(r.product.name)}</b><br><span>هامش ${r.margin.marginPct.toFixed(0)}% • التكلفة ${ctx.fmt(r.cost)}</span></div>
                        <div style="text-align:left">
                            <span class="small muted">السعر المقترح</span><br>
                            <b>${ctx.fmt(suggestion.suggestedPrice)}</b>
                            ${diff > 0 ? `<span class="badge ok">+${ctx.fmt(diff)}</span>` : ''}
                        </div>
                    </div>`;
                }).join('') || emptyState('circle-check', 'الهوامش جيدة', 'لا اقتراحات عاجلة')
            })}
        </div>`;
    },

    mount(ctx, root) {
        const state = () => ctx.app.store.getState();
        const branchId = () => ctx.branchId === 'all' ? null : ctx.branchId;

        function openEditor(productId = null) {
            const st = state();
            const existing = st.recipes.find(r => r.productId === productId);
            const products = st.products.filter(p => !st.recipes.some(r => r.productId === p.id) || p.id === productId);
            const draft = existing
                ? JSON.parse(JSON.stringify(existing))
                : { productId: products[0]?.id || '', lines: [{ itemId: st.items[0]?.id || '', qty: 0.1, wastePct: 2 }], yieldQty: 1, laborMinutes: 2, laborRatePerHour: 1800, overheadPct: 8, targetMarginPct: 65 };
            const itemOptions = st.items.map(i => `<option value="${i.id}">${esc(i.name)} (${esc(i.unit)})</option>`).join('');

            const calc = () => {
                const cost = computeRecipeCost({ ...draft, lines: draft.lines }, st.items, st.levels, branchId());
                const product = st.products.find(p => p.id === draft.productId);
                const price = product ? Math.round(productPrice(product) * 100) : 0;
                const margin = marginAnalysis(price, cost.totalCostPerPortion, { vatRate: ctx.settings.vatRate, priceIncludesVat: ctx.settings.taxMode === 'inclusive' });
                const suggestion = suggestPrice(cost.totalCostPerPortion, {
                    targetMarginPct: draft.targetMarginPct || 65,
                    vatRate: ctx.settings.vatRate,
                    priceIncludesVat: ctx.settings.taxMode === 'inclusive'
                });
                return { cost, margin, suggestion, price };
            };

            const renderLines = () => draft.lines.map((line, idx) => `<tr>
                <td><select data-line="itemId" data-idx="${idx}" style="width:100%;border:1px solid var(--line);border-radius:8px;padding:5px;background:var(--surface-2)">${itemOptions}</select></td>
                <td><input data-line="qty" data-idx="${idx}" type="number" min="0" step="0.001" value="${line.qty}" style="width:95px;border:1px solid var(--line);border-radius:8px;padding:5px;background:var(--surface-2)"></td>
                <td><input data-line="wastePct" data-idx="${idx}" type="number" min="0" max="80" step="1" value="${line.wastePct || 0}" style="width:70px;border:1px solid var(--line);border-radius:8px;padding:5px;background:var(--surface-2)"></td>
                <td class="num" data-line-cost="${idx}">—</td>
                <td><button class="icon-btn danger ghost" data-remove-line="${idx}" style="width:26px;height:26px"><i class="fa-solid fa-xmark"></i></button></td>
            </tr>`).join('');

            ctx.app.openModal({
                title: existing ? `تعديل وصفة: ${st.products.find(p => p.id === productId)?.name}` : 'وصفة جديدة',
                size: 'wide',
                body: `<div class="stack">
                    <div class="form-grid">
                        <label class="field"><span class="field-label">الطبق</span>
                            <select name="productId">${products.map(p => `<option value="${p.id}" ${p.id === draft.productId ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>
                        <label class="field"><span class="field-label">حصص الوصفة</span><input name="yieldQty" type="number" min="1" step="1" value="${draft.yieldQty || 1}"></label>
                        <label class="field"><span class="field-label">دقائق العمالة</span><input name="laborMinutes" type="number" min="0" step="1" value="${draft.laborMinutes || 0}"></label>
                        <label class="field"><span class="field-label">أجر الساعة</span><input name="laborRatePerHour" type="number" min="0" step="0.01" value="${((draft.laborRatePerHour || 0) / 100).toFixed(2)}"></label>
                        <label class="field"><span class="field-label">مصاريف غير مباشرة %</span><input name="overheadPct" type="number" min="0" max="50" step="1" value="${draft.overheadPct || 0}"></label>
                        <label class="field"><span class="field-label">الهامش المستهدف %</span><input name="targetMarginPct" type="number" min="0" max="95" step="1" value="${draft.targetMarginPct || 65}"></label>
                    </div>
                    <div class="table-wrap"><table class="tbl"><thead><tr><th>المكوّن</th><th>الكمية</th><th>هدر %</th><th>التكلفة</th><th></th></tr></thead>
                        <tbody id="recipeLines">${renderLines()}</tbody></table></div>
                    <button class="btn sm ghost" data-act="add-line"><i class="fa-solid fa-plus"></i> إضافة مكوّن</button>
                    <div class="banner info" id="costSummary"></div>
                </div>`,
                footer: `<button class="btn ghost" data-act="apply-suggest">تطبيق السعر المقترح</button>
                         <button class="btn primary" data-act="save">حفظ الوصفة</button>`,
                onMount(modalRoot) {
                    const productSelect = modalRoot.querySelector('[name=productId]');
                    const summary = modalRoot.querySelector('#costSummary');

                    function syncFromForm() {
                        draft.productId = productSelect.value;
                        draft.yieldQty = Number(modalRoot.querySelector('[name=yieldQty]').value) || 1;
                        draft.laborMinutes = Number(modalRoot.querySelector('[name=laborMinutes]').value) || 0;
                        draft.laborRatePerHour = Math.round((Number(modalRoot.querySelector('[name=laborRatePerHour]').value) || 0) * 100);
                        draft.overheadPct = Number(modalRoot.querySelector('[name=overheadPct]').value) || 0;
                        draft.targetMarginPct = Number(modalRoot.querySelector('[name=targetMarginPct]').value) || 65;
                    }

                    function refresh() {
                        syncFromForm();
                        const { cost, margin, suggestion, price } = calc();
                        draft.lines.forEach((line, idx) => {
                            const item = state().items.find(i => i.id === line.itemId);
                            const lc = cost.lines.find(l => l.itemId === line.itemId);
                            const td = modalRoot.querySelector(`[data-line-cost="${idx}"]`);
                            if (td) td.textContent = lc ? ctx.fmt(lc.cost) : '—';
                        });
                        summary.innerHTML = `<i class="fa-solid fa-calculator"></i><div class="banner-text">
                            <b>التكلفة للحصة ${ctx.fmt(cost.totalCostPerPortion)} — السعر الحالي ${ctx.fmt(price)} — الهامش ${margin.marginPct.toFixed(1)}%</b>
                            <p>مواد ${ctx.fmt(cost.materialPerPortion)} • عمالة ${ctx.fmt(cost.laborPerPortion)} • مصاريف ${ctx.fmt(cost.overheadPerPortion)} • السعر المقترح لهامش ${draft.targetMarginPct}%: <b>${ctx.fmt(suggestion.suggestedPrice)}</b></p>
                            ${cost.missingItems ? `<p class="text-danger">${cost.missingItems} مكوّن غير موجود في المخزون</p>` : ''}
                        </div>`;
                    }

                    modalRoot.addEventListener('change', (event) => {
                        const input = event.target.closest('[data-line]');
                        if (!input) return;
                        const idx = Number(input.dataset.idx);
                        const key = input.dataset.line;
                        draft.lines[idx][key] = key === 'itemId' ? input.value : Number(input.value) || 0;
                        refresh();
                    });
                    modalRoot.addEventListener('input', (event) => {
                        const input = event.target.closest('[data-line]');
                        if (input && input.dataset.line !== 'itemId') {
                            draft.lines[Number(input.dataset.idx)][input.dataset.line] = Number(input.value) || 0;
                            refresh();
                        }
                    });
                    modalRoot.addEventListener('input', (event) => {
                        if (event.target.closest('.form-grid')) refresh();
                    });
                    modalRoot.addEventListener('click', (event) => {
                        const remove = event.target.closest('[data-remove-line]');
                        if (remove) {
                            draft.lines.splice(Number(remove.dataset.removeLine), 1);
                            modalRoot.querySelector('#recipeLines').innerHTML = renderLines();
                            refresh();
                        }
                    });
                    productSelect.addEventListener('change', refresh);
                    refresh();

                    bindActs(modalRoot, {
                        'add-line': () => {
                            draft.lines.push({ itemId: state().items[0]?.id || '', qty: 0.05, wastePct: 2 });
                            modalRoot.querySelector('#recipeLines').innerHTML = renderLines();
                            refresh();
                        },
                        save: () => {
                            if (!draft.productId) return ctx.app.toast('اختر الطبق', 'warn');
                            if (!draft.lines.length) return ctx.app.toast('أضف مكوّناً واحداً على الأقل', 'warn');
                            const result = ctx.actions.saveRecipe(draft);
                            if (result) ctx.app.closeModal();
                        },
                        'apply-suggest': () => {
                            const { suggestion } = calc();
                            ctx.actions.applyPrice(draft.productId, suggestion.suggestedPrice / 100);
                            refresh();
                            ctx.app.toast(`تم تحديث السعر إلى ${ctx.fmt(suggestion.suggestedPrice)}`, 'ok');
                        }
                    });
                }
            });
        }

        function openPrice(productId) {
            const st = state();
            const product = st.products.find(p => p.id === productId);
            const recipe = st.recipes.find(r => r.productId === productId);
            const cost = recipe ? computeRecipeCost(recipe, st.items, st.levels, branchId()) : null;
            ctx.app.openModal({
                title: `سعر ${product.name}`,
                size: 'narrow',
                body: `<div class="stack">
                    ${cost ? `<dl class="kv">
                        <div><dt>التكلفة للحصة</dt><dd>${ctx.fmt(cost.totalCostPerPortion)}</dd></div>
                        <div><dt>السعر الحالي</dt><dd>${ctx.fmt(Math.round(productPrice(product) * 100))}</dd></div>
                        <div><dt>الهامش الحالي</dt><dd>${marginAnalysis(Math.round(productPrice(product) * 100), cost.totalCostPerPortion, { vatRate: ctx.settings.vatRate }).marginPct.toFixed(1)}%</dd></div>
                    </dl>` : ''}
                    <label class="field"><span class="field-label">سعر البيع الجديد (شامل الضريبة إن كانت مشمولة)</span>
                        <input name="price" type="number" min="0" step="0.25" value="${productPrice(product).toFixed(2)}"></label>
                </div>`,
                footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="save-price">حفظ السعر</button>`,
                onMount(modalRoot) {
                    bindActs(modalRoot, {
                        'save-price': () => {
                            const price = Number(modalRoot.querySelector('[name=price]').value);
                            if (!(price > 0)) return ctx.app.toast('سعر غير صالح', 'warn');
                            ctx.actions.applyPrice(productId, price);
                            ctx.app.closeModal();
                        }
                    });
                }
            });
        }

        function openSensitivity() {
            const st = state();
            const items = st.items.map(i => ({ value: i.id, label: `${i.name} (${i.unit})` }));
            ctx.app.openModal({
                title: 'تحليل حساسية التكلفة',
                size: 'wide',
                body: `<div class="stack">
                    <div class="form-grid">
                        <label class="field"><span class="field-label">المادة</span>
                            <select name="itemId">${items.map(o => `<option value="${o.value}">${esc(o.label)}</option>`).join('')}</select></label>
                        <label class="field"><span class="field-label">نسبة تغيّر التكلفة %</span>
                            <input name="delta" type="number" step="1" value="10"></label>
                    </div>
                    <div id="impactBody" class="notice">اختر مادة لعرض الأطباق المتأثرة.</div>
                </div>`,
                footer: `<button class="btn ghost" data-act="close-modal">إغلاق</button><button class="btn primary" data-act="run">تشغيل التحليل</button>`,
                onMount(modalRoot) {
                    const run = () => {
                        const itemId = modalRoot.querySelector('[name=itemId]').value;
                        const delta = Number(modalRoot.querySelector('[name=delta]').value) || 0;
                        const result = costImpact(itemId, delta, st.recipes, st.items, st.levels, branchId());
                        const body = modalRoot.querySelector('#impactBody');
                        if (!result.affected) {
                            body.innerHTML = '<div class="banner info"><i class="fa-solid fa-circle-info"></i><div class="banner-text"><p>هذه المادة لا تدخل في أي وصفة حالياً.</p></div></div>';
                            return;
                        }
                        body.innerHTML = `<div class="banner warn"><i class="fa-solid fa-triangle-exclamation"></i><div class="banner-text">
                            <b>${result.affected} طبق متأثر</b><p>إجمالي زيادة التكلفة على كل حصة: ${ctx.fmt(result.totalDelta)}</p></div></div>` +
                            table({
                                columns: [
                                    { label: 'الطبق', render: r => esc(st.products.find(p => p.id === r.productId)?.name || r.productId) },
                                    { label: 'التكلفة قبل', align: 'num', render: r => ctx.fmt(r.before) },
                                    { label: 'التكلفة بعد', align: 'num', render: r => ctx.fmt(r.after) },
                                    { label: 'الفرق', align: 'num', render: r => `<b class="${r.delta > 0 ? 'text-danger' : 'text-ok'}">${r.delta > 0 ? '+' : ''}${ctx.fmt(r.delta)}</b>` }
                                ],
                                rows: result.rows
                            });
                    };
                    bindActs(modalRoot, { run });
                    run();
                }
            });
        }

        bindActs(root, {
            'new-recipe': () => openEditor(null),
            edit: el => openEditor(el.dataset.id),
            'create-for': el => openEditor(el.dataset.id),
            price: el => openPrice(el.dataset.id),
            sensitivity: openSensitivity
        });
    }
};
