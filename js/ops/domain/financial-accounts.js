// ============================================================
//  الحسابات المالية الداخلية — صناديق/بنوك/محافظ/تحصيل/تسوية
//  الرصيد يُحسب من القيود الفعلية (journal lines) لا من رقم مخزّن.
//  التحويلات الداخلية متوازنة، والمعلقة تمر عبر حساب 1290.
// ============================================================
import { dayKey, addDays } from '../core/dates.js';
import { newId, sequenceRef } from '../core/id.js';
import { ACCOUNTS } from './coa.js';
import { createJournal, filterEntries } from './ledger.js';
import { assertFinancialPeriodOpen } from './periods.js';

export const FIN_ACCOUNT_KINDS = Object.freeze({
    cash: 'صندوق نقدي',
    bank: 'حساب بنكي',
    wallet: 'محفظة إلكترونية',
    collection: 'حساب تحصيل',
    settlement: 'حساب تسوية',
    commission: 'حساب عمولات',
    other: 'حساب مالي آخر'
});

export const TRANSFER_STATUS = Object.freeze({
    pending: { label: 'معلّق', tone: 'warn' },
    in_settlement: { label: 'قيد التسوية', tone: 'warn' },
    posted: { label: 'مؤكد', tone: 'ok' },
    failed: { label: 'فاشل', tone: 'danger' },
    cancelled: { label: 'ملغى', tone: 'default' }
});

export function defaultFinancialAccounts() {
    return [
        { id: 'fa_cash', code: 'CASH', name: 'الصندوق الرئيسي', kind: 'cash', glAccount: ACCOUNTS.CASH, currency: 'ILS', branchId: null, openingBalance: 0, active: true, system: true, notes: 'صندوق النقدية الافتراضي', createdAt: new Date().toISOString(), history: [] },
        { id: 'fa_bank', code: 'BANK', name: 'البنك الرئيسي', kind: 'bank', glAccount: ACCOUNTS.BANK, currency: 'ILS', branchId: null, openingBalance: 0, active: true, system: true, notes: 'الحساب البنكي الافتراضي', createdAt: new Date().toISOString(), history: [] },
        { id: 'fa_wallet', code: 'WALLET', name: 'المحفظة الإلكترونية الرئيسية', kind: 'wallet', glAccount: ACCOUNTS.WALLET, currency: 'ILS', branchId: null, openingBalance: 0, active: true, system: true, notes: 'محفظة الدفع الافتراضية', provider: 'عام', createdAt: new Date().toISOString(), history: [] },
        { id: 'fa_driver_cash', code: 'DRIVER', name: 'عهد السائقين', kind: 'settlement', glAccount: ACCOUNTS.DRIVER_CASH, currency: 'ILS', branchId: null, openingBalance: 0, active: true, system: true, notes: 'حساب تسوية نقد السائقين', createdAt: new Date().toISOString(), history: [] }
    ];
}

export function ensureFinancialAccounts(state = {}) {
    const existing = Array.isArray(state.financialAccounts) ? state.financialAccounts : [];
    const ids = new Set(existing.map(account => account.id));
    const gl = new Set(existing.map(account => String(account.glAccount)));
    const missing = defaultFinancialAccounts().filter(account => !ids.has(account.id) && !gl.has(String(account.glAccount)))
        .map(account => ({ ...account, currency: state.settings?.currency || state.tenant?.currency || account.currency }));
    return [...existing, ...missing];
}

export function financialAccountsOf(state = {}) {
    return ensureFinancialAccounts(state);
}

export function financialAccountById(state = {}, id) {
    return financialAccountsOf(state).find(account => account.id === id) || null;
}

export function assertGlAccountActive(state = {}, glAccount) {
    const linked = financialAccountsOf(state).find(account => String(account.glAccount) === String(glAccount) && account.active !== false);
    const disabled = financialAccountsOf(state).find(account => String(account.glAccount) === String(glAccount) && account.active === false);
    if (!linked && disabled) throw new Error(`الحساب المالي ${disabled.name} معطّل — لا يمكن الترحيل عليه`);
    return true;
}

export function assertPaymentMethodActive(state = {}, method) {
    const map = { cash: ACCOUNTS.CASH, bank: ACCOUNTS.BANK, wallet: ACCOUNTS.WALLET, driver: ACCOUNTS.DRIVER_CASH };
    const gl = map[method] || (['1000', '1010', '1020', '1030'].includes(String(method)) ? String(method) : null);
    if (gl) assertGlAccountActive(state, gl);
    return true;
}

export function accountHasMovements(state = {}, account = {}) {
    return (state.journals || []).some(journal => (journal.lines || []).some(line => String(line.account) === String(account.glAccount)));
}

function accountOptions(account, state) {
    const branchId = account.branchId || null;
    return branchId ? { branchId } : {};
}

export function financialAccountBalance(state = {}, account = {}, { to = null } = {}) {
    if (!account?.glAccount) return 0;
    let debit = 0;
    let credit = 0;
    // toDate('YYYY-MM-DD') يعطي منتصف الليل، لذا نغلق نهاية اليوم صراحةً
    // حتى لا يُستبعد قيد يوم المطابقة نفسه من رصيد النظام.
    const endOfDay = to ? `${String(to).slice(0, 10)}T23:59:59` : null;
    const options = { ...accountOptions(account, state), ...(endOfDay ? { to: endOfDay } : {}) };
    for (const journal of filterEntries(state.journals, options)) {
        if (account.branchId && journal.branchId !== account.branchId) continue;
        for (const line of journal.lines || []) {
            if (String(line.account) !== String(account.glAccount)) continue;
            debit += Number(line.debit) || 0;
            credit += Number(line.credit) || 0;
        }
    }
    return debit - credit;
}

export function financialAccountPending(state = {}, account = {}) {
    return (state.financialTransfers || [])
        .filter(transfer => ['pending', 'in_settlement'].includes(transfer.status) && (transfer.fromAccountId === account.id || transfer.toAccountId === account.id))
        .reduce((total, transfer) => total + Math.round(Number(transfer.amount) || 0) + Math.round(Number(transfer.fee) || 0), 0);
}

export function financialAccountLedger(state = {}, account = {}, { from = null, to = null } = {}) {
    const rows = [];
    for (const journal of (state.journals || [])) {
        if (journal.status === 'draft' || journal.status === 'void') continue;
        const day = String(journal.date || '').slice(0, 10);
        if (from && day < String(from).slice(0, 10)) continue;
        if (to && day > String(to).slice(0, 10)) continue;
        if (account.branchId && journal.branchId !== account.branchId) continue;
        for (const line of journal.lines || []) {
            if (String(line.account) !== String(account.glAccount)) continue;
            rows.push({
                id: `${journal.id}:${line.account}:${rows.length}`,
                date: day, journalId: journal.id, memo: journal.memo || '',
                refType: journal.refType || 'manual', refId: journal.refId || null,
                debit: Number(line.debit) || 0, credit: Number(line.credit) || 0,
                costCenterId: line.costCenterId || journal.costCenterId || null
            });
        }
    }
    rows.sort((a, b) => a.date.localeCompare(b.date) || a.journalId.localeCompare(b.journalId));
    let balance = 0;
    return rows.map(row => {
        balance += row.debit - row.credit;
        return { ...row, balance };
    });
}

export function financialAccountStatement(state = {}, account = {}, { from = null, to = null } = {}) {
    const opening = from ? financialAccountBalance(state, account, { to: dayKey(addDays(new Date(`${String(from).slice(0, 10)}T12:00:00`), -1)) }) : 0;
    const ledger = financialAccountLedger(state, account, { from, to });
    let running = opening;
    const rows = ledger.map(row => {
        running += row.debit - row.credit;
        return { ...row, balance: running };
    });
    const totalIn = rows.reduce((total, row) => total + row.debit, 0);
    const totalOut = rows.reduce((total, row) => total + row.credit, 0);
    return {
        account, from, to, opening,
        rows,
        totalIn, totalOut,
        closing: opening + totalIn - totalOut,
        pending: financialAccountPending(state, account)
    };
}

function financeClone(state) {
    return {
        ...state,
        financialAccounts: financialAccountsOf(state).map(account => ({ ...account, history: (account.history || []).map(entry => ({ ...entry })) })),
        financialTransfers: (state.financialTransfers || []).map(transfer => ({ ...transfer, history: (transfer.history || []).map(entry => ({ ...entry })) })),
        journals: [...(state.journals || [])],
        counters: { ...(state.counters || {}) },
        accounts: [...(state.accounts || [])],
        auditLog: [...(state.auditLog || [])]
    };
}

function audit(next, { action, entity, entityId, by, detail }) {
    next.auditLog.unshift({ id: newId('log'), at: new Date().toISOString(), action, entity, entityId: entityId || null, by: by || 'system', detail: detail || '' });
    if (next.auditLog.length > 800) next.auditLog.length = 800;
}

function nextJournal(next, { date, memo, lines, refType, refId, branchId, by }) {
    next.counters.journal = (next.counters.journal || 0) + 1;
    const journal = createJournal({ date, memo, lines, refType, refId, branchId, createdBy: by });
    journal.id = sequenceRef('JV', next.counters.journal, Number(String(journal.date).slice(0, 4)));
    next.journals.push(journal);
    return journal;
}

function activeAccount(state, id) {
    const account = financialAccountById(state, id);
    if (!account) throw new Error('الحساب المالي غير موجود');
    if (account.active === false) throw new Error(`الحساب ${account.name} معطّل — لا يمكن استخدامه في عملية جديدة`);
    if (!(state.accounts || []).some(gl => gl.code === account.glAccount)) throw new Error('الحساب المحاسبي المرتبط غير موجود');
    return account;
}

export function createFinancialAccount(state, {
    name, code = '', kind = 'cash', glAccount, glAccountName = '', currency = null,
    branchId = null, openingBalance = 0, notes = '', provider = '', accountRef = '', by = 'manager'
} = {}) {
    if (String(name || '').trim().length < 2) throw new Error('اسم الحساب المالي مطلوب');
    if (!FIN_ACCOUNT_KINDS[kind]) throw new Error('نوع الحساب المالي غير مدعوم');
    if (branchId && !(state.branches || []).some(branch => branch.id === branchId)) throw new Error('الفرع غير موجود');
    const next = financeClone(state);
    let gl = String(glAccount || '').trim();
    if (!gl) throw new Error('الحساب المحاسبي المرتبط مطلوب');
    let glDef = next.accounts.find(account => account.code === gl);
    if (!glDef) {
        if (String(glAccountName || '').trim().length < 2) throw new Error('الحساب المحاسبي غير موجود — أدخل اسم حساب فرعي لإنشائه');
        if (!/^[0-9]{4,8}$/.test(gl)) throw new Error('رمز الحساب المحاسبي يجب أن يكون رقماً من 4–8 خانات');
        if (next.accounts.some(account => account.code === gl)) throw new Error('رمز الحساب مستخدم مسبقاً');
        glDef = { id: `gl_${gl}`, code: gl, name: String(glAccountName).trim(), type: 'asset', normal: 'debit', system: false, active: true };
        next.accounts.push(glDef);
    }
    if (glDef.type !== 'asset' && !['commission', 'other'].includes(kind)) {
        throw new Error('حسابات الصناديق/البنوك/المحافظ يجب أن ترتبط بحساب أصول');
    }
    if (financialAccountsOf(next).some(account => String(account.glAccount) === gl)) throw new Error('الحساب المحاسبي مرتبط مسبقاً بحساب مالي آخر');
    const cleanCode = String(code || name).trim().toUpperCase().replace(/[^A-Z0-9_-]+/g, '-').slice(0, 30) || `FA-${next.financialAccounts.length + 1}`;
    if (financialAccountsOf(next).some(account => account.code === cleanCode)) throw new Error('الرقم المرجعي للحساب مستخدم مسبقاً');
    const value = Math.max(0, Math.round(Number(openingBalance) || 0));
    const account = {
        id: `fa_${newId('')}`.slice(0, 18), code: cleanCode, name: String(name).trim().slice(0, 120),
        kind, glAccount: gl, currency: currency || state.settings?.currency || state.tenant?.currency || 'ILS',
        branchId: branchId || null, openingBalance: value, active: true,
        provider: String(provider || '').slice(0, 80), accountRef: String(accountRef || '').slice(0, 100),
        notes: String(notes || '').slice(0, 500), system: false,
        createdAt: new Date().toISOString(), createdBy: by, history: []
    };
    if (value > 0) {
        assertFinancialPeriodOpen(next, new Date(), 'لا يمكن إنشاء رصيد افتتاحي في فترة مالية مقفلة');
        const journal = nextJournal(next, {
            date: new Date(), memo: `رصيد افتتاحي — ${account.name}`,
            lines: [
                { account: gl, debit: value, credit: 0, memo: 'رصيد افتتاحي' },
                { account: ACCOUNTS.EQUITY, debit: 0, credit: value, memo: 'رصيد افتتاحي — حقوق ملكية' }
            ],
            refType: 'financial_account_opening', refId: account.id, branchId: account.branchId, by
        });
        account.openingJournalId = journal.id;
    }
    account.history.push({ id: newId('fah'), action: 'account.create', by, at: account.createdAt, detail: `${account.code} • ${account.name}` });
    next.financialAccounts = [...financialAccountsOf(next), account];
    audit(next, { action: 'finance.account.create', entity: 'financialAccount', entityId: account.id, by, detail: `${account.code} • ${account.name}` });
    return { state: next, account };
}

export function updateFinancialAccount(state, accountId, changes = {}) {
    const next = financeClone(state);
    const account = financialAccountById(next, accountId);
    if (!account) throw new Error('الحساب المالي غير موجود');
    const hasMovements = accountHasMovements(next, account);
    const gl = changes.glAccount !== undefined ? String(changes.glAccount) : account.glAccount;
    if (gl !== account.glAccount && hasMovements) throw new Error('لا يمكن تغيير الحساب المحاسبي بعد وجود حركات');
    if (gl !== account.glAccount && !(next.accounts || []).some(item => item.code === gl)) throw new Error('الحساب المحاسبي غير موجود');
    if (gl !== account.glAccount && financialAccountsOf(next).some(item => item.id !== account.id && item.glAccount === gl)) throw new Error('الحساب المحاسبي مرتبط مسبقاً');
    const code = changes.code !== undefined ? String(changes.code).trim().toUpperCase() : account.code;
    if (!code) throw new Error('الرقم المرجعي مطلوب');
    if (financialAccountsOf(next).some(item => item.id !== account.id && item.code === code)) throw new Error('الرقم المرجعي مستخدم مسبقاً');
    const name = changes.name !== undefined ? String(changes.name).trim() : account.name;
    if (name.length < 2) throw new Error('اسم الحساب المالي مطلوب');
    const branchId = changes.branchId === undefined ? account.branchId : (changes.branchId || null);
    if (branchId && !(next.branches || []).some(branch => branch.id === branchId)) throw new Error('الفرع غير موجود');
    if (branchId !== account.branchId && hasMovements) throw new Error('لا يمكن تغيير الفرع بعد وجود حركات');
    const updated = {
        ...account, code, name, glAccount: gl, branchId,
        kind: changes.kind && FIN_ACCOUNT_KINDS[changes.kind] ? changes.kind : account.kind,
        currency: changes.currency || account.currency,
        notes: changes.notes !== undefined ? String(changes.notes).slice(0, 500) : account.notes,
        provider: changes.provider !== undefined ? String(changes.provider).slice(0, 80) : account.provider,
        accountRef: changes.accountRef !== undefined ? String(changes.accountRef).slice(0, 100) : account.accountRef,
        updatedAt: new Date().toISOString(),
        history: [...(account.history || []), { id: newId('fah'), action: 'account.update', by: changes.by || 'manager', at: new Date().toISOString(), detail: `${code} • ${name}` }]
    };
    next.financialAccounts = financialAccountsOf(next).map(item => item.id === accountId ? updated : item);
    audit(next, { action: 'finance.account.update', entity: 'financialAccount', entityId: accountId, by: changes.by || 'manager', detail: updated.name });
    return { state: next, account: updated };
}

export function toggleFinancialAccount(state, accountId, { by = 'manager', active = null } = {}) {
    const next = financeClone(state);
    const account = financialAccountById(next, accountId);
    if (!account) throw new Error('الحساب المالي غير موجود');
    const nextActive = active === null ? account.active === false : Boolean(active);
    const updated = {
        ...account, active: nextActive, updatedAt: new Date().toISOString(),
        history: [...(account.history || []), { id: newId('fah'), action: nextActive ? 'account.activate' : 'account.deactivate', by, at: new Date().toISOString(), detail: account.code }]
    };
    next.financialAccounts = financialAccountsOf(next).map(item => item.id === accountId ? updated : item);
    audit(next, { action: nextActive ? 'finance.account.activate' : 'finance.account.deactivate', entity: 'financialAccount', entityId: accountId, by, detail: account.name });
    return { state: next, account: updated };
}

function transferNumber(next, date) {
    const existing = (next.financialTransfers || [])
        .map(transfer => Number(String(transfer.number || '').split('-').pop()))
        .filter(Number.isFinite);
    const seq = Math.max(Number(next.counters.transfer) || 0, ...existing) + 1;
    next.counters.transfer = seq;
    return sequenceRef('TRF', seq, Number(String(date).slice(0, 4)));
}

function transferHistory(transfer, action, by, detail = '') {
    transfer.history = [...(transfer.history || []), { id: newId('th'), action, by, at: new Date().toISOString(), detail }];
    transfer.updatedAt = new Date().toISOString();
}

function validateTransferAccounts(from, to, amount, fee) {
    if (from.id === to.id) throw new Error('لا يمكن التحويل إلى نفس الحساب');
    if (from.currency !== to.currency) throw new Error('لا يمكن التحويل بين عملتين مختلفتين');
    const available = 0;
    return Math.round(Number(amount) || 0) + Math.round(Number(fee) || 0);
}

export function createTransfer(state, {
    fromAccountId, toAccountId, amount = 0, fee = 0, date = null,
    reference = '', reason = '', notes = '', status = 'posted', by = 'cashier',
    token = null, fingerprint = null, kind = 'transfer'
} = {}) {
    const next = financeClone(state);
    if (token && (next.financialTransfers || []).some(transfer => transfer.token === token)) {
        const existing = next.financialTransfers.find(transfer => transfer.token === token);
        return { state, transfer: existing, duplicate: true, journal: next.journals.find(journal => journal.id === existing.journalId) || null };
    }
    const from = activeAccount(next, fromAccountId);
    const to = activeAccount(next, toAccountId);
    const value = Math.max(0, Math.round(Number(amount) || 0));
    const feeValue = Math.max(0, Math.round(Number(fee) || 0));
    if (!value) throw new Error('مبلغ التحويل غير صالح');
    if (value > 100_000_000 || feeValue > 100_000_000) throw new Error('مبلغ التحويل كبير جداً');
    if (from.id === to.id) throw new Error('لا يمكن التحويل إلى نفس الحساب');
    if (from.currency !== to.currency) throw new Error('لا يمكن التحويل بين عملتين مختلفتين');
    const day = date ? String(date).slice(0, 10) : dayKey(new Date());
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('تاريخ التحويل غير صالح');
    assertFinancialPeriodOpen(next, new Date(`${day}T12:00:00`), 'لا يمكن تسجيل تحويل في فترة مالية مقفلة');
    const total = value + feeValue;
    if (financialAccountBalance(next, from) < total) throw new Error('رصيد الحساب المصدر لا يكفي للتحويل والعمولة');
    if (!['posted', 'pending', 'in_settlement'].includes(status)) throw new Error('حالة التحويل الابتدائية غير مدعومة');
    const transfer = {
        id: newId('trf'), number: transferNumber(next, day), kind,
        fromAccountId: from.id, toAccountId: to.id,
        fromAccountName: from.name, toAccountName: to.name,
        amount: value, fee: feeValue, total,
        currency: from.currency, date: day,
        branchId: from.branchId || to.branchId || null,
        reference: String(reference || '').slice(0, 80) || null,
        reason: String(reason || '').slice(0, 240), notes: String(notes || '').slice(0, 500),
        status, createdBy: by, approvedBy: null, cancelledBy: null,
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
        journalId: null, pendingJournalId: null, reversalJournalId: null,
        history: [], token: token || null, fingerprint: fingerprint || null
    };
    let journal = null;
    if (status === 'pending' || status === 'in_settlement') {
        journal = nextJournal(next, {
            date: new Date(`${day}T12:00:00`), memo: `تحويل معلق ${transfer.number} — ${from.name} → ${to.name}`,
            lines: [
                { account: ACCOUNTS.TRANSIT, debit: value, credit: 0, memo: 'مبلغ في حساب التحويلات المعلقة' },
                ...(feeValue ? [{ account: ACCOUNTS.PAYMENT_FEES, debit: feeValue, credit: 0, memo: 'عمولة تحويل' }] : []),
                { account: from.glAccount, debit: 0, credit: total, memo: 'خصم من الحساب المصدر' }
            ],
            refType: 'financial_transfer_pending', refId: transfer.id, branchId: from.branchId || to.branchId || null, by
        });
        transfer.pendingJournalId = journal.id;
    } else {
        journal = nextJournal(next, {
            date: new Date(`${day}T12:00:00`), memo: `تحويل ${transfer.number} — ${from.name} → ${to.name}`,
            lines: [
                { account: to.glAccount, debit: value, credit: 0, memo: 'استلام تحويل' },
                ...(feeValue ? [{ account: ACCOUNTS.PAYMENT_FEES, debit: feeValue, credit: 0, memo: 'عمولة تحويل' }] : []),
                { account: from.glAccount, debit: 0, credit: total, memo: 'تحويل صادر' }
            ],
            refType: 'financial_transfer', refId: transfer.id, branchId: from.branchId || to.branchId || null, by
        });
        transfer.journalId = journal.id;
    }
    transferHistory(transfer, 'transfer.create', by, `${value} • ${from.name} → ${to.name}`);
    next.financialTransfers = [transfer, ...(next.financialTransfers || [])];
    audit(next, { action: 'finance.transfer.create', entity: 'financialTransfer', entityId: transfer.id, by, detail: `${transfer.number} • ${value}` });
    return { state: next, transfer, journal, duplicate: false };
}

export function approveTransfer(state, transferId, { by = 'manager', token = null } = {}) {
    const next = financeClone(state);
    const transfer = (next.financialTransfers || []).find(item => item.id === transferId);
    if (!transfer) throw new Error('التحويل غير موجود');
    if (!['pending', 'in_settlement'].includes(transfer.status)) throw new Error('لا يمكن اعتماد تحويل غير معلّق');
    if (token && transfer.approveToken === token) return { state, transfer, duplicate: true };
    assertFinancialPeriodOpen(next, new Date(`${transfer.date}T12:00:00`), 'لا يمكن اعتماد تحويل في فترة مالية مقفلة');
    const to = activeAccount(next, transfer.toAccountId);
    const journal = nextJournal(next, {
        date: new Date(`${transfer.date}T12:00:00`), memo: `اعتماد تحويل ${transfer.number} — ${transfer.fromAccountName} → ${transfer.toAccountName}`,
        lines: [
            { account: to.glAccount, debit: transfer.amount, credit: 0, memo: 'استلام تحويل' },
            { account: ACCOUNTS.TRANSIT, debit: 0, credit: transfer.amount, memo: 'تخليص حساب التحويلات المعلقة' }
        ],
        refType: 'financial_transfer', refId: transfer.id, branchId: to.branchId || null, by
    });
    transfer.status = 'posted';
    transfer.journalId = journal.id;
    transfer.approvedBy = by;
    transfer.approvedAt = new Date().toISOString();
    transfer.approveToken = token || null;
    transferHistory(transfer, 'transfer.approve', by, journal.id);
    audit(next, { action: 'finance.transfer.approve', entity: 'financialTransfer', entityId: transfer.id, by, detail: transfer.number });
    return { state: next, transfer, journal, duplicate: false };
}

function reverseTransferJournal(next, transfer, { by, reason, status }) {
    const source = financialAccountById(next, transfer.fromAccountId);
    const target = transfer.toAccountId ? financialAccountById(next, transfer.toAccountId) : null;
    if (!source) throw new Error('الحساب المصدر غير موجود');
    const original = next.journals.find(journal => journal.id === (transfer.journalId || transfer.pendingJournalId));
    if (!original) throw new Error('قيد التحويل غير موجود — تعذر العكس');
    const lines = (original.lines || []).map(line => ({
        account: line.account,
        debit: line.credit,
        credit: line.debit,
        memo: `عكس: ${line.memo || ''}`.slice(0, 160)
    }));
    next.counters.journal = (next.counters.journal || 0) + 1;
    const journal = createJournal({
        date: new Date(`${transfer.date}T12:00:00`),
        memo: `${status === 'failed' ? 'فشل' : 'إلغاء'} تحويل ${transfer.number} — ${reason || 'بدون سبب'}`,
        lines, refType: `financial_transfer_${status}`, refId: transfer.id,
        branchId: source.branchId || null, createdBy: by
    });
    journal.id = sequenceRef('JV', next.counters.journal, Number(String(transfer.date).slice(0, 4)));
    next.journals.push(journal);
    transfer.reversalJournalId = journal.id;
    transfer.status = status;
    transfer.cancelledBy = by;
    transfer.cancelledAt = new Date().toISOString();
    transfer.cancelReason = String(reason || '').slice(0, 500);
    transferHistory(transfer, status === 'failed' ? 'transfer.fail' : 'transfer.cancel', by, journal.id);
    audit(next, { action: status === 'failed' ? 'finance.transfer.fail' : 'finance.transfer.cancel', entity: 'financialTransfer', entityId: transfer.id, by, detail: transfer.number });
    return { state: next, transfer, journal };
}

export function cancelTransfer(state, transferId, { by = 'manager', reason = '', status = 'cancelled' } = {}) {
    const next = financeClone(state);
    const transfer = (next.financialTransfers || []).find(item => item.id === transferId);
    if (!transfer) throw new Error('التحويل غير موجود');
    if (!['pending', 'in_settlement', 'posted'].includes(transfer.status)) throw new Error('التحويل ملغى/فاشل مسبقاً');
    if (transfer.status === 'posted' && String(reason || '').trim().length < 5) throw new Error('إلغاء تحويل مؤكد يحتاج سبباً موثقاً');
    assertFinancialPeriodOpen(next, new Date(`${transfer.date}T12:00:00`), 'لا يمكن إلغاء تحويل في فترة مالية مقفلة');
    return reverseTransferJournal(next, transfer, { by, reason, status });
}

export function recordWalletFee(state, accountId, { amount = 0, date = null, notes = '', by = 'cashier', token = null } = {}) {
    const next = financeClone(state);
    const account = activeAccount(next, accountId);
    if (account.kind !== 'wallet') throw new Error('الحساب ليس محفظة إلكترونية');
    const value = Math.max(0, Math.round(Number(amount) || 0));
    if (!value) throw new Error('قيمة العمولة غير صالحة');
    if (token && (next.financialTransfers || []).some(transfer => transfer.token === token)) {
        return { state, transfer: next.financialTransfers.find(transfer => transfer.token === token), duplicate: true };
    }
    const day = date ? String(date).slice(0, 10) : dayKey(new Date());
    assertFinancialPeriodOpen(next, new Date(`${day}T12:00:00`), 'لا يمكن تسجيل عمولة في فترة مالية مقفلة');
    if (financialAccountBalance(next, account) < value) throw new Error('رصيد المحفظة لا يكفي لتسجيل العمولة');
    const transfer = {
        id: newId('wf'), number: transferNumber(next, day), kind: 'wallet_fee',
        fromAccountId: account.id, toAccountId: null, fromAccountName: account.name, toAccountName: null,
        amount: value, fee: 0, total: value, currency: account.currency, date: day,
        branchId: account.branchId || null,
        reference: null, reason: 'عمولة/رسوم محفظة', notes: String(notes || '').slice(0, 500),
        status: 'posted', createdBy: by, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
        history: [], token: token || null
    };
    const journal = nextJournal(next, {
        date: new Date(`${day}T12:00:00`), memo: `عمولة محفظة ${account.name}${notes ? ` — ${notes}` : ''}`,
        lines: [
            { account: ACCOUNTS.PAYMENT_FEES, debit: value, credit: 0, memo: 'عمولة محفظة' },
            { account: account.glAccount, debit: 0, credit: value, memo: 'خصم عمولة من المحفظة' }
        ],
        refType: 'wallet_fee', refId: transfer.id, branchId: account.branchId || null, by
    });
    transfer.journalId = journal.id;
    transferHistory(transfer, 'wallet.fee', by, `${value} • ${account.name}`);
    next.financialTransfers = [transfer, ...(next.financialTransfers || [])];
    audit(next, { action: 'finance.wallet.fee', entity: 'financialTransfer', entityId: transfer.id, by, detail: account.name });
    return { state: next, transfer, journal, duplicate: false };
}

export function transferReport(state = {}, { from = null, to = null, branchId = null } = {}) {
    const rows = (state.financialTransfers || []).filter(transfer => {
        const day = String(transfer.date || '').slice(0, 10);
        if (from && day < String(from).slice(0, 10)) return false;
        if (to && day > String(to).slice(0, 10)) return false;
        if (branchId && transfer.branchId && transfer.branchId !== branchId) return false;
        return true;
    });
    const byStatus = {};
    for (const transfer of rows) byStatus[transfer.status] = (byStatus[transfer.status] || 0) + 1;
    return {
        rows,
        byStatus,
        totals: {
            count: rows.length,
            posted: rows.filter(row => row.status === 'posted').reduce((total, row) => total + row.amount, 0),
            pending: rows.filter(row => ['pending', 'in_settlement'].includes(row.status)).reduce((total, row) => total + row.amount, 0),
            fees: rows.filter(row => row.status === 'posted').reduce((total, row) => total + (row.fee || 0), 0),
            cancelled: rows.filter(row => ['cancelled', 'failed'].includes(row.status)).length
        }
    };
}

export function financialAccountsOverview(state = {}) {
    const accounts = financialAccountsOf(state).map(account => ({
        ...account,
        balance: financialAccountBalance(state, account),
        pending: financialAccountPending(state, account),
        glName: (state.accounts || []).find(gl => gl.code === account.glAccount)?.name || account.glAccount
    }));
    return {
        accounts,
        totals: {
            cash: accounts.filter(account => account.kind === 'cash').reduce((total, account) => total + account.balance, 0),
            bank: accounts.filter(account => account.kind === 'bank').reduce((total, account) => total + account.balance, 0),
            wallet: accounts.filter(account => account.kind === 'wallet').reduce((total, account) => total + account.balance, 0),
            settlement: accounts.filter(account => account.kind === 'settlement').reduce((total, account) => total + account.balance, 0),
            total: accounts.filter(account => account.active !== false).reduce((total, account) => total + account.balance, 0),
            pending: accounts.reduce((total, account) => total + account.pending, 0)
        }
    };
}

export function financeSummary(state = {}, period = {}) {
    const overview = financialAccountsOverview(state);
    const transfers = transferReport(state, period);
    const reconciliations = (state.reconciliations || []).filter(record => record.status !== 'closed');
    const periods = (state.financialPeriods || []).filter(record => record.status === 'closed');
    const costCenters = (state.costCenters || []).filter(center => center.active !== false);
    return {
        ...overview,
        transfers,
        pendingTransfers: transfers.rows.filter(transfer => transfer.status === 'pending').length,
        openReconciliations: reconciliations.length,
        closedPeriods: periods.length,
        activeCostCenters: costCenters.length
    };
}

export function accountKindLabel(kind) {
    return FIN_ACCOUNT_KINDS[kind] || kind;
}
