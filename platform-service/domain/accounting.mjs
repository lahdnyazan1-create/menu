// ============================================================
//  Lamsa — القيود والميزان على السيرفر (M1.7)
//  القيد اليدوي يجب أن يكون متوازناً؛ الميزان يُبنى من SQLite.
// ============================================================

import { DEFAULT_COA } from '../../js/ops/domain/coa.js';

export const JOURNAL_PAGE_MAX = 200;

export function accountIds(state = {}) {
    const ids = new Set(DEFAULT_COA.map(account => String(account.code)));
    for (const account of state.accounts || []) {
        if (account?.code) ids.add(String(account.code));
        else if (account?.id) ids.add(String(account.id));
    }
    return ids;
}

export function validateJournalInput(state, body = {}) {
    const lines = body.lines;
    if (!Array.isArray(lines) || !lines.length) {
        throw Object.assign(new Error('سطور القيد مطلوبة'), { status: 400, code: 'INVALID_LINES' });
    }
    if (lines.length > 100) {
        throw Object.assign(new Error('حد سطور القيد 100'), { status: 400, code: 'TOO_MANY_LINES' });
    }
    const known = accountIds(state);
    let debit = 0;
    let credit = 0;
    const clean = lines.map((line, index) => {
        const account = String(line?.account || '').trim();
        if (!account || !known.has(account)) {
            throw Object.assign(new Error(`حساب غير معروف في السطر ${index + 1}`), { status: 400, code: 'UNKNOWN_ACCOUNT' });
        }
        const d = Number(line?.debit || 0);
        const c = Number(line?.credit || 0);
        if (!Number.isInteger(d) || !Number.isInteger(c) || d < 0 || c < 0 || d > 100_000_000 || c > 100_000_000) {
            throw Object.assign(new Error(`مبالغ غير صالحة في السطر ${index + 1}`), { status: 400, code: 'INVALID_AMOUNT' });
        }
        if ((d > 0 && c > 0) || (d === 0 && c === 0)) {
            throw Object.assign(new Error(`سطر يجب أن يكون مديناً أو دائناً فقط: ${index + 1}`), { status: 400, code: 'INVALID_LINE' });
        }
        debit += d;
        credit += c;
        return { account, debit: d, credit: c, memo: String(line?.memo || '').slice(0, 200), branchId: line?.branchId || null, costCenterId: line?.costCenterId ? String(line.costCenterId).slice(0, 80) : null };
    });
    if (debit !== credit) {
        throw Object.assign(new Error('القيد غير متوازن'), { status: 422, code: 'UNBALANCED_JOURNAL', debit, credit });
    }
    if (debit === 0) {
        throw Object.assign(new Error('قيد صفري غير مسموح'), { status: 400, code: 'EMPTY_JOURNAL' });
    }
    const date = body.date ? String(body.date).slice(0, 10) : new Date().toISOString().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        throw Object.assign(new Error('تاريخ القيد غير صالح'), { status: 400, code: 'INVALID_DATE' });
    }
    return {
        date,
        memo: String(body.memo || '').slice(0, 300),
        branchId: body.branchId ? String(body.branchId) : null,
        lines: clean,
        debit,
        credit
    };
}

export function journalList(state = {}, { branchId = null, from = null, to = null, limit = 50, cursor = 0 } = {}) {
    const size = Math.max(1, Math.min(JOURNAL_PAGE_MAX, Number(limit) || 50));
    const offset = Math.max(0, Number(cursor) || 0);
    const all = (state.journals || [])
        .filter(journal => (!branchId || journal.branchId === branchId)
            && (!from || String(journal.date || '') >= from)
            && (!to || String(journal.date || '') <= to))
        .slice()
        .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || String(b.id || '').localeCompare(String(a.id || '')));
    const page = all.slice(offset, offset + size);
    return {
        rows: page,
        total: all.length,
        hasMore: offset + size < all.length,
        nextCursor: offset + size < all.length ? offset + size : null
    };
}

export function trialBalance(state = {}, { branchId = null } = {}) {
    const totals = new Map();
    for (const journal of state.journals || []) {
        if (branchId && journal.branchId !== branchId) continue;
        for (const line of journal.lines || []) {
            const entry = totals.get(String(line.account)) || { account: String(line.account), debit: 0, credit: 0 };
            entry.debit += Number(line.debit) || 0;
            entry.credit += Number(line.credit) || 0;
            totals.set(entry.account, entry);
        }
    }
    const names = new Map(DEFAULT_COA.map(account => [String(account.code), account.name]));
    const rows = [...totals.values()]
        .map(entry => ({ ...entry, name: names.get(entry.account) || entry.account, balance: entry.debit - entry.credit }))
        .sort((a, b) => a.account.localeCompare(b.account));
    return {
        rows,
        debit: rows.reduce((sum, row) => sum + row.debit, 0),
        credit: rows.reduce((sum, row) => sum + row.credit, 0),
        balanced: rows.reduce((sum, row) => sum + row.debit, 0) === rows.reduce((sum, row) => sum + row.credit, 0)
    };
}
