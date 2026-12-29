// ============================================================
//  المطابقة البنكية/المحفظية — استيراد كشف، معاينة، مطابقة، فروقات
//  لا قيد تلقائي من فرق: كل تسوية مالية تحتاج إجراءً صريحاً.
// ============================================================
import { dayKey } from '../core/dates.js';
import { newId, sequenceRef } from '../core/id.js';
import { ACCOUNTS } from './coa.js';
import { createJournal } from './ledger.js';
import { financialAccountBalance, financialAccountById } from './financial-accounts.js';
import { assertFinancialPeriodOpen } from './periods.js';

export const RECONCILIATION_STATUS = Object.freeze({
    draft: 'مسودة',
    in_progress: 'قيد المطابقة',
    closed: 'مقفلة'
});

export const VARIANCE_TYPES = Object.freeze({
    internal_only: 'حركة داخلية غير موجودة في الكشف',
    external_only: 'حركة في الكشف غير مسجلة داخلياً',
    amount_diff: 'فرق مبلغ',
    date_diff: 'فرق تاريخ',
    bank_fee: 'عمولة بنكية غير مسجلة',
    pending_deposit: 'إيداع معلّق',
    in_settlement: 'قيد التسوية',
    write_off: 'فرق موثّق تمت تسويته'
});

const HEADER_ALIASES = {
    date: ['date', 'transaction date', 'التاريخ', 'تاريخ', 'تاريخ الحركة'],
    description: ['description', 'details', 'memo', 'البيان', 'الوصف', 'التفاصيل', 'شرح'],
    amount: ['amount', 'value', 'المبلغ', 'القيمة'],
    debit: ['debit', 'مدين', 'خصم'],
    credit: ['credit', 'دائن', 'إيداع'],
    direction: ['direction', 'dr/cr', 'dr', 'cr', 'الاتجاه', 'نوع الحركة'],
    balance: ['balance', 'running balance', 'الرصيد'],
    ref: ['ref', 'reference', 'رقم المرجع', 'المرجع'],
    externalId: ['externalid', 'external id', 'transaction id', 'id', 'معرف', 'رقم العملية']
};

function normalizeHeader(value) {
    return String(value || '').trim().toLowerCase().replace(/[_\s]+/g, ' ').replace(/[^\p{L}\p{N} /]/gu, '');
}

function parseDecimal(value) {
    if (value === null || value === undefined || value === '') return null;
    const text = String(value).trim().replace(/[٬,\s]/g, '').replace(/[٠-٩]/g, digit => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)));
    if (!/^[-+]?\d+(\.\d+)?$/.test(text)) return null;
    return Math.round(Number(text) * 100);
}

function parseDay(value) {
    const text = String(value || '').trim();
    if (!text) return null;
    let match = text.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
    if (match) return `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`;
    match = text.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
    if (match) return `${match[3]}-${match[2].padStart(2, '0')}-${match[1].padStart(2, '0')}`;
    const parsed = new Date(text);
    return Number.isNaN(parsed.getTime()) ? null : dayKey(parsed);
}

function splitCsvLine(line, delimiter) {
    const cells = [];
    let cell = '';
    let quoted = false;
    for (let index = 0; index < line.length; index += 1) {
        const char = line[index];
        if (char === '"') {
            if (quoted && line[index + 1] === '"') { cell += '"'; index += 1; }
            else quoted = !quoted;
        } else if (char === delimiter && !quoted) {
            cells.push(cell); cell = '';
        } else cell += char;
    }
    cells.push(cell);
    return cells.map(cell => cell.trim());
}

export function parseStatementCsv(text) {
    const lines = String(text || '').replace(/\r/g, '').split('\n').filter(line => line.trim());
    if (lines.length < 2) throw new Error('ملف الكشف فارغ أو بلا صفوف');
    const delimiter = (lines[0].match(/\t/g) || []).length >= (lines[0].match(/,/g) || []).length ? '\t' : (lines[0].includes(';') && !lines[0].includes(',') ? ';' : ',');
    const headers = splitCsvLine(lines[0], delimiter).map(normalizeHeader);
    const mapping = {};
    for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
        const index = headers.findIndex(header => aliases.some(alias => header === normalizeHeader(alias)));
        if (index >= 0) mapping[field] = index;
    }
    if (mapping.date === undefined || (mapping.amount === undefined && mapping.debit === undefined && mapping.credit === undefined)) {
        throw new Error('تعذر التعرف على أعمدة التاريخ والمبلغ — استخدم CSV بأعمدة date/amount أو التاريخ/المبلغ');
    }
    const rows = [];
    const errors = [];
    lines.slice(1).forEach((line, index) => {
        const cells = splitCsvLine(line, delimiter);
        const day = parseDay(cells[mapping.date]);
        if (!day) { errors.push({ line: index + 2, error: 'تاريخ غير صالح' }); return; }
        let amount = mapping.amount !== undefined ? parseDecimal(cells[mapping.amount]) : null;
        let direction = 'debit';
        if (mapping.direction !== undefined) {
            const raw = String(cells[mapping.direction] || '').trim().toLowerCase();
            direction = /^(cr|credit|دائن|إيداع|deposit)$/.test(raw) ? 'credit' : 'debit';
        }
        if (amount === null && mapping.debit !== undefined && parseDecimal(cells[mapping.debit])) {
            amount = Math.abs(parseDecimal(cells[mapping.debit]));
            direction = 'debit';
        }
        if (amount === null && mapping.credit !== undefined && parseDecimal(cells[mapping.credit])) {
            amount = Math.abs(parseDecimal(cells[mapping.credit]));
            direction = 'credit';
        }
        if (amount === null) { errors.push({ line: index + 2, error: 'مبلغ غير صالح' }); return; }
        if (amount < 0) { direction = direction === 'credit' ? 'debit' : 'credit'; amount = Math.abs(amount); }
        rows.push({
            id: newId('ext'), date: day,
            description: mapping.description !== undefined ? String(cells[mapping.description] || '').slice(0, 240) : '',
            amount, direction,
            balance: mapping.balance !== undefined ? parseDecimal(cells[mapping.balance]) : null,
            ref: mapping.ref !== undefined ? String(cells[mapping.ref] || '').slice(0, 80) : null,
            externalId: mapping.externalId !== undefined ? String(cells[mapping.externalId] || '').slice(0, 100) : null,
            status: 'unmatched', internalIds: [], matchType: null, difference: 0
        });
    });
    if (!rows.length) throw new Error('لم يتم استيراد أي صف صالح من الكشف');
    return { rows, errors };
}

export function internalMovements(state, account, from, to) {
    const rows = [];
    for (const journal of state.journals || []) {
        if (journal.status === 'draft' || journal.status === 'void') continue;
        const day = String(journal.date || '').slice(0, 10);
        if (from && day < String(from).slice(0, 10)) continue;
        if (to && day > String(to).slice(0, 10)) continue;
        if (account.branchId && journal.branchId !== account.branchId) continue;
        (journal.lines || []).forEach((line, index) => {
            if (String(line.account) !== String(account.glAccount)) return;
            const debit = Number(line.debit) || 0;
            const credit = Number(line.credit) || 0;
            if (!debit && !credit) return;
            rows.push({
                id: `${journal.id}:${index}`,
                journalId: journal.id, date: day,
                description: line.memo || journal.memo || '',
                amount: Math.max(debit, credit),
                direction: debit > 0 ? 'debit' : 'credit',
                ref: journal.id,
                refType: journal.refType || 'manual',
                status: 'unmatched'
            });
        });
    }
    return rows;
}

function daysBetween(a, b) {
    const first = new Date(`${a}T12:00:00`);
    const second = new Date(`${b}T12:00:00`);
    return Math.abs(Math.round((first - second) / 86400000));
}

export function autoMatchStatement(rows = [], internals = []) {
    const used = new Set();
    let autoMatched = 0;
    const nextRows = rows.map(row => {
        if (row.status !== 'unmatched') return row;
        const candidates = internals.filter(internal => !used.has(internal.id)
            && internal.direction === row.direction
            && internal.amount === row.amount
            && daysBetween(internal.date, row.date) <= 2
            && (!row.ref || !internal.ref || String(internal.ref) === String(row.ref)));
        if (!candidates.length) return row;
        candidates.sort((a, b) => daysBetween(a.date, row.date) - daysBetween(b.date, row.date));
        const chosen = candidates[0];
        used.add(chosen.id);
        autoMatched += 1;
        return { ...row, status: 'matched', internalIds: [chosen.id], matchType: 'auto', matchedAt: new Date().toISOString() };
    });
    return { rows: nextRows, autoMatched, used: [...used] };
}

export function buildReconciliation(state, {
    accountId, from = null, to = null, rows = [], csv = null, openingBalance = null,
    notes = '', by = 'accountant'
} = {}) {
    const account = financialAccountById(state, accountId);
    if (!account) throw new Error('الحساب المالي غير موجود');
    let externalRows = rows;
    let errors = [];
    if (csv) {
        const parsed = parseStatementCsv(csv);
        externalRows = [...(rows || []), ...parsed.rows];
        errors = parsed.errors;
    }
    if (!Array.isArray(externalRows) || !externalRows.length) throw new Error('أدخل صفوف الكشف أو ارفع ملف CSV');
    const normalized = externalRows.map(row => {
        const amount = Math.abs(Math.round(Number(row.amount) || 0));
        if (!amount) throw new Error('صف كشف بمبلغ صفر/غير صالح');
        return {
            id: row.id || newId('ext'),
            date: parseDay(row.date), description: String(row.description || '').slice(0, 240),
            amount,
            direction: row.direction === 'credit' ? 'credit' : 'debit',
            balance: row.balance === null || row.balance === undefined ? null : Math.round(Number(row.balance) * 100),
            ref: row.ref ? String(row.ref).slice(0, 80) : null,
            externalId: row.externalId ? String(row.externalId).slice(0, 100) : null,
            status: 'unmatched', internalIds: [], matchType: null, difference: 0
        };
    }).filter(row => row.date);
    const first = from || normalized.map(row => row.date).sort()[0];
    const last = to || normalized.map(row => row.date).sort().slice(-1)[0];
    const internals = internalMovements(state, account, first, last);
    const matched = autoMatchStatement(normalized, internals);
    const statementOpening = openingBalance !== null && openingBalance !== undefined
        ? Math.round(Number(openingBalance) * 100)
        : financialAccountBalance(state, account, { to: dayKey(new Date(new Date(`${first}T12:00:00`).getTime() - 86400000)) });
    const record = {
        id: newId('rec'), accountId, accountName: account.name,
        from: first, to: last, openingBalance: statementOpening,
        rows: matched.rows, internals,
        status: 'in_progress', notes: String(notes || '').slice(0, 500),
        createdBy: by, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
        variances: [], closeReport: null, closedAt: null, closedBy: null,
        importErrors: errors
    };
    return { reconciliation: record, autoMatched: matched.autoMatched, internals };
}

export function reconciliationById(state, id) {
    return (state.reconciliations || []).find(record => record.id === id) || null;
}

export function saveReconciliation(state, record, { by = 'accountant' } = {}) {
    if (!record?.accountId) throw new Error('سجل المطابقة غير صالح');
    return {
        ...state,
        reconciliations: [record, ...(state.reconciliations || []).filter(item => item.id !== record.id)],
        auditLog: [{ id: newId('log'), at: new Date().toISOString(), action: 'finance.reconciliation.save', entity: 'reconciliation', entityId: record.id, by, detail: `${record.accountName} • ${record.from} → ${record.to}` }, ...(state.auditLog || [])]
    };
}

export function manualMatch(state, reconciliationId, externalRowId, { internalIds = [], by = 'accountant', reason = '', partial = false } = {}) {
    const record = reconciliationById(state, reconciliationId);
    if (!record) throw new Error('سجل المطابقة غير موجود');
    if (record.status === 'closed') throw new Error('المطابقة مقفلة');
    const row = record.rows.find(item => item.id === externalRowId);
    if (!row) throw new Error('صف الكشف غير موجود');
    const ids = [...new Set(internalIds)].filter(id => (record.internals || []).some(internal => internal.id === id));
    if (!ids.length) throw new Error('اختر حركة داخلية واحدة على الأقل');
    const assigned = new Set(record.rows.filter(item => item.id !== row.id).flatMap(item => item.internalIds || []));
    if (ids.some(id => assigned.has(id))) throw new Error('إحدى الحركات مرتبطة بصف آخر');
    const sum = ids.reduce((total, id) => total + (record.internals.find(internal => internal.id === id)?.amount || 0), 0);
    const difference = row.amount - sum;
    if (difference !== 0 && !partial) throw new Error('المبالغ لا تتطابق — استخدم مطابقة جزئية موثقة');
    const updated = {
        ...record,
        rows: record.rows.map(item => item.id === row.id ? {
            ...item, internalIds: ids, difference,
            status: difference === 0 ? 'matched' : 'partial',
            matchType: 'manual', matchReason: String(reason || '').slice(0, 300),
            matchedBy: by, matchedAt: new Date().toISOString()
        } : item),
        updatedAt: new Date().toISOString()
    };
    return saveReconciliation(state, updated, { by });
}

export function unmatch(state, reconciliationId, externalRowId, { by = 'accountant', reason = '' } = {}) {
    const record = reconciliationById(state, reconciliationId);
    if (!record) throw new Error('سجل المطابقة غير موجود');
    if (record.status === 'closed') throw new Error('المطابقة مقفلة');
    if (String(reason || '').trim().length < 5) throw new Error('فك المطابقة يحتاج سبباً موثقاً');
    const row = record.rows.find(item => item.id === externalRowId);
    if (!row) throw new Error('صف الكشف غير موجود');
    const updated = {
        ...record,
        rows: record.rows.map(item => item.id === row.id ? {
            ...item, status: 'unmatched', internalIds: [], matchType: null, difference: 0,
            unmatchReason: String(reason).slice(0, 300), unmatchedBy: by, unmatchedAt: new Date().toISOString()
        } : item),
        updatedAt: new Date().toISOString()
    };
    return saveReconciliation(state, updated, { by });
}

export function recordVariance(state, reconciliationId, {
    type = 'external_only', externalRowId = null, internalId = null, amount = 0,
    note = '', by = 'accountant', action = 'keep_pending', contraAccount = null,
    date = null, createJournalEntry = false
} = {}) {
    const record = reconciliationById(state, reconciliationId);
    if (!record) throw new Error('سجل المطابقة غير موجود');
    if (record.status === 'closed') throw new Error('المطابقة مقفلة');
    if (!VARIANCE_TYPES[type]) throw new Error('نوع الفرق غير مدعوم');
    if (String(note || '').trim().length < 5) throw new Error('توثيق الفرق يحتاج ملاحظة واضحة');
    const next = {
        ...state,
        reconciliations: (state.reconciliations || []).map(item => item.id === record.id ? JSON.parse(JSON.stringify(record)) : item),
        journals: [...(state.journals || [])], counters: { ...(state.counters || {}) }, auditLog: [...(state.auditLog || [])]
    };
    const current = reconciliationById(next, reconciliationId);
    const value = Math.abs(Math.round(Number(amount) || 0));
    const variance = {
        id: newId('var'), type, externalRowId, internalId, amount: value,
        note: String(note).slice(0, 500), action,
        status: action === 'keep_pending' ? 'pending' : 'resolved',
        by, at: new Date().toISOString(), journalId: null
    };
    if (createJournalEntry) {
        const account = financialAccountById(next, current.accountId);
        if (!account) throw new Error('الحساب المالي غير موجود');
        const day = date ? String(date).slice(0, 10) : dayKey(new Date());
        assertFinancialPeriodOpen(next, new Date(`${day}T12:00:00`), 'لا يمكن تسجيل تسوية فرق في فترة مقفلة');
        if (!value) throw new Error('مبلغ الفرق مطلوب لإنشاء قيد');
        const contra = String(contraAccount || (type === 'bank_fee' ? ACCOUNTS.PAYMENT_FEES : ''));
        if (!contra || !(next.accounts || []).some(item => item.code === contra)) throw new Error('اختر حساب الطرف المقابل للفرق — لا يُخترع تلقائياً');
        let lines;
        if (type === 'bank_fee' || (type === 'external_only' && current.rows.find(row => row.id === externalRowId)?.direction === 'credit')) {
            lines = [
                { account: contra, debit: value, credit: 0, memo: `تسوية فرق — ${VARIANCE_TYPES[type]}` },
                { account: account.glAccount, debit: 0, credit: value, memo: 'خصم من الكشف' }
            ];
        } else {
            lines = [
                { account: account.glAccount, debit: value, credit: 0, memo: `تسوية فرق — ${VARIANCE_TYPES[type]}` },
                { account: contra, debit: 0, credit: value, memo: 'تسوية فرق' }
            ];
        }
        next.counters.journal = (next.counters.journal || 0) + 1;
        const journal = createJournal({
            date: new Date(`${day}T12:00:00`), memo: `تسوية فرق مطابقة — ${account.name}`,
            lines, refType: 'reconciliation_adjustment', refId: variance.id,
            branchId: account.branchId || null, createdBy: by
        });
        journal.id = sequenceRef('JV', next.counters.journal, Number(day.slice(0, 4)));
        next.journals.push(journal);
        variance.journalId = journal.id;
        variance.contraAccount = contra;
    }
    // فرق جديد لنفس الصف يستبدل الفرق المعلّق السابق بدل أن يتركه مانعاً للإقفال.
    const priorVariances = (current.variances || []).map(item => (
        externalRowId && item.externalRowId === externalRowId && item.status === 'pending'
            ? { ...item, status: 'superseded', supersededBy: variance.id }
            : item
    ));
    current.variances = [...priorVariances, variance];
    if (externalRowId) {
        current.rows = current.rows.map(row => row.id === externalRowId ? {
            ...row, status: variance.status === 'resolved' ? 'resolved' : 'pending',
            varianceId: variance.id, difference: value
        } : row);
    }
    current.updatedAt = new Date().toISOString();
    next.auditLog.unshift({ id: newId('log'), at: new Date().toISOString(), action: 'finance.reconciliation.variance', entity: 'reconciliation', entityId: current.id, by, detail: `${type} • ${value}` });
    return { state: next, variance, reconciliation: current };
}

export function reconciliationReport(state, record) {
    if (!record) return null;
    const account = financialAccountById(state, record.accountId);
    const internal = record.internals || [];
    const matchedInternal = new Set(record.rows.flatMap(row => row.internalIds || []));
    const matchedRows = record.rows.filter(row => ['matched', 'resolved'].includes(row.status));
    const deposits = record.rows.filter(row => row.direction === 'debit').reduce((sum, row) => sum + row.amount, 0);
    const withdrawals = record.rows.filter(row => row.direction === 'credit').reduce((sum, row) => sum + row.amount, 0);
    const statementClosing = record.rows.reduce((total, row) => total + (row.direction === 'debit' ? row.amount : -row.amount), record.openingBalance || 0);
    const systemClosing = account ? financialAccountBalance(state, account, { to: record.to }) : 0;
    const systemOpening = account ? financialAccountBalance(state, account, { to: dayKey(new Date(new Date(`${record.from}T12:00:00`).getTime() - 86400000)) }) : 0;
    const differences = record.rows.filter(row => row.status !== 'matched' || Number(row.difference) !== 0);
    return {
        reconciliationId: record.id,
        account: account || { name: record.accountName, code: '—' },
        from: record.from, to: record.to,
        opening: record.openingBalance || 0,
        systemOpening,
        deposits, withdrawals,
        matchedCount: matchedRows.length,
        unmatchedCount: record.rows.length - matchedRows.length,
        internalOnly: internal.filter(row => !matchedInternal.has(row.id)).length,
        externalOnly: record.rows.filter(row => !(row.internalIds || []).length).length,
        differences: differences.length,
        variances: record.variances || [],
        statementClosing, systemClosing,
        finalDifference: systemClosing - statementClosing,
        canClose: record.rows.every(row => ['matched', 'resolved'].includes(row.status))
            && (record.variances || []).every(variance => ['resolved', 'superseded'].includes(variance.status))
    };
}

export function closeReconciliation(state, reconciliationId, { by = 'accountant', notes = '' } = {}) {
    const record = reconciliationById(state, reconciliationId);
    if (!record) throw new Error('سجل المطابقة غير موجود');
    if (record.status === 'closed') throw new Error('المطابقة مقفلة مسبقاً');
    const report = reconciliationReport(state, record);
    if (!report.canClose) throw new Error('لا يمكن إقفال المطابقة قبل حل كل الصفوف والفروقات');
    const updated = {
        ...record, status: 'closed', closedAt: new Date().toISOString(), closedBy: by,
        closeReport: report, notes: notes ? String(notes).slice(0, 500) : record.notes,
        updatedAt: new Date().toISOString()
    };
    return saveReconciliation(state, updated, { by });
}

export function unmatchedReport(state, { accountId = null, from = null, to = null } = {}) {
    const records = (state.reconciliations || []).filter(record => record.status !== 'closed'
        && (!accountId || record.accountId === accountId)
        && (!from || record.to >= String(from).slice(0, 10))
        && (!to || record.from <= String(to).slice(0, 10)));
    const rows = [];
    for (const record of records) {
        for (const row of record.rows || []) {
            if (!['matched', 'resolved'].includes(row.status)) rows.push({ ...row, source: 'external', reconciliationId: record.id, accountName: record.accountName });
        }
        const matchedInternal = new Set((record.rows || []).flatMap(row => row.internalIds || []));
        for (const internal of record.internals || []) {
            if (!matchedInternal.has(internal.id)) {
                rows.push({
                    ...internal, source: 'internal', amount: internal.amount,
                    status: 'unmatched', reconciliationId: record.id, accountName: record.accountName
                });
            }
        }
    }
    return rows;
}
