import test from 'node:test';
import assert from 'node:assert/strict';
import { buildOperationsReport, reportWindows, reportSheets, reportCsvRows, REPORT_DIMENSIONS } from '../js/ops/domain/reports.js';
import { buildXlsx, crc32, xmlEscape } from '../js/ops/core/xlsx.js';

function fixture() {
    return {
        branches: [{ id: 'b1', name: 'الفرع الرئيسي' }, { id: 'b2', name: 'فرع ثانٍ' }],
        sessions: [{
            id: 'sh1', branchId: 'b1', cashier: 'ليلى', status: 'closed',
            openedAt: '2026-12-20T07:00:00.000Z', closedAt: '2026-12-20T23:00:00.000Z'
        }],
        sales: [
            {
                id: 's1', number: 'INV-1', branchId: 'b1', channel: 'dine_in', status: 'paid',
                createdAt: '2026-12-20T10:00:00.000Z', total: 11600, taxTotal: 1600, discountTotal: 0, costTotal: 4000,
                items: [{ productId: 'p1', name: 'شاورما', qty: 2, gross: 10000, discount: 0, total: 10000, cost: 4000 }]
            },
            {
                id: 's2', number: 'INV-2', branchId: 'b1', channel: 'delivery', status: 'partial_refund',
                createdAt: '2026-12-21T11:00:00.000Z', total: 5300, taxTotal: 300, discountTotal: 0, costTotal: 1000,
                refund: { amount: 1000 },
                items: [{ productId: 'p2', name: 'بيتزا', qty: 1, gross: 5000, discount: 0, total: 5000, cost: 1000 }]
            },
            {
                id: 's3', number: 'INV-0', branchId: 'b2', channel: 'takeaway', status: 'paid',
                createdAt: '2026-12-18T09:00:00.000Z', total: 3000, taxTotal: 0, discountTotal: 0, costTotal: 1000,
                items: [{ productId: 'p3', name: 'قهوة', qty: 2, gross: 3000, discount: 0, total: 3000, cost: 1000 }]
            },
            {
                id: 's4', number: 'VOID', branchId: 'b1', channel: 'dine_in', status: 'void',
                createdAt: '2026-12-20T12:00:00.000Z', total: 99999, costTotal: 0, items: []
            }
        ]
    };
}

test('نوافذ التقرير: الفترة السابقة بنفس عدد الأيام', () => {
    const windows = reportWindows({ from: '2026-12-20', to: '2026-12-21' });
    assert.equal(windows.days, 2);
    assert.deepEqual(windows.previous, { from: '2026-12-18', to: '2026-12-19', days: 2 });
    assert.equal(reportWindows({ from: '2026-03-01', to: '2026-03-01' }).previous.from, '2026-02-28');
});

test('تجميع التشغيل: صافي بعد الضريبة والمرتجع، وأبعاد القناة والفرع والصنف والوردية واليوم', () => {
    const report = buildOperationsReport(fixture(), { from: '2026-12-20', to: '2026-12-21' });
    assert.equal(report.summary.gross, 16900);
    assert.equal(report.summary.tax, 1900);
    assert.equal(report.summary.refunds, 1000);
    assert.equal(report.summary.net, 14000);
    assert.equal(report.summary.cost, 5000);
    assert.equal(report.summary.profit, 9000);
    assert.equal(report.summary.orders, 2);
    assert.equal(report.summary.items, 3);
    assert.equal(report.summary.avgTicket, 7000);
    assert.equal(report.summary.marginPct, 9000 / 14000 * 100);
    assert.equal(report.previousSummary.net, 3000);
    assert.equal(report.previousSummary.orders, 1);

    const channels = Object.fromEntries(report.dimensions.channel.map(row => [row.id, row.net]));
    assert.deepEqual(channels, { dine_in: 10000, delivery: 4000 });
    assert.equal(report.dimensions.branch[0].net, 14000);
    assert.equal(report.dimensions.branch[0].label, 'الفرع الرئيسي');

    const products = Object.fromEntries(report.dimensions.product.map(row => [row.id, row]));
    assert.equal(products.p1.net, 10000, 'حصة الصنف من صافي الفاتورة');
    assert.equal(products.p1.cost, 4000);
    assert.equal(products.p2.net, 4000);
    assert.equal(products.p2.cost, 1000);
    assert.equal(products.p1.sharePct, 10000 / 14000 * 100);

    const shifts = Object.fromEntries(report.dimensions.shift.map(row => [row.id, row]));
    assert.equal(shifts.sh1.net, 10000);
    assert.equal(shifts.unassigned.net, 4000);

    const days = Object.fromEntries(report.dimensions.day.map(row => [row.id, row]));
    assert.equal(days['2026-12-20'].net, 10000);
    assert.equal(days['2026-12-21'].net, 4000);
    assert.equal(report.dimensions.day.length, 2);
    for (const dim of ['channel', 'branch', 'product', 'shift', 'day']) {
        const total = report.dimensions[dim].reduce((sum, row) => sum + row.net, 0);
        assert.equal(total, report.summary.net, `مجموع بُعد ${dim} يطابق صافي الملخص`);
    }
    assert.equal(report.invoices.length, 2);
    assert.equal(report.invoices[0].id, 's2');
    assert.equal(report.invoices[0].net, 4000);

    const net = report.comparison.find(row => row.id === 'net');
    assert.equal(net.current, 14000);
    assert.equal(net.previous, 3000);
    assert.ok(Math.abs(net.deltaPct - 366.6666667) < 0.001);
    assert.deepEqual(Object.keys(report.dimensions), Object.keys(REPORT_DIMENSIONS));
});

test('تصدير التقرير: أوراق وأرقام بالشيكل وCSV', () => {
    const report = buildOperationsReport(fixture(), { from: '2026-12-20', to: '2026-12-21' });
    const sheets = reportSheets(report);
    assert.deepEqual(sheets.map(sheet => sheet.name), ['الملخص', 'الأبعاد', 'الأيام', 'الفواتير']);
    const netRow = sheets[0].rows.find(row => row[0] === 'صافي المبيعات');
    assert.equal(netRow[1], 140);
    assert.equal(netRow[2], 30);
    const productRow = sheets[1].rows.find(row => row[0] === REPORT_DIMENSIONS.product && row[2] === 'شاورما');
    assert.equal(productRow[5], 100);
    const csv = reportCsvRows(report);
    assert.ok(csv.some(row => row[0] === 'summary' && row[6] === 14000));
});

test('كاتب XLSX: CRC، حزمة ZIP صالحة، ونصوص عربية/XML آمنة', () => {
    assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
    assert.equal(xmlEscape('عربي & <tag> "quote"'), 'عربي &amp; &lt;tag&gt; &quot;quote&quot;');
    const bytes = buildXlsx([
        { name: 'الملخص', rows: [['البند', 'القيمة'], ['صافي المبيعات', 140.5], ['ملاحظة', 'عربي & <xml>']] },
        { name: 'الأيام', rows: [['اليوم', 'الصافي'], ['2026-12-20', 100]] }
    ], { at: new Date('2026-12-21T10:00:00Z') });
    assert.deepEqual([...bytes.slice(0, 4)], [0x50, 0x4b, 0x03, 0x04]);
    const text = new TextDecoder().decode(bytes);
    assert.match(text, /xl\/worksheets\/sheet1\.xml/);
    assert.match(text, /xl\/worksheets\/sheet2\.xml/);
    assert.match(text, /صافي المبيعات/);
    assert.match(text, /عربي &amp; &lt;xml&gt;/);
    assert.doesNotMatch(text, /NaN|undefined/);
    assert.ok(bytes.length > 3000);
});
