// ============================================================
//  إدارة المنيو — الأصناف والتصنيفات والأسعار
// ============================================================
import * as ops from '../../domain/operations.js';
import { productPrice } from '../../domain/recipes.js';
import { kpiCard, panel, table, badge, button, esc, num, emptyState, toolbar, searchBox } from '../components.js';
import { DEFAULT_KITCHEN_STATIONS } from '../../domain/tables.js';
import { bindActs } from '../dom.js';

// أسعار الأحجام والإضافات تُدخل كأسطر «اسم=سعر» بالعملة الأساسية.
function parseNamedPrices(text) {
    const out = {};
    for (const raw of String(text || '').split(/[\n,،]+/)) {
        const line = raw.trim();
        if (!line) continue;
        const match = line.match(/^(.+?)\s*[=:]\s*([\d.]+)$/);
        if (!match) continue;
        const name = match[1].trim().slice(0, 40);
        const price = Number(match[2]);
        if (!name || !Number.isFinite(price) || price < 0 || price > 1_000_000) continue;
        out[name] = price;
    }
    return out;
}

function priceLines(prices) {
    return Object.entries(prices || {}).map(([name, price]) => `${name}=${price}`).join('\n');
}

function extrasLines(extras) {
    return (extras || []).map(extra => `${extra.name}=${Number(extra.price) || 0}`).join('\n');
}

export default {
    title: 'المنيو',
    subtitle: 'الأصناف، التصنيفات، الأسعار، وحالة التوفر — كل ما يظهر في نقطة البيع',

    render(ctx) {
        const state = ctx.state;
        const categories = [...(state.categories || [])].sort((a, b) => (a.order || 0) - (b.order || 0));
        const products = state.products || [];
        const active = products.filter(p => p.active !== false);
        const q = String(ctx.vs.q || '').trim().toLowerCase();
        const category = ctx.vs.category || 'all';
        const visible = products.filter(p => {
            if (category !== 'all' && p.cat !== category) return false;
            if (!q) return true;
            return `${p.name} ${p.desc || ''}`.toLowerCase().includes(q);
        });
        const avgPrice = active.length
            ? active.reduce((total, p) => total + productPrice(p), 0) / active.length
            : 0;
        const withoutRecipe = products.filter(p => !ops.recipeFor(state, p.id)).length;

        const pageActions = [
            button({ label: 'صنف جديد', act: 'new-product', tone: 'primary', icon: 'plus' }),
            button({ label: 'تصنيف جديد', act: 'new-category', tone: 'ghost', icon: 'folder-plus' })
        ];
        if (ctx.app.store?.mode === 'service') {
            pageActions.push(button({ label: 'نشر المنيو', act: 'publish-menu', tone: 'ok', icon: 'cloud-arrow-up' }));
            pageActions.push(button({ label: 'سجل النشر', act: 'publish-history', tone: 'ghost', icon: 'clock-rotate-left' }));
        }
        ctx.vs.pageActions = pageActions.join('');

        return `
        <div class="grid grid-4">
            ${kpiCard({ label: 'الأصناف', value: num(products.length), icon: 'utensils', hint: `${num(active.length)} متاح للبيع` })}
            ${kpiCard({ label: 'التصنيفات', value: num(categories.length), icon: 'layer-group', tone: 'info', hint: 'ترتيب ظهورها في نقطة البيع' })}
            ${kpiCard({ label: 'متوسط السعر', value: ctx.fmt(Math.round(avgPrice * 100)), icon: 'tag', hint: 'للأصناف المتاحة' })}
            ${kpiCard({ label: 'بدون وصفة', value: num(withoutRecipe), icon: 'triangle-exclamation', tone: withoutRecipe ? 'warn' : 'ok', hint: 'لن تُحسب تكلفتها بدقة' })}
        </div>

        ${panel({
            className: 'mt-16',
            title: 'الأصناف',
            subtitle: 'عدّل السعر أو التوفر مباشرة، أو أضف صنفاً جديداً',
            actions: searchBox({ value: ctx.vs.q || '', placeholder: 'ابحث باسم الصنف…', name: 'menuSearch' }),
            body: `
            <div class="chips" style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px">
                <button class="chip ${category === 'all' ? 'active' : ''}" data-act="filter-category" data-id="all">كل الأصناف (${num(products.length)})</button>
                ${categories.map(c => `<button class="chip ${category === c.id ? 'active' : ''}" data-act="filter-category" data-id="${esc(c.id)}">${esc(c.name)} (${num(products.filter(p => p.cat === c.id).length)})</button>`).join('')}
            </div>
            ${visible.length ? table({
                columns: [
                    { label: 'الصنف', render: p => `<div class="row" style="gap:10px;align-items:center">
                        ${p.img ? `<img src="${esc(p.img)}" alt="" style="width:38px;height:38px;border-radius:10px;object-fit:cover">` : `<span class="avatar" style="width:38px;height:38px;background:#efe7d7;color:#8a6a2f"><i class="fa-solid fa-utensils"></i></span>`}
                        <div><div class="cell-main">${esc(p.name)}</div><span class="cell-sub">${esc(p.desc || '')}</span></div>
                    </div>` },
                    { label: 'التصنيف', align: 'center', render: p => badge(categories.find(c => c.id === p.cat)?.name || 'بدون تصنيف', 'info') },
                    { label: 'السعر', align: 'num', render: p => `<b>${ctx.fmt(Math.round(productPrice(p) * 100))}</b>` },
                    { label: 'التكلفة', align: 'num', render: p => ctx.fmt(Math.round(ops.materialCostFor(state, p.id, ctx.branchId === 'all' ? state.branches[0]?.id : ctx.branchId) || 0)) },
                    { label: 'الهامش', align: 'center', render: p => {
                        const price = productPrice(p) * 100;
                        const cost = ops.materialCostFor(state, p.id, ctx.branchId === 'all' ? state.branches[0]?.id : ctx.branchId) || 0;
                        if (!price) return '—';
                        const margin = ((price - cost) / price) * 100;
                        return badge(`${margin.toFixed(0)}%`, margin >= 60 ? 'ok' : margin >= 40 ? 'warn' : 'danger');
                    } },
                    { label: 'الحالة', align: 'center', render: p => badge(p.active === false ? 'غير متاح' : 'متاح', p.active === false ? 'danger' : 'ok') },
                    { label: '', align: 'left', render: p => `<div class="actions">
                        <button class="icon-btn ghost" data-act="edit-product" data-id="${esc(p.id)}" title="تعديل"><i class="fa-solid fa-pen"></i></button>
                        <button class="btn sm ghost" data-act="toggle-product" data-id="${esc(p.id)}">${p.active === false ? 'إتاحة' : 'إخفاء'}</button>
                        <button class="icon-btn danger ghost" data-act="delete-product" data-id="${esc(p.id)}" title="حذف"><i class="fa-solid fa-trash"></i></button>
                    </div>` }
                ],
                rows: visible,
                emptyText: 'لا أصناف مطابقة — أضف صنفاً جديداً',
                rowAttrs: p => `data-product-row="${esc(p.id)}" data-search="${esc(`${p.name} ${p.desc || ''}`.toLowerCase())}"`
            }) : emptyState('utensils', 'لا أصناف بعد', 'ابدأ بإضافة أول صنف ليظهر في نقطة البيع')}
            `
        })}

        ${panel({
            className: 'mt-16',
            title: 'التصنيفات',
            subtitle: 'تظهر كأزرار تصفية في نقطة البيع',
            body: categories.length ? `<div class="stack">
                ${categories.map(c => `<div class="row between" style="padding:10px 0;border-bottom:1px solid var(--line)">
                    <div class="row" style="gap:10px;align-items:center"><i class="fa-solid fa-layer-group" style="color:var(--accent)"></i><b>${esc(c.name)}</b><span class="notice">${num(products.filter(p => p.cat === c.id).length)} صنف</span></div>
                    <div class="actions">
                        <button class="icon-btn ghost" data-act="edit-category" data-id="${esc(c.id)}" title="تعديل"><i class="fa-solid fa-pen"></i></button>
                        <button class="icon-btn danger ghost" data-act="delete-category" data-id="${esc(c.id)}" title="حذف"><i class="fa-solid fa-trash"></i></button>
                    </div>
                </div>`).join('')}
            </div>` : emptyState('layer-group', 'لا تصنيفات', 'أضف تصنيفاً لتوزيع الأصناف')
        })}`;
    },

    mount(ctx, root) {
        const state = () => ctx.app.store.getState();

        function openProductForm(productId = null) {
            const current = state();
            const product = productId ? (current.products || []).find(p => p.id === productId) : null;
            const categories = [...(current.categories || [])].sort((a, b) => (a.order || 0) - (b.order || 0));
            ctx.app.openModal({
                title: product ? `تعديل ${product.name}` : 'صنف جديد',
                body: `<div class="form-grid">
                    <label class="field" style="grid-column:span 2"><span class="field-label">اسم الصنف</span><input name="name" value="${esc(product?.name || '')}" placeholder="مثال: شاورما دجاج"></label>
                    <label class="field"><span class="field-label">التصنيف</span><select name="cat">
                        ${categories.map(c => `<option value="${esc(c.id)}" ${product?.cat === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
                    </select></label>
                    <label class="field"><span class="field-label">السعر العادي (${esc(ctx.currency)})</span><input name="price" type="number" min="0" step="0.5" value="${product && !product.hasSizes ? productPrice(product).toFixed(2) : ''}" placeholder="10"></label>
                    <label class="field"><span class="field-label">رابط صورة (اختياري)</span><input name="img" dir="ltr" value="${esc(product?.img || '')}" placeholder="https://..."></label>
                    <label class="field" style="grid-column:span 2"><span class="field-label">الأحجام والأسعار (اختياري — سطر لكل حجم: S=10)</span>
                        <textarea name="sizes" rows="3" dir="ltr" placeholder="S=10\nM=14\nL=18">${esc(product?.hasSizes ? priceLines(product.prices) : '')}</textarea></label>
                    <label class="field" style="grid-column:span 2"><span class="field-label">الإضافات (اختياري — سطر لكل إضافة: جبن=2)</span>
                        <textarea name="extras" rows="3" placeholder="جبن=2\nبصل=1">${esc(extrasLines(product?.extras))}</textarea></label>
                    <label class="field"><span class="field-label">محطة المطبخ</span><select name="station">
                        ${['', ...(current.settings?.kitchenStations || DEFAULT_KITCHEN_STATIONS).map(station => station.id)].map(id => `<option value="${esc(id)}" ${(product?.station || '') === id ? 'selected' : ''}>${id ? esc((current.settings?.kitchenStations || DEFAULT_KITCHEN_STATIONS).find(station => station.id === id)?.name || id) : 'تلقائي حسب التصنيف'}</option>`).join('')}
                    </select></label>
                    <label class="field"><span class="field-label">التوفر</span><select name="active">
                        <option value="true" ${product?.active !== false ? 'selected' : ''}>متاح للبيع</option>
                        <option value="false" ${product?.active === false ? 'selected' : ''}>غير متاح</option>
                    </select></label>
                    <label class="field" style="grid-column:span 2"><span class="field-label">الوصف (اختياري)</span><input name="desc" value="${esc(product?.desc || '')}"></label>
                </div>
                <div class="notice mt-16">السعر يُحفظ بالعملة الأساسية. التكلفة تُحسب تلقائياً من الوصفة إن وُجدت.</div>`,
                footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="save">حفظ الصنف</button>`,
                onMount(modalRoot) {
                    bindActs(modalRoot, {
                        save: async () => {
                            const read = name => modalRoot.querySelector(`[name="${name}"]`)?.value || '';
                            const sizes = parseNamedPrices(read('sizes'));
                            const extras = Object.entries(parseNamedPrices(read('extras')))
                                .map(([name, price]) => ({ name, price }));
                            const basePrice = Number(read('price'));
                            if (!Object.keys(sizes).length && (!Number.isFinite(basePrice) || basePrice < 0)) {
                                return ctx.app.toast('أدخل سعراً صالحاً أو حجماً واحداً على الأقل', 'warn');
                            }
                            const saved = await ctx.actions.saveProduct({
                                id: product?.id,
                                name: read('name'),
                                cat: read('cat'),
                                price: read('price'),
                                prices: Object.keys(sizes).length ? sizes : { 'عادي': basePrice },
                                hasSizes: Object.keys(sizes).length > 0,
                                extras,
                                img: read('img'),
                                desc: read('desc'),
                                station: read('station'),
                                active: read('active') === 'true'
                            });
                            if (saved !== null) {
                                ctx.app.closeModal();
                                ctx.app.rerender();
                            }
                        }
                    });
                }
            });
        }

        function openCategoryForm(categoryId = null) {
            const current = state();
            const category = categoryId ? (current.categories || []).find(c => c.id === categoryId) : null;
            ctx.app.openModal({
                title: category ? `تعديل ${category.name}` : 'تصنيف جديد',
                body: `<div class="form-grid">
                    <label class="field"><span class="field-label">اسم التصنيف</span><input name="name" value="${esc(category?.name || '')}" placeholder="مثال: المشروبات"></label>
                    <label class="field"><span class="field-label">الترتيب</span><input name="order" type="number" min="1" step="1" value="${category?.order || ((current.categories || []).length + 1)}"></label>
                </div>`,
                footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="save">حفظ التصنيف</button>`,
                onMount(modalRoot) {
                    bindActs(modalRoot, {
                        save: async () => {
                            const read = name => modalRoot.querySelector(`[name="${name}"]`)?.value || '';
                            const saved = await ctx.actions.saveCategory({
                                id: category?.id,
                                name: read('name'),
                                order: Number(read('order')) || undefined
                            });
                            if (saved !== null) {
                                ctx.app.closeModal();
                                ctx.app.rerender();
                            }
                        }
                    });
                }
            });
        }

        bindActs(root, {
            'new-product': () => openProductForm(),
            'edit-product': el => openProductForm(el.dataset.id),
            'toggle-product': el => ctx.actions.toggleProduct(el.dataset.id),
            'delete-product': el => {
                const product = state().products.find(p => p.id === el.dataset.id);
                if (!product) return;
                ctx.app.openModal({
                    title: 'حذف الصنف',
                    size: 'narrow',
                    body: `<p class="notice">سيتم حذف <b>${esc(product.name)}</b> ووصفته نهائياً. الفواتير السابقة لا تتأثر.</p>`,
                    footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn danger" data-act="confirm">حذف</button>`,
                    onMount(modalRoot) {
                        bindActs(modalRoot, {
                            confirm: () => {
                                ctx.actions.deleteProduct(product.id);
                                ctx.app.closeModal();
                            }
                        });
                    }
                });
            },
            'new-category': () => openCategoryForm(),
            'edit-category': el => openCategoryForm(el.dataset.id),
            'delete-category': el => {
                const category = state().categories.find(c => c.id === el.dataset.id);
                if (!category) return;
                ctx.app.openModal({
                    title: 'حذف التصنيف',
                    size: 'narrow',
                    body: `<p class="notice">سيتم حذف تصنيف <b>${esc(category.name)}</b>. لا يمكن حذف تصنيف يحتوي أصنافاً.</p>`,
                    footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn danger" data-act="confirm">حذف</button>`,
                    onMount(modalRoot) {
                        bindActs(modalRoot, {
                            confirm: async () => {
                                const result = await ctx.actions.deleteCategory(category.id);
                                if (result !== null) {
                                    ctx.app.closeModal();
                                    ctx.app.rerender();
                                }
                            }
                        });
                    }
                });
            },
            'publish-menu': () => {
                ctx.app.openModal({
                    title: 'نشر المنيو إلى السحابة',
                    size: 'narrow',
                    body: `<p class="notice">سيُنشأ Snapshot من الأصناف النشطة فقط، بلا تكلفة أو مخزون، ثم يُرسل إلى خدمة النشر.</p>`,
                    footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="confirm">نشر الآن</button>`,
                    onMount(modalRoot) {
                        bindActs(modalRoot, {
                            confirm: async () => {
                                const result = await ctx.actions.publishMenu();
                                if (result !== null) ctx.app.closeModal();
                            }
                        });
                    }
                });
            },
            'publish-history': async () => {
                let payload = { history: [], last: null };
                try { payload = await ctx.app.store.publishingHistory(); } catch { /* ignore */ }
                const history = Array.isArray(payload.history) ? payload.history : [];
                ctx.app.openModal({
                    title: 'سجل النشر',
                    body: history.length ? `<div class="stack">${history.map(entry => `<div class="row between" style="padding:10px 0;border-bottom:1px solid var(--line)">
                        <div><b>الإصدار ${esc(String(entry.version))}</b><div class="cell-sub">${esc(entry.at || '')} · ${esc(String(entry.hash || '').slice(0, 12))}</div></div>
                        <button class="btn sm ghost" data-act="rollback-version" data-version="${esc(String(entry.version))}">استعادة</button>
                    </div>`).join('')}</div>` : `<p class="notice">لا يوجد سجل نشر بعد.</p>`,
                    footer: `<button class="btn ghost" data-act="close-modal">إغلاق</button>`,
                    onMount(modalRoot) {
                        bindActs(modalRoot, {
                            'rollback-version': async el => {
                                const result = await ctx.actions.rollbackMenu(el.dataset.version);
                                if (result !== null) ctx.app.closeModal();
                            }
                        });
                    }
                });
            },
            'filter-category': el => {
                ctx.vs.category = el.dataset.id;
                ctx.app.rerender();
            }
        });

        const search = root.querySelector('#menuSearch') || root.querySelector('[name="menuSearch"]');
        if (search) {
            search.addEventListener('input', event => {
                const q = String(event.target.value || '').trim().toLowerCase();
                ctx.vs.q = event.target.value;
                root.querySelectorAll('[data-product-row]').forEach(row => {
                    row.hidden = Boolean(q) && !String(row.dataset.search || '').includes(q);
                });
            });
        }
    }
};
