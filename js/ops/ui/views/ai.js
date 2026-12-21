// ============================================================
//  الذكاء الاصطناعي — توقعات، توصيات، ومساعد تشغيل
//  المحرك يعمل محلياً على بياناتك (بدون مفاتيح)، ويمكن ترقيته
//  إلى LLM عبر Cloud Functions مع حفظ المفتاح على السيرفر.
// ============================================================
import { buildInsights, forecastDemand, dailySeries, forecastItem } from '../../domain/forecast.js';
import { averageDailyUsage } from '../../domain/inventory.js';
import { kpiCard, panel, table, badge, button, esc, num, svgLine, svgBars, emptyState } from '../components.js';
import { bindActs } from '../dom.js';
import { dayName, formatDate } from '../../core/dates.js';
import { sum } from '../../core/money.js';

export default {
    title: 'الذكاء الاصطناعي',
    subtitle: 'توقعات الطلب، كشف المشاكل، ومساعد يجاوب من بيانات مطعمك',

    render(ctx) {
        const state = ctx.state;
        const branchId = ctx.branchId;
        const sales = (state.sales || []).filter(s => s.status !== 'void' && (branchId === 'all' || s.branchId === branchId));
        const series = dailySeries(sales, { field: 'total' });
        const forecast = forecastDemand(series, { horizon: 7 });
        const insights = buildInsights({ ...state, sales, levels: state.levels, stockMoves: state.stockMoves }, { now: new Date() });
        const chat = ctx.vs.chat || (ctx.vs.chat = [{
            role: 'ai',
            text: 'مرحباً 👋 أنا مساعد التشغيل. اسألني: «مبيعات اليوم؟»، «ما أصنافي الأربح؟»، «ماذا أطلب من المخزون؟»، «توقع الأسبوع القادم؟»'
        }]);
        const aiSettings = state.settings.ai || { enabled: false, provider: 'local', model: 'local-forecast', language: 'ar' };

        const reorderRows = (state.items || []).map(item => {
            const level = (state.levels || []).find(l => l.itemId === item.id && (branchId === 'all' || l.branchId === branchId));
            if (!level) return null;
            const daily = averageDailyUsage(state.stockMoves || [], item.id, 30, { branchId: branchId === 'all' ? undefined : branchId });
            const f = forecastItem({
                dailyUsage: daily,
                leadTimeDays: ctx.settings.inventory?.leadTimeDays || 3,
                onHand: level.qty,
                packSize: item.packSize || 0,
                history: (state.stockMoves || []).filter(m => m.itemId === item.id && ['sale', 'issue', 'waste'].includes(m.type)).slice(-28).map(m => Math.abs(m.qty))
            });
            return { item, level, daily, ...f };
        }).filter(r => r && r.suggestedOrder > 0).sort((a, b) => (a.daysOfCover ?? 999) - (b.daysOfCover ?? 999)).slice(0, 8);

        ctx.vs.pageActions = [
            button({ label: 'مسح المحادثة', act: 'clear-chat', tone: 'ghost', icon: 'broom' }),
            button({ label: 'إعدادات الذكاء', act: 'ai-settings', tone: 'primary', icon: 'sliders' })
        ].join('');

        return `
        <div class="grid grid-4">
            ${kpiCard({ label: 'متوسط الإيراد اليومي', value: ctx.fmt(forecast.dailyAvg), icon: 'chart-line', tone: 'info', hint: `${num(series.length)} يوم بيانات` })}
            ${kpiCard({ label: 'توقع 7 أيام', value: ctx.fmt(sum(forecast.points.map(p => p.value))), icon: 'wand-magic-sparkles', tone: 'ok', hint: `ثقة ${forecast.confidence}%` })}
            ${kpiCard({ label: 'اتجاه الأسبوع', value: `${forecast.trendPct > 0 ? '+' : ''}${forecast.trendPct}%`, icon: forecast.trendPct >= 0 ? 'arrow-trend-up' : 'arrow-trend-down', tone: forecast.trendPct >= 0 ? 'ok' : 'danger', hint: 'مقارنة بآخر 7 أيام' })}
            ${kpiCard({ label: 'توصيات نشطة', value: num(insights.length), icon: 'lightbulb', tone: insights.some(i => i.severity === 'danger') ? 'danger' : 'warn', hint: 'مبنية على بيانات اليوم' })}
        </div>

        <div class="grid grid-2 mt-16">
            ${panel({
                title: 'توقع الطلب — 7 أيام',
                subtitle: `مبني على ${num(series.length)} يوم مع معاملات أيام الأسبوع`,
                actions: badge(aiSettings.provider === 'local' ? 'محرك محلي' : esc(aiSettings.provider), 'info'),
                body: `<div>${svgLine(series.slice(-21).map(s => s.value), { height: 110, color: '#2b6cb0', fill: 'rgba(43,108,176,0.12)' })}</div>
                <div class="small muted" style="text-align:center;margin:4px 0 12px">الأداء الفعلي (آخر 21 يوم)</div>
                ${svgBars(forecast.points.map(p => ({ label: dayName(p.date), value: p.value, color: '#b08d4f' })), { height: 120, currencyCode: ctx.currency })}
                <div class="row between notice mt-16"><span>ثقة التوقع ${forecast.confidence}%</span><span>محسوب ${formatDate(new Date(), { withTime: true })}</span></div>`
            })}
            ${panel({
                title: 'توصيات قابلة للتنفيذ',
                subtitle: 'مرتبة حسب الأثر على التشغيل',
                body: insights.length ? `<div class="stack">${insights.map(i => `<div class="insight ${i.severity}">
                    <div class="insight-icon"><i class="fa-solid fa-${i.icon || 'lightbulb'}"></i></div>
                    <div style="flex:1"><b>${esc(i.title)}</b><p>${esc(i.detail)}</p><span class="insight-action">← ${esc(i.action)}</span></div>
                    ${i.id === 'stock-low' ? `<button class="btn sm primary" data-act="goto-inventory">طلب</button>` : ''}
                    ${i.id === 'churn' ? `<button class="btn sm primary" data-act="goto-loyalty">حملة</button>` : ''}
                    ${i.id === 'late-delivery' ? `<button class="btn sm primary" data-act="goto-drivers">متابعة</button>` : ''}
                </div>`).join('')}</div>` : emptyState('circle-check', 'لا مشاكل', 'كل المؤشرات ضمن النطاق الطبيعي')
            })}
        </div>

        <div class="grid grid-2 mt-16">
            ${panel({
                title: 'مساعد التشغيل',
                subtitle: 'يجيب من بيانات مطعمك مباشرة — لا يرسل بياناتك لطرف ثالث',
                actions: badge(aiSettings.provider === 'local' ? 'محلي' : esc(aiSettings.provider), 'ok'),
                body: `<div class="chat" id="chatBox">
                    ${chat.map(m => `<div class="msg ${m.role === 'user' ? 'user' : 'ai'}">${m.role === 'ai' ? '<b>المساعد:</b> ' : ''}${esc(m.text).replace(/\n/g, '<br>')}</div>`).join('')}
                </div>
                <div class="row mt-16" style="gap:6px">
                    <input name="question" placeholder="اسأل عن مبيعاتك، مخزونك، عملائك…" style="flex:1;border:1px solid var(--line);background:var(--surface-2);border-radius:10px;padding:9px 11px">
                    <button class="btn primary" data-act="ask"><i class="fa-solid fa-paper-plane"></i></button>
                </div>
                <div class="pill-list mt-16">
                    ${['مبيعات اليوم؟', 'ما أصنافي الأربح؟', 'ماذا أطلب من المخزون؟', 'توقع الأسبوع القادم؟', 'أهم العملاء؟'].map(q => `<button class="chip" data-act="quick-ask" data-q="${esc(q)}">${esc(q)}</button>`).join('')}
                </div>`
            })}
            ${panel({
                title: 'كميات الطلب المقترحة',
                subtitle: 'حسب استهلاك 30 يوماً وفترة التوريد ومخزون الأمان',
                actions: button({ label: 'المخزون', act: 'goto-inventory', tone: 'ghost', size: 'sm' }),
                body: reorderRows.length ? table({
                    columns: [
                        { label: 'المادة', render: r => `<div class="cell-main">${esc(r.item.name)}</div><span class="cell-sub">استهلاك ${num(r.daily, 2)} ${esc(r.item.unit)}/يوم</span>` },
                        { label: 'المتوفر', align: 'center', render: r => num(r.level.qty, 2) },
                        { label: 'التغطية', align: 'center', render: r => r.daysOfCover == null ? '—' : badge(`${r.daysOfCover} يوم`, r.daysOfCover <= 2 ? 'danger' : r.daysOfCover <= 4 ? 'warn' : 'ok') },
                        { label: 'الطلب المقترح', align: 'num', render: r => `<b>${num(r.suggestedOrder, 2)} ${esc(r.item.unit)}</b>` }
                    ],
                    rows: reorderRows,
                    emptyText: 'كل المواد بمستويات كافية'
                }) : emptyState('boxes-stacked', 'لا حاجة لطلب', 'المخزون يغطي فترة التوريد')
            })}
        </div>

        <div class="panel mt-16"><div class="panel-body">
            <div class="row between">
                <div>
                    <h3 style="font-size:0.92rem"><i class="fa-solid fa-robot" style="color:var(--accent)"></i> ترقية إلى نموذج لغوي (LLM)</h3>
                    <p class="notice">حالياً يعمل المحرك محلياً بلا تكلفة ولا مفاتيح. عند الترقية تُستدعى Cloud Function تقرأ ملخصاً مجهول الهوية للبيانات — المفتاح يبقى على السيرفر.</p>
                </div>
                <button class="btn ghost" data-act="ai-settings">إعداد الترقية</button>
            </div>
        </div></div>`;
    },

    mount(ctx, root) {
        const input = root.querySelector('[name=question]');

        function ask(question) {
            if (!question) return;
            const chat = ctx.vs.chat || (ctx.vs.chat = []);
            chat.push({ role: 'user', text: question });
            const answer = ctx.actions.askAi(question);
            chat.push({ role: 'ai', text: answer.text });
            if (chat.length > 24) chat.splice(0, chat.length - 24);
            ctx.app.rerender();
        }

        bindActs(root, {
            ask: () => {
                ask(String(input?.value || '').trim());
            },
            'quick-ask': el => ask(el.dataset.q),
            'clear-chat': () => {
                ctx.vs.chat = [];
                ctx.app.rerender();
            },
            'goto-inventory': () => { location.hash = '#/inventory'; },
            'goto-loyalty': () => { location.hash = '#/loyalty'; },
            'goto-drivers': () => { location.hash = '#/drivers'; },
            'ai-settings': () => {
                const current = ctx.state.settings.ai || { provider: 'local', model: 'local-forecast' };
                ctx.app.openModal({
                    title: 'إعدادات الذكاء الاصطناعي',
                    body: `<div class="stack">
                        <div class="banner info"><i class="fa-solid fa-shield-halved"></i><div class="banner-text">
                            <b>المفاتيح لا تُخزَّن هنا</b><p>تُحفظ في Google Secret Manager وتُستخدم فقط داخل Cloud Functions.</p></div></div>
                        <label class="field"><span class="field-label">المحرك</span>
                            <select name="provider">
                                <option value="local" ${current.provider === 'local' ? 'selected' : ''}>محلي (بدون تكلفة)</option>
                                <option value="openai" ${current.provider === 'openai' ? 'selected' : ''}>OpenAI عبر Cloud Function</option>
                                <option value="gemini" ${current.provider === 'gemini' ? 'selected' : ''}>Gemini عبر Cloud Function</option>
                            </select></label>
                        <label class="field"><span class="field-label">النموذج</span><input name="model" value="${esc(current.model || '')}" dir="ltr" placeholder="gpt-4o-mini"></label>
                        <label class="toggle-field"><input type="checkbox" name="enabled" ${current.enabled ? 'checked' : ''}>
                            <span class="toggle-track"><span class="toggle-thumb"></span></span>
                            <span class="toggle-text"><b>تفعيل الإجابات الحرة</b><small>استدعاء السيرفر لكل سؤال</small></span></label>
                        <div class="notice">الحد المقترح: 500 سؤال/شهر لكل مطعم على خطة Pro — مع تخزين مؤقت للإجابات المتكررة.</div>
                    </div>`,
                    footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="save">حفظ</button>`,
                    onMount(modalRoot) {
                        bindActs(modalRoot, {
                            save: () => {
                                ctx.actions.saveSettings({
                                    ai: {
                                        provider: modalRoot.querySelector('[name=provider]').value,
                                        model: modalRoot.querySelector('[name=model]').value,
                                        enabled: modalRoot.querySelector('[name=enabled]').checked
                                    }
                                });
                                ctx.app.closeModal();
                            }
                        });
                    }
                });
            }
        });

        const chatBox = root.querySelector('#chatBox');
        if (chatBox) chatBox.scrollTop = chatBox.scrollHeight;
        if (input) {
            input.addEventListener('keydown', (event) => {
                if (event.key === 'Enter') {
                    event.preventDefault();
                    ask(String(input.value || '').trim());
                }
            });
        }
    }
};
