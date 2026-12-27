// ============================================================
//  المحاسبة — قائمة الدخل، اليومية، ميزان المراجعة، الميزانية، الضريبة
// ============================================================
import {
    filterEntries, incomeStatement, trialBalance, balanceSheet, vatReport,
    accountBalance, createJournal, validateJournal
} from '../../domain/ledger.js';
import { ACCOUNTS, ACCOUNT_TYPES } from '../../domain/coa.js';
import { kpiCard, panel, table, badge, button, esc, num, tabs, emptyState, svgLine, svgDonut, legend } from '../components.js';
import { bindActs, downloadCsv } from '../dom.js';
import { formatDate, dayKey } from '../../core/dates.js';
import { sum } from '../../core/money.js';
import { dailySeries } from '../../domain/forecast.js';

const TYPE_TONE = { asset: 'info', liability: 'warn', equity: 'accent', revenue: 'ok', expense: 'danger' };

export default {
    title: 'المحاسبة',
    subtitle: 'دفتر يومية مزدوج القيد يُبنى تلقائياً من كل فاتورة ومشتريات وحركة مخزون',
    needsPeriod: true,

    render(ctx) {
        const state = ctx.state;
        const branchId = ctx.branchId;
        const accounts = state.accounts || [];
        const options = { from: ctx.period.from, to: ctx.period.to, branchId };
        const entries = filterEntries(state.journals, options);
        const pl = incomeStatement(state.journals, accounts, options);
        const vat = vatReport(state.journals, accounts, { from: ctx.period.from, to: ctx.period.to });
        const cash = accountBalance(state.journals, accounts, ACCOUNTS.CASH);
        const bank = accountBalance(state.journals, accounts, ACCOUNTS.BANK);
        const wallet = accountBalance(state.journals, accounts, ACCOUNTS.WALLET);
        const driverCash = accountBalance(state.journals, accounts, ACCOUNTS.DRIVER_CASH);
        const receivables = accountBalance(state.journals, accounts, ACCOUNTS.RECEIVABLE);
        const payables = accountBalance(state.journals, accounts, ACCOUNTS.PAYABLE);
        const inventory = accountBalance(state.journals, accounts, ACCOUNTS.INVENTORY);

        const tab = ctx.vs.tab || 'overview';

        ctx.vs.pageActions = [
            button({ label: 'قيد يدوي', act: 'new-journal', tone: 'primary', icon: 'pen-to-square' }),
            button({ label: 'تصدير اليومية', act: 'export-journal', tone: 'ghost', icon: 'file-csv' }),
            button({ label: 'تصدير المصروفات', act: 'export-expenses', tone: 'ghost', icon: 'receipt' }),
            button({ label: 'إقفال الضريبة', act: 'settle-vat', tone: 'ghost', icon: 'receipt' })
        ].join('');

        return `
        <div class="grid grid-4">
            ${kpiCard({ label: `الإيراد ${ctx.period.label}`, value: ctx.fmt(pl.revenue), icon: 'sack-dollar', tone: 'ok', hint: `صافي بعد الخصومات` })}
            ${kpiCard({ label: 'تكلفة المواد', value: ctx.fmt(pl.cogs), icon: 'boxes-stacked', tone: 'warn', hint: `هامش إجمالي ${pl.grossMarginPct.toFixed(1)}%` })}
            ${kpiCard({ label: 'المصروفات التشغيلية', value: ctx.fmt(pl.operatingExpenses), icon: 'file-invoice-dollar', hint: `${pl.expenseRows.length} حساب مصروف` })}
            ${kpiCard({ label: 'صافي الربح', value: ctx.fmt(pl.netProfit), icon: 'chart-line', tone: pl.netProfit >= 0 ? 'ok' : 'danger', hint: `هامش صافي ${pl.netMarginPct.toFixed(1)}%` })}
        </div>

        ${panel({
            className: 'mt-16',
            title: 'الدفاتر المالية',
            body: tabs({
                items: [
                    { id: 'overview', label: 'الملخص وقائمة الدخل', icon: 'chart-pie' },
                    { id: 'journal', label: 'دفتر اليومية', count: entries.length, icon: 'book' },
                    { id: 'trial', label: 'ميزان المراجعة', icon: 'scale-balanced' },
                    { id: 'balance', label: 'الميزانية العمومية', icon: 'building-columns' },
                    { id: 'vat', label: 'ضريبة القيمة المضافة', icon: 'receipt' }
                ],
                active: tab,
                act: 'tab'
            }) + renderTab(ctx, { tab, entries, accounts, pl, vat, balances: { cash, bank, wallet, driverCash, receivables, payables, inventory } })
        })}`;
    },

    mount(ctx, root) {
        const state = () => ctx.app.store.getState();

        function openJournalDetails(journalId) {
            const journal = state().journals.find(j => j.id === journalId);
            if (!journal) return;
            const accounts = state().accounts || [];
            ctx.app.openModal({
                title: `قيد ${journal.id}`,
                size: 'wide',
                body: `<div class="stack">
                    <dl class="kv">
                        <div><dt>التاريخ</dt><dd>${formatDate(journal.date)}</dd></div>
                        <div><dt>البيان</dt><dd>${esc(journal.memo || '—')}</dd></div>
                        <div><dt>المرجع</dt><dd>${esc(journal.refType || '—')} ${journal.refId ? `• ${esc(String(journal.refId).slice(0, 12))}` : ''}</dd></div>
                        <div><dt>بواسطة</dt><dd>${esc(journal.createdBy || 'النظام')}</dd></div>
                    </dl>
                    ${table({
                        columns: [
                            { label: 'الحساب', render: l => `<div class="cell-main">${esc(l.account)}</div><span class="cell-sub">${esc(accounts.find(a => a.code === l.account)?.name || '')}</span>` },
                            { label: 'مدين', align: 'num', render: l => l.debit ? ctx.fmt(l.debit) : '—' },
                            { label: 'دائن', align: 'num', render: l => l.credit ? ctx.fmt(l.credit) : '—' },
                            { label: 'ملاحظة', render: l => `<span class="small muted">${esc(l.memo || '')}</span>` }
                        ],
                        rows: journal.lines
                    })}
                    <div class="row between" style="border-top:1px solid var(--line);padding-top:8px">
                        <b>الإجمالي</b>
                        <div class="row" style="gap:16px"><span>مدين ${ctx.fmt(sum(journal.lines.map(l => l.debit)))}</span><span>دائن ${ctx.fmt(sum(journal.lines.map(l => l.credit)))}</span></div>
                    </div>
                </div>`
            });
        }

        function openNewJournal() {
            const accounts = state().accounts || [];
            const lines = [
                { account: ACCOUNTS.CASH, debit: 0, credit: 0 },
                { account: ACCOUNTS.SALES, debit: 0, credit: 0 }
            ];
            const accountOptions = accounts.map(a => `<option value="${a.code}">${a.code} — ${esc(a.name)}</option>`).join('');

            const renderLines = () => lines.map((line, idx) => `<tr>
                <td><select data-jline="account" data-idx="${idx}" style="width:100%;border:1px solid var(--line);border-radius:8px;padding:5px;background:var(--surface-2)">${accountOptions}</select></td>
                <td><input data-jline="debit" data-idx="${idx}" type="number" min="0" step="0.01" value="${(line.debit / 100).toFixed(2)}" style="width:110px;border:1px solid var(--line);border-radius:8px;padding:5px;background:var(--surface-2)"></td>
                <td><input data-jline="credit" data-idx="${idx}" type="number" min="0" step="0.01" value="${(line.credit / 100).toFixed(2)}" style="width:110px;border:1px solid var(--line);border-radius:8px;padding:5px;background:var(--surface-2)"></td>
                <td><button class="icon-btn danger ghost" data-remove-jline="${idx}" style="width:26px;height:26px"><i class="fa-solid fa-xmark"></i></button></td>
            </tr>`).join('');

            ctx.app.openModal({
                title: 'قيد يومية يدوي',
                size: 'wide',
                body: `<div class="stack">
                    <div class="form-grid">
                        <label class="field"><span class="field-label">التاريخ</span><input name="date" type="date" value="${dayKey(new Date())}"></label>
                        <label class="field" style="grid-column:span 2"><span class="field-label">البيان</span><input name="memo" placeholder="مثال: مصروف كهرباء شهر ديسمبر"></label>
                    </div>
                    <div class="table-wrap"><table class="tbl"><thead><tr><th>الحساب</th><th>مدين</th><th>دائن</th><th></th></tr></thead>
                        <tbody id="journalLines">${renderLines()}</tbody></table></div>
                    <div class="row between">
                        <button class="btn sm ghost" data-act="add-jline"><i class="fa-solid fa-plus"></i> سطر جديد</button>
                        <div class="row" style="gap:18px"><span class="notice">مدين: <b id="jDebit">0.00</b></span><span class="notice">دائن: <b id="jCredit">0.00</b></span><span id="jBalance" class="badge danger">غير متوازن</span></div>
                    </div>
                </div>`,
                footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="save">ترحيل القيد</button>`,
                onMount(modalRoot) {
                    const refresh = () => {
                        const debit = sum(lines.map(l => l.debit));
                        const credit = sum(lines.map(l => l.credit));
                        modalRoot.querySelector('#jDebit').textContent = ctx.fmt(debit);
                        modalRoot.querySelector('#jCredit').textContent = ctx.fmt(credit);
                        const balanceEl = modalRoot.querySelector('#jBalance');
                        balanceEl.textContent = debit === credit && debit > 0 ? 'متوازن ✓' : 'غير متوازن';
                        balanceEl.className = `badge ${debit === credit && debit > 0 ? 'ok' : 'danger'}`;
                    };
                    modalRoot.addEventListener('change', (event) => {
                        const input = event.target.closest('[data-jline]');
                        if (!input) return;
                        const idx = Number(input.dataset.idx);
                        const key = input.dataset.jline;
                        lines[idx][key] = key === 'account' ? input.value : Math.round((Number(input.value) || 0) * 100);
                        // لا يسمح بمدين ودائن معاً في نفس السطر
                        if (key === 'debit' && lines[idx].debit > 0) {
                            lines[idx].credit = 0;
                            const creditInput = modalRoot.querySelector(`[data-jline="credit"][data-idx="${idx}"]`);
                            if (creditInput) creditInput.value = '0.00';
                        }
                        if (key === 'credit' && lines[idx].credit > 0) {
                            lines[idx].debit = 0;
                            const debitInput = modalRoot.querySelector(`[data-jline="debit"][data-idx="${idx}"]`);
                            if (debitInput) debitInput.value = '0.00';
                        }
                        refresh();
                    });
                    modalRoot.addEventListener('click', (event) => {
                        const remove = event.target.closest('[data-remove-jline]');
                        if (remove) {
                            if (lines.length <= 2) return;
                            lines.splice(Number(remove.dataset.removeJline), 1);
                            modalRoot.querySelector('#journalLines').innerHTML = renderLines();
                            refresh();
                        }
                    });
                    bindActs(modalRoot, {
                        'add-jline': () => {
                            lines.push({ account: ACCOUNTS.MISC, debit: 0, credit: 0 });
                            modalRoot.querySelector('#journalLines').innerHTML = renderLines();
                            refresh();
                        },
                        save: () => {
                            const date = modalRoot.querySelector('[name=date]').value;
                            const memo = modalRoot.querySelector('[name=memo]').value;
                            const check = validateJournal(createJournal({ date, memo, lines }), state().accounts);
                            if (!check.ok) return ctx.app.toast(check.errors[0], 'danger');
                            const journalLines = lines.filter(l => l.debit > 0 || l.credit > 0).map(l => ({ account: l.account, debit: l.debit, credit: l.credit, memo: '' }));
                            const result = ctx.actions.addJournal({ date, memo, lines: journalLines });
                            if (result) ctx.app.closeModal();
                        }
                    });
                    refresh();
                }
            });
        }

        bindActs(root, {
            tab: el => {
                ctx.vs.tab = el.dataset.tab;
                ctx.app.rerender();
            },
            'journal-details': el => openJournalDetails(el.dataset.id),
            'new-journal': openNewJournal,
            'settle-vat': () => {
                const vat = vatReport(state().journals, state().accounts, {});
                ctx.app.openModal({
                    title: 'إقفال ضريبة القيمة المضافة',
                    size: 'narrow',
                    body: `<div class="stack">
                        <dl class="kv">
                            <div><dt>ضريبة مخرجات</dt><dd>${ctx.fmt(vat.outputVat)}</dd></div>
                            <div><dt>ضريبة مدخلات</dt><dd>${ctx.fmt(vat.inputVat)}</dd></div>
                            <div><dt>المستحق</dt><dd>${ctx.fmt(vat.due)}</dd></div>
                        </dl>
                        <div class="banner info"><i class="fa-solid fa-circle-info"></i><div class="banner-text"><p>سيُنشأ قيد إقفال ينقل أرصدة الضريبة إلى حساب «ضريبة مستحقة الدفع».</p></div></div>
                    </div>`,
                    footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="confirm">تنفيذ الإقفال</button>`,
                    onMount(modalRoot) {
                        bindActs(modalRoot, {
                            confirm: () => {
                                const result = ctx.actions.settleVat();
                                if (result) ctx.app.closeModal();
                            }
                        });
                    }
                });
            },
            'export-journal': () => {
                const rows = [['القيد', 'التاريخ', 'البيان', 'الحساب', 'مدين', 'دائن']];
                for (const journal of state().journals || []) {
                    for (const line of journal.lines || []) {
                        rows.push([journal.id, journal.date, journal.memo || '', line.account, (line.debit / 100).toFixed(2), (line.credit / 100).toFixed(2)]);
                    }
                }
                downloadCsv(`journal-${dayKey(new Date())}.csv`, rows);
                ctx.app.toast('تم تصدير دفتر اليومية', 'ok');
            },
            'export-expenses': () => {
                const st = state();
                const from = ctx.period.from.getTime();
                const to = ctx.period.to.getTime();
                const rows = [['القيد', 'التاريخ', 'البيان', 'الحساب', 'اسم الحساب', 'مدين', 'دائن', 'الفرع']];
                for (const journal of st.journals || []) {
                    if (journal.status === 'void') continue;
                    const at = new Date(journal.date || journal.at).getTime();
                    if (!Number.isFinite(at) || at < from || at > to) continue;
                    if (ctx.branchId !== 'all' && journal.branchId && journal.branchId !== ctx.branchId) continue;
                    for (const line of journal.lines || []) {
                        if (!String(line.account || '').startsWith('5')) continue;
                        const account = (st.accounts || []).find(a => a.code === line.account);
                        const branch = (st.branches || []).find(b => b.id === journal.branchId);
                        rows.push([journal.id, journal.date, journal.memo || '', line.account, account?.name || '', (line.debit / 100).toFixed(2), (line.credit / 100).toFixed(2), branch?.name || '']);
                    }
                }
                downloadCsv(`expenses-${dayKey(new Date())}.csv`, rows);
                ctx.app.toast('تم تصدير المصروفات', 'ok');
            }
        });
    }
};

function renderTab(ctx, { tab, entries, accounts, pl, vat, balances }) {
    if (tab === 'journal') {
        const allRows = [...entries].sort((a, b) => new Date(b.date) - new Date(a.date) || String(b.id).localeCompare(String(a.id)));
        const rows = allRows.slice(0, 250);
        return `<div class="toolbar">
            <div class="search-box" style="max-width:320px"><i class="fa-solid fa-magnifying-glass"></i>
                <input type="search" placeholder="ابحث برقم القيد أو البيان…" data-filter-scope="#journalTable"></div>
            <span class="notice" style="margin-inline-start:auto">${num(rows.length)} قيد${allRows.length > 250 ? ` من ${num(allRows.length)}` : ''}</span>
        </div>
        <div id="journalTable">${table({
            columns: [
                { label: 'القيد', render: j => `<div class="cell-main">${esc(j.id)}</div><span class="cell-sub">${formatDate(j.date)}</span>` },
                { label: 'البيان', render: j => `<span class="small">${esc(j.memo || '—')}</span>` },
                { label: 'المرجع', render: j => badge(j.refType || 'manual', j.refType === 'sale' ? 'ok' : 'default') },
                { label: 'مدين', align: 'num', render: j => ctx.fmt(sum(j.lines.map(l => l.debit))) },
                { label: 'دائن', align: 'num', render: j => ctx.fmt(sum(j.lines.map(l => l.credit))) },
                { label: '', align: 'left', render: j => `<button class="icon-btn ghost" data-act="journal-details" data-id="${j.id}" title="تفاصيل"><i class="fa-solid fa-eye"></i></button>` }
            ],
            rows,
            emptyText: 'لا قيود في هذه الفترة',
            rowAttrs: j => `data-filter-item data-filter-text="${esc(j.id)} ${esc(j.memo || '')} ${esc(j.refType || '')}"`
        })}<div class="empty-inline hidden" data-filter-empty><i class="fa-regular fa-face-frown"></i><span>لا نتائج</span></div></div>`;
    }

    if (tab === 'trial') {
        const tb = trialBalance(entries, accounts);
        return `${table({
            columns: [
                { label: 'الحساب', render: r => `<div class="cell-main">${esc(r.code)} — ${esc(r.name)}</div><span class="cell-sub">${esc(ACCOUNT_TYPES[r.type] || r.type)}</span>` },
                { label: 'مدين', align: 'num', render: r => r.debit ? ctx.fmt(r.debit) : '—' },
                { label: 'دائن', align: 'num', render: r => r.credit ? ctx.fmt(r.credit) : '—' },
                { label: 'الرصيد', align: 'num', render: r => `<b class="${r.balance < 0 ? 'text-danger' : ''}">${ctx.fmt(r.balance)}</b>` }
            ],
            rows: tb.rows.filter(r => r.debit || r.credit),
            emptyText: 'لا حركات'
        })}
        <div class="row between mt-16" style="border-top:1px solid var(--line);padding-top:10px">
            <span class="notice">إجمالي المدين ${ctx.fmt(tb.totalDebit)} • إجمالي الدائن ${ctx.fmt(tb.totalCredit)}</span>
            ${badge(tb.balanced ? 'الميزان متوازن ✓' : 'غير متوازن!', tb.balanced ? 'ok' : 'danger')}
        </div>`;
    }

    if (tab === 'balance') {
        const bs = balanceSheet(state_entries(ctx), accounts, { asOf: ctx.period.to });
        const section = (title, rows, total, tone) => `
            <h4 style="margin:14px 0 6px;font-size:0.82rem">${title}</h4>
            ${table({
                columns: [
                    { label: 'الحساب', render: r => `${esc(r.code)} — ${esc(r.name)}` },
                    { label: 'الرصيد', align: 'num', render: r => ctx.fmt(r.value) }
                ],
                rows,
                emptyText: 'لا أرصدة'
            })}
            <div class="row between" style="padding:8px 10px;background:var(--surface-2);border-radius:9px;margin-top:6px">
                <b>إجمالي ${title}</b><b>${ctx.fmt(total)}</b>
            </div>`;
        return `<div class="grid grid-2">
            <div>${section('الأصول', bs.assets, bs.totalAssets, 'info')}</div>
            <div>
                ${section('الالتزامات', bs.liabilities, bs.totalLiabilities, 'warn')}
                ${section('حقوق الملكية', [...bs.equity, { code: '3900', name: 'صافي ربح الفترة', value: bs.netIncome }], bs.totalEquity, 'accent')}
                <div class="banner ${bs.balanced ? 'ok' : 'danger'} mt-16"><i class="fa-solid fa-${bs.balanced ? 'circle-check' : 'triangle-exclamation'}"></i>
                    <div class="banner-text"><b>${bs.balanced ? 'الميزانية متوازنة' : 'فرق في الميزانية'}</b>
                    <p>الأصول ${ctx.fmt(bs.totalAssets)} • الالتزامات + الحقوق ${ctx.fmt(bs.liabilitiesAndEquity)}</p></div>
                </div>
            </div>
        </div>`;
    }

    if (tab === 'vat') {
        return `<div class="grid grid-2">
            <div>${panel({
                title: 'ملخص الضريبة',
                subtitle: `عن الفترة ${ctx.period.label}`,
                body: `<dl class="kv">
                    <div><dt>ضريبة المخرجات (مبيعات)</dt><dd>${ctx.fmt(vat.outputVat)}</dd></div>
                    <div><dt>ضريبة المدخلات (مشتريات)</dt><dd>${ctx.fmt(vat.inputVat)}</dd></div>
                    <div><dt>الصافي</dt><dd class="${vat.due >= 0 ? 'text-danger' : 'text-ok'}">${ctx.fmt(vat.due)}</dd></div>
                    <div><dt>الحالة</dt><dd>${esc(vat.status)}</dd></div>
                </dl>
                <div class="banner info mt-16"><i class="fa-solid fa-circle-info"></i><div class="banner-text">
                    <b>نسبة الضريبة ${ctx.settings.vatRate}% • ${ctx.settings.taxMode === 'inclusive' ? 'مشمولة في الأسعار' : 'تُضاف على الأسعار'}</b>
                    <p>تُحسب الضريبة على كل فاتورة آلياً وتُفصل في حساب مستقل.</p></div></div>
                <button class="btn primary mt-16" data-act="settle-vat">إقفال الضريبة الآن</button>`
            })}</div>
            <div>${panel({
                title: 'حركة حسابات الضريبة',
                body: table({
                    columns: [
                        { label: 'القيد', render: j => `<div class="cell-main">${esc(j.id)}</div><span class="cell-sub">${formatDate(j.date)}</span>` },
                        { label: 'البيان', render: j => `<span class="small">${esc(j.memo || '')}</span>` },
                        { label: 'مدين', align: 'num', render: j => ctx.fmt(sum(j.lines.filter(l => [ACCOUNTS.VAT_OUTPUT, ACCOUNTS.VAT_INPUT].includes(l.account)).map(l => l.debit))) },
                        { label: 'دائن', align: 'num', render: j => ctx.fmt(sum(j.lines.filter(l => [ACCOUNTS.VAT_OUTPUT, ACCOUNTS.VAT_INPUT].includes(l.account)).map(l => l.credit))) }
                    ],
                    rows: entries.filter(j => j.lines.some(l => [ACCOUNTS.VAT_OUTPUT, ACCOUNTS.VAT_INPUT].includes(l.account))).slice(-40).reverse(),
                    emptyText: 'لا حركات ضريبة'
                })
            })}</div>
        </div>`;
    }

    // overview
    const series = dailySeries((ctx.state.sales || []).filter(s => s.status !== 'void' && (ctx.branchId === 'all' || s.branchId === ctx.branchId)), { field: 'total', from: ctx.period.from, to: ctx.period.to });
    const expenseSegments = pl.expenseRows.filter(r => r.value > 0).slice(0, 6).map((r, i) => ({
        value: r.value,
        color: ['#bf3b31', '#b9740f', '#8a5a44', '#4a6fa5', '#7a5c9e', '#6b7684'][i % 6],
        label: r.name
    }));

    return `<div class="grid grid-2">
        <div class="stack">
            ${panel({
                title: 'قائمة الدخل',
                subtitle: ctx.period.label,
                body: `
                <table class="tbl">
                    <tbody>
                        <tr><td colspan="2"><b>الإيرادات</b></td></tr>
                        ${pl.revenueRows.map(r => `<tr><td>${esc(r.name)}</td><td class="num">${ctx.fmt(r.value)}</td></tr>`).join('')}
                        <tr><td><b>إجمالي الإيراد</b></td><td class="num"><b>${ctx.fmt(pl.revenue)}</b></td></tr>
                        <tr><td colspan="2"><b>تكلفة المبيعات</b></td></tr>
                        ${pl.expenseRows.filter(r => [ACCOUNTS.COGS, ACCOUNTS.WASTE].includes(r.code)).map(r => `<tr><td>${esc(r.name)}</td><td class="num">${ctx.fmt(r.value)}</td></tr>`).join('') || '<tr><td colspan="2" class="notice">لا تكلفة مسجلة</td></tr>'}
                        <tr><td><b>الربح الإجمالي</b></td><td class="num"><b class="${pl.grossProfit >= 0 ? 'text-ok' : 'text-danger'}">${ctx.fmt(pl.grossProfit)}</b></td></tr>
                        <tr><td colspan="2"><b>المصروفات التشغيلية</b></td></tr>
                        ${pl.expenseRows.filter(r => ![ACCOUNTS.COGS, ACCOUNTS.WASTE].includes(r.code)).map(r => `<tr><td>${esc(r.name)}</td><td class="num">${ctx.fmt(r.value)}</td></tr>`).join('') || '<tr><td colspan="2" class="notice">لا مصروفات تشغيلية</td></tr>'}
                        <tr><td><b>المصروفات التشغيلية</b></td><td class="num"><b>${ctx.fmt(pl.operatingExpenses)}</b></td></tr>
                        <tr style="background:var(--surface-2)"><td><b>صافي الربح</b></td><td class="num"><b class="${pl.netProfit >= 0 ? 'text-ok' : 'text-danger'}">${ctx.fmt(pl.netProfit)}</b></td></tr>
                    </tbody>
                </table>`
            })}
            ${panel({
                title: 'الأرصدة النقدية',
                subtitle: 'أرصدة حالية من دفتر اليومية',
                body: `<dl class="kv">
                    <div><dt>الصندوق</dt><dd>${ctx.fmt(balances.cash)}</dd></div>
                    <div><dt>البنك</dt><dd>${ctx.fmt(balances.bank)}</dd></div>
                    <div><dt>محافظ الدفع</dt><dd>${ctx.fmt(balances.wallet)}</dd></div>
                    <div><dt>عهد السائقين</dt><dd>${ctx.fmt(balances.driverCash)}</dd></div>
                    <div><dt>ذمم العملاء</dt><dd>${ctx.fmt(balances.receivables)}</dd></div>
                    <div><dt>ذمم الموردين</dt><dd>${ctx.fmt(balances.payables)}</dd></div>
                    <div><dt>المخزون</dt><dd>${ctx.fmt(balances.inventory)}</dd></div>
                </dl>`
            })}
        </div>
        <div class="stack">
            ${panel({
                title: 'اتجاه المبيعات',
                subtitle: `${ctx.period.label} • ${ctx.fmt(sum(series.map(s => s.value)))}`,
                body: svgLine(series.map(s => s.value), { height: 140 })
            })}
            ${panel({
                title: 'توزيع المصروفات',
                body: expenseSegments.length ? `<div class="row" style="gap:18px">
                    ${svgDonut(expenseSegments, { size: 110 })}
                    <div style="flex:1">${legend(expenseSegments)}</div>
                </div>` : emptyState('chart-pie', 'لا مصروفات مسجلة', 'سجّل قيد مصروف لبدء التحليل')
            })}
            ${panel({
                title: 'جاهزية الإقفال',
                body: `<div class="seg-metric"><div><b>الميزان متوازن</b><br><span>كل قيد يحقق مدين = دائن</span></div>${badge(trialBalance(entries, accounts).balanced ? 'نعم' : 'لا', trialBalance(entries, accounts).balanced ? 'ok' : 'danger')}</div>
                <div class="seg-metric"><div><b>ضريبة الفترة</b><br><span>${esc(vat.status)}</span></div><b>${ctx.fmt(vat.due)}</b></div>
                <div class="seg-metric"><div><b>قيود غير مُرحّلة</b><br><span>مسودات فقط</span></div><b>${num((ctx.state.journals || []).filter(j => j.status === 'draft').length)}</b></div>`
            })}
        </div>
    </div>`;
}

function state_entries(ctx) {
    return ctx.state.journals || [];
}
