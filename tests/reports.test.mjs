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

test('تقارير: توزيع الصافي والتكلفة بوحدات النقد الصغرى يطابق الملخص بلا انحراف', () => {
    const state = {
        branches: [{ id: 'b1', name: 'فرع' }],
        sessions: [],
        sales: [{
            id: 'multi', number: 'INV-M', branchId: 'b1', channel: 'dine_in', status: 'partial_refund',
            createdAt: '2026-12-20T10:00:00.000Z',
            total: 1001, taxTotal: 101, discountTotal: 0, costTotal: 333,
            refund: { amount: 77 },
            items: [
                { productId: 'p1', name: 'أ', qty: 1, gross: 401, discount: 1, total: 400, cost: 100 },
                { productId: 'p2', name: 'ب', qty: 2, gross: 601, discount: 1, total: 500, cost: 200 },
                { productId: 'p3', name: 'ج', qty: 1, gross: 101, discount: 0, total: 100, cost: 33 }
            ]
        }, {
            id: 'no-lines', number: 'INV-N', branchId: 'b1', channel: 'dine_in', status: 'paid',
            createdAt: '2026-12-20T11:00:00.000Z',
            total: 500, taxTotal: 0, discountTotal: 0, costTotal: 120, items: []
        }, {
            id: 'void', number: 'VOID', branchId: 'b1', channel: 'dine_in', status: 'void',
            createdAt: '2026-12-20T12:00:00.000Z', total: 99999, taxTotal: 0, discountTotal: 0, costTotal: 0,
            items: [{ productId: 'p1', name: 'أ', qty: 9, gross: 99999, total: 99999, cost: 0 }]
        }]
    };
    const report = buildOperationsReport(state, { from: '2026-12-20', to: '2026-12-20' });
    // 1001 - 101 - 77 = 823 (الفاتورة الأولى) + 500 = 1323
    assert.equal(report.summary.net, 1323);
    assert.equal(report.summary.cost, 453);
    const productNet = report.dimensions.product.reduce((total, row) => total + row.net, 0);
    const productCost = report.dimensions.product.reduce((total, row) => total + row.cost, 0);
    assert.equal(productNet, report.summary.net, 'مجموع صافي المنتجات = صافي الملخص');
    assert.equal(productCost, report.summary.cost, 'مجموع تكلفة المنتجات = تكلفة الملخص');
    // gross الصنف من item.gross لا item.total، والملخص يستبعد الملغى.
    const p1 = report.dimensions.product.find(row => row.id === 'p1');
    assert.equal(p1.gross, 401);
    assert.equal(report.summary.orders, 2, 'الفاتورة الملغاة لا تُحتسب');
    assert.equal(report.summary.items, 4);
    assert.ok(report.dimensions.product.some(row => row.id === '__unallocated__' && row.net === 500));
    assert.equal(report.invoices.length, 2);
});

test('XLSX: نص المستخدم لا يتحول إلى صيغة، وأسماء الأوراق آمنة', () => {
    const bytes = buildXlsx([
        { name: '=SUM(A1)', rows: [['=1+1', '=HYPERLINK("http://x")'], ['@cmd', 'عربي']] }
    ], { at: new Date('2026-12-21T10:00:00Z') });
    const text = new TextDecoder().decode(bytes);
    assert.doesNotMatch(text, /<f>/);
    assert.match(text, /&quot;|"http/);
    assert.match(text, /t="inlineStr"/);
    assert.match(text, /عربي/);
});
