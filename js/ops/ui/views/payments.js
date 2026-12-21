// ============================================================
//  الدفع الإلكتروني — بوابات، رسوم، عمليات دفع، أمان
// ============================================================
import { GATEWAYS, listGateways, estimateFees, walletSummary, PAYMENT_STATUS, validateGatewayConfig, SECRETS_POLICY } from '../../domain/payments.js';
import { kpiCard, panel, table, badge, button, esc, num, tabs } from '../components.js';
import { bindActs } from '../dom.js';
import { formatDate } from '../../core/dates.js';
import { money } from '../components.js';

const STATUS_TONE = { paid: 'ok', requires_payment: 'warn', processing: 'info', failed: 'danger', refunded: 'danger', partially_refunded: 'warn', cancelled: 'default' };
const METHOD_LABELS = { cash: 'نقداً', card: 'بطاقة', wallet: 'محفظة', credit: 'آجل', online: 'أونلاين' };

export default {
    title: 'الدفع الإلكتروني',
    subtitle: 'بوابات دفع جاهزة، رسوم شفافة، ومطابقة محفظة — بدون لمس بيانات البطاقات',

    render(ctx) {
        const state = ctx.state;
        const settings = state.paymentSettings || { gateways: {} };
        const gateways = listGateways({ country: state.tenant?.country || 'PS' });
        const intents = state.payments || [];
        const wallet = walletSummary(intents);
        const pending = intents.filter(i => ['requires_payment', 'processing', 'authorized'].includes(i.status));
        const tab = ctx.vs.tab || 'gateways';

        const salesMethods = new Map();
        for (const sale of state.sales || []) {
            if (sale.status === 'void') continue;
            for (const p of sale.payments || []) {
                const row = salesMethods.get(p.method) || { method: p.method, amount: 0, count: 0 };
                row.amount += p.amount || 0;
                row.count += 1;
                salesMethods.set(p.method, row);
            }
        }

        ctx.vs.pageActions = [
            button({ label: 'عملية دفع تجريبية', act: 'test-intent', tone: 'primary', icon: 'plus' }),
            button({ label: 'دليل الربط', act: 'integration-help', tone: 'ghost', icon: 'book' })
        ].join('');

        return `
        <div class="grid grid-4">
            ${kpiCard({ label: 'محصّل إلكترونياً', value: ctx.fmt(wallet.collected), icon: 'credit-card', tone: 'ok', hint: `${num(wallet.count)} عملية ناجحة` })}
            ${kpiCard({ label: 'رسوم تقديرية', value: ctx.fmt(wallet.fees), icon: 'percent', tone: 'warn', hint: 'حسب نسبة كل بوابة' })}
            ${kpiCard({ label: 'صافي المحفظة', value: ctx.fmt(wallet.net), icon: 'wallet', tone: 'info', hint: `مسترد ${ctx.fmt(wallet.refunded)}` })}
            ${kpiCard({ label: 'عمليات معلقة', value: num(pending.length), icon: 'clock', tone: pending.length ? 'warn' : 'default', hint: 'بانتظار التأكيد' })}
        </div>

        ${panel({
            className: 'mt-16',
            title: 'مدفوعات المطعم',
            body: tabs({
                items: [
                    { id: 'gateways', label: 'البوابات والإعدادات', count: gateways.length, icon: 'plug' },
                    { id: 'intents', label: 'عمليات الدفع', count: intents.length, icon: 'receipt' },
                    { id: 'reconciliation', label: 'المطابقة والرسوم', icon: 'scale-balanced' }
                ],
                active: tab,
                act: 'tab'
            }) + renderTab(ctx, { tab, gateways, settings, intents, wallet, salesMethods })
        })}`;
    },

    mount(ctx, root) {
        const state = () => ctx.app.store.getState();

        function saveGatewayForm(gatewayId, modalRoot) {
            const config = {};
            for (const field of GATEWAYS[gatewayId].setup) {
                const el = modalRoot.querySelector(`[name="${field.key}"]`);
                if (el) config[field.key] = el.value;
            }
            config.enabled = true;
            config.sandbox = modalRoot.querySelector('[name=sandbox]')?.checked ?? true;
            const check = validateGatewayConfig(gatewayId, config);
            ctx.actions.saveGateway(gatewayId, config);
            if (!check.ok) ctx.app.toast(`تنبيه: حقول ناقصة (${check.missing.join('، ')})`, 'warn');
            ctx.app.closeModal();
        }

        function openGateway(gatewayId) {
            const gateway = GATEWAYS[gatewayId];
            const config = (state().paymentSettings?.gateways || {})[gatewayId] || {};
            ctx.app.openModal({
                title: `إعداد ${gateway.name}`,
                body: `<div class="stack">
                    <div class="banner ${gateway.recommended ? 'ok' : 'info'}"><i class="fa-solid fa-${gateway.recommended ? 'star' : 'circle-info'}"></i><div class="banner-text">
                        <b>${esc(gateway.name)} • ${gateway.region === 'global' ? 'عالمي' : gateway.region === 'gcc' ? 'الخليج' : gateway.region === 'sa' ? 'السعودية' : 'المنطقة'}</b><p>${esc(gateway.description)}</p></div></div>
                    <div class="form-grid">
                        ${gateway.setup.filter(f => !f.secret).map(f => `<label class="field"><span class="field-label">${esc(f.label)}${f.secret ? ' (سري)' : ''}</span>
                            <input name="${f.key}" dir="ltr" value="${esc(config[f.key] || '')}" placeholder="${esc(f.placeholder || '')}"></label>`).join('')}
                    </div>
                    <label class="toggle-field"><input type="checkbox" name="sandbox" ${config.sandbox !== false ? 'checked' : ''}>
                        <span class="toggle-track"><span class="toggle-thumb"></span></span>
                        <span class="toggle-text"><b>وضع الاختبار (Sandbox)</b><small>أوقف هذا الخيار عند الجاهزية للإنتاج</small></span></label>
                    <div class="banner warn"><i class="fa-solid fa-lock"></i><div class="banner-text">
                        <b>المفاتيح السرية لا تُخزَّن في قاعدة البيانات</b><p>${esc(SECRETS_POLICY.storage)} — ${esc(SECRETS_POLICY.pciScope)}</p></div></div>
                    <div class="notice">Webhook: <span class="mono">https://&lt;region&gt;-&lt;project&gt;.cloudfunctions.net/paymentWebhook?tenant=${esc(state().tenant?.slug || 'slug')}</span></div>
                </div>`,
                footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="save">حفظ الإعدادات</button>`,
                onMount(modalRoot) {
                    bindActs(modalRoot, { save: () => saveGatewayForm(gatewayId, modalRoot) });
                }
            });
        }

        function openTestIntent() {
            const enabled = Object.entries(state().paymentSettings?.gateways || {}).filter(([, v]) => v.enabled).map(([id]) => id);
            const options = (enabled.length ? enabled : ['stripe', 'cash']).map(id => GATEWAYS[id] ? `<option value="${id}">${GATEWAYS[id].name}</option>` : '').join('');
            ctx.app.openModal({
                title: 'عملية دفع تجريبية',
                size: 'narrow',
                body: `<div class="stack">
                    <label class="field"><span class="field-label">البوابة</span><select name="gateway">${options}</select></label>
                    <label class="field"><span class="field-label">المبلغ</span><input name="amount" type="number" min="0" step="0.5" value="50.00"></label>
                    <label class="field"><span class="field-label">الوصف</span><input name="description" placeholder="طلب تجريبي"></label>
                    <div class="notice">تُحاكي العملية دورة حياة الدفع الفعلية: إنشاء → دفع → استرداد.</div>
                </div>`,
                footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="create">إنشاء العملية</button>`,
                onMount(modalRoot) {
                    bindActs(modalRoot, {
                        create: () => {
                            const result = ctx.actions.createPaymentIntent({
                                gateway: modalRoot.querySelector('[name=gateway]').value,
                                amount: Math.round((Number(modalRoot.querySelector('[name=amount]').value) || 0) * 100),
                                description: modalRoot.querySelector('[name=description]').value
                            });
                            if (result) ctx.app.closeModal();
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
            configure: el => openGateway(el.dataset.id),
            'test-intent': openTestIntent,
            simulate: el => ctx.actions.setPaymentStatus(el.dataset.id, el.dataset.status),
            'integration-help': () => {
                ctx.app.openModal({
                    title: 'ربط الدفع الحقيقي',
                    size: 'wide',
                    body: `<div class="stack">
                        <div class="banner info"><i class="fa-solid fa-circle-info"></i><div class="banner-text">
                            <b>ثلاث خطوات للنشر</b><p>المفاتيح تُحفظ في Secret Manager، والتأكيد يحدث على السيرفر فقط.</p></div></div>
                        <ol style="padding-inline-start:20px;font-size:0.82rem;line-height:2">
                            <li>أضف مفتاح البوابة: <span class="mono">firebase functions:secrets:set STRIPE_SECRET_KEY</span></li>
                            <li>انشر الدوال: <span class="mono">firebase deploy --only functions</span></li>
                            <li>سجّل رابط الـ Webhook في لوحة البوابة: <span class="mono">/paymentWebhook</span></li>
                        </ol>
                        <div class="panel"><div class="panel-body">
                            <h4 style="font-size:0.85rem">ما الذي يحدث عند الدفع؟</h4>
                            <p class="notice">1) العميل ينتقل لصفحة دفع مستضافة على البوابة (لا تلامس بيانات البطاقة).<br>
                            2) السيرفر ينشئ PaymentIntent ويربطه بالفاتورة.<br>
                            3) عند وصول Webhook موثّق يُسجّل الدفع ويُحدّث الفاتورة والولاء والمحاسبة.<br>
                            4) الاسترداد يتم من نفس الواجهة وينعكس محاسبياً.</p>
                        </div></div>
                        <div class="notice">راجع <span class="mono">docs/OPS_SUITE.md</span> و<span class="mono">functions/index.js</span> للتفاصيل الكاملة.</div>
                    </div>`
                });
            }
        });
    }
};

function renderTab(ctx, { tab, gateways, settings, intents, wallet, salesMethods }) {
    if (tab === 'intents') {
        return table({
            columns: [
                { label: 'العملية', render: i => `<div class="cell-main mono">${esc(i.id)}</div><span class="cell-sub">${formatDate(i.createdAt, { withTime: true })}</span>` },
                { label: 'البوابة', render: i => badge(GATEWAYS[i.gateway]?.name || i.gateway, 'info') },
                { label: 'الوصف', render: i => esc(i.description || '—') },
                { label: 'المبلغ', align: 'num', render: i => `<b>${ctx.fmt(i.amount)}</b>` },
                { label: 'الحالة', align: 'center', render: i => badge(PAYMENT_STATUS[i.status] || i.status, STATUS_TONE[i.status] || 'default') },
                { label: '', align: 'left', render: i => `<div class="actions">
                    ${i.status === 'requires_payment' || i.status === 'processing' ? `<button class="btn sm ok" data-act="simulate" data-status="paid" data-id="${i.id}">تأكيد</button>
                    <button class="btn sm danger" data-act="simulate" data-status="failed" data-id="${i.id}">فشل</button>` : ''}
                    ${i.status === 'paid' ? `<button class="btn sm ghost" data-act="simulate" data-status="refunded" data-id="${i.id}">استرداد</button>` : ''}
                </div>` }
            ],
            rows: [...intents].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)),
            emptyText: 'لا عمليات دفع — أنشئ عملية تجريبية'
        });
    }

    if (tab === 'reconciliation') {
        return `<div class="grid grid-2">
            <div>${panel({
                title: 'التحصيل حسب طريقة الدفع',
                subtitle: 'من كل الفواتير المسجلة',
                body: table({
                    columns: [
                        { label: 'الطريقة', render: r => esc(METHOD_LABELS[r.method] || r.method) },
                        { label: 'عدد العمليات', align: 'center', render: r => num(r.count) },
                        { label: 'المبلغ', align: 'num', render: r => ctx.fmt(r.amount) },
                        { label: 'رسوم تقديرية', align: 'num', render: r => { const gw = r.method === 'card' ? 'stripe' : r.method === 'wallet' ? 'tap' : 'cash'; return ctx.fmt(estimateFees(gw, r.amount).total); } }
                    ],
                    rows: [...salesMethods.values()].sort((a, b) => b.amount - a.amount),
                    emptyText: 'لا مبيعات'
                })
            })}</div>
            <div class="stack">
                ${panel({
                    title: 'ملخص المحفظة',
                    body: `<dl class="kv">
                        <div><dt>محصّل</dt><dd>${ctx.fmt(wallet.collected)}</dd></div>
                        <div><dt>مسترد</dt><dd>${ctx.fmt(wallet.refunded)}</dd></div>
                        <div><dt>رسوم</dt><dd>${ctx.fmt(wallet.fees)}</dd></div>
                        <div><dt>صافي</dt><dd>${ctx.fmt(wallet.net)}</dd></div>
                    </dl>`
                })}
                ${panel({
                    title: 'الإكرامية',
                    body: `<div class="seg-metric"><div><b>تفعيل البقشيش</b><br><span>عرض خيارات البقشيش عند الدفع</span></div>${badge(settings.allowTips !== false ? 'مفعّل' : 'موقوف', settings.allowTips !== false ? 'ok' : 'default')}</div>
                    <div class="seg-metric"><div><b>نسب البقشيش</b><br><span>${(settings.tipOptionsPct || [5, 10, 15]).join('% • ')}%</span></div></div>
                    <div class="seg-metric"><div><b>تحويل تلقائي</b><br><span>عند تأكيد Webhook</span></div>${badge(settings.autoCapture !== false ? 'نعم' : 'لا', 'ok')}</div>`
                })}
            </div>
        </div>`;
    }

    // gateways
    return `<div class="driver-grid">
        ${gateways.map(g => {
            const config = settings.gateways?.[g.id] || {};
            const enabled = !!config.enabled;
            return `<div class="driver-card">
                <div class="driver-head">
                    <span class="avatar" style="width:38px;height:38px;background:${enabled ? '#0f7a5a' : '#6b7684'}"><i class="fa-solid fa-${g.id === 'cash' ? 'money-bill-wave' : g.id === 'bank_transfer' ? 'building-columns' : 'credit-card'}"></i></span>
                    <div style="flex:1"><b>${esc(g.name)}</b><small>${num(g.fees.pct, 2)}% + ${money(g.fees.fixed, 'ILS')}</small></div>
                    ${badge(enabled ? 'مفعّلة' : 'غير مفعّلة', enabled ? 'ok' : 'default')}
                </div>
                <p class="small muted">${esc(g.description)}</p>
                <div class="pill-list">
                    ${g.capabilities.refunds ? badge('استرداد', 'info') : ''}
                    ${g.capabilities.threeDS ? badge('3D Secure', 'ok') : ''}
                    ${g.capabilities.wallets ? badge('محافظ', 'accent') : ''}
                    ${g.recommended ? badge('موصى بها', 'ok', 'star') : ''}
                </div>
                <div class="driver-stats">
                    <div><span>النوع</span><b class="small">${g.mode === 'hosted_checkout' ? 'صفحة مستضافة' : g.mode === 'manual' ? 'يدوي' : 'عند الاستلام'}</b></div>
                    <div><span>المنطقة</span><b class="small">${g.region}</b></div>
                </div>
                <div class="driver-actions">
                    <button class="btn sm ${enabled ? 'ghost' : 'primary'}" data-act="configure" data-id="${g.id}">${enabled ? 'تعديل' : 'ربط'}</button>
                    ${!enabled && g.mode !== 'offline' ? `<button class="btn sm primary" data-act="configure" data-id="${g.id}">تفعيل</button>` : ''}
                </div>
            </div>`;
        }).join('')}
    </div>
    <div class="banner info mt-16"><i class="fa-solid fa-shield-halved"></i><div class="banner-text">
        <b>نطاق PCI محدود (SAQ-A)</b><p>كل الدفع يمر عبر صفحات مستضافة. المتصفح لا يرى مفاتيح سرية، والتأكيد لا يحدث إلا من Webhook موثّق على السيرفر.</p>
    </div></div>`;
}
