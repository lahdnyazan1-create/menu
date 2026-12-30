// ============================================================
//  المالية الموحدة — حسابات، تحويلات، محافظ، مطابقة، فترات، مراكز تكلفة
//  كل زر هنا ينفّذ عملية حقيقية؛ لا شاشات تجميلية ولا تكامل مزوّد غير موجود.
// ============================================================
import {
    ensureFinancialAccounts, financialAccountsOverview, financialAccountById,
    financialAccountStatement, transferReport, FIN_ACCOUNT_KINDS, TRANSFER_STATUS,
    accountKindLabel
} from '../../domain/financial-accounts.js';
import { financialPeriodsOf, periodPreflight, PERIOD_STATUS } from '../../domain/periods.js';
import { costCentersOf, costCenterTree, costCenterReport, costCenterPath, ALLOCATION_METHODS } from '../../domain/cost-centers.js';
import { unifiedFinanceReport } from '../../domain/finance-reports.js';
import { reconciliationReport } from '../../domain/reconciliation.js';
import { kpiCard, panel, table, badge, statusBadge, button, esc, tabs, emptyState, field, selectField, textareaField } from '../components.js';
import { bindActs, downloadCsv } from '../dom.js';
import { dayKey, formatDate } from '../../core/dates.js';

const TABS = [
    { id: 'accounts', label: 'الحسابات المالية', icon: 'building-columns' },
    { id: 'transfers', label: 'التحويلات', icon: 'right-left' },
    { id: 'wallets', label: 'المحافظ', icon: 'wallet' },
    { id: 'reconciliation', label: 'المطابقة', icon: 'scale-balanced' },
    { id: 'periods', label: 'الفترات المالية', icon: 'calendar-check' },
    { id: 'cost-centers', label: 'مراكز التكلفة', icon: 'diagram-project' },
    { id: 'reports', label: 'التقارير الموحدة', icon: 'chart-pie' }
];

const KIND_TONE = { cash: 'ok', bank: 'info', wallet: 'accent', collection: 'warn', settlement: 'warn', commission: 'danger', other: 'default' };

function moneyText(ctx, value) {
    return ctx.fmt(Math.round(Number(value) || 0));
}

function branchName(state, id) {
    return (state.branches || []).find(branch => branch.id === id)?.name || (id ? id : 'كل الفروع');
}

function optionsFor(items, valueKey = 'id', labelKey = 'name', selected = '') {
    return items.map(item => `<option value="${esc(item[valueKey])}" ${String(item[valueKey]) === String(selected) ? 'selected' : ''}>${esc(item[labelKey])}</option>`).join('');
}

function glOptions(state, selected = '') {
    return (state.accounts || []).filter(account => account.type === 'asset' || account.type === 'expense').map(account => `<option value="${account.code}" ${account.code === selected ? 'selected' : ''}>${account.code} — ${esc(account.name)}</option>`).join('');
}

function openAccountForm(ctx, account = null) {
    const state = ctx.app.store.getState();
    const isEdit = Boolean(account);
    const body = `<div class="form-grid">
        ${field({ label: 'اسم الحساب', name: 'name', value: account?.name || '', required: true })}
        ${field({ label: 'الرقم المرجعي', name: 'code', value: account?.code || '', required: true })}
        ${selectField({ label: 'النوع', name: 'kind', options: Object.entries(FIN_ACCOUNT_KINDS).map(([value, label]) => ({ value, label })), value: account?.kind || 'cash' })}
        ${selectField({ label: 'الحساب المحاسبي', name: 'glAccount', options: (state.accounts || []).map(item => ({ value: item.code, label: `${item.code} — ${item.name}` })), value: account?.glAccount || '1000' })}
        ${field({ label: 'اسم حساب محاسبي فرعي جديد (اختياري)', name: 'glAccountName', placeholder: 'مثال: بنك فلسطين — فرع رام الله' })}
        ${selectField({ label: 'الفرع', name: 'branchId', options: [{ value: '', label: 'كل الفروع' }, ...(state.branches || []).map(branch => ({ value: branch.id, label: branch.name }))], value: account?.branchId || '' })}
        ${field({ label: 'العملة', name: 'currency', value: account?.currency || ctx.settings?.currency || 'ILS' })}
        ${isEdit ? '' : field({ label: 'الرصيد الافتتاحي', name: 'openingBalance', type: 'number', step: '0.01', min: '0', value: '0', hint: 'يُرحّل كقيد افتتاحي مقابل حقوق الملكية' })}
        ${field({ label: 'اسم المزوّد (للمحافظ)', name: 'provider', value: account?.provider || '' })}
        ${field({ label: 'رقم/مرجع الحساب لدى المزوّد', name: 'accountRef', value: account?.accountRef || '' })}
        ${textareaField({ label: 'ملاحظات', name: 'notes', value: account?.notes || '', rows: 2 })}
    </div>
    <div class="banner info"><i class="fa-solid fa-circle-info"></i><div class="banner-text"><b>الرصيد الحالي يُحسب من القيود</b><p>لا يمكن تغيير الحساب المحاسبي أو الفرع بعد وجود حركات. تعطيل الحساب يمنع العمليات الجديدة ويحفظ التاريخ.</p></div></div>`;
    ctx.app.openModal({
        title: isEdit ? `تعديل ${account.name}` : 'حساب مالي جديد',
        size: 'wide', body,
        footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="save-account">${isEdit ? 'حفظ التعديل' : 'إنشاء الحساب'}</button>`,
        onMount(root) {
            bindActs(root, {
                'save-account': () => {
                    const read = name => root.querySelector(`[name="${name}"]`)?.value?.trim?.() ?? root.querySelector(`[name="${name}"]`)?.value ?? '';
                    const payload = {
                        id: account?.id || undefined,
                        name: read('name'), code: read('code'), kind: read('kind'),
                        glAccount: read('glAccount'), glAccountName: read('glAccountName'),
                        branchId: read('branchId') || null, currency: read('currency'),
                        openingBalance: Math.round((Number(read('openingBalance')) || 0) * 100),
                        provider: read('provider'), accountRef: read('accountRef'), notes: read('notes')
                    };
                    ctx.actions.saveFinanceAccount(payload).then(result => { if (result) ctx.app.closeModal(); });
                }
            });
        }
    });
}

function openStatement(ctx, account) {
    const state = ctx.app.store.getState();
    const statement = financialAccountStatement(state, account, {});
    ctx.app.openModal({
        title: `كشف حساب — ${account.name}`,
        size: 'wide',
        body: `<div class="grid grid-3">
            ${kpiCard({ label: 'الرصيد الافتتاحي', value: moneyText(ctx, statement.opening), icon: 'flag' })}
            ${kpiCard({ label: 'وارد / صادر', value: `${moneyText(ctx, statement.totalIn)} / ${moneyText(ctx, statement.totalOut)}`, icon: 'arrows-turn-to-dots' })}
            ${kpiCard({ label: 'الرصيد الختامي', value: moneyText(ctx, statement.closing), icon: 'scale-balanced', tone: statement.closing >= 0 ? 'ok' : 'danger' })}
        </div>
        ${table({
            columns: [
                { label: 'التاريخ', render: row => formatDate(row.date) },
                { label: 'القيد', render: row => `<span class="small">${esc(row.journalId)}</span><div class="cell-sub">${esc(row.refType)}</div>` },
                { label: 'البيان', render: row => esc(row.memo || '—') },
                { label: 'وارد', align: 'num', render: row => row.debit ? moneyText(ctx, row.debit) : '—' },
                { label: 'صادر', align: 'num', render: row => row.credit ? moneyText(ctx, row.credit) : '—' },
                { label: 'الرصيد', align: 'num', render: row => moneyText(ctx, row.balance) }
            ],
            rows: statement.rows, emptyText: 'لا حركات على هذا الحساب'
        })}
        ${account.kind === 'wallet' && !account.provider ? '<div class="banner warn mt-16"><i class="fa-solid fa-triangle-exclamation"></i><div class="banner-text"><b>محفظة بلا مزوّد محدد</b><p>هذا حساب مالي داخلي فقط — لا توجد أي واجهة ربط آلية بمزوّد دفع.</p></div></div>' : ''}`,
        footer: `<button class="btn ghost" data-act="close-modal">إغلاق</button><button class="btn ghost" data-act="statement-csv">CSV</button><button class="btn primary" data-act="statement-print">طباعة</button>`,
        onMount(root) {
            bindActs(root, {
                'statement-csv': () => {
                    const rows = [['التاريخ', 'القيد', 'البيان', 'وارد', 'صادر', 'الرصيد']];
                    statement.rows.forEach(row => rows.push([row.date, row.journalId, row.memo, (row.debit / 100).toFixed(2), (row.credit / 100).toFixed(2), (row.balance / 100).toFixed(2)]));
                    downloadCsv(`statement-${account.code}-${dayKey(new Date())}.csv`, rows);
                },
                'statement-print': () => window.print()
            });
        }
    });
}

function openTransferForm(ctx) {
    const state = ctx.app.store.getState();
    const accounts = financialAccountsOverview(state).accounts.filter(account => account.active !== false);
    const body = `<div class="form-grid">
        ${selectField({ label: 'من حساب', name: 'fromAccountId', options: accounts.map(account => ({ value: account.id, label: `${account.name} (${account.code})` })), required: true })}
        ${selectField({ label: 'إلى حساب', name: 'toAccountId', options: accounts.map(account => ({ value: account.id, label: `${account.name} (${account.code})` })), required: true })}
        ${field({ label: 'المبلغ', name: 'amount', type: 'number', step: '0.01', min: '0.01', required: true })}
        ${field({ label: 'العمولة', name: 'fee', type: 'number', step: '0.01', min: '0', value: '0', hint: 'تُقيّد على 5400' })}
        ${field({ label: 'التاريخ', name: 'date', type: 'date', value: dayKey(new Date()), required: true })}
        ${field({ label: 'المرجع', name: 'reference', placeholder: 'رقم حوالة/إيصال' })}
        ${selectField({ label: 'الحالة الابتدائية', name: 'status', options: [{ value: 'posted', label: 'مؤكد فوراً' }, { value: 'pending', label: 'معلّق عبر حساب 1290' }, { value: 'in_settlement', label: 'قيد التسوية عبر 1290' }], value: 'posted' })}
        ${field({ label: 'السبب', name: 'reason', placeholder: 'تحويل عهدة / إيداع بنكي' })}
        ${textareaField({ label: 'ملاحظات', name: 'notes', rows: 2 })}
    </div>
    <div class="banner info"><i class="fa-solid fa-circle-info"></i><div class="banner-text"><b>قيد متوازن دائماً</b><p>مدين الحساب الوجهة / دائن المصدر + العمولة على حساب الرسوم. التحويل المعلّق يمر عبر 1290 ولا يُعد مكتملاً.</p></div></div>`;
    ctx.app.openModal({
        title: 'تحويل مالي داخلي', size: 'wide', body,
        footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="save-transfer">تسجيل التحويل</button>`,
        onMount(root) {
            bindActs(root, {
                'save-transfer': () => {
                    const value = name => root.querySelector(`[name="${name}"]`)?.value ?? '';
                    const payload = {
                        fromAccountId: value('fromAccountId'), toAccountId: value('toAccountId'),
                        amount: Math.round((Number(value('amount')) || 0) * 100),
                        fee: Math.round((Number(value('fee')) || 0) * 100),
                        date: value('date'), reference: value('reference'), reason: value('reason'), notes: value('notes'),
                        status: value('status') || 'posted'
                    };
                    ctx.actions.createFinanceTransfer(payload).then(result => { if (result) ctx.app.closeModal(); });
                }
            });
        }
    });
}

function openCancelTransfer(ctx, transfer) {
    ctx.app.openModal({
        title: `عكس التحويل ${transfer.number}`, size: 'narrow',
        body: `<div class="stack"><p>سيُنشأ قيد عكسي كامل. ${transfer.status === 'posted' ? 'التحويل مؤكد، لذا يلزم سبب موثق.' : 'التحويل معلّق وسيُلغى من حساب 1290.'}</p>
        ${textareaField({ label: 'سبب الإلغاء', name: 'reason', required: true, rows: 3 })}</div>`,
        footer: `<button class="btn ghost" data-act="close-modal">رجوع</button><button class="btn danger" data-act="confirm-cancel">تنفيذ العكس</button>`,
        onMount(root) {
            bindActs(root, {
                'confirm-cancel': () => {
                    const reason = root.querySelector('[name="reason"]').value;
                    ctx.actions.cancelFinanceTransfer(transfer.id, reason).then(result => { if (result) ctx.app.closeModal(); });
                }
            });
        }
    });
}

function openWalletMove(ctx, wallet, action) {
    const state = ctx.app.store.getState();
    const others = financialAccountsOverview(state).accounts.filter(account => account.id !== wallet.id && account.active !== false);
    ctx.app.openModal({
        title: `${action === 'deposit' ? 'إيداع في' : 'سحب من'} ${wallet.name}`, size: 'narrow',
        body: `<div class="stack">${selectField({ label: 'الحساب المقابل', name: 'accountId', options: others.map(account => ({ value: account.id, label: `${account.name} (${account.code})` })), required: true })}
            ${field({ label: 'المبلغ', name: 'amount', type: 'number', step: '0.01', min: '0.01', required: true })}
            ${field({ label: 'التاريخ', name: 'date', type: 'date', value: dayKey(new Date()) })}
            ${field({ label: 'المرجع', name: 'reference' })}
            ${textareaField({ label: 'ملاحظات', name: 'notes', rows: 2 })}</div>`,
        footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="confirm-move">تسجيل الحركة</button>`,
        onMount(root) {
            bindActs(root, {
                'confirm-move': () => {
                    const payload = {
                        accountId: root.querySelector('[name="accountId"]').value,
                        amount: Math.round((Number(root.querySelector('[name="amount"]').value) || 0) * 100),
                        date: root.querySelector('[name="date"]').value,
                        reference: root.querySelector('[name="reference"]').value,
                        notes: root.querySelector('[name="notes"]').value
                    };
                    ctx.actions.walletMove(wallet.id, action, payload).then(result => { if (result) ctx.app.closeModal(); });
                }
            });
        }
    });
}

function openWalletFee(ctx, wallet) {
    ctx.app.openModal({
        title: `رسوم/عمولة — ${wallet.name}`, size: 'narrow',
        body: `<div class="stack">${field({ label: 'قيمة العمولة', name: 'amount', type: 'number', step: '0.01', min: '0.01', required: true })}
            ${field({ label: 'التاريخ', name: 'date', type: 'date', value: dayKey(new Date()) })}
            ${textareaField({ label: 'البيان', name: 'notes', rows: 2, required: true })}
            <div class="banner info"><div class="banner-text"><p>مدين 5400 / دائن حساب المحفظة. لا تُخصم مرتين.</p></div></div></div>`,
        footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="confirm-fee">تسجيل العمولة</button>`,
        onMount(root) {
            bindActs(root, {
                'confirm-fee': () => {
                    const payload = {
                        amount: Math.round((Number(root.querySelector('[name="amount"]').value) || 0) * 100),
                        date: root.querySelector('[name="date"]').value,
                        notes: root.querySelector('[name="notes"]').value
                    };
                    ctx.actions.walletFee(wallet.id, payload).then(result => { if (result) ctx.app.closeModal(); });
                }
            });
        }
    });
}

function openReconciliationForm(ctx) {
    const state = ctx.app.store.getState();
    const accounts = ensureFinancialAccounts(state).filter(account => account.active !== false);
    ctx.app.openModal({
        title: 'كشف جديد للمطابقة', size: 'wide',
        body: `<div class="stack">
            <div class="form-grid">
                ${selectField({ label: 'الحساب المالي', name: 'accountId', options: accounts.map(account => ({ value: account.id, label: `${account.name} (${account.code})` })), required: true })}
                ${field({ label: 'من تاريخ', name: 'from', type: 'date' })}
                ${field({ label: 'إلى تاريخ', name: 'to', type: 'date' })}
                ${field({ label: 'الرصيد الافتتاحي حسب الكشف', name: 'openingBalance', type: 'number', step: '0.01' })}
            </div>
            <label class="field"><span class="field-label">ملف CSV (اختياري)</span><input type="file" accept=".csv,text/csv" data-csv-file></label>
            ${textareaField({ label: 'أو الصق صفوف الكشف', name: 'csv', rows: 7, placeholder: 'date,description,amount,direction,ref\n2026-12-01,إيداع,150.00,credit,TRX-1' })}
            <div class="form-grid">
                ${field({ label: 'صف يدوي — التاريخ', name: 'manualDate', type: 'date' })}
                ${field({ label: 'البيان', name: 'manualDescription' })}
                ${field({ label: 'المبلغ', name: 'manualAmount', type: 'number', step: '0.01', min: '0' })}
                ${selectField({ label: 'الاتجاه', name: 'manualDirection', options: [{ value: 'debit', label: 'وارد / مدين' }, { value: 'credit', label: 'صادر / دائن' }] })}
                ${field({ label: 'المرجع', name: 'manualRef' })}
            </div>
            <div class="banner info"><div class="banner-text"><b>معاينة قبل التثبيت</b><p>سيُطابق النظام آلياً فقط عند تطابق المبلغ والاتجاه والتاريخ القريب، ولن يُنشئ أي قيد من فرق.</p></div></div>
        </div>`,
        footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="preview-recon">معاينة المطابقة</button>`,
        onMount(root) {
            root.querySelector('[data-csv-file]')?.addEventListener('change', async event => {
                const file = event.target.files?.[0];
                if (!file) return;
                root.querySelector('[name="csv"]').value = await file.text();
            });
            bindActs(root, {
                'preview-recon': async () => {
                    const payload = {
                        accountId: root.querySelector('[name="accountId"]').value,
                        from: root.querySelector('[name="from"]').value || null,
                        to: root.querySelector('[name="to"]').value || null,
                        openingBalance: root.querySelector('[name="openingBalance"]').value === '' ? null : Math.round(Number(root.querySelector('[name="openingBalance"]').value) * 100),
                        rows: (() => {
                            const date = root.querySelector('[name="manualDate"]')?.value;
                            const amount = Math.round((Number(root.querySelector('[name="manualAmount"]')?.value) || 0) * 100);
                            if (!date || !amount) return [];
                            return [{
                                date, amount,
                                description: root.querySelector('[name="manualDescription"]')?.value,
                                direction: root.querySelector('[name="manualDirection"]')?.value,
                                ref: root.querySelector('[name="manualRef"]')?.value
                            }];
                        })(),
                        csv: root.querySelector('[name="csv"]').value
                    };
                    const preview = await ctx.actions.previewReconciliation(payload);
                    if (preview) { ctx.vs.preview = preview; ctx.app.closeModal(); ctx.app.rerender(); }
                }
            });
        }
    });
}

function openReconciliationDetail(ctx, record) {
    const state = ctx.app.store.getState();
    const report = reconciliationReport(state, record);
    const rows = record.rows || [];
    ctx.app.openModal({
        title: `مطابقة ${record.accountName}`, size: 'wide',
        body: `<div class="grid grid-3">
            ${kpiCard({ label: 'رصيد الكشف', value: moneyText(ctx, report.statementClosing), icon: 'file-invoice' })}
            ${kpiCard({ label: 'رصيد النظام', value: moneyText(ctx, report.systemClosing), icon: 'book' })}
            ${kpiCard({ label: 'الفرق النهائي', value: moneyText(ctx, report.finalDifference), icon: 'scale-unbalanced', tone: report.finalDifference ? 'danger' : 'ok' })}
        </div>
        ${table({
            columns: [
                { label: 'التاريخ', render: row => formatDate(row.date) },
                { label: 'البيان', render: row => esc(row.description || row.ref || '—') },
                { label: 'المبلغ', align: 'num', render: row => moneyText(ctx, row.amount) },
                { label: 'الاتجاه', render: row => badge(row.direction === 'debit' ? 'وارد' : 'صادر', row.direction === 'debit' ? 'ok' : 'warn') },
                { label: 'الحالة', render: row => statusBadge(row.status, { matched: { label: 'مطابق', tone: 'ok' }, partial: { label: 'جزئي', tone: 'warn' }, resolved: { label: 'مسوّى', tone: 'ok' }, pending: { label: 'معلّق', tone: 'warn' }, unmatched: { label: 'غير مطابق', tone: 'danger' } }) },
                { label: 'داخلي', render: row => (row.internalIds || []).length ? badge(`${row.internalIds.length} حركة`, 'info') : '—' },
                { label: '', render: row => row.status === 'unmatched' ? `<button class="btn xs ghost" data-act="match-row" data-id="${row.id}">مطابقة</button>` : `<button class="btn xs ghost" data-act="unmatch-row" data-id="${row.id}">فك</button>` }
            ], rows, emptyText: 'لا صفوف'
        })}
        <div class="row between mt-16"><span class="notice">حركات داخلية غير مطابقة: ${report.internalOnly} • خارجية فقط: ${report.externalOnly}</span>
        <button class="btn primary" data-act="close-recon" ${report.canClose ? '' : 'disabled'}>إقفال المطابقة</button></div>`,
        onMount(root) {
            bindActs(root, {
                'match-row': rowId => {
                    const row = rows.find(item => item.id === rowId);
                    ctx.app.closeModal();
                    openMatchModal(ctx, record, row);
                },
                'unmatch-row': rowId => {
                    ctx.app.closeModal();
                    ctx.app.openModal({
                        title: 'فك المطابقة', size: 'narrow',
                        body: textareaField({ label: 'السبب', name: 'reason', required: true, rows: 3 }),
                        footer: `<button class="btn ghost" data-act="close-modal">رجوع</button><button class="btn danger" data-act="do-unmatch">فك المطابقة</button>`,
                        onMount(modalRoot) { bindActs(modalRoot, { 'do-unmatch': () => ctx.actions.reconciliationAction(record.id, 'unmatch', { externalRowId: rowId, reason: modalRoot.querySelector('[name="reason"]').value }) }); }
                    });
                },
                'close-recon': () => ctx.actions.reconciliationAction(record.id, 'close', {})
            });
        }
    });
}

function openMatchModal(ctx, record, row) {
    const assigned = new Set((record.rows || []).flatMap(item => item.id === row.id ? [] : (item.internalIds || [])));
    const internals = (record.internals || []).filter(item => !assigned.has(item.id));
    ctx.app.openModal({
        title: `مطابقة صف ${row.date}`, size: 'wide',
        body: `<div class="stack"><div class="notice">المبلغ الخارجي: <b>${moneyText(ctx, row.amount)}</b> • ${row.direction === 'debit' ? 'وارد' : 'صادر'}</div>
        <label class="field"><span class="field-label">الحركات الداخلية (Ctrl/Cmd للاختيار المتعدد)</span><select name="internalIds" multiple size="7" style="min-height:150px">${internals.map(item => `<option value="${esc(item.id)}">${formatDate(item.date)} • ${moneyText(ctx, item.amount)} • ${esc(item.description || item.journalId)}</option>`).join('')}</select></label>
        <label class="check"><input type="checkbox" name="partial"> مطابقة جزئية مع توثيق الفرق</label>
        ${textareaField({ label: 'سبب/ملاحظة', name: 'reason', rows: 2 })}
        <button class="btn ghost sm" data-act="variance-row">تسجيل فرق بدلاً من المطابقة</button></div>`,
        footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="do-match">مطابقة</button>`,
        onMount(root) {
            bindActs(root, {
                'do-match': () => {
                    const ids = [...root.querySelector('[name="internalIds"]').selectedOptions].map(option => option.value);
                    const partial = root.querySelector('[name="partial"]').checked;
                    ctx.actions.reconciliationAction(record.id, 'match', {
                        externalRowId: row.id, internalIds: ids, partial, reason: root.querySelector('[name="reason"]').value
                    }).then(result => { if (result) ctx.app.closeModal(); });
                },
                'variance-row': () => { ctx.app.closeModal(); openVarianceModal(ctx, record, row); }
            });
        }
    });
}

function openVarianceModal(ctx, record, row = null) {
    const state = ctx.app.store.getState();
    ctx.app.openModal({
        title: 'تسوية فرق مطابقة', size: 'wide',
        body: `<div class="stack"><div class="banner warn"><div class="banner-text"><b>لا قيد تلقائي</b><p>أي قيد مالي هنا يُنشأ فقط إذا اخترت «إنشاء قيد» وحددت حساب الطرف المقابل.</p></div></div>
        <div class="form-grid">
            ${selectField({ label: 'نوع الفرق', name: 'type', options: Object.entries({ bank_fee: 'عمولة بنكية غير مسجلة', external_only: 'حركة في الكشف فقط', internal_only: 'حركة داخلية فقط', amount_diff: 'فرق مبلغ', pending_deposit: 'إيداع معلّق', in_settlement: 'قيد التسوية', write_off: 'فرق موثق' }).map(([value, label]) => ({ value, label })) })}
            ${field({ label: 'المبلغ', name: 'amount', type: 'number', step: '0.01', min: '0', value: row ? (row.amount / 100).toFixed(2) : '' })}
            ${selectField({ label: 'الإجراء', name: 'action', options: [{ value: 'keep_pending', label: 'إبقاء معلّق' }, { value: 'write_off', label: 'تسوية موثقة بلا قيد' }, { value: 'create_journal', label: 'إنشاء قيد يدوي' }] })}
            ${selectField({ label: 'حساب الطرف المقابل', name: 'contraAccount', options: (state.accounts || []).map(account => ({ value: account.code, label: `${account.code} — ${account.name}` })), placeholder: 'مطلوب عند إنشاء قيد' })}
            ${field({ label: 'تاريخ القيد', name: 'date', type: 'date', value: dayKey(new Date()) })}
        </div>
        ${textareaField({ label: 'توثيق الفرق (إلزامي)', name: 'note', rows: 3 })}
        <label class="check"><input type="checkbox" name="createJournalEntry"> إنشاء قيد محاسبي صريح الآن</label></div>`,
        footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="save-variance">تسجيل الفرق</button>`,
        onMount(root) {
            bindActs(root, {
                'save-variance': () => {
                    const value = name => root.querySelector(`[name="${name}"]`)?.value ?? '';
                    const payload = {
                        type: value('type') || 'external_only',
                        amount: Math.round((Number(value('amount')) || 0) * 100),
                        externalRowId: row?.id || null,
                        action: value('action') || 'keep_pending',
                        contraAccount: value('contraAccount') || null,
                        date: value('date'), note: value('note'),
                        createJournalEntry: root.querySelector('[name="createJournalEntry"]').checked
                    };
                    ctx.actions.reconciliationAction(record.id, 'variance', payload).then(result => { if (result) ctx.app.closeModal(); });
                }
            });
        }
    });
}

function openCostCenterForm(ctx) {
    const state = ctx.app.store.getState();
    const centers = costCentersOf(state);
    ctx.app.openModal({
        title: 'مركز تكلفة جديد', size: 'narrow',
        body: `<div class="stack">${field({ label: 'الاسم', name: 'name', required: true })}${field({ label: 'الرمز', name: 'code', required: true, hint: 'أحرف/أرقام إنجليزية' })}
        ${selectField({ label: 'المركز الأب', name: 'parentId', options: [{ value: '', label: 'بدون أب' }, ...centers.map(center => ({ value: center.id, label: `${center.code} — ${center.name}` }))] })}
        ${selectField({ label: 'الفرع', name: 'branchId', options: [{ value: '', label: 'كل الفروع' }, ...(state.branches || []).map(branch => ({ value: branch.id, label: branch.name }))] })}
        ${textareaField({ label: 'الوصف', name: 'description', rows: 2 })}</div>`,
        footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="save-center">إنشاء</button>`,
        onMount(root) {
            bindActs(root, {
                'save-center': () => {
                    const payload = {};
                    root.querySelectorAll('[name]').forEach(input => { payload[input.name] = input.value; });
                    ctx.actions.saveCostCenter(payload).then(result => { if (result) ctx.app.closeModal(); });
                }
            });
        }
    });
}

function openAllocationForm(ctx) {
    const state = ctx.app.store.getState();
    const centers = costCentersOf(state);
    ctx.app.openModal({
        title: 'توزيع تكلفة تحليلي', size: 'wide',
        body: `<div class="stack"><div class="banner info"><div class="banner-text"><b>لا يغيّر القيد الأصلي</b><p>يُحفظ تفصيل التوزيع بشكل مستقل ويظهر في تقرير مراكز التكلفة، مع كشف أساس التوزيع.</p></div></div>
        <div class="form-grid">
            ${selectField({ label: 'المركز المصدر', name: 'sourceCenterId', options: centers.map(center => ({ value: center.id, label: `${center.code} — ${center.name}` })), required: true })}
            ${selectField({ label: 'طريقة التوزيع', name: 'method', options: Object.entries(ALLOCATION_METHODS).map(([value, label]) => ({ value, label })) })}
            ${field({ label: 'من', name: 'from', type: 'date' })}
            ${field({ label: 'إلى', name: 'to', type: 'date' })}
        </div>
        <div class="table-wrap"><table class="tbl"><thead><tr><th>المركز المستهدف</th><th>القيمة (نسبة أساس 10000 / مبلغ)</th><th>الوزن</th></tr></thead><tbody>
        ${[0, 1, 2].map(index => `<tr><td><select name="target-${index}" style="width:100%"><option value="">—</option>${centers.map(center => `<option value="${center.id}">${esc(center.code)} — ${esc(center.name)}</option>`).join('')}</select></td><td><input name="value-${index}" type="number" min="0" step="1" value="0"></td><td><input name="weight-${index}" type="number" min="0" step="0.01" value="1"></td></tr>`).join('')}
        </tbody></table></div>
        ${textareaField({ label: 'ملاحظات', name: 'notes', rows: 2 })}</div>`,
        footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="save-alloc">حفظ التوزيع</button>`,
        onMount(root) {
            bindActs(root, {
                'save-alloc': () => {
                    const targets = [0, 1, 2].map(index => ({
                        costCenterId: root.querySelector(`[name="target-${index}"]`).value,
                        value: Math.round(Number(root.querySelector(`[name="value-${index}"]`).value) || 0),
                        weight: Number(root.querySelector(`[name="weight-${index}"]`).value) || 1
                    })).filter(target => target.costCenterId);
                    const payload = {
                        sourceCenterId: root.querySelector('[name="sourceCenterId"]').value,
                        method: root.querySelector('[name="method"]').value,
                        from: root.querySelector('[name="from"]').value || null,
                        to: root.querySelector('[name="to"]').value || null,
                        notes: root.querySelector('[name="notes"]').value,
                        targets
                    };
                    ctx.actions.saveCostAllocation(payload).then(result => { if (result) ctx.app.closeModal(); });
                }
            });
        }
    });
}

function openPeriodClose(ctx, period) {
    const state = ctx.app.store.getState();
    const preflight = periodPreflight(state, period);
    const issues = preflight.issues.map(issue => `<div class="row between" style="padding:5px 0"><span>${issue.blocking ? '<i class="fa-solid fa-xmark text-danger"></i>' : '<i class="fa-solid fa-triangle-exclamation text-warn"></i>'} ${esc(issue.label)} (${issue.count})</span>${badge(issue.blocking ? 'مانع' : 'تحذير', issue.blocking ? 'danger' : 'warn')}</div>`).join('');
    ctx.app.openModal({
        title: `إقفال ${period.from} → ${period.to}`, size: 'wide',
        body: `<div class="stack"><div class="stack">${issues || '<div class="notice">لا مشاكل مانعة في الفحص الأولي.</div>'}</div>
        ${period.status === 'closed' ? '' : textareaField({ label: 'سبب الإقفال (اختياري)', name: 'reason', rows: 2 })}
        ${preflight.ok ? '' : textareaField({ label: 'استثناء معتمد لسبب جوهري (10 أحرف على الأقل)', name: 'exceptionReason', rows: 2, hint: 'لا تُقفل فترة بمشاكل جوهرية دون توثيق استثناء' })}
        <div class="banner warn"><div class="banner-text"><b>لا إقفال أرباح ولا ترحيل أرصدة</b><p>هذا الإقفال حماية تحرير فقط، ويوقف التسجيل في الفترة حتى إعادة فتح موثقة.</p></div></div></div>`,
        footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn primary" data-act="confirm-close">تأكيد الإقفال</button>`,
        onMount(root) {
            bindActs(root, {
                'confirm-close': () => {
                    ctx.actions.closeFinancePeriod(period.id, {
                        reason: root.querySelector('[name="reason"]')?.value || '',
                        exceptionReason: root.querySelector('[name="exceptionReason"]')?.value || ''
                    }).then(result => { if (result) ctx.app.closeModal(); });
                }
            });
        }
    });
}

export default {
    title: 'المالية الموحدة',
    subtitle: 'حسابات مالية مرتبطة بالقيود، تحويلات متوازنة، مطابقة وفترات ومراكز تكلفة',
    needsPeriod: true,

    render(ctx) {
        const state = ctx.app.store.getState();
        const overview = financialAccountsOverview(state);
        const transfers = transferReport(state, { from: dayKey(ctx.period.from), to: dayKey(ctx.period.to), branchId: ctx.branchId === 'all' ? null : ctx.branchId });
        const wallets = overview.accounts.filter(account => account.kind === 'wallet');
        const periods = financialPeriodsOf(state);
        const centers = costCenterTree(state);
        const recon = state.reconciliations || [];
        const tab = ctx.vs.tab || 'accounts';
        const from = dayKey(ctx.period.from);
        const to = dayKey(ctx.period.to);
        const report = unifiedFinanceReport(state, {
            from, to, branchId: ctx.branchId === 'all' ? null : ctx.branchId,
            accountId: ctx.vs.reportAccountId || null, costCenterId: ctx.vs.reportCostCenterId || null
        });

        ctx.vs.pageActions = [
            ctx.app.can('finance.accounts.manage') ? button({ label: 'حساب مالي', act: 'fa-new', tone: 'primary', icon: 'plus' }) : '',
            ctx.app.can('finance.transfers.create') ? button({ label: 'تحويل', act: 'ft-new', tone: 'ghost', icon: 'right-left' }) : '',
            ctx.app.can('finance.reconciliation.manage') ? button({ label: 'مطابقة', act: 'recon-new', tone: 'ghost', icon: 'scale-balanced' }) : ''
        ].join('');

        const content = {
            accounts: renderAccounts(ctx, overview),
            transfers: renderTransfers(ctx, transfers),
            wallets: renderWallets(ctx, wallets),
            reconciliation: renderReconciliation(ctx, recon, state),
            periods: renderPeriods(ctx, periods, state),
            'cost-centers': renderCostCenters(ctx, centers, state),
            reports: renderReports(ctx, report)
        }[tab] || '';

        return `<div class="grid grid-4">
            ${kpiCard({ label: 'إجمالي الأرصدة المالية', value: moneyText(ctx, overview.totals.total), icon: 'sack-dollar', tone: 'ok', hint: 'من القيود الفعلية' })}
            ${kpiCard({ label: 'نقد + بنك + محافظ', value: moneyText(ctx, report.liquidity.liquid), icon: 'wallet', hint: `تسويات ${moneyText(ctx, report.liquidity.settlement)}` })}
            ${kpiCard({ label: 'تحويلات معلقة', value: String(transfers.byStatus.pending || 0), icon: 'hourglass-half', tone: transfers.byStatus.pending ? 'warn' : 'default' })}
            ${kpiCard({ label: 'عمولات ورسوم', value: moneyText(ctx, report.commissions.total), icon: 'percent', tone: 'danger', hint: `${from} → ${to}` })}
        </div>
        ${panel({
            className: 'mt-16',
            title: 'إدارة المالية',
            subtitle: `${from} → ${to} • ${ctx.branchId === 'all' ? 'كل الفروع' : branchName(state, ctx.branchId)}`,
            body: tabs({ items: TABS.map(item => ({ ...item, count: item.id === 'accounts' ? overview.accounts.length : item.id === 'transfers' ? transfers.rows.length : item.id === 'wallets' ? wallets.length : item.id === 'reconciliation' ? recon.length : item.id === 'periods' ? periods.length : item.id === 'cost-centers' ? centers.length : null })), active: tab, act: 'tab' }) + content
        })}`;
    },

    mount(ctx, root) {
        root.addEventListener('change', event => {
            const filter = event.target.closest('[data-report-filter]');
            if (!filter) return;
            if (filter.dataset.reportFilter === 'account') ctx.vs.reportAccountId = filter.value || null;
            if (filter.dataset.reportFilter === 'cost-center') ctx.vs.reportCostCenterId = filter.value || null;
            ctx.app.rerender();
        });
        bindActs(root, {
            tab: el => { ctx.vs.tab = el.dataset.tab; ctx.vs.preview = null; ctx.app.rerender(); },
            'fa-new': () => openAccountForm(ctx),
            'fa-edit': el => openAccountForm(ctx, financialAccountById(ctx.app.store.getState(), el.dataset.id)),
            'fa-toggle': el => ctx.actions.toggleFinanceAccount(el.dataset.id),
            'fa-statement': el => {
                const account = financialAccountById(ctx.app.store.getState(), el.dataset.id);
                if (account) openStatement(ctx, account);
            },
            'ft-new': () => openTransferForm(ctx),
            'ft-approve': el => ctx.actions.approveFinanceTransfer(el.dataset.id),
            'ft-cancel': el => {
                const transfer = (ctx.app.store.getState().financialTransfers || []).find(item => item.id === el.dataset.id);
                if (transfer) openCancelTransfer(ctx, transfer);
            },
            'wallet-deposit': el => openWalletMove(ctx, financialAccountById(ctx.app.store.getState(), el.dataset.id), 'deposit'),
            'wallet-withdraw': el => openWalletMove(ctx, financialAccountById(ctx.app.store.getState(), el.dataset.id), 'withdraw'),
            'wallet-fee': el => openWalletFee(ctx, financialAccountById(ctx.app.store.getState(), el.dataset.id)),
            'recon-new': () => openReconciliationForm(ctx),
            'recon-open': el => {
                const record = (ctx.app.store.getState().reconciliations || []).find(item => item.id === el.dataset.id);
                if (record) openReconciliationDetail(ctx, record);
            },
            'recon-save-preview': () => {
                const preview = ctx.vs.preview?.reconciliation;
                if (!preview) return;
                ctx.actions.saveReconciliation({
                    accountId: preview.accountId, from: preview.from, to: preview.to,
                    rows: preview.rows, openingBalance: preview.openingBalance, notes: preview.notes
                }).then(result => { if (result) { ctx.vs.preview = null; ctx.app.rerender(); } });
            },
            'recon-discard': () => { ctx.vs.preview = null; ctx.app.rerender(); },
            'periods-ensure': () => {
                const year = Number(ctx.vs.year) || new Date().getFullYear();
                ctx.actions.ensureFinancePeriods(year);
            },
            'period-close': el => {
                const period = financialPeriodsOf(ctx.app.store.getState()).find(item => item.id === el.dataset.id);
                if (period) openPeriodClose(ctx, period);
            },
            'period-reopen': el => {
                const period = financialPeriodsOf(ctx.app.store.getState()).find(item => item.id === el.dataset.id);
                if (!period) return;
                ctx.app.openModal({
                    title: `إعادة فتح ${period.from}`, size: 'narrow',
                    body: textareaField({ label: 'سبب إعادة الفتح (10 أحرف على الأقل)', name: 'reason', required: true, rows: 3 }),
                    footer: `<button class="btn ghost" data-act="close-modal">إلغاء</button><button class="btn danger" data-act="do-reopen">إعادة الفتح</button>`,
                    onMount(modalRoot) {
                        bindActs(modalRoot, { 'do-reopen': () => ctx.actions.reopenFinancePeriod(period.id, modalRoot.querySelector('[name="reason"]').value).then(result => { if (result) ctx.app.closeModal(); }) });
                    }
                });
            },
            'cc-new': () => openCostCenterForm(ctx),
            'cc-toggle': el => ctx.actions.toggleCostCenter(el.dataset.id),
            'cc-alloc': () => openAllocationForm(ctx),
            'finance-csv': () => {
                const report = unifiedFinanceReport(ctx.app.store.getState(), {
                    from: dayKey(ctx.period.from), to: dayKey(ctx.period.to), branchId: ctx.branchId === 'all' ? null : ctx.branchId,
                    accountId: ctx.vs.reportAccountId || null, costCenterId: ctx.vs.reportCostCenterId || null
                });
                const rows = [['section', 'label', 'value']];
                report.accounts.rows.forEach(row => rows.push(['account', `${row.code} ${row.name}`, (row.closing / 100).toFixed(2)]));
                report.costCenters.rows.forEach(row => rows.push(['cost_center', `${row.code} ${row.name}`, (row.net / 100).toFixed(2)]));
                report.branches.rows.forEach(row => rows.push(['branch', row.branchName, (row.net / 100).toFixed(2)]));
                rows.push(['commissions', 'total', (report.commissions.total / 100).toFixed(2)]);
                downloadCsv(`finance-${dayKey(new Date())}.csv`, rows);
                ctx.app.toast('تم تصدير التقرير المالي', 'ok');
            },
            'finance-print': () => window.print()
        });
    }
};

function renderAccounts(ctx, overview) {
    return `<div class="toolbar"><span class="notice">الرصيد الحالي = مجموع القيود على الحساب المحاسبي المرتبط، لا رقم مخزّن.</span></div>
    ${table({
        columns: [
            { label: 'الحساب', render: account => `<div class="cell-main">${esc(account.name)}</div><span class="cell-sub">${esc(account.code)} • ${esc(account.glAccount)} ${esc(account.glName || '')}</span>` },
            { label: 'النوع', render: account => badge(accountKindLabel(account.kind), KIND_TONE[account.kind] || 'default') },
            { label: 'الفرع', render: account => esc(branchName(ctx.app.store.getState(), account.branchId)) },
            { label: 'الرصيد', align: 'num', render: account => `<b class="${account.balance < 0 ? 'text-danger' : ''}">${moneyText(ctx, account.balance)}</b>` },
            { label: 'معلّق', align: 'num', render: account => account.pending ? moneyText(ctx, account.pending) : '—' },
            { label: 'الحالة', render: account => badge(account.active === false ? 'معطّل' : 'فعّال', account.active === false ? 'danger' : 'ok') },
            { label: 'مرجع', render: account => `<span class="small muted">${esc(account.provider || account.accountRef || '—')}</span>` },
            { label: '', render: account => `<div class="row" style="gap:4px">
                <button class="icon-btn ghost" data-act="fa-statement" data-id="${account.id}" title="كشف"><i class="fa-solid fa-file-lines"></i></button>
                ${ctx.app.can('finance.accounts.manage') ? `<button class="icon-btn ghost" data-act="fa-edit" data-id="${account.id}" title="تعديل"><i class="fa-solid fa-pen"></i></button><button class="icon-btn ${account.active === false ? 'ghost' : 'danger ghost'}" data-act="fa-toggle" data-id="${account.id}" title="${account.active === false ? 'تفعيل' : 'تعطيل'}"><i class="fa-solid fa-power-off"></i></button>` : ''}
            </div>` }
        ], rows: overview.accounts, emptyText: 'لا حسابات مالية'
    })}`;
}

function renderTransfers(ctx, transfers) {
    return `<div class="toolbar"><div class="row" style="gap:8px">${badge(`مؤكد ${transfers.byStatus.posted || 0}`, 'ok')}${badge(`معلّق ${transfers.byStatus.pending || 0}`, 'warn')}${badge(`ملغى/فاشل ${transfers.byStatus.cancelled || 0}`, 'default')}</div>
    <span class="notice" style="margin-inline-start:auto">إجمالي التحويلات المؤكدة ${moneyText(ctx, transfers.totals.posted)} • عمولات ${moneyText(ctx, transfers.totals.fees)}</span></div>
    ${table({
        columns: [
            { label: 'التحويل', render: row => `<div class="cell-main">${esc(row.number)}</div><span class="cell-sub">${formatDate(row.date)} • ${esc(row.reference || '—')}</span>` },
            { label: 'المسار', render: row => `${esc(row.fromAccountName)} ← ${esc(row.toAccountName || '—')}` },
            { label: 'المبلغ', align: 'num', render: row => moneyText(ctx, row.amount) },
            { label: 'العمولة', align: 'num', render: row => row.fee ? moneyText(ctx, row.fee) : '—' },
            { label: 'الحالة', render: row => statusBadge(row.status, TRANSFER_STATUS) },
            { label: 'أنشأه', render: row => `<span class="small muted">${esc(row.createdBy || '—')}</span>` },
            { label: '', render: row => `<div class="row" style="gap:4px">
                ${['pending', 'in_settlement'].includes(row.status) && ctx.app.can('finance.transfers.approve') ? `<button class="btn xs primary" data-act="ft-approve" data-id="${row.id}">اعتماد</button>` : ''}
                ${['pending', 'in_settlement', 'posted'].includes(row.status) && ctx.app.can('finance.transfers.approve') ? `<button class="btn xs ghost" data-act="ft-cancel" data-id="${row.id}">عكس</button>` : ''}
            </div>` }
        ], rows: transfers.rows.slice(0, 200), emptyText: 'لا تحويلات في الفترة'
    })}`;
}

function renderWallets(ctx, wallets) {
    if (!wallets.length) return emptyState('wallet', 'لا محافظ مالية', 'أنشئ حساباً من نوع محفظة من تبويب الحسابات المالية.');
    return `<div class="grid grid-2">${wallets.map(wallet => panel({
        title: wallet.name,
        subtitle: `${wallet.provider || 'مزوّد غير محدد'} • ${wallet.currency} • ${branchName(ctx.app.store.getState(), wallet.branchId)}`,
        actions: badge(wallet.active === false ? 'معطّل' : 'فعّال', wallet.active === false ? 'danger' : 'ok'),
        body: `<div class="row between"><div><div class="small muted">الرصيد الحالي</div><div style="font-size:1.4rem;font-weight:700">${moneyText(ctx, wallet.balance)}</div></div>
            <div class="small muted">GL ${esc(wallet.glAccount)}<br>${wallet.accountRef ? `مرجع ${esc(wallet.accountRef)}` : 'دون مرجع مزوّد'}</div></div>
            <div class="row mt-16" style="gap:6px">
                ${ctx.app.can('finance.transfers.create') ? `<button class="btn sm ghost" data-act="wallet-deposit" data-id="${wallet.id}">إيداع</button><button class="btn sm ghost" data-act="wallet-withdraw" data-id="${wallet.id}">سحب</button>` : ''}
                ${ctx.app.can('finance.transfers.approve') ? `<button class="btn sm ghost" data-act="wallet-fee" data-id="${wallet.id}">عمولة</button>` : ''}
                <button class="btn sm ghost" data-act="fa-statement" data-id="${wallet.id}">كشف</button>
            </div>
            ${wallet.provider ? '' : '<div class="notice mt-16">لا يوجد تكامل تقني مع مزوّد — العمليات تُسجّل يدوياً بمرجع موثق.</div>'}`
    })).join('')}</div>`;
}

function renderReconciliation(ctx, records, state) {
    const preview = ctx.vs.preview;
    return `${preview ? `<div class="banner info"><div class="banner-text"><b>معاينة غير مثبتة</b><p>${preview.reconciliation.rows.length} صفوف • مطابقة آلية ${preview.autoMatched} • ${preview.reconciliation.from} → ${preview.reconciliation.to}</p></div>
        <div class="row" style="gap:6px"><button class="btn sm primary" data-act="recon-save-preview">تثبيت سجل المطابقة</button><button class="btn sm ghost" data-act="recon-discard">تجاهل</button></div></div>
        ${table({ columns: [
            { label: 'التاريخ', render: row => formatDate(row.date) }, { label: 'البيان', render: row => esc(row.description || row.ref || '—') },
            { label: 'المبلغ', align: 'num', render: row => moneyText(ctx, row.amount) }, { label: 'الاتجاه', render: row => row.direction === 'debit' ? 'وارد' : 'صادر' },
            { label: 'الحالة', render: row => badge(row.status === 'matched' ? 'مطابق آلي' : 'غير مطابق', row.status === 'matched' ? 'ok' : 'warn') }
        ], rows: preview.reconciliation.rows.slice(0, 100) })}` : ''}
    ${table({
        columns: [
            { label: 'الحساب', render: record => `${esc(record.accountName)}<div class="cell-sub">${record.from} → ${record.to}</div>` },
            { label: 'الحالة', render: record => badge(record.status === 'closed' ? 'مقفلة' : 'قيد المطابقة', record.status === 'closed' ? 'ok' : 'warn') },
            { label: 'رصيد الكشف', align: 'num', render: record => moneyText(ctx, reconciliationReport(state, record)?.statementClosing || 0) },
            { label: 'رصيد النظام', align: 'num', render: record => moneyText(ctx, reconciliationReport(state, record)?.systemClosing || 0) },
            { label: 'الفرق', align: 'num', render: record => moneyText(ctx, reconciliationReport(state, record)?.finalDifference || 0) },
            { label: '', render: record => `<button class="btn xs ghost" data-act="recon-open" data-id="${record.id}">فتح</button>` }
        ], rows: records, emptyText: 'لا سجلات مطابقة — ابدأ باستيراد كشف'
    })}`;
}

function renderPeriods(ctx, periods, state) {
    const year = new Date().getFullYear();
    return `<div class="toolbar"><span class="notice">إقفال الفترة يمنع القيود والتحويلات في تاريخها. إعادة الفتح تحتاج سبباً وصلاحية خاصة.</span>
    <div class="row" style="margin-inline-start:auto;gap:6px">${ctx.app.can('finance.periods.close') ? `<button class="btn sm ghost" data-act="periods-ensure">تجهيز فترات ${year}</button>` : ''}</div></div>
    ${table({
        columns: [
            { label: 'الفترة', render: period => `${esc(period.from)} → ${esc(period.to)}` },
            { label: 'الحالة', render: period => statusBadge(period.status, PERIOD_STATUS) },
            { label: 'القيود', align: 'num', render: period => String(periodPreflight(state, period).journals || 0) },
            { label: 'موانع', render: period => {
                const preflight = periodPreflight(state, period);
                const blocking = preflight.issues.filter(issue => issue.blocking);
                return blocking.length ? badge(`${blocking.length} مانع`, 'danger') : badge('جاهزة', 'ok');
            } },
            { label: 'أُقفلت', render: period => period.closedAt ? `<span class="small">${formatDate(period.closedAt)}<br>${esc(period.closedBy || '')}</span>` : '—' },
            { label: '', render: period => `<div class="row" style="gap:4px">
                ${period.status !== 'closed' && ctx.app.can('finance.periods.close') ? `<button class="btn xs ghost" data-act="period-close" data-id="${period.id}">فحص وإقفال</button>` : ''}
                ${period.status === 'closed' && ctx.app.can('finance.periods.reopen') ? `<button class="btn xs ghost" data-act="period-reopen" data-id="${period.id}">إعادة فتح</button>` : ''}
            </div>` }
        ], rows: periods, emptyText: 'لا فترات مالية — جهّز فترات السنة أولاً'
    })}`;
}

function renderCostCenters(ctx, centers, state) {
    const report = costCenterReport(state, { from: dayKey(ctx.period.from), to: dayKey(ctx.period.to), branchId: ctx.branchId === 'all' ? null : ctx.branchId });
    return `<div class="toolbar"><span class="notice">التوزيعات تحليلية فقط ولا تعدّل القيد الأصلي. «غير موزع» يظهر دائماً لعدم المبالغة في ربحية أي مركز.</span>
    <div class="row" style="margin-inline-start:auto;gap:6px">${ctx.app.can('finance.cost-centers.manage') ? `<button class="btn sm ghost" data-act="cc-new">مركز جديد</button><button class="btn sm ghost" data-act="cc-alloc">توزيع تكلفة</button>` : ''}</div></div>
    <div class="grid grid-2">
        ${panel({ title: 'هيكل المراكز', body: table({
            columns: [
                { label: 'المركز', render: center => `<span style="padding-inline-start:${center.depth * 14}px">${esc(center.code)} — ${esc(center.name)}</span>` },
                { label: 'الفرع', render: center => esc(branchName(state, center.branchId)) },
                { label: '', render: center => `<div class="row" style="gap:4px">${badge(center.active === false ? 'معطّل' : 'فعّال', center.active === false ? 'danger' : 'ok')}${ctx.app.can('finance.cost-centers.manage') ? `<button class="icon-btn ghost" data-act="cc-toggle" data-id="${center.id}" title="تفعيل/تعطيل"><i class="fa-solid fa-power-off"></i></button>` : ''}</div>` }
            ], rows: centers, emptyText: 'لا مراكز تكلفة'
        }) })}
        ${panel({ title: 'تقرير مراكز التكلفة', subtitle: report.basisIncomplete ? 'تحذير: أساس توزيع غير مكتمل' : 'الأساس معلن لكل صف', body: table({
            columns: [
                { label: 'المركز', render: row => esc(row.name) },
                { label: 'إيراد', align: 'num', render: row => moneyText(ctx, row.revenue) },
                { label: 'مباشر', align: 'num', render: row => moneyText(ctx, row.directExpenses) },
                { label: 'موزّع', align: 'num', render: row => moneyText(ctx, row.allocatedExpenses) },
                { label: 'صافي', align: 'num', render: row => `<b class="${row.net < 0 ? 'text-danger' : ''}">${moneyText(ctx, row.net)}</b>` }
            ], rows: report.rows, emptyText: 'لا حركات مرتبطة بمراكز'
        }) + (report.allocations.length ? `<div class="notice mt-16">${report.allocations.length} توزيع تحليلي محفوظ — لا قيود مكررة.</div>` : '') })}
    </div>`;
}

function renderReports(ctx, report) {
    const state = ctx.app.store.getState();
    const accountOptions = ensureFinancialAccounts(state).map(account => `<option value="${account.id}" ${ctx.vs.reportAccountId === account.id ? 'selected' : ''}>${esc(account.name)}</option>`).join('');
    const centerOptions = costCentersOf(state).map(center => `<option value="${center.id}" ${ctx.vs.reportCostCenterId === center.id ? 'selected' : ''}>${esc(center.code)} — ${esc(center.name)}</option>`).join('');
    return `<div class="toolbar"><span class="notice">التحويلات الداخلية مستبعدة من التدفق النقدي (${report.cashFlow.internalTransfersExcluded}) لمنع التكرار.</span>
    <div class="row" style="margin-inline-start:auto;gap:6px">
        <select data-report-filter="account" style="max-width:190px"><option value="">كل الحسابات</option>${accountOptions}</select>
        <select data-report-filter="cost-center" style="max-width:190px"><option value="">كل المراكز</option>${centerOptions}</select>
        <button class="btn sm ghost" data-act="finance-csv">CSV</button><button class="btn sm ghost" data-act="finance-print">طباعة</button>
    </div></div>
    <div class="grid grid-2">
        ${panel({ title: 'أرصدة الحسابات', body: table({
            columns: [
                { label: 'الحساب', render: row => `${esc(row.name)}<div class="cell-sub">${esc(row.kind)}</div>` },
                { label: 'افتتاحي', align: 'num', render: row => moneyText(ctx, row.opening) },
                { label: 'وارد', align: 'num', render: row => moneyText(ctx, row.totalIn) },
                { label: 'صادر', align: 'num', render: row => moneyText(ctx, row.totalOut) },
                { label: 'ختامي', align: 'num', render: row => moneyText(ctx, row.closing) }
            ], rows: report.accounts.rows
        }) })}
        ${panel({ title: 'التدفق النقدي', body: table({
            columns: [
                { label: 'الحساب', render: row => esc(row.name) },
                { label: 'داخل', align: 'num', render: row => moneyText(ctx, row.in) },
                { label: 'خارج', align: 'num', render: row => moneyText(ctx, row.out) },
                { label: 'صافي', align: 'num', render: row => moneyText(ctx, row.net) }
            ], rows: report.cashFlow.rows
        }) })}
        ${panel({ title: 'مقارنة الفروع', body: table({
            columns: [
                { label: 'الفرع', render: row => esc(row.branchName) },
                { label: 'إيراد', align: 'num', render: row => moneyText(ctx, row.revenue) },
                { label: 'مصروف', align: 'num', render: row => moneyText(ctx, row.expenses) },
                { label: 'صافي', align: 'num', render: row => moneyText(ctx, row.net) }
            ], rows: report.branches.rows
        }) })}
        ${panel({ title: 'التحويلات الداخلية', body: table({
            columns: [
                { label: 'التحويل', render: row => esc(row.number) },
                { label: 'من', render: row => esc(row.fromAccountName) },
                { label: 'إلى', render: row => esc(row.toAccountName || '—') },
                { label: 'المبلغ', align: 'num', render: row => moneyText(ctx, row.amount) },
                { label: 'الحالة', render: row => statusBadge(row.status, TRANSFER_STATUS) }
            ], rows: report.transfers.rows.slice(0, 40), emptyText: 'لا تحويلات'
        }) })}
        ${panel({ title: 'الفترات المالية', body: table({
            columns: [
                { label: 'الفترة', render: row => `${esc(row.from)} → ${esc(row.to)}` },
                { label: 'الحالة', render: row => statusBadge(row.status, PERIOD_STATUS) },
                { label: 'أُقفلت', render: row => row.closedAt ? formatDate(row.closedAt) : '—' }
            ], rows: report.periods || [], emptyText: 'لا فترات مالية'
        }) })}
        ${panel({ title: 'العمولات والرسوم', body: table({
            columns: [
                { label: 'التاريخ', render: row => formatDate(row.date) },
                { label: 'المرجع', render: row => esc(row.refType) },
                { label: 'البيان', render: row => esc(row.memo) },
                { label: 'المبلغ', align: 'num', render: row => moneyText(ctx, row.amount) }
            ], rows: report.commissions.rows.slice(0, 50), emptyText: 'لا عمولات'
        }) + `<div class="row between mt-16"><b>الإجمالي</b><b>${moneyText(ctx, report.commissions.total)}</b></div>` })}
    </div>
    <div class="banner ${report.unmatched ? 'warn' : 'ok'} mt-16"><i class="fa-solid fa-${report.unmatched ? 'triangle-exclamation' : 'circle-check'}"></i><div class="banner-text"><b>المطابقة المفتوحة</b><p>${report.unmatched} صفوف غير مطابقة • ${report.unmatchedExternals} حركة خارجية فقط. لا تُعالج تلقائياً.</p></div></div>`;
}

export { TABS };
