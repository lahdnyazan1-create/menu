// ============================================================
//  شاشة النادل — طاولة، طلب، إرسال للمطبخ، ونقل/دمج/تسوية
// ============================================================
import {
    TABLE_STATUS, TICKET_STATUS, floorSnapshot, sessionTotal
} from '../../domain/tables.js';
import { priceDraft } from '../../domain/operations.js';
import { kpiCard, panel, button, badge, esc, num, emptyState, selectField, field, textareaField } from '../components.js';
import { bindActs } from '../dom.js';

function ask(message) {
    return typeof window !== 'undefined' && typeof window.confirm === 'function' ? window.confirm(message) : true;
}

function branchId(ctx) {
    return ctx.branchId === 'all' ? (ctx.state.branches?.[0]?.id || 'main') : ctx.branchId;
}

function activeSession(ctx) {
    const sessions = (ctx.state.tableSessions || []).filter(session => ['open', 'billing'].includes(session.status)
        && (ctx.branchId === 'all' || session.branchId === ctx.branchId));
    return sessions.find(session => session.id === ctx.vs.sessionId)
        || sessions.slice().sort((a, b) => String(b.openedAt).localeCompare(String(a.openedAt)))[0]
        || null;
}

function tableTone(status) {
    return { available: 'ok', occupied: 'warn', billing: 'accent', reserved: 'info', dirty: 'default', blocked: 'danger' }[status] || 'default';
}

function pricing(ctx, session) {
    if (!session) return { totals: { total: 0, subtotal: 0, discountTotal: 0, taxTotal: 0, serviceCharge: 0, itemCount: 0, lines: [] }, warnings: [] };
    try {
        return priceDraft(ctx.state, {
            lines: (session.lines || []).map(line => ({ ...line, qty: line.qty })),
            channel: 'dine_in'
        }, { branchId: session.branchId });
    } catch (error) {
        return { totals: { total: sessionTotal(session), subtotal: sessionTotal(session), discountTotal: 0, taxTotal: 0, serviceCharge: 0, itemCount: (session.lines || []).length, lines: session.lines || [] }, warnings: [error.message] };
    }
}

function floorStrip(ctx, snapshot, current) {
    return `<div class="waiter-floor">
        ${snapshot.tables.map(row => `<button class="waiter-table ${tableTone(row.status)} ${current?.tableId === row.id ? 'selected' : ''}"
            data-act="pick-table" data-id="${esc(row.id)}" ${row.session ? `data-session="${esc(row.session.id)}"` : ''}>
            <b>${esc(row.number)}</b>
            <span>${esc(TABLE_STATUS[row.status] || row.status)}</span>
            ${row.session ? `<em>${ctx.fmt(row.total)}</em>` : `<em>${esc(row.zoneId ? (snapshot.zones.find(zone => zone.id === row.zoneId)?.name || '') : '')}</em>`}
        </button>`).join('')}
    </div>`;
}

function sessionPanel(ctx, session) {
    if (!session) {
        return panel({
            title: 'لا طاولة مفتوحة',
            icon: 'chair',
            body: emptyState('hand-pointer', 'اختر طاولة من الخريطة', 'اضغط طاولة متاحة، ثم أدخل عدد الضيوف لبدء جلسة الطلب.',
                button({ label: 'فتح طاولة', act: 'open-table', tone: 'primary', icon: 'plus' }))
        });
    }
    const { totals, warnings } = pricing(ctx, session);
    const tickets = (ctx.state.kitchenTickets || []).filter(ticket => ticket.sessionId === session.id && ticket.status !== 'cancelled');
    const table = (ctx.state.diningTables || []).find(row => row.id === session.tableId);
    const products = (ctx.state.products || []).filter(product => product.active !== false);
    const canSettle = ctx.app.canWrite?.('sales.create') ?? true;
    return `<div class="waiter-grid">
        <div class="stack" style="gap:12px">
            ${panel({
                title: `طاولة ${session.tableNumber} — ${session.tableName || ''}`,
                subtitle: `${session.number} • ${num(session.guestCount)} ضيوف • ${esc(session.waiter || '')}`,
                icon: 'chair',
                actions: `<div class="row" style="gap:5px">
                    ${session.status === 'billing' ? badge('بانتظار الدفع', 'accent') : badge('مفتوحة', 'ok')}
                    ${button({ label: 'نقل', act: 'transfer', tone: 'ghost', size: 'sm' })}
                    ${button({ label: 'دمج', act: 'merge', tone: 'ghost', size: 'sm' })}
                    ${button({ label: 'تقسيم', act: 'split', tone: 'ghost', size: 'sm' })}
                    ${button({ label: 'إلغاء', act: 'cancel-session', tone: 'ghost', size: 'sm' })}
                </div>`,
                body: `
                <div class="cart-lines" style="max-height:280px">
                    ${(session.lines || []).length ? session.lines.map(line => `<div class="cart-line">
                        <div class="cl-name"><b>${esc(line.name)}</b><small>${esc(line.note || '')}${line.sentQty ? ` • أُرسل ${num(line.sentQty)}` : ' • لم يُرسل'}</small></div>
                        <div class="qty-control">
                            <button data-act="line-dec" data-id="${esc(line.lineId)}" aria-label="تقليل">−</button>
                            <span>${num(line.qty)}</span>
                            <button data-act="line-inc" data-id="${esc(line.lineId)}" aria-label="زيادة">+</button>
                        </div>
                        <span class="cl-total">${ctx.fmt((line.unitPrice || 0) * (line.qty || 0))}</span>
                        <button class="icon-btn danger ghost" style="width:26px;height:26px" data-act="line-remove" data-id="${esc(line.lineId)}" aria-label="حذف"><i class="fa-solid fa-xmark"></i></button>
                    </div>`).join('') : '<div class="cart-empty">لا أصناف بعد — أضف من القائمة أدناه</div>'}
                </div>
                <div class="cart-summary" style="margin-top:10px">
                    <div class="sum-row"><span>المجموع</span><span class="mono">${ctx.fmt(totals.subtotal)}</span></div>
                    ${totals.serviceCharge > 0 ? `<div class="sum-row"><span>خدمة</span><span class="mono">${ctx.fmt(totals.serviceCharge)}</span></div>` : ''}
                    <div class="sum-row"><span>ضريبة ${ctx.settings.vatRate}%</span><span class="mono">${ctx.fmt(totals.taxTotal)}</span></div>
                    <div class="sum-row total"><span>الإجمالي</span><span class="mono">${ctx.fmt(totals.total)}</span></div>
                </div>
                ${warnings.length ? `<div class="notice text-warn" style="margin-top:6px">${esc(warnings[0])}</div>` : ''}
                <div class="row" style="gap:6px;margin-top:12px">
                    ${button({ label: 'إرسال للمطبخ', act: 'send-kitchen', tone: 'primary', icon: 'paper-plane', disabled: session.status !== 'open' })}
                    ${button({ label: 'طلب الفاتورة', act: 'bill', tone: 'ghost', icon: 'receipt', disabled: session.status !== 'open' })}
                    ${button({ label: 'تسوية ودفع', act: 'settle', tone: 'primary', icon: 'money-bill-wave', disabled: !canSettle })}
                </div>`
            })}

            ${panel({
                title: 'إضافة صنف',
                icon: 'plus',
                body: `<div class="row" style="gap:8px;align-items:flex-end;flex-wrap:wrap">
                    <div style="flex:2;min-width:180px">${selectField({ label: 'الصنف', name: 'productId', options: products.map(product => ({ value: product.id, label: `${product.name} — ${productPriceLabel(product)}` })) })}</div>
                    <div style="width:90px">${field({ label: 'الكمية', name: 'qty', type: 'number', value: 1, min: 1, max: 99 })}</div>
                    <div style="flex:1;min-width:140px">${field({ label: 'ملاحظة', name: 'lineNote', value: '' })}</div>
                    ${button({ label: 'إضافة', act: 'add-line', tone: 'primary', icon: 'plus', disabled: session.status !== 'open' })}
                </div>
                <div class="notice" style="margin-top:8px">أصناف أُرسلت للمطبخ لا تُحذف من هنا؛ ألغِ التذكرة أو أضف سطراً جديداً.</div>`
            })}

            ${tickets.length ? panel({
                title: 'تذاكر المطبخ',
                icon: 'kitchen-set',
                body: `<div class="stack" style="gap:8px">${tickets.map(ticket => `<div class="row between" style="border:1px solid var(--line);border-radius:10px;padding:8px 10px">
                    <div><b>${esc(ticket.number)}</b> <span class="badge">${esc(ticket.station)}</span>
                        <div class="small muted">${(ticket.items || []).map(item => `${esc(item.name)} ×${num(item.qty)}`).join(' • ')}</div>
                    </div>
                    ${badge(TICKET_STATUS[ticket.status] || ticket.status, ticket.status === 'ready' ? 'ok' : ticket.status === 'preparing' ? 'warn' : 'info')}
                </div>`).join('')}</div>`
            }) : ''}
        </div>
        <div class="stack" style="gap:12px">
            ${panel({
                title: 'معلومات الطاولة',
                icon: 'circle-info',
                body: `<dl class="kv">
                    <div><dt>الطاولة</dt><dd>${esc(table?.number || session.tableNumber)}</dd></div>
                    <div><dt>السعة</dt><dd>${num(table?.capacity || 0)}</dd></div>
                    <div><dt>الضيوف</dt><dd>${num(session.guestCount)}</dd></div>
                    <div><dt>بدأت</dt><dd>${session.openedAt ? new Date(session.openedAt).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }) : '—'}</dd></div>
                    <div><dt>الحالة</dt><dd>${esc(TABLE_STATUS[session.status === 'billing' ? 'billing' : 'occupied'] || session.status)}</dd></div>
                </dl>
                ${session.notes ? `<div class="notice" style="margin-top:8px">${esc(session.notes)}</div>` : ''}`
            })}
            ${panel({
                title: 'اختصارات',
                icon: 'bolt',
                body: `<div class="stack" style="gap:6px">
                    ${button({ label: 'العودة إلى الصالة', act: 'goto-tables', tone: 'ghost', icon: 'arrow-right' })}
                    ${button({ label: 'شاشة المطبخ', act: 'goto-kitchen', tone: 'ghost', icon: 'kitchen-set' })}
                </div>`
            })}
        </div>
    </div>`;
}

function productPriceLabel(product) {
    const raw = product.prices && typeof product.prices === 'object' ? (Object.values(product.prices)[0] ?? product.price ?? 0) : (product.price || 0);
    return `${(Number(raw) || 0).toFixed(2)}`;
}

export default {
    title: 'شاشة النادل',
    subtitle: 'طلبات الطاولات، إرسال المطبخ، نقل ودمج وتقسيم، وتسوية الفاتورة',

    render(ctx) {
        const snapshot = floorSnapshot(ctx.state, { branchId: ctx.branchId, now: new Date() });
        const session = activeSession(ctx);
        if (session && ctx.vs.sessionId !== session.id) ctx.vs.sessionId = session.id;
        const openSessions = (ctx.state.tableSessions || []).filter(row => ['open', 'billing'].includes(row.status)
            && (ctx.branchId === 'all' || row.branchId === ctx.branchId));
        const tickets = (ctx.state.kitchenTickets || []).filter(ticket => ['new', 'preparing', 'ready'].includes(ticket.status)
            && (ctx.branchId === 'all' || ticket.branchId === ctx.branchId));
        ctx.vs.pageActions = [
            button({ label: 'فتح طاولة', act: 'open-table', tone: 'primary', icon: 'plus' }),
            button({ label: 'الصالة', act: 'goto-tables', tone: 'ghost', icon: 'table-cells-large' }),
            button({ label: 'المطبخ', act: 'goto-kitchen', tone: 'ghost', icon: 'kitchen-set' })
        ].join('');
        return `
        <div class="grid grid-4">
            ${kpiCard({ label: 'جلسات مفتوحة', value: num(openSessions.length), icon: 'chair', tone: openSessions.length ? 'warn' : 'ok', hint: `${num(snapshot.stats.guests)} ضيف في الصالة` })}
            ${kpiCard({ label: 'تذاكر المطبخ', value: num(tickets.length), icon: 'kitchen-set', tone: tickets.length ? 'accent' : 'default', hint: `جاهزة ${num(tickets.filter(ticket => ticket.status === 'ready').length)}` })}
            ${kpiCard({ label: 'إجمالي الطاولات', value: num(snapshot.stats.occupied), icon: 'table-cells-large', tone: 'info', hint: `متاحة ${num(snapshot.stats.available)}` })}
            ${kpiCard({ label: 'بانتظار الدفع', value: num(snapshot.tables.filter(row => row.session?.status === 'billing').length), icon: 'money-bill-wave', tone: 'warn', hint: 'تظهر في تبويب الكاشير' })}
        </div>
        <div class="mt-16">${floorStrip(ctx, snapshot, session)}</div>
        <div class="mt-16">${sessionPanel(ctx, session)}</div>`;
    },

    mount(ctx, root) {
        const state = () => ctx.app.store.getState();
        const session = () => activeSession(ctx);
        const tableById = id => (state().diningTables || []).find(row => row.id === id);

        function go(hash) {
            location.hash = hash;
        }

        function openTableModal(tableId = null) {
            const available = (state().diningTables || []).filter(row => row.active !== false
                && row.status !== 'blocked'
                && (ctx.branchId === 'all' || row.branchId === ctx.branchId)
                && !(state().tableSessions || []).some(entry => entry.tableId === row.id && ['open', 'billing'].includes(entry.status)));
            if (!available.length) return ctx.app.toast('لا طاولات متاحة', 'warn');
            const selected = available.find(row => row.id === tableId) || available[0];
            ctx.app.openModal({
                title: 'فتح طاولة',
                size: 'narrow',
                body: `<div class="stack">
                    ${selectField({ label: 'الطاولة', name: 'tableId', value: selected.id, options: available.map(row => ({ value: row.id, label: `${row.number} — ${row.name} (${row.capacity})` })) })}
                    ${field({ label: 'عدد الضيوف', name: 'guestCount', type: 'number', value: selected.capacity || 2, min: 1, max: 100, required: true })}
                    ${field({ label: 'اسم النادل', name: 'waiter', value: ctx.app.user?.name || '' })}
                    ${textareaField({ label: 'ملاحظات', name: 'notes', rows: 2 })}
                </div>`,
                footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="open-session">فتح</button>`,
                onMount(modalRoot) {
                    bindActs(modalRoot, {
                        'open-session': async () => {
                            const result = await ctx.actions.tableAction('session.open', {
                                tableId: modalRoot.querySelector('[name=tableId]').value,
                                guestCount: Number(modalRoot.querySelector('[name=guestCount]').value) || 1,
                                waiter: modalRoot.querySelector('[name=waiter]').value,
                                notes: modalRoot.querySelector('[name=notes]').value
                            });
                            if (result?.session) {
                                ctx.vs.sessionId = result.session.id;
                                ctx.app.closeModal();
                                ctx.app.rerender();
                            }
                        }
                    });
                }
            });
        }

        function openTransferModal(current) {
            const tables = (state().diningTables || []).filter(row => row.id !== current.tableId
                && row.branchId === current.branchId && row.active !== false && !['blocked', 'dirty'].includes(row.status)
                && !(state().tableSessions || []).some(entry => entry.tableId === row.id && ['open', 'billing'].includes(entry.status)));
            if (!tables.length) return ctx.app.toast('لا طاولات متاحة للنقل', 'warn');
            ctx.app.openModal({
                title: 'نقل الطاولة',
                size: 'narrow',
                body: `<div class="stack">
                    ${selectField({ label: 'إلى طاولة', name: 'toTableId', options: tables.map(row => ({ value: row.id, label: `${row.number} — ${row.name} (${row.capacity})` })) })}
                    <div class="notice">تُنقل الجلسة وتذاكر المطبخ غير المكتملة إلى الطاولة الجديدة، وتصبح الطاولة القديمة تحتاج تنظيفاً.</div>
                </div>`,
                footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="do-transfer">نقل</button>`,
                onMount(modalRoot) {
                    bindActs(modalRoot, {
                        'do-transfer': async () => {
                            const result = await ctx.actions.tableAction('session.transfer', {
                                sessionId: current.id,
                                toTableId: modalRoot.querySelector('[name=toTableId]').value
                            });
                            if (result?.session) { ctx.app.closeModal(); ctx.app.toast('تم نقل الطاولة', 'ok'); }
                        }
                    });
                }
            });
        }

        function openMergeModal(current) {
            const others = (state().tableSessions || []).filter(row => row.branchId === current.branchId && row.status === 'open' && row.id !== current.id);
            if (!others.length) return ctx.app.toast('لا جلسة أخرى مفتوحة للدمج', 'warn');
            ctx.app.openModal({
                title: 'دمج الطاولات',
                size: 'narrow',
                body: `<div class="stack">
                    ${selectField({ label: 'دمج في طاولة', name: 'targetSessionId', options: others.map(row => ({ value: row.id, label: `${row.tableNumber} — ${row.number} (${row.guestCount} ضيوف)` })) })}
                    <div class="banner warn"><i class="fa-solid fa-triangle-exclamation"></i><div class="banner-text"><b>لا رجعة</b><p>تُنقل أسطر وتذاكر الجلسة الحالية إلى الجلسة المختارة، وتُغلق الحالية. الفاتورة تصدر مرة واحدة للطاولة الهدف.</p></div></div>
                </div>`,
                footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="do-merge">دمج</button>`,
                onMount(modalRoot) {
                    bindActs(modalRoot, {
                        'do-merge': async () => {
                            const result = await ctx.actions.tableAction('session.merge', {
                                sessionId: current.id,
                                targetSessionId: modalRoot.querySelector('[name=targetSessionId]').value
                            });
                            if (result?.session) {
                                ctx.vs.sessionId = result.session.id;
                                ctx.app.closeModal();
                                ctx.app.toast('تم دمج الطاولات', 'ok');
                            }
                        }
                    });
                }
            });
        }

        function openSplitModal(current) {
            const lines = (current.lines || []).filter(line => !line.sentQty);
            if (!lines.length) return ctx.app.toast('كل الأصناف أُرسلت للمطبخ — لا يمكن تقسيمها', 'warn');
            const tables = (state().diningTables || []).filter(row => row.id !== current.tableId
                && row.branchId === current.branchId && row.active !== false && !['blocked', 'dirty'].includes(row.status)
                && !(state().tableSessions || []).some(entry => entry.tableId === row.id && ['open', 'billing'].includes(entry.status)));
            if (!tables.length) return ctx.app.toast('لا طاولات متاحة للتقسيم', 'warn');
            ctx.app.openModal({
                title: 'تقسيم الطاولة',
                body: `<div class="stack">
                    ${selectField({ label: 'إلى طاولة', name: 'toTableId', options: tables.map(row => ({ value: row.id, label: `${row.number} — ${row.name}` })) })}
                    <div class="stack">${lines.map(line => `<label class="insight" style="cursor:pointer">
                        <input type="checkbox" name="lineIds" value="${esc(line.lineId)}">
                        <div style="flex:1"><b>${esc(line.name)}</b><p>${num(line.qty)} × ${ctx.fmt(line.unitPrice)}</p></div>
                    </label>`).join('')}</div>
                    <div class="notice">التقسيم ينشئ جلسة جديدة للطاولة الهدف. لا يمكن تقسيم صنف أُرسل للمطبخ.</div>
                </div>`,
                footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="do-split">تقسيم</button>`,
                onMount(modalRoot) {
                    bindActs(modalRoot, {
                        'do-split': async () => {
                            const lineIds = [...modalRoot.querySelectorAll('[name=lineIds]:checked')].map(el => el.value);
                            if (!lineIds.length) return ctx.app.toast('اختر صنفاً واحداً على الأقل', 'warn');
                            const result = await ctx.actions.tableAction('session.split', {
                                sessionId: current.id,
                                toTableId: modalRoot.querySelector('[name=toTableId]').value,
                                lineIds
                            });
                            if (result?.session) {
                                ctx.vs.sessionId = result.session.id;
                                ctx.app.closeModal();
                                ctx.app.toast('تم تقسيم الطاولة', 'ok');
                            }
                        }
                    });
                }
            });
        }

        function openSettleModal(current) {
            const { totals } = pricing(ctx, current);
            const cash = (Number(totals.total) || 0) / 100;
            ctx.app.openModal({
                title: `تسوية طاولة ${current.tableNumber}`,
                size: 'narrow',
                body: `<div class="stack">
                    <dl class="kv">
                        <div><dt>الإجمالي</dt><dd>${ctx.fmt(totals.total)}</dd></div>
                        <div><dt>الضيوف</dt><dd>${num(current.guestCount)}</dd></div>
                    </dl>
                    ${selectField({ label: 'طريقة الدفع', name: 'method', value: 'cash', options: [
                        { value: 'cash', label: 'نقداً' }, { value: 'card', label: 'بطاقة' }, { value: 'wallet', label: 'محفظة' }
                    ] })}
                    ${field({ label: 'المبلغ المدفوع', name: 'amount', type: 'number', value: cash.toFixed(2), min: 0, step: '0.01', required: true })}
                    <div class="notice">تُنشأ فاتورة بيع حقيقية وتُرحّل للمحاسبة، وتُخصم الوصفات من المخزون. لا يمكن التسوية وتذكرة قيد التحضير.</div>
                </div>`,
                footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="do-settle">تسوية ودفع</button>`,
                onMount(modalRoot) {
                    bindActs(modalRoot, {
                        'do-settle': async () => {
                            const amount = Math.round((Number(modalRoot.querySelector('[name=amount]').value) || 0) * 100);
                            if (amount < totals.total) return ctx.app.toast('المبلغ أقل من الإجمالي', 'warn');
                            const result = await ctx.actions.tableAction('session.settle', {
                                sessionId: current.id,
                                payments: [{ method: modalRoot.querySelector('[name=method]').value, amount }]
                            });
                            if (result?.sale) {
                                ctx.vs.sessionId = null;
                                ctx.app.closeModal();
                                ctx.app.toast(`تمت تسوية الطاولة — ${result.sale.number}`, 'ok');
                                ctx.app.rerender();
                            }
                        }
                    });
                }
            });
        }

        bindActs(root, {
            'goto-tables': () => go('#/tables'),
            'goto-kitchen': () => go('#/kitchen'),
            'open-table': () => openTableModal(),
            'pick-table': el => {
                const table = tableById(el.dataset.id);
                if (!table) return;
                const current = (state().tableSessions || []).find(row => row.tableId === table.id && ['open', 'billing'].includes(row.status));
                if (current) { ctx.vs.sessionId = current.id; ctx.app.rerender(); return; }
                if (table.status === 'dirty') return ctx.app.toast('الطاولة تحتاج تنظيفاً من شاشة الصالة', 'warn');
                if (table.status === 'blocked' || table.active === false) return ctx.app.toast('الطاولة مغلقة', 'warn');
                openTableModal(table.id);
            },
            'add-line': async () => {
                const current = session();
                if (!current) return ctx.app.toast('افتح طاولة أولاً', 'warn');
                const productId = root.querySelector('[name=productId]')?.value;
                const qty = Number(root.querySelector('[name=qty]')?.value) || 1;
                const note = root.querySelector('[name=lineNote]')?.value || '';
                if (!productId) return ctx.app.toast('اختر صنفاً', 'warn');
                await ctx.actions.tableAction('session.add-item', { sessionId: current.id, productId, qty, note });
            },
            'line-inc': async el => {
                const current = session();
                const line = (current?.lines || []).find(row => row.lineId === el.dataset.id);
                if (!current || !line) return;
                await ctx.actions.tableAction('session.update-item', { sessionId: current.id, lineId: line.lineId, qty: line.qty + 1 });
            },
            'line-dec': async el => {
                const current = session();
                const line = (current?.lines || []).find(row => row.lineId === el.dataset.id);
                if (!current || !line) return;
                await ctx.actions.tableAction('session.update-item', { sessionId: current.id, lineId: line.lineId, qty: line.qty - 1 });
            },
            'line-remove': async el => {
                const current = session();
                if (!current) return;
                await ctx.actions.tableAction('session.update-item', { sessionId: current.id, lineId: el.dataset.id, remove: true });
            },
            'send-kitchen': async () => {
                const current = session();
                if (current) await ctx.actions.tableAction('session.send', { sessionId: current.id });
            },
            'bill': async () => {
                const current = session();
                if (current) await ctx.actions.tableAction('session.bill', { sessionId: current.id });
            },
            'settle': () => {
                const current = session();
                if (current) openSettleModal(current);
            },
            'transfer': () => {
                const current = session();
                if (current) openTransferModal(current);
            },
            'merge': () => {
                const current = session();
                if (current) openMergeModal(current);
            },
            'split': () => {
                const current = session();
                if (current) openSplitModal(current);
            },
            'cancel-session': async () => {
                const current = session();
                if (!current) return;
                if (!ask(`إلغاء جلسة ${current.number}؟`)) return;
                const result = await ctx.actions.tableAction('session.cancel', { sessionId: current.id, reason: 'إلغاء من شاشة النادل' });
                if (result) { ctx.vs.sessionId = null; ctx.app.rerender(); }
            }
        });
    }
};
