// ============================================================
//  تقارير مالية موحّدة — تقرأ من القيود مرة واحدة، وتفصل التحويلات الداخلية
//  حتى لا تتكرر الحركة بين تقرير الحساب وتقرير التدفق النقدي.
// ============================================================
import { dayKey } from '../core/dates.js';
import { ACCOUNTS } from './coa.js';
import { financialAccountsOf, financialAccountStatement, financialAccountBalance, transferReport } from './financial-accounts.js';
import { costCenterReport } from './cost-centers.js';
import { reconciliationReport } from './reconciliation.js';
import { financialPeriodsOf } from './periods.js';

function inRange(day, from, to) {
    const value = String(day || '').slice(0, 10);
    return (!from || value >= String(from).slice(0, 10)) && (!to || value <= String(to).slice(0, 10));
}

export function journalRows(state, { from = null, to = null, branchId = null } = {}) {
    return (state.journals || []).filter(journal => journal.status !== 'draft' && journal.status !== 'void'
        && inRange(journal.date, from, to)
        && (!branchId || journal.branchId === branchId));
}

export function allAccountsStatement(state, { from = null, to = null, branchId = null, accountId = null } = {}) {
    const accounts = financialAccountsOf(state).filter(account => (!branchId || !account.branchId || account.branchId === branchId)
        && (!accountId || account.id === accountId));
    const rows = accounts.map(account => {
        const statement = financialAccountStatement(state, account, { from, to });
        return {
            accountId: account.id, code: account.code, name: account.name, kind: account.kind,
            glAccount: account.glAccount, currency: account.currency, active: account.active !== false,
            opening: statement.opening, totalIn: statement.totalIn, totalOut: statement.totalOut,
            closing: statement.closing, pending: statement.pending, movements: statement.rows.length
        };
    });
    return {
        rows,
        totals: {
            opening: rows.reduce((sum, row) => sum + row.opening, 0),
            in: rows.reduce((sum, row) => sum + row.totalIn, 0),
            out: rows.reduce((sum, row) => sum + row.totalOut, 0),
            closing: rows.reduce((sum, row) => sum + row.closing, 0)
        }
    };
}

export function cashFlowReport(state, { from = null, to = null, branchId = null, accountId = null } = {}) {
    const accounts = financialAccountsOf(state).filter(account => account.kind !== 'commission'
        && (!accountId || account.id === accountId));
    const glSet = new Set(accounts.map(account => String(account.glAccount)));
    const inflows = new Map();
    const outflows = new Map();
    let internalTransfers = 0;
    let openingAdjustments = 0;
    for (const journal of journalRows(state, { from, to, branchId })) {
        if (journal.refType === 'financial_transfer_pending' || journal.refType === 'financial_transfer') {
            internalTransfers += 1;
            continue;
        }
        for (const line of journal.lines || []) {
            if (!glSet.has(String(line.account))) continue;
            const accountId = accounts.find(account => String(account.glAccount) === String(line.account))?.id || line.account;
            const debit = Number(line.debit) || 0;
            const credit = Number(line.credit) || 0;
            if (journal.refType === 'financial_account_opening') {
                openingAdjustments += debit - credit;
                continue;
            }
            if (debit) inflows.set(accountId, (inflows.get(accountId) || 0) + debit);
            if (credit) outflows.set(accountId, (outflows.get(accountId) || 0) + credit);
        }
    }
    return {
        rows: accounts.map(account => ({
            accountId: account.id, name: account.name, kind: account.kind,
            in: inflows.get(account.id) || 0,
            out: outflows.get(account.id) || 0,
            net: (inflows.get(account.id) || 0) - (outflows.get(account.id) || 0)
        })),
        totals: {
            in: [...inflows.values()].reduce((sum, value) => sum + value, 0),
            out: [...outflows.values()].reduce((sum, value) => sum + value, 0),
            net: [...inflows.values()].reduce((sum, value) => sum + value, 0) - [...outflows.values()].reduce((sum, value) => sum + value, 0)
        },
        internalTransfersExcluded: internalTransfers,
        openingAdjustmentsExcluded: openingAdjustments,
        note: 'التحويلات الداخلية والأرصدة الافتتاحية مستبعدة من تدفق الفترة — تظهر في تقرير التحويلات وأرصدة الافتتاح.'
    };
}

export function commissionsReport(state, { from = null, to = null, branchId = null } = {}) {
    const rows = [];
    for (const journal of journalRows(state, { from, to, branchId })) {
        for (const line of journal.lines || []) {
            if (String(line.account) !== ACCOUNTS.PAYMENT_FEES && String(line.account) !== ACCOUNTS.DRIVER_COMMISSIONS) continue;
            const value = (Number(line.debit) || 0) - (Number(line.credit) || 0);
            if (!value) continue;
            rows.push({
                date: journal.date, journalId: journal.id, account: line.account,
                refType: journal.refType || 'manual', refId: journal.refId || null,
                amount: value, memo: line.memo || journal.memo || ''
            });
        }
    }
    return { rows, total: rows.reduce((sum, row) => sum + row.amount, 0) };
}

export function branchComparison(state, { from = null, to = null } = {}) {
    const map = new Map();
    const ensure = branchId => {
        const key = branchId || '__none';
        if (!map.has(key)) map.set(key, { branchId: branchId || null, revenue: 0, expenses: 0, cashIn: 0, cashOut: 0 });
        return map.get(key);
    };
    const finGl = new Set(financialAccountsOf(state).map(account => String(account.glAccount)));
    for (const journal of journalRows(state, { from, to })) {
        const row = ensure(journal.branchId);
        const internalTransfer = journal.refType === 'financial_transfer' || journal.refType === 'financial_transfer_pending';
        for (const line of journal.lines || []) {
            const account = (state.accounts || []).find(item => item.code === String(line.account));
            if (account?.type === 'revenue') row.revenue += (Number(line.credit) || 0) - (Number(line.debit) || 0);
            if (account?.type === 'expense') row.expenses += (Number(line.debit) || 0) - (Number(line.credit) || 0);
            // حركة داخلية بين حسابين ماليين لا تُحتسب «تدفقاً» في مقارنة الفروع.
            if (!internalTransfer && finGl.has(String(line.account))) {
                row.cashIn += Number(line.debit) || 0;
                row.cashOut += Number(line.credit) || 0;
            }
        }
    }
    const branches = state.branches || [];
    const rows = [...map.values()].map(row => ({
        ...row,
        branchName: branches.find(branch => branch.id === row.branchId)?.name || (row.branchId ? row.branchId : 'غير محدد'),
        net: row.revenue - row.expenses
    })).sort((a, b) => b.net - a.net);
    return { rows, totalNet: rows.reduce((sum, row) => sum + row.net, 0) };
}

export function liquidityReport(state) {
    const accounts = financialAccountsOf(state).map(account => ({
        ...account, balance: financialAccountBalance(state, account)
    }));
    const byKind = {};
    for (const account of accounts) {
        byKind[account.kind] = (byKind[account.kind] || 0) + account.balance;
    }
    return {
        accounts,
        byKind,
        liquid: (byKind.cash || 0) + (byKind.bank || 0) + (byKind.wallet || 0),
        settlement: (byKind.settlement || 0) + (byKind.collection || 0),
        total: accounts.reduce((sum, account) => sum + account.balance, 0)
    };
}

export function reconciliationSummary(state, { from = null, to = null } = {}) {
    const records = (state.reconciliations || []).filter(record => (!from || record.to >= String(from).slice(0, 10)) && (!to || record.from <= String(to).slice(0, 10)));
    return records.map(record => reconciliationReport(state, record));
}

export function unifiedFinanceReport(state, { from = null, to = null, branchId = null, costCenterId = null, accountId = null } = {}) {
    const accounts = allAccountsStatement(state, { from, to, branchId, accountId });
    const cashFlow = cashFlowReport(state, { from, to, branchId, accountId });
    const transfers = transferReport(state, { from, to, branchId });
    const commissions = commissionsReport(state, { from, to, branchId });
    const branches = branchComparison(state, { from, to });
    const costCenters = costCenterReport(state, { from, to, branchId });
    const centers = costCenterId ? costCenters.rows.filter(row => row.costCenterId === costCenterId) : costCenters.rows;
    const liquidity = liquidityReport(state);
    const reconciliations = reconciliationSummary(state, { from, to });
    return {
        from, to, branchId, costCenterId, accountId,
        accounts, cashFlow, transfers, commissions, branches, costCenters: { ...costCenters, rows: centers }, liquidity, reconciliations,
        periods: financialPeriodsOf(state),
        unmatched: reconciliations.reduce((sum, report) => sum + (report?.unmatchedCount || 0), 0),
        unmatchedExternals: reconciliations.reduce((sum, report) => sum + (report?.externalOnly || 0), 0),
        generatedAt: new Date().toISOString()
    };
}

export function reportCsv(report) {
    const lines = [['section', 'label', 'value'].join(',')];
    lines.push(['summary', 'from', report.from || ''].join(','));
    lines.push(['summary', 'to', report.to || ''].join(','));
    for (const row of report.accounts.rows) {
        lines.push(['account', `${row.code} ${row.name}`, row.closing].join(','));
    }
    for (const row of report.costCenters.rows) {
        lines.push(['cost_center', `${row.code} ${row.name}`, row.net].join(','));
    }
    for (const row of report.branches.rows) {
        lines.push(['branch', row.branchName, row.net].join(','));
    }
    lines.push(['transfers', 'posted', report.transfers.totals.posted].join(','));
    lines.push(['commissions', 'total', report.commissions.total].join(','));
    lines.push(['reconciliation', 'unmatched', report.unmatched].join(','));
    for (const period of report.periods || []) {
        lines.push(['period', `${period.from}→${period.to}`, period.status].join(','));
    }
    return `\uFEFF${lines.join('\n')}`;
}

export function defaultReportRange() {
    const to = dayKey(new Date());
    return { from: `${to.slice(0, 7)}-01`, to };
}
