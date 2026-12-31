// ============================================================
//  نقطة البيع — شاشة كاشير كاملة (سلة، ولاء، توصيل، دفع مقسّم، إيصال)
// ============================================================
import * as ops from '../../domain/operations.js';
import { productPrice } from '../../domain/recipes.js';
import { quoteDelivery } from '../../domain/delivery.js';
import { tableStatusAt } from '../../domain/tables.js';
import { badge, button, esc, num, emptyState, money } from '../components.js';
import { bindActs } from '../dom.js';
import { formatTime, formatDate } from '../../core/dates.js';
import { CHANNELS } from '../../domain/sales.js';
import { ACCOUNTS } from '../../domain/coa.js';
import { receiptHtml } from '../receipt.js';
import { whatsAppButton } from '../whatsapp.js';

function defaultCart(state) {
    return {
        lines: [],
        channel: 'dine_in',
        customerId: null,
        customerPhone: '',
        customerName: '',
        couponCode: '',
        redeemPoints: 0,
        orderDiscountPct: 0,
        orderDiscountMinor: 0,
        tip: 0,
        table: '',
        tableId: '',
        waivedFeeCodes: [],
        selectedFeeCodes: [],
        note: '',
        notes: '',
        deliveryZone: state.zones?.[0]?.id || '',
        distanceKm: 3
    };
}

function ensureCart(ctx) {
    if (!ctx.vs.cart) ctx.vs.cart = defaultCart(ctx.state);
    if (ctx.vs.category === undefined) ctx.vs.category = 'all';
    if (ctx.vs.search === undefined) ctx.vs.search = '';
    return ctx.vs.cart;
}

// مسودات الفواتير المعلّقة: تبقى على جهاز الكاشير (لا تُرسل مبالغ أو أسعار
// كسلطة مالية). تُعاد التسعيرة من كتالوج السيرفر عند الاستئناف، ولا ينشأ
// أي قيد أو حركة مخزون قبل الدفع الفعلي.
const HOLD_LIMIT = 40;

function holdStorageKey(ctx, branchId) {
    const tenant = ctx.state.tenant?.slug || ctx.state.tenant?.id || 'local';
    return `lamsa-pos-holds-v1:${tenant}:${branchId || 'main'}`;
}

function readHeldCarts(ctx, branchId) {
    try {
        const raw = localStorage.getItem(holdStorageKey(ctx, branchId));
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed.filter(hold => hold && hold.id && hold.cart && Array.isArray(hold.cart.lines));
    } catch {
        return [];
    }
}

function writeHeldCarts(ctx, branchId, holds) {
    try {
        localStorage.setItem(holdStorageKey(ctx, branchId), JSON.stringify(holds.slice(0, HOLD_LIMIT)));
        return true;
    } catch {
        return false;
    }
}

function cartDraft(ctx, branchId) {
    const cart = ensureCart(ctx);
    const state = ctx.state;
    let deliveryFee = 0;
    let eta = null;
    if (cart.channel === 'delivery') {
        const zone = (state.zones || []).find(z => z.id === cart.deliveryZone);
        const subtotal = cart.lines.reduce((a, l) => a + l.unitPrice * l.qty, 0);
        const quote = quoteDelivery({ zone, distanceKm: cart.distanceKm, orderSubtotal: subtotal });
        deliveryFee = quote.fee || 0;
        eta = quote.eta;
    }
    return {
        ...cart,
        branchId,
        table: cart.table || null,
        tableId: cart.tableId || null,
        lines: cart.lines,
        deliveryFee,
        deliveryZone: cart.channel === 'delivery' ? cart.deliveryZone : null,
        eta
    };
}

function pricingFor(ctx, branchId) {
    const draft = cartDraft(ctx, branchId);
    const pricing = ops.priceDraft(ctx.state, draft, { branchId });
    return { draft, ...pricing };
}

export default {
    title: 'نقطة البيع',
    subtitle: 'سجّل الفواتير: تخصم المخزون وتُرحّل القيد وتكسب نقاط الولاء تلقائياً',

    render(ctx) {
        const state = ctx.state;
        ensureCart(ctx);
        const branchId = ctx.branchId === 'all' ? (state.branches?.[0]?.id || 'main') : ctx.branchId;
        const branch = state.branches?.find(b => b.id === branchId);
        const session = (state.sessions || []).find(s => s.status === 'open' && s.branchId === branchId);

        const products = (state.products || []).filter(p => p.active !== false);
        const categories = (state.categories || []).slice().sort((a, b) => (a.order || 99) - (b.order || 99));
        const visible = ctx.vs.category === 'all' ? products : products.filter(p => p.cat === ctx.vs.category);

        const { totals, warnings } = pricingFor(ctx, branchId);
        const heldCount = readHeldCarts(ctx, branchId).length;

        ctx.vs.pageActions = [
            session
                ? button({ label: 'إقفال الوردية', act: 'close-shift', tone: 'ghost', icon: 'clock' })
                : button({ label: 'فتح وردية', act: 'open-shift', tone: 'primary', icon: 'lock-open' }),
            session && ctx.app.canWrite('shift.manage')
                ? button({ label: 'إيداع/سحب نقدي', act: 'cash-move', tone: 'ghost', icon: 'arrow-right-arrow-left' })
                : '',
            ctx.vs.cart.lines.length
                ? button({ label: 'تعليق الفاتورة', act: 'hold-cart', tone: 'ghost', icon: 'pause' })
                : '',
            heldCount
                ? button({ label: `المعلّقة (${heldCount})`, act: 'held-carts', tone: 'ghost', icon: 'clock-rotate-left' })
                : '',
            button({ label: 'رسوم يدوية', act: 'manual-fees', tone: 'ghost', icon: 'plus' }),
            button({ label: 'إعفاء رسوم', act: 'waive-fees', tone: 'ghost', icon: 'percent' }),
            button({ label: 'مسح السلة', act: 'clear-cart', tone: 'ghost', icon: 'broom' })
        ].join('');

        return `
        <div class="pos-shiftbar">
            <span><i class="fa-solid fa-store" style="color:var(--accent)"></i> <b>${esc(branch?.name || 'الفرع الرئيسي')}</b> ${branch?.code ? `<span class="badge">${esc(branch.code)}</span>` : ''}</span>
            ${session
                ? `<span class="badge ok"><i class="fa-solid fa-circle"></i> وردية مفتوحة • ${esc(session.cashier)}</span><span class="notice">بدأت ${formatTime(session.openedAt)} • عهدة ${ctx.fmt(session.openingFloat)}</span>`
                : `<span class="badge warn">لا وردية مفتوحة${ctx.settings.shift?.requireOpen !== false ? ' — يجب فتح وردية قبل البيع' : ' — الفواتير ستُسجّل بدون وردية'}</span>`}
            ${session ? '<button class="btn sm ghost" data-act="shift-report"><i class="fa-solid fa-print"></i> تقرير الوردية</button>' : ''}
            ${session && ctx.app.canWrite('shift.manage') ? '<button class="btn sm ghost" data-act="cash-move"><i class="fa-solid fa-arrow-right-arrow-left"></i> إيداع/سحب نقدي</button>' : ''}
        </div>
        ${ctx.vs.creditIntent ? `<div class="banner warn" style="margin-bottom:10px"><i class="fa-solid fa-file-invoice-dollar"></i><div class="banner-text">
            <b>وضع البيع الآجل مفعّل</b><p>أضف الأصناف ثم اضغط الدفع — طريقة الدفع «آجل» مختارة مسبقاً وستُضاف الفاتورة إلى ذمم العميل.</p>
        </div></div>` : ''}

        <div class="pos-layout">
            <div class="pos-menu">
                <div class="pos-tools">
                    <div class="search-box" style="flex:1">
                        <i class="fa-solid fa-magnifying-glass"></i>
                        <input type="search" value="${esc(ctx.vs.search)}" placeholder="ابحث عن صنف…" data-filter-scope="#productGrid">
                    </div>
                    <select class="branch-select" data-act-change="channel">
                        ${Object.entries(CHANNELS).map(([id, label]) => `<option value="${id}" ${ctx.vs.cart.channel === id ? 'selected' : ''}>${label}</option>`).join('')}
                    </select>
                    <span class="notice" title="اختصارات لوحة المفاتيح">F2 بحث • F4 دفع</span>
                </div>

                <div class="chip-row">
                    <button class="chip ${ctx.vs.category === 'all' ? 'active' : ''}" data-act="category" data-id="all">كل الأصناف (${products.length})</button>
                    ${categories.map(c => {
                        const count = products.filter(p => p.cat === c.id).length;
                        if (!count) return '';
                        return `<button class="chip ${ctx.vs.category === c.id ? 'active' : ''}" data-act="category" data-id="${esc(c.id)}">${esc(c.name)} (${count})</button>`;
                    }).join('')}
                </div>

                <div class="product-grid" id="productGrid">
                    ${visible.map(p => {
                        const price = productPrice(p) * 100;
                        const cost = ops.materialCostFor(state, p.id, branchId);
                        const margin = price ? ((price - cost) / price) * 100 : 0;
                        return `<button class="product-card" data-act="add-product" data-id="${esc(p.id)}" data-filter-item data-filter-text="${esc(p.name)}">
                            ${margin >= 55 ? `<span class="p-margin">${badge(`${margin.toFixed(0)}%`, 'ok')}</span>` : margin < 35 ? `<span class="p-margin">${badge(`${margin.toFixed(0)}%`, 'danger')}</span>` : ''}
                            <span class="p-cat">${esc((state.categories || []).find(c => c.id === p.cat)?.name || '')}</span>
                            <span class="p-name">${esc(p.name)}</span>
                            <span class="p-price">${ctx.fmt(price)}</span>
                        </button>`;
                    }).join('') || emptyState('mug-hot', 'لا أصناف في هذا القسم', 'أضف أصنافاً من لوحة المنيو')}
                    <div class="empty-inline hidden" data-filter-empty style="grid-column:1/-1"><i class="fa-regular fa-face-frown"></i><span>لا نتائج مطابقة</span></div>
                </div>
            </div>

            <div id="posCart">${cartPanel(ctx, branchId, totals, warnings)}</div>
        </div>`;
    },

    mount(ctx, root) {
        const state = () => ctx.app.store.getState();
        const branchId = () => ctx.branchId === 'all' ? (state().branches?.[0]?.id || 'main') : ctx.branchId;
        const cart = ensureCart(ctx);
        if (ctx.vs.pendingCustomer) {
            const pending = ctx.vs.pendingCustomer;
            cart.customerId = pending.id || null;
            cart.customerName = pending.name || cart.customerName;
            cart.customerPhone = pending.phone || cart.customerPhone;
            delete ctx.vs.pendingCustomer;
            root.querySelector('#posCart') && repaintCart();
        }
        if (ctx.vs.creditIntent) {
            ctx.app.toast('وضع البيع الآجل: طريقة «آجل» مختارة عند الدفع', 'info');
        }

        function repaintCart() {
            const { totals, warnings } = pricingFor(ctx, branchId());
            const panel = root.querySelector('#posCart');
            if (panel) panel.innerHTML = cartPanel(ctx, branchId(), totals, warnings);
        }

        function productExtras(product) {
            return (Array.isArray(product?.extras) ? product.extras : [])
                .filter(extra => extra && String(extra.name || '').trim())
                .map(extra => ({ name: String(extra.name).trim(), price: Math.max(0, Math.round(Number(extra.price) || 0)) }));
        }

        function productSizes(product) {
            if (!product?.hasSizes) return [];
            return Object.entries(product.prices || {})
                .map(([name, price]) => ({ name, price: Number(price) || 0 }))
                .filter(size => size.price >= 0);
        }

        function addConfiguredLine(product, { size = null, modifiers = [] } = {}) {
            const cart = ensureCart(ctx);
            const signature = [product.id, size || '', ...modifiers.map(mod => mod.name).sort()].join('|');
            const existing = cart.lines.find(line => (
                [line.productId, line.size || '', ...(line.modifiers || []).map(mod => mod.name).sort()].join('|') === signature
            ));
            if (existing) {
                existing.qty += 1;
            } else {
                const sizePrice = size ? Number((product.prices || {})[size]) : null;
                cart.lines.push({
                    productId: product.id,
                    name: product.name,
                    qty: 1,
                    unitPrice: Math.round((Number.isFinite(sizePrice) ? sizePrice : productPrice(product)) * 100),
                    modifiers: modifiers.map(mod => ({ name: mod.name, price: mod.price })),
                    size,
                    note: ''
                });
            }
            repaintCart();
        }

        function openProductOptions(product) {
            const sizes = productSizes(product);
            const extras = productExtras(product);
            const defaultSize = sizes.find(size => size.name === 'M')?.name || sizes[0]?.name || null;
            ctx.app.openModal({
                title: `خيارات ${product.name}`,
                size: 'narrow',
                body: `<div class="stack">
                    <div class="notice">السعر النهائي يُحسب من كتالوج السيرفر عند الدفع — الخيارات هنا ليست سلطة تسعير.</div>
                    ${sizes.length ? `<label class="field"><span class="field-label">الحجم</span>
                        <select name="productSize">${sizes.map(size => `<option value="${esc(size.name)}" ${size.name === defaultSize ? 'selected' : ''}>${esc(size.name)} — ${ctx.fmt(Math.round(size.price * 100))}</option>`).join('')}</select></label>` : ''}
                    ${extras.length ? `<div class="field"><span class="field-label">الإضافات</span>
                        <div class="stack" style="gap:6px;margin-top:6px">
                            ${extras.map(extra => `<label class="row" style="gap:8px;padding:7px 9px;border:1px solid var(--line);border-radius:9px">
                                <input type="checkbox" name="productExtra" value="${esc(extra.name)}">
                                <span style="flex:1">${esc(extra.name)}</span>
                                <span class="mono">+${ctx.fmt(extra.price)}</span>
                            </label>`).join('')}
                        </div></div>` : ''}
                    <div class="row between"><span class="notice">سعر الوحدة</span><b id="optionPrice">—</b></div>
                </div>`,
                footer: `<button class="btn ghost" data-act="cancel">إلغاء</button><button class="btn primary" data-act="add">إضافة إلى الفاتورة</button>`,
                onMount(modalRoot) {
                    const sizeSelect = modalRoot.querySelector('[name=productSize]');
                    const priceLabel = modalRoot.querySelector('#optionPrice');
                    const readModifiers = () => [...modalRoot.querySelectorAll('[name=productExtra]:checked')]
                        .map(input => extras.find(extra => extra.name === input.value))
                        .filter(Boolean);
                    const unitPrice = () => {
                        const base = sizeSelect ? Number((product.prices || {})[sizeSelect.value]) : productPrice(product);
                        return Math.round(base * 100) + readModifiers().reduce((sum, extra) => sum + extra.price, 0);
                    };
                    const updatePrice = () => { priceLabel.textContent = ctx.fmt(unitPrice()); };
                    sizeSelect?.addEventListener('change', updatePrice);
                    modalRoot.querySelectorAll('[name=productExtra]').forEach(input => input.addEventListener('change', updatePrice));
                    updatePrice();
                    bindActs(modalRoot, {
                        cancel: () => ctx.app.closeModal(),
                        add: () => {
                            addConfiguredLine(product, {
                                size: sizeSelect?.value || null,
                                modifiers: readModifiers()
                            });
                            ctx.app.closeModal();
                        }
                    });
                }
            });
        }

        function addProduct(productId) {
            const st = state();
            const product = (st.products || []).find(p => p.id === productId);
            if (!product) return;
            if (product.active === false || product.soldOut === true) {
                return ctx.app.toast(`الصنف «${product.name}» غير متاح للبيع`, 'warn');
            }
            if (productSizes(product).length > 1 || productExtras(product).length) {
                return openProductOptions(product);
            }
            addConfiguredLine(product, { size: productSizes(product)[0]?.name || null });
        }

        function openManualFees() {
            const cart = ensureCart(ctx);
            const manual = (state().fees || []).filter(fee => fee.active !== false && fee.autoApply === false);
            if (!manual.length) return ctx.app.toast('لا توجد رسوم يدوية معرّفة', 'info');
            ctx.app.openModal({
                title: 'إضافة رسوم يدوية',
                size: 'narrow',
                body: `<div class="stack">
                    <div class="notice">هذه رسوم معرّفة كيدوية التطبيق — لا تُضاف إلا باختيار صريح.</div>
                    ${manual.map(fee => `<label class="row" style="gap:8px"><input type="checkbox" name="manual" value="${fee.code}" ${(cart.selectedFeeCodes || []).includes(fee.code) ? 'checked' : ''}> <span>${esc(fee.name)}</span> <span class="cell-sub">${esc(fee.code)}</span></label>`).join('')}
                </div>`,
                footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="save">تطبيق</button>`,
                onMount(modalRoot) {
                    bindActs(modalRoot, {
                        save: () => {
                            cart.selectedFeeCodes = [...modalRoot.querySelectorAll('[name=manual]:checked')].map(input => input.value);
                            ctx.app.closeModal();
                            repaintCart();
                        }
                    });
                }
            });
        }

        function openWaiveFees() {
            const cart = ensureCart(ctx);
            const waivable = (state().fees || []).filter(fee => fee.active !== false && fee.waivable);
            if (!waivable.length) return ctx.app.toast('لا توجد رسوم قابلة للإعفاء', 'info');
            ctx.app.openModal({
                title: 'إعفاء رسوم',
                size: 'narrow',
                body: `<div class="stack">
                    <div class="notice">الإعفاء يُسجَّل على الفاتورة ولا يمكن إعفاء رسم غير قابل للإعفاء.</div>
                    ${waivable.map(fee => `<label class="row" style="gap:8px"><input type="checkbox" name="waive" value="${fee.code}" ${(cart.waivedFeeCodes || []).includes(fee.code) ? 'checked' : ''}> <span>${esc(fee.name)}</span> <span class="cell-sub">${esc(fee.code)}</span></label>`).join('')}
                </div>`,
                footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="save">تطبيق</button>`,
                onMount(modalRoot) {
                    bindActs(modalRoot, {
                        save: () => {
                            cart.waivedFeeCodes = [...modalRoot.querySelectorAll('[name=waive]:checked')].map(input => input.value);
                            ctx.app.closeModal();
                            repaintCart();
                        }
                    });
                }
            });
        }

        function openHoldModal() {
            const cart = ensureCart(ctx);
            if (!cart.lines.length) return ctx.app.toast('السلة فارغة — لا شيء لتعليقه', 'warn');
            const targetBranchId = branchId();
            const { totals } = pricingFor(ctx, targetBranchId);
            const defaultLabel = `فاتورة ${new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' })}`;
            ctx.app.openModal({
                title: 'تعليق الفاتورة',
                size: 'narrow',
                body: `<div class="stack">
                    <div class="notice">تُحفظ المسودة على هذا الجهاز وتُعاد تسعيرتها من كتالوج السيرفر عند الاستئناف. لا يُرحّل أي قيد أو مخزون قبل الدفع.</div>
                    <label class="field"><span class="field-label">اسم/مرجع الفاتورة المعلّقة</span>
                        <input name="holdLabel" maxlength="80" value="${esc(defaultLabel)}" placeholder="طاولة 4 / أحمد / توصيل"></label>
                    <dl class="kv">
                        <div><dt>الأصناف</dt><dd>${num(totals.itemCount)}</dd></div>
                        <div><dt>الإجمالي وقت التعليق</dt><dd>${ctx.fmt(totals.total)}</dd></div>
                    </dl>
                </div>`,
                footer: `<button class="btn ghost" data-act="cancel">إلغاء</button><button class="btn primary" data-act="confirm"><i class="fa-solid fa-pause"></i> تعليق</button>`,
                onMount(modalRoot) {
                    bindActs(modalRoot, {
                        cancel: () => ctx.app.closeModal(),
                        confirm: () => {
                            const label = String(modalRoot.querySelector('[name=holdLabel]').value || '').trim();
                            if (label.length < 2) return ctx.app.toast('اكتب اسماً أو مرجعاً للفاتورة المعلّقة', 'warn');
                            const holds = readHeldCarts(ctx, targetBranchId);
                            if (holds.length >= HOLD_LIMIT) {
                                return ctx.app.toast(`وصلت للحد الأقصى (${HOLD_LIMIT}) — استأنف أو احذف فاتورة معلّقة أولاً`, 'danger');
                            }
                            const session = (state().sessions || []).find(entry => entry.status === 'open' && entry.branchId === targetBranchId);
                            const hold = {
                                id: `hold_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
                                label,
                                at: new Date().toISOString(),
                                branchId: targetBranchId,
                                sessionId: session?.id || null,
                                cashier: ctx.app.user?.name || ctx.app.user?.email || 'cashier',
                                total: totals.total,
                                cart: JSON.parse(JSON.stringify(cart))
                            };
                            if (!writeHeldCarts(ctx, targetBranchId, [hold, ...holds])) {
                                return ctx.app.toast('تعذّر حفظ المسودة على هذا الجهاز — تحقق من مساحة التخزين', 'danger');
                            }
                            const keep = { channel: cart.channel, deliveryZone: cart.deliveryZone, distanceKm: cart.distanceKm };
                            ctx.vs.cart = { ...defaultCart(state()), ...keep };
                            ctx.app.closeModal();
                            ctx.app.toast('تم تعليق الفاتورة — يمكنك استئنافها من زر «المعلّقة»', 'ok');
                            ctx.app.rerender();
                        }
                    });
                }
            });
        }

        function openHeldCarts() {
            const targetBranchId = branchId();
            const holds = readHeldCarts(ctx, targetBranchId);
            const rows = holds.map(hold => `
                <div class="row between" style="gap:10px;padding:10px 0;border-bottom:1px solid var(--line);align-items:flex-start">
                    <div style="min-width:0">
                        <b>${esc(hold.label)}</b>
                        <div class="notice">${num((hold.cart.lines || []).reduce((sum, line) => sum + (Number(line.qty) || 0), 0))} صنف • ${formatTime(hold.at)} • ${esc(hold.cashier || '—')}${hold.sessionId ? '' : ' • بلا وردية'}</div>
                    </div>
                    <div class="actions" style="flex-shrink:0">
                        <button class="btn sm primary" data-act="recall-hold" data-id="${esc(hold.id)}">استئناف</button>
                        <button class="icon-btn danger ghost" data-act="drop-hold" data-id="${esc(hold.id)}" title="حذف المسودة"><i class="fa-solid fa-trash"></i></button>
                    </div>
                </div>`).join('');
            ctx.app.openModal({
                title: `الفواتير المعلّقة (${holds.length})`,
                body: `<div class="stack">${rows || emptyState('clock-rotate-left', 'لا فواتير معلّقة', 'علّق فاتورة من شريط الإجراءات لاستئنافها لاحقاً')}</div>`,
                footer: `<button class="btn ghost" data-act="close-modal">إغلاق</button>`,
                onMount(modalRoot) {
                    bindActs(modalRoot, {
                        'recall-hold': el => recallHeldCart(el.dataset.id),
                        'drop-hold': el => {
                            const remaining = readHeldCarts(ctx, targetBranchId).filter(hold => hold.id !== el.dataset.id);
                            writeHeldCarts(ctx, targetBranchId, remaining);
                            ctx.app.closeModal();
                            ctx.app.toast('حُذفت المسودة المعلّقة', 'ok');
                            ctx.app.rerender();
                        }
                    });
                }
            });
        }

        function recallHeldCart(holdId) {
            const targetBranchId = branchId();
            if (ensureCart(ctx).lines.length) {
                return ctx.app.toast('السلة الحالية غير فارغة — علّقها أو امسحها قبل استئناف أخرى', 'warn');
            }
            const holds = readHeldCarts(ctx, targetBranchId);
            const hold = holds.find(entry => entry.id === holdId);
            if (!hold) {
                ctx.app.closeModal();
                ctx.app.rerender();
                return ctx.app.toast('المسودة لم تعد موجودة', 'warn');
            }
            const current = state();
            const products = new Map((current.products || []).map(product => [product.id, product]));
            const dropped = [];
            const lines = (hold.cart.lines || []).map(line => {
                const product = products.get(line.productId);
                if (!product || product.active === false || product.soldOut === true) {
                    dropped.push(line.name || line.productId);
                    return null;
                }
                const qty = Math.round(Number(line.qty) || 0);
                if (qty < 1) return null;
                const size = line.size && product.prices && line.size in product.prices ? line.size : (product.hasSizes ? null : null);
                const sizePrice = size ? Number(product.prices[size]) : null;
                const availableExtras = Array.isArray(product.extras) ? product.extras : [];
                const modifiers = (Array.isArray(line.modifiers) ? line.modifiers : [])
                    .map(modifier => availableExtras.find(extra => String(extra.name || '').trim() === modifier.name))
                    .filter(Boolean)
                    .map(extra => ({ name: String(extra.name).trim(), price: Math.max(0, Math.round(Number(extra.price) || 0)) }));
                return {
                    ...line,
                    name: product.name,
                    qty,
                    size,
                    unitPrice: Math.round((Number.isFinite(sizePrice) ? sizePrice : productPrice(product)) * 100),
                    modifiers
                };
            }).filter(Boolean);
            if (!lines.length) {
                return ctx.app.toast('تعذّر استئناف الفاتورة — لا أصناف متاحة منها', 'danger');
            }
            const restored = {
                ...defaultCart(current),
                ...hold.cart,
                lines,
                selectedFeeCodes: Array.isArray(hold.cart.selectedFeeCodes) ? hold.cart.selectedFeeCodes : [],
                waivedFeeCodes: Array.isArray(hold.cart.waivedFeeCodes) ? hold.cart.waivedFeeCodes : []
            };
            ctx.vs.cart = restored;
            writeHeldCarts(ctx, targetBranchId, holds.filter(entry => entry.id !== holdId));
            ctx.app.closeModal();
            ctx.vs.creditIntent = false;
            ctx.app.toast(dropped.length
                ? `أُعيدت الفاتورة مع استبعاد ${dropped.length} صنف غير متاح`
                : 'أُعيدت الفاتورة المعلّقة — أعد مراجعة الإجمالي قبل الدفع', dropped.length ? 'warn' : 'ok');
            const openSession = (current.sessions || []).find(entry => entry.status === 'open' && entry.branchId === targetBranchId);
            if (hold.sessionId && openSession && hold.sessionId !== openSession.id) {
                ctx.app.toast('هذه المسودة من وردية سابقة — ستُربط بالوردية المفتوحة الحالية عند الدفع', 'info');
            }
            ctx.app.rerender();
        }

        bindActs(root, {
            'add-product': el => addProduct(el.dataset.id),
            category: el => {
                ctx.vs.category = el.dataset.id;
                ctx.app.rerender();
            },
            inc: el => {
                const line = ensureCart(ctx).lines[Number(el.dataset.idx)];
                if (line) line.qty += 1;
                repaintCart();
            },
            dec: el => {
                const cart = ensureCart(ctx);
                const idx = Number(el.dataset.idx);
                const line = cart.lines[idx];
                if (!line) return;
                line.qty -= 1;
                if (line.qty <= 0) cart.lines.splice(idx, 1);
                repaintCart();
            },
            remove: el => {
                ensureCart(ctx).lines.splice(Number(el.dataset.idx), 1);
                repaintCart();
            },
            'manual-fees': () => openManualFees(),
            'waive-fees': () => openWaiveFees(),
            'clear-cart': () => {
                const cart = ensureCart(ctx);
                if (!cart.lines.length) return;
                const keep = { channel: cart.channel, deliveryZone: cart.deliveryZone, distanceKm: cart.distanceKm };
                ctx.vs.cart = { ...defaultCart(state()), ...keep };
                ctx.app.rerender();
            },
            'find-customer': () => {
                const input = root.querySelector('[name=customerPhone]');
                const cart = ensureCart(ctx);
                const phone = String(input?.value || '').replace(/[^\d+]/g, '');
                cart.customerPhone = phone;
                const found = (state().customers || []).find(c => c.phone === phone);
                cart.customerId = found?.id || null;
                cart.customerName = found?.name || cart.customerName;
                repaintCart();
                ctx.app.toast(found ? `عميل ولاء: ${found.name} — ${num(found.points)} نقطة` : 'عميل جديد — سيُضاف عند الدفع', found ? 'ok' : 'info');
            },
            'apply-coupon': () => {
                const input = root.querySelector('[name=couponCode]');
                const cart = ensureCart(ctx);
                cart.couponCode = String(input?.value || '').trim().toUpperCase();
                repaintCart();
                const { warnings } = pricingFor(ctx, branchId());
                if (warnings.length) ctx.app.toast(warnings[0], 'warn');
            },
            'apply-discount': () => {
                const input = root.querySelector('[name=discountPct]');
                ensureCart(ctx).orderDiscountPct = Math.max(0, Math.min(100, Number(input?.value) || 0));
                repaintCart();
            },
            'apply-points': () => {
                const input = root.querySelector('[name=redeemPoints]');
                ensureCart(ctx).redeemPoints = Math.max(0, Number(input?.value) || 0);
                repaintCart();
            },
            'pay': () => {
                const session = (state.sessions || []).find(s => s.status === 'open' && s.branchId === branchId());
                if (!session && ctx.settings.shift?.requireOpen !== false) {
                    ctx.app.toast('افتح وردية أولاً — البيع يتطلب وردية مفتوحة', 'warn');
                    openShiftModal(ctx, branchId());
                    return;
                }
                openPayment(ctx, branchId(), repaintCart);
            },
            'shift-report': () => {
                const session = (state.sessions || []).find(s => s.status === 'open' && s.branchId === branchId());
                if (session) openShiftReport(ctx, session);
            },
            'cash-move': () => {
                const session = (state.sessions || []).find(s => s.status === 'open' && s.branchId === branchId());
                if (!session) return ctx.app.toast('افتح وردية أولاً لتسجيل حركة نقدية', 'warn');
                openShiftCashModal(ctx, session);
            },
            'hold-cart': () => openHoldModal(),
            'held-carts': () => openHeldCarts(),
            'open-shift': () => openShiftModal(ctx, branchId()),
            'close-shift': () => closeShiftModal(ctx, branchId()),
            'select-redeem-all': () => {
                const cart = ensureCart(ctx);
                const customer = (state().customers || []).find(c => c.id === cart.customerId);
                if (!customer) return ctx.app.toast('لا عميل محدد', 'warn');
                cart.redeemPoints = customer.points;
                repaintCart();
            }
        });

        // قناة البيع والتوصيل
        root.addEventListener('change', (event) => {
            const target = event.target;
            const cart = ensureCart(ctx);
            if (target.name === 'channelSelect') {
                cart.channel = target.value;
                repaintCart();
            }
            if (target.name === 'deliveryZone') {
                cart.deliveryZone = target.value;
                repaintCart();
            }
            if (target.name === 'distanceKm') {
                cart.distanceKm = Number(target.value) || 0;
                repaintCart();
            }
            if (target.name === 'tableNo') {
                cart.table = target.value;
                cart.tableId = '';
            }
            if (target.name === 'tableId') {
                cart.tableId = target.value;
                const row = (state().diningTables || []).find(entry => entry.id === target.value);
                cart.table = row ? row.number : '';
            }
            if (target.name === 'orderNote') {
                cart.note = target.value;
            }
            if (target.name === 'tipAmount') {
                cart.tip = Math.round((Number(target.value) || 0) * 100);
                repaintCart();
            }
        });

        // تطبيق فلتر البحث المحفوظ بعد إعادة الرسم
        const search = root.querySelector('[data-filter-scope]');
        if (search && search.value) {
            search.dispatchEvent(new Event('input', { bubbles: true }));
        }
    }
};

function cartPanel(ctx, branchId, totals, warnings) {
    const cart = ensureCart(ctx);
    const state = ctx.state;
    const customer = (state.customers || []).find(c => c.id === cart.customerId);
    const zone = (state.zones || []).find(z => z.id === cart.deliveryZone);
    const isDelivery = cart.channel === 'delivery';

    return `<aside class="pos-cart">
        <div class="cart-head">
            <h3><i class="fa-solid fa-basket-shopping" style="color:var(--accent)"></i> الفاتورة</h3>
            <span class="badge">${num(totals.itemCount)} صنف</span>
        </div>
        <div class="cart-lines">
            ${cart.lines.length ? cart.lines.map((line, idx) => {
                const modifierTotal = (line.modifiers || []).reduce((sum, modifier) => sum + (Number(modifier.price) || 0), 0);
                const unitTotal = (Number(line.unitPrice) || 0) + modifierTotal;
                const details = [
                    line.size ? `حجم ${line.size}` : '',
                    ...(line.modifiers || []).map(modifier => modifier.name)
                ].filter(Boolean).join(' • ');
                return `
                <div class="cart-line">
                    <div class="cl-name"><b>${esc(line.name)}</b><small>${details ? `${esc(details)} — ` : ''}${ctx.fmt(unitTotal)}</small></div>
                    <div class="qty-control">
                        <button data-act="dec" data-idx="${idx}" aria-label="تقليل">−</button>
                        <span>${line.qty}</span>
                        <button data-act="inc" data-idx="${idx}" aria-label="زيادة">+</button>
                    </div>
                    <span class="cl-total">${ctx.fmt(unitTotal * line.qty)}</span>
                    <button class="icon-btn danger ghost" style="width:26px;height:26px" data-act="remove" data-idx="${idx}" aria-label="حذف"><i class="fa-solid fa-xmark"></i></button>
                </div>`;
            }).join('') : `<div class="cart-empty"><i class="fa-regular fa-hand-pointer" style="font-size:1.4rem;display:block;margin-bottom:8px;opacity:.5"></i>اختر صنفاً لبدء الفاتورة</div>`}
        </div>

        <div class="cart-tools">
            <div>
                <label class="field-label" style="font-size:0.66rem">${isDelivery ? 'منطقة التوصيل' : 'رقم الطاولة'}</label>
                ${isDelivery
                    ? `<select name="deliveryZone">${(state.zones || []).map(z => `<option value="${z.id}" ${z.id === cart.deliveryZone ? 'selected' : ''}>${esc(z.name)}</option>`).join('')}</select>`
                    : (() => {
                        const branchTables = (state.diningTables || []).filter(row => row.active !== false && row.branchId === branchId
                            && tableStatusAt(state, row, { now: new Date() }) === 'available');
                        if (!branchTables.length) return `<input name="tableNo" value="${esc(cart.table || '')}" placeholder="طاولة 1">`;
                        return `<select name="tableId"><option value="">بدون طاولة</option>${branchTables.map(row => `<option value="${esc(row.id)}" ${row.id === cart.tableId ? 'selected' : ''}>${esc(row.number)} — ${esc(row.name)}</option>`).join('')}</select>`;
                    })()}
            </div>
            <div>
                <label class="field-label" style="font-size:0.66rem">${isDelivery ? 'المسافة (كم)' : 'ملاحظة'}</label>
                ${isDelivery
                    ? `<input name="distanceKm" type="number" min="0" step="0.5" value="${cart.distanceKm}">`
                    : `<input name="orderNote" value="${esc(cart.note || '')}" placeholder="بدون بصل…">`}
            </div>
            <div>
                <label class="field-label" style="font-size:0.66rem">هاتف العميل (ولاء)</label>
                <input name="customerPhone" value="${esc(cart.customerPhone)}" placeholder="059…" inputmode="tel">
            </div>
            <div>
                <label class="field-label" style="font-size:0.66rem">كوبون / خصم</label>
                <div class="input-inline">
                    <input name="couponCode" value="${esc(cart.couponCode)}" placeholder="CODE" style="text-transform:uppercase">
                    <button class="btn sm ghost" data-act="apply-coupon">تطبيق</button>
                </div>
            </div>
        </div>

        ${customer ? `<div class="banner ok" style="margin:0 16px 8px;padding:8px 11px">
            <i class="fa-solid fa-gift"></i>
            <div class="banner-text"><b>${esc(customer.name)}</b><p>${num(customer.points)} نقطة • ${esc(customer.tier || 'bronze')}</p></div>
        </div>` : ''}
        ${warnings.length ? `<div class="banner warn" style="margin:0 16px 8px;padding:8px 11px"><i class="fa-solid fa-triangle-exclamation"></i><div class="banner-text"><b>تنبيه</b><p>${esc(warnings[0])}</p></div></div>` : ''}

        <div class="cart-summary">
            <div class="sum-row"><span>المجموع</span><span class="mono">${ctx.fmt(totals.subtotal)}</span></div>
            ${totals.discountTotal > 0 ? `<div class="sum-row discount"><span>الخصومات</span><span class="mono">− ${ctx.fmt(totals.discountTotal)}</span></div>` : ''}
            ${totals.serviceCharge > 0 ? `<div class="sum-row"><span>خدمة</span><span class="mono">${ctx.fmt(totals.serviceCharge)}</span></div>` : ''}
            ${totals.deliveryFee > 0 ? `<div class="sum-row"><span>توصيل</span><span class="mono">${ctx.fmt(totals.deliveryFee)}</span></div>` : ''}
            ${(totals.fees || []).filter(fee => !fee.builtin).map(fee => `<div class="sum-row"><span>${esc(fee.name)}</span><span class="mono">${ctx.fmt(fee.amount)}</span></div>`).join('')}
            ${totals.tip > 0 ? `<div class="sum-row"><span>بقشيش</span><span class="mono">${ctx.fmt(totals.tip)}</span></div>` : ''}
            <div class="sum-row"><span>ضريبة ${ctx.settings.vatRate}% ${ctx.settings.taxMode === 'inclusive' ? '(مشمولة)' : ''}</span><span class="mono">${ctx.fmt(totals.taxTotal)}</span></div>
            <div class="sum-row total"><span>الإجمالي</span><span class="mono">${ctx.fmt(totals.total)}</span></div>
            ${customer ? `<div class="row" style="gap:6px;margin-top:4px">
                <input name="redeemPoints" type="number" min="0" placeholder="نقاط للاستبدال" value="${cart.redeemPoints || ''}" style="flex:1;border:1px solid var(--line);background:var(--surface-2);border-radius:8px;padding:6px 8px;font-size:0.72rem">
                <button class="btn sm ghost" data-act="apply-points">استبدال</button>
            </div>` : ''}
        </div>

        <div class="cart-actions">
            <button class="btn primary lg block" data-act="pay" ${cart.lines.length ? '' : 'disabled'}>
                <i class="fa-solid fa-money-bill-wave"></i> الدفع ${ctx.fmt(totals.total)}
            </button>
            <div class="row" style="gap:6px">
                <button class="btn sm ghost" data-act="hold-cart" ${cart.lines.length ? '' : 'disabled'}><i class="fa-solid fa-pause"></i> تعليق</button>
                ${readHeldCarts(ctx, branchId).length ? `<button class="btn sm ghost" data-act="held-carts"><i class="fa-solid fa-clock-rotate-left"></i> المعلّقة (${num(readHeldCarts(ctx, branchId).length)})</button>` : ''}
            </div>
            <div class="row" style="gap:6px">
                <span class="notice" style="flex:1">${isDelivery ? `توصيل ${zone ? esc(zone.name) : ''} • ETA ${cart.channel === 'delivery' ? (quoteDelivery({ zone, distanceKm: cart.distanceKm }).eta || '—') : '—'} دقيقة` : 'صالة / سفري'}</span>
                <span class="badge ${totals.costTotal && totals.total && (totals.total - totals.costTotal) / totals.total > 0.5 ? 'ok' : 'warn'}">
                    هامش ${totals.total ? (((totals.total - totals.taxTotal - (totals.deliveryFee || 0) - totals.costTotal) / Math.max(1, totals.total - totals.taxTotal)) * 100).toFixed(0) : 0}%
                </span>
            </div>
        </div>
    </aside>`;
}

function openPayment(ctx, branchId, repaintCart) {
    const cart = ensureCart(ctx);
    if (!cart.lines.length) return ctx.app.toast('السلة فارغة', 'warn');
    const { draft, totals, warnings } = pricingFor(ctx, branchId);
    const methods = [
        { id: 'cash', label: 'نقداً', icon: 'money-bill-wave' },
        { id: 'card', label: 'بطاقة', icon: 'credit-card' },
        { id: 'wallet', label: 'محفظة', icon: 'mobile-screen' },
        { id: 'credit', label: 'آجل', icon: 'file-invoice' }
    ];
    let selected = ctx.vs.creditIntent ? 'credit' : 'cash';
    let split = false;
    let submitting = false;

    const body = () => `
        <div class="stack">
            <div class="row between"><span class="notice">الإجمالي المطلوب</span><b style="font-size:1.3rem">${ctx.fmt(totals.total)}</b></div>
            ${warnings.length ? `<div class="banner warn"><i class="fa-solid fa-triangle-exclamation"></i><div class="banner-text"><p>${esc(warnings.join(' • '))}</p></div></div>` : ''}
            <div class="chip-row" id="methodRow">
                ${methods.map(m => `<button class="chip ${selected === m.id ? 'active' : ''}" data-method="${m.id}"><i class="fa-solid fa-${m.icon}"></i> ${m.label}</button>`).join('')}
            </div>
            <div class="form-grid">
                <label class="field"><span class="field-label">المبلغ المدفوع</span>
                    <input name="payAmount" type="number" step="0.01" min="0" value="${(totals.total / 100).toFixed(2)}">
                </label>
                <label class="field"><span class="field-label">دفعة ثانية (مقسّم)</span>
                    <select name="secondMethod">
                        <option value="">بدون</option>
                        ${methods.filter(m => m.id !== 'credit').map(m => `<option value="${m.id}">${m.label}</option>`).join('')}
                    </select>
                </label>
                <label class="field"><span class="field-label">مبلغ الدفعة الثانية</span>
                    <input name="secondAmount" type="number" step="0.01" min="0" value="0">
                </label>
            </div>
            <div class="row between" id="changeRow">
                <span class="notice">الباقي للعميل</span><b id="changeValue">0.00</b>
            </div>
            <label class="field"><span class="field-label">ملاحظة على الفاتورة</span><input name="saleNote" value="${esc(cart.note || '')}" placeholder="اختياري"></label>
        </div>`;

    ctx.app.openModal({
        title: 'إتمام الدفع',
        body: body(),
        footer: `<button class="btn ghost" data-act="cancel">إلغاء</button><button class="btn primary lg" data-act="confirm"><i class="fa-solid fa-check"></i> تأكيد الدفع</button>`,
        onMount(modalRoot) {
            const amountInput = modalRoot.querySelector('[name=payAmount]');
            const secondSelect = modalRoot.querySelector('[name=secondMethod]');
            const secondAmount = modalRoot.querySelector('[name=secondAmount]');
            const changeValue = modalRoot.querySelector('#changeValue');

            function recalc() {
                const total = totals.total;
                const second = secondSelect.value ? Math.round((Number(secondAmount.value) || 0) * 100) : 0;
                const first = Math.round((Number(amountInput.value) || 0) * 100);
                // الآجل لا يُحسب نقداً محصلاً: يظهر كمتبقٍ على حساب العميل.
                const collected = (selected === 'credit' ? 0 : first)
                    + (secondSelect.value === 'credit' ? 0 : second);
                const change = Math.max(0, collected - total);
                const due = Math.max(0, total - collected);
                changeValue.textContent = due > 0
                    ? `${ctx.fmt(due)} ${selected === 'credit' ? 'على الحساب' : 'متبقٍ'}`
                    : ctx.fmt(change);
                changeValue.className = due > 0 ? (selected === 'credit' ? 'text-warn' : 'text-danger') : 'text-ok';
                changeValue.style.fontWeight = '800';
            }

            modalRoot.querySelectorAll('[data-method]').forEach(btn => {
                btn.addEventListener('click', () => {
                    selected = btn.dataset.method;
                    modalRoot.querySelectorAll('[data-method]').forEach(b => b.classList.toggle('active', b.dataset.method === selected));
                    if (selected !== 'cash') {
                        amountInput.value = (totals.total / 100).toFixed(2);
                    }
                    recalc();
                });
            });
            amountInput.addEventListener('input', recalc);
            secondAmount.addEventListener('input', recalc);
            secondSelect.addEventListener('change', () => {
                if (secondSelect.value) {
                    amountInput.value = '0';
                } else {
                    amountInput.value = (totals.total / 100).toFixed(2);
                    secondAmount.value = '0';
                }
                recalc();
            });
            recalc();

            bindActs(modalRoot, {
                cancel: () => ctx.app.closeModal(),
                confirm: async () => {
                    if (submitting) return;
                    const second = secondSelect.value ? Math.round((Number(secondAmount.value) || 0) * 100) : 0;
                    const first = Math.round((Number(amountInput.value) || 0) * 100);
                    const payments = [];
                    if (first > 0) payments.push({ method: selected, amount: first });
                    if (second > 0 && secondSelect.value) payments.push({ method: secondSelect.value, amount: second });
                    if (!payments.length) return ctx.app.toast('أدخل مبلغاً صحيحاً', 'warn');
                    const note = modalRoot.querySelector('[name=saleNote]').value;
                    submitting = true;
                    const confirmButton = modalRoot.querySelector('[data-act="confirm"]');
                    if (confirmButton) {
                        confirmButton.disabled = true;
                        confirmButton.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> جارٍ الحفظ…';
                    }

                    const result = await ctx.actions.commitSale({
                        ...draft,
                        payments,
                        notes: note,
                        sessionId: (ctx.state.sessions || []).find(s => s.status === 'open' && s.branchId === branchId)?.id || null,
                        allowCredit: selected === 'credit' || ctx.vs.creditIntent === true
                    });
                    if (!result?.sale) {
                        submitting = false;
                        if (confirmButton) {
                            confirmButton.disabled = false;
                            confirmButton.innerHTML = '<i class="fa-solid fa-check"></i> تأكيد الدفع';
                        }
                        return;
                    }

                    // تفريغ السلة مع الاحتفاظ بالقناة
                    const keep = { channel: cart.channel, deliveryZone: cart.deliveryZone, distanceKm: cart.distanceKm };
                    ctx.vs.cart = { ...defaultCart(ctx.state), ...keep };
                    ctx.vs.creditIntent = false;
                    ctx.app.closeModal();
                    ctx.app.rerender();
                    openReceipt(ctx, result.sale, totals, payments);
                }
            });
        }
    });
}

function openReceipt(ctx, sale, totals, payments) {
    const branch = (ctx.state.branches || []).find(b => b.id === sale.branchId);
    const receipt = receiptHtml(ctx, sale, totals, payments, branch);
    const copies = Math.min(5, Math.max(1, Number(ctx.settings.invoice?.copies) || 1));
    const printHtml = Array.from({ length: copies }, () => receipt)
        .join('<div style="page-break-after:always;break-after:page"></div>');
    ctx.app.openModal({
        title: `فاتورة ${sale.number}`,
        body: `<div id="receiptBox">${receipt}</div>`,
        footer: `<button class="btn ghost" data-act="print"><i class="fa-solid fa-print"></i> طباعة${copies > 1 ? ` (${copies} نسخ)` : ''}</button>
                 ${whatsAppButton(ctx, sale)}
                 <button class="btn primary" data-act="new-sale">فاتورة جديدة</button>`,
        onMount(modalRoot) {
            bindActs(modalRoot, {
                print: () => ctx.app.printReceipt(printHtml),
                'new-sale': () => ctx.app.closeModal()
            });
            if (ctx.settings.invoice?.autoPrint) {
                setTimeout(() => ctx.app.printReceipt(printHtml), 250);
            }
        }
    });
}

function openShiftModal(ctx, branchId) {
    ctx.app.openModal({
        title: 'فتح وردية جديدة',
        size: 'narrow',
        body: `<div class="stack">
            <div class="banner info"><i class="fa-solid fa-circle-info"></i><div class="banner-text"><b>عهدة الصندوق</b><p>المبلغ النقدي الموجود في الصندوق عند بداية الوردية.</p></div></div>
            <label class="field"><span class="field-label">عهدة افتتاحية</span>
                <input name="float" type="number" min="0" step="0.01" value="${((ctx.settings.shift?.openingFloat ?? 20000) / 100).toFixed(2)}"></label>
        </div>`,
        footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="confirm">فتح الوردية</button>`,
        onMount(modalRoot) {
            bindActs(modalRoot, {
                confirm: () => {
                    const amount = Math.round((Number(modalRoot.querySelector('[name=float]').value) || 0) * 100);
                    ctx.actions.openShift(branchId, amount);
                    ctx.app.closeModal();
                }
            });
        }
    });
}

function openShiftCashModal(ctx, session) {
    const accounts = (ctx.state.accounts || [])
        .filter(account => account.active !== false && account.code !== ACCOUNTS.CASH)
        .sort((a, b) => String(a.code).localeCompare(String(b.code)));
    if (!accounts.length) return ctx.app.toast('لا توجد حسابات مقابلة مفعّلة — راجع شجرة الحسابات', 'danger');
    const bank = accounts.find(account => account.code === '1020');
    const equity = accounts.find(account => account.code === '3000');
    const defaultOut = bank?.code || equity?.code || accounts[0].code;
    const defaultIn = bank?.code || equity?.code || accounts[0].code;
    let direction = 'out';
    let submitting = false;
    const idempotencyKey = globalThis.crypto?.randomUUID?.()
        || `shift-cash-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

    const accountOptions = selected => accounts.map(account =>
        `<option value="${esc(account.code)}" ${account.code === selected ? 'selected' : ''}>${esc(account.code)} — ${esc(account.name)}</option>`
    ).join('');

    ctx.app.openModal({
        title: 'حركة نقدية داخل الوردية',
        size: 'narrow',
        body: `<div class="stack">
            <div class="notice">تُسجَّل حركة نقدية صريحة بقيد متوازن مرتبط بهذه الوردية، وتظهر فوراً في تقرير Z والنقد المتوقع. لا تُستخدم لتعديل مبيعات سابقة.</div>
            <div class="chip-row" id="cashDirection">
                <button type="button" class="chip active" data-dir="out"><i class="fa-solid fa-arrow-up-from-bracket"></i> سحب من الدرج</button>
                <button type="button" class="chip" data-dir="in"><i class="fa-solid fa-arrow-down-to-bracket"></i> إيداع إلى الدرج</button>
            </div>
            <label class="field"><span class="field-label">المبلغ</span>
                <input name="cashAmount" type="number" min="0.01" step="0.01" inputmode="decimal" placeholder="0.00" required></label>
            <label class="field"><span class="field-label">الحساب المقابل</span>
                <select name="cashAccount">${accountOptions(defaultOut)}</select></label>
            <p class="notice" id="cashHint">مثال: إيداع بنكي → سحب من الدرج إلى البنك (1020).</p>
            <label class="field"><span class="field-label">سبب الحركة (مطلوب)</span>
                <input name="cashMemo" maxlength="240" required placeholder="إيداع بنكي / عهدة / مصروف نقدي / إيداع مالك"></label>
        </div>`,
        footer: `<button class="btn ghost" data-act="cancel">إلغاء</button><button class="btn primary" data-act="confirm"><i class="fa-solid fa-check"></i> تسجيل الحركة</button>`,
        onMount(modalRoot) {
            const directionBox = modalRoot.querySelector('#cashDirection');
            const accountSelect = modalRoot.querySelector('[name=cashAccount]');
            const hint = modalRoot.querySelector('#cashHint');
            const setDirection = next => {
                direction = next;
                directionBox.querySelectorAll('[data-dir]').forEach(btn => btn.classList.toggle('active', btn.dataset.dir === direction));
                accountSelect.innerHTML = accountOptions(direction === 'in' ? defaultIn : defaultOut);
                hint.textContent = direction === 'in'
                    ? 'مثال: سحب من البنك إلى الدرج → إيداع إلى الدرج من الحساب 1020، أو إيداع مالك من 3000.'
                    : 'مثال: إيداع بنكي → سحب من الدرج إلى البنك 1020، أو عهدة/مصروف نقدي إلى حساب المصروف.';
            };
            directionBox.querySelectorAll('[data-dir]').forEach(btn => {
                btn.addEventListener('click', event => {
                    event.preventDefault();
                    setDirection(btn.dataset.dir);
                });
            });
            bindActs(modalRoot, {
                cancel: () => ctx.app.closeModal(),
                confirm: async () => {
                    if (submitting) return;
                    const amount = Math.round((Number(modalRoot.querySelector('[name=cashAmount]').value) || 0) * 100);
                    const counterAccount = accountSelect.value;
                    const memo = String(modalRoot.querySelector('[name=cashMemo]').value || '').trim();
                    if (amount <= 0) return ctx.app.toast('أدخل مبلغاً أكبر من صفر', 'warn');
                    if (memo.length < 3) return ctx.app.toast('اكتب سبب الحركة النقدية', 'warn');
                    if (!counterAccount) return ctx.app.toast('اختر الحساب المقابل', 'warn');
                    submitting = true;
                    const confirmButton = modalRoot.querySelector('[data-act="confirm"]');
                    if (confirmButton) {
                        confirmButton.disabled = true;
                        confirmButton.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> جارٍ التسجيل…';
                    }
                    const result = await ctx.actions.shiftCashMove({
                        sessionId: session.id, direction, amount, counterAccount, memo, idempotencyKey
                    });
                    if (!result) {
                        submitting = false;
                        if (confirmButton) {
                            confirmButton.disabled = false;
                            confirmButton.innerHTML = '<i class="fa-solid fa-check"></i> تسجيل الحركة';
                        }
                        return;
                    }
                    ctx.app.closeModal();
                    const updated = (ctx.app.store.getState().sessions || []).find(entry => entry.id === session.id);
                    if (updated) openShiftReport(ctx, updated);
                }
            });
        }
    });
}

function openShiftReport(ctx, session, { autoPrint = false } = {}) {
    const state = ctx.state;
    const totals = ops.shiftSummary(state, session);
    const from = new Date(session.openedAt).getTime();
    const to = session.closedAt ? new Date(session.closedAt).getTime() : Date.now();
    let expenses = 0;
    for (const journal of state.journals || []) {
        if (journal.status === 'void') continue;
        const at = new Date(journal.createdAt || journal.date || journal.at).getTime();
        if (!Number.isFinite(at) || at < from || at > to) continue;
        // مصروفات نقدية فقط: قيود التكلفة (COGS) ليست خروجاً من الدرج.
        const cashPaid = (journal.lines || []).some(line => line.account === ACCOUNTS.CASH && (line.credit || 0) > 0);
        if (!cashPaid) continue;
        const expenseLines = (journal.lines || []).filter(line => String(line.account || '').startsWith('5'));
        if (!expenseLines.length) continue;
        expenses += expenseLines.reduce((sum, line) => sum + (line.debit || 0) - (line.credit || 0), 0);
    }
    // حركات نقدية صريحة مسجلة داخل هذه الوردية (إيداع بنكي/عهدة/سحب).
    let shiftCashIn = 0;
    let shiftCashOut = 0;
    let shiftCashInDocs = 0;
    let shiftCashOutDocs = 0;
    for (const journal of state.journals || []) {
        if (journal.status === 'void' || journal.refType !== 'shift_cash' || journal.refId !== session.id) continue;
        for (const line of journal.lines || []) {
            if (line.account !== ACCOUNTS.CASH) continue;
            if ((line.debit || 0) > 0) shiftCashInDocs += 1;
            if ((line.credit || 0) > 0) shiftCashOutDocs += 1;
            shiftCashIn += line.debit || 0;
            shiftCashOut += line.credit || 0;
        }
    }
    // الوردية المقفلة تعرض الرقم المثبَّت وقت الإقفال (Z-report)، والجارية
    // تُحسب لحظياً بنفس دالة المحرك.
    const { cashIn, cashOut, expectedCash } = totals;
    const credit = totals.byMethod.credit || 0;
    const label = session.status === 'closed' ? 'تقرير وردية مقفلة' : 'تقرير وردية جارية';
    const html = `<div class="receipt shift-report">
        <h4>${esc(state.tenant?.name || 'المطعم')}</h4>
        <div class="r-sub">${esc(state.branches?.find(b => b.id === session.branchId)?.name || '')}<br>${label}</div>
        <div class="r-line"><span>الكاشير</span><span>${esc(session.cashier || '—')}</span></div>
        <div class="r-line"><span>الفتح</span><span>${formatDate(session.openedAt, { withTime: true })}</span></div>
        <div class="r-line"><span>الإقفال</span><span>${session.closedAt ? formatDate(session.closedAt, { withTime: true }) : '—'}</span></div>
        <div style="height:8px"></div>
        <div class="r-line"><span>عدد الفواتير</span><span>${num(totals.count)}</span></div>
        <div class="r-line"><span>إجمالي المبيعات</span><span>${ctx.fmt(totals.netSales)}</span></div>
        <div class="r-line"><span>نقداً في الدرج</span><span>${ctx.fmt(totals.cashSales || 0)}</span></div>
        ${totals.driverCash ? `<div class="r-line"><span>نقد التوصيل (عهدة السائق)</span><span>${ctx.fmt(totals.driverCash)}</span></div>` : ''}
        <div class="r-line"><span>بطاقة</span><span>${ctx.fmt(totals.byMethod.card || 0)}</span></div>
        <div class="r-line"><span>محفظة</span><span>${ctx.fmt(totals.byMethod.wallet || 0)}</span></div>
        <div class="r-line"><span>آجل / ديون</span><span>${ctx.fmt(credit)}</span></div>
        <div class="r-line"><span>مدفوعات نقدية من الدرج</span><span>${ctx.fmt(cashOut)}</span></div>
        ${cashIn ? `<div class="r-line"><span>مقبوضات نقدية أخرى</span><span>${ctx.fmt(cashIn)}</span></div>` : ''}
        <div class="r-line"><span>مصروفات نقدية (ضمن الخروج)</span><span>${ctx.fmt(expenses)}</span></div>
        <div class="r-line"><span>سحوبات نقدية مسجلة (${num(shiftCashOutDocs)} حركة)</span><span>${ctx.fmt(shiftCashOut)}</span></div>
        <div class="r-line"><span>إيداعات نقدية مسجلة (${num(shiftCashInDocs)} حركة)</span><span>${ctx.fmt(shiftCashIn)}</span></div>
        <div style="height:6px"></div>
        <div class="r-line"><span>العهدة الافتتاحية</span><span>${ctx.fmt(session.openingFloat)}</span></div>
        <div class="r-line r-total"><span>النقد المتوقع</span><span>${ctx.fmt(expectedCash)}</span></div>
        ${session.countedCash != null ? `<div class="r-line"><span>النقد المعدود</span><span>${ctx.fmt(session.countedCash)}</span></div>
        <div class="r-line"><span>الفرق</span><span>${ctx.fmt(session.countedCash - expectedCash)}</span></div>` : ''}
        ${session.notes ? `<div class="r-foot">ملاحظات: ${esc(session.notes)}</div>` : ''}
        <div class="r-foot">Lamsa Ops • ${formatDate(new Date(), { withTime: true })}</div>
    </div>`;
    ctx.app.openModal({
        title: 'تقرير الوردية',
        body: `<div id="shiftReportBox">${html}</div>`,
        footer: `${session.status === 'open' && ctx.app.canWrite('shift.manage') ? '<button class="btn ghost" data-act="cash-move"><i class="fa-solid fa-arrow-right-arrow-left"></i> إيداع/سحب</button>' : ''}<button class="btn ghost" data-act="close-modal">إغلاق</button><button class="btn primary" data-act="print-report"><i class="fa-solid fa-print"></i> طباعة</button>`,
        onMount(modalRoot) {
            bindActs(modalRoot, {
                'print-report': () => ctx.app.printReceipt(html),
                'cash-move': () => {
                    ctx.app.closeModal();
                    openShiftCashModal(ctx, session);
                }
            });
            if (autoPrint) setTimeout(() => ctx.app.printReceipt(html), 300);
        }
    });
}

function closeShiftModal(ctx, branchId) {
    const state = ctx.state;
    const session = (state.sessions || []).find(s => s.status === 'open' && s.branchId === branchId);
    if (!session) return ctx.app.toast('لا وردية مفتوحة', 'warn');
    const sales = state.sales.filter(s => s.sessionId === session.id);
    const totals = ops.shiftSummary(state, session, { useStored: false });
    const { cashIn, cashOut, expectedCash: expected } = totals;

    ctx.app.openModal({
        title: 'إقفال الوردية',
        body: `<div class="stack">
            <dl class="kv">
                <div><dt>الفواتير</dt><dd>${num(sales.length)}</dd></div>
                <div><dt>إجمالي المبيعات</dt><dd>${ctx.fmt(totals.netSales)}</dd></div>
                <div><dt>العهدة الافتتاحية</dt><dd>${ctx.fmt(session.openingFloat)}</dd></div>
                ${cashIn ? `<div><dt>مقبوضات نقدية أخرى</dt><dd>${ctx.fmt(cashIn)}</dd></div>` : ''}
                <div><dt>مدفوعات نقدية من الدرج</dt><dd>${ctx.fmt(cashOut)}</dd></div>
                <div><dt>النقد المتوقع</dt><dd>${ctx.fmt(expected)}</dd></div>
            </dl>
            <label class="field"><span class="field-label">النقد المعدود فعلياً</span>
                <input name="counted" type="number" min="0" step="0.01" value="${(expected / 100).toFixed(2)}"></label>
            <label class="field"><span class="field-label">ملاحظات</span><input name="notes" placeholder="اختياري"></label>
            <div class="notice" id="variance">—</div>
        </div>`,
        footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="confirm">إقفال</button>`,
        onMount(modalRoot) {
            const counted = modalRoot.querySelector('[name=counted]');
            const variance = modalRoot.querySelector('#variance');
            const update = () => {
                const v = Math.round((Number(counted.value) || 0) * 100) - expected;
                variance.textContent = `الفرق: ${ctx.fmt(v)}`;
                variance.className = v === 0 ? 'notice text-ok' : 'notice text-danger';
            };
            counted.addEventListener('input', update);
            update();
            bindActs(modalRoot, {
                confirm: async () => {
                    const amount = Math.round((Number(counted.value) || 0) * 100);
                    const result = await ctx.actions.closeShift(session.id, amount, modalRoot.querySelector('[name=notes]').value);
                    if (!result) return;
                    ctx.app.closeModal();
                    if (ctx.settings.shift?.autoPrint) {
                        const closed = (ctx.app.store.getState().sessions || []).find(entry => entry.id === session.id);
                        if (closed) openShiftReport(ctx, closed, { autoPrint: true });
                    }
                }
            });
        }
    });
}
