// ============================================================
//  Lamsa Platform Service — خدمة المطعم المحلية
//  ------------------------------------------------------------
//  HTTP على شبكة المطعم، قاعدة SQLite حقيقية على القرص.
//  كل الطلبات الحسّاسة تتطلب: مفتاح جهاز + جلسة مستخدم، والصلاحية
//  والميزة والترخيص تُتحقق على السيرفر قبل أي كتابة.
//  الترخيص والميزات تأتي في إعداد موقّع من المنصة (Ed25519).
//
//  التشغيل:
//    node platform-service/server.mjs --tenant dar-alsham --data ./data \
//         --port 8787 --public-key ./platform-public.pem
//  تجهيز أول مالك:
//    node platform-service/provision.mjs --tenant ... --data ... --email owner@...
// ============================================================

import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import crypto from 'node:crypto';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { networkInterfaces } from 'node:os';
import { openTenantDatabase, SCHEMA_VERSION, STATE_MAX_PAGE } from './db.mjs';
import { hashPassword, verifyPassword, issueToken, verifyToken } from './auth.mjs';
import { verifyTenantConfigWithKeys, resolveLocalEntitlements, canWriteStore } from './config.mjs';
import { accessForOperation } from '../js/platform/access-map.js';
import {
    commitSale, refundSaleCompletely, openShift, closeShift,
    receiveDirect, recordWaste, stockCount, transferStock, addInventoryItem,
    createPurchaseOrder, sendPurchaseOrder, receivePurchaseOrder, supplierBalance,
    collectReceivable, recordCustomerAdvance, applyCustomerCredit,
    recordSupplierPrepayment, applySupplierPrepayment, shiftSummary,
    recordShiftCashMovement
} from '../js/ops/domain/operations.js';
import {
    createEmployeeAdvance, updateEmployeeAdvance, approveEmployeeAdvance, payEmployeeAdvance,
    settleEmployeeAdvance, cancelEmployeeAdvance
} from '../js/ops/domain/employee-advances.js';
import { createRecipe } from '../js/ops/domain/recipes.js';
import { previewPayroll, commitPayrollRun, payPayrollRun } from '../js/ops/domain/payroll.js';
import { createJournal, journalForVatSettlement } from '../js/ops/domain/ledger.js';
import { sequenceRef } from '../js/ops/core/id.js';
import { inventoryBalances, inventoryMovements, normalizeInventoryLines } from './domain/inventory.mjs';
import { purchaseOrders, normalizePurchaseLines, normalizeReceiptLines } from './domain/purchasing.mjs';
import { recipeCostView, normalizeRecipeInput } from './domain/recipes.mjs';
import { journalList, trialBalance, validateJournalInput } from './domain/accounting.mjs';
import { vatSummary, fiscalPeriods, periodOverlap, validatePeriod } from './domain/vat.mjs';
import {
    financialAccountById, financialAccountStatement, assertGlAccountActive, assertPaymentMethodActive,
    financialAccountsOverview, financeSummary, createFinancialAccount, updateFinancialAccount,
    toggleFinancialAccount, createTransfer, approveTransfer, cancelTransfer, recordWalletFee,
    transferReport, FIN_ACCOUNT_KINDS
} from '../js/ops/domain/financial-accounts.js';
import {
    buildReconciliation, saveReconciliation, reconciliationById, manualMatch, unmatch,
    recordVariance, closeReconciliation, reconciliationReport, unmatchedReport, parseStatementCsv
} from '../js/ops/domain/reconciliation.js';
import {
    ensureFinancialPeriods, financialPeriodsOf, financialPeriodFor, closeFinancialPeriod,
    reopenFinancialPeriod, periodPreflight, assertFinancialPeriodOpen
} from '../js/ops/domain/periods.js';
import {
    saveCostCenter, toggleCostCenter, costCenterTree, costCenterReport,
    saveAllocation, allocationsOf, ALLOCATION_METHODS, costCentersOf
} from '../js/ops/domain/cost-centers.js';
import {
    unifiedFinanceReport, cashFlowReport, commissionsReport,
    branchComparison, liquidityReport, reportCsv, defaultReportRange
} from '../js/ops/domain/finance-reports.js';
import {
    dispatchTableAction, floorSnapshot, kitchenBoard, upcomingReservations,
    DEFAULT_KITCHEN_STATIONS
} from '../js/ops/domain/tables.js';

import {
    createCategory, updateCategory, deleteCategory,
    createProduct, updateProduct, deleteProduct,
    listCategories, listProducts
} from './domain/catalog.mjs';
import { createPublishingAgent } from './sync/publishing-agent.mjs';
import { createBackupAgent } from './sync/backup-agent.mjs';
import { createOrderDeliveryWorker } from './sync/order-delivery-worker.mjs';
import { createLicenseAgent } from './sync/license-agent.mjs';
import { createOutbox } from './sync/outbox.mjs';
import { buildMonitoringPayload, monitoringSignature, checkOrderEntry } from './sync/signatures.mjs';
import { UNITS } from '../js/ops/domain/inventory.js';
import { stateFromDocs, diffState } from '../js/ops/connect/service-store.js';
import { resolveRolePermissions, isTenantRole, PLATFORM_ROLES } from '../js/platform/roles.js';
import { TENANT_ROLES } from '../js/platform/roles.js';
import { validateImport, IMPORT_SCHEMA, IMPORT_MAX_BYTES } from '../js/ops/domain/import-schema.js';
import { normalizeTenantPatch, normalizeCustomerInput, normalizeSettingsPatch, normalizeBranchInput } from './domain/profile.mjs';
import { appendKitchenTickets, reopenKitchenTicket } from '../js/ops/domain/kitchen.js';
import { normalizeKitchenPrinter } from '../js/ops/domain/printers.js';
import { createEventLog } from './events/event-log.mjs';
import { createPrintQueue } from './print/queue.mjs';
import { createPrintWorker } from './print/worker.mjs';
import { createPrintAdapter } from './print/adapters.mjs';

const MAX_BODY = 2 * 1024 * 1024;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 6;
const DEVICE_FAIL_WINDOW_MS = 5 * 60 * 1000;
const DEVICE_FAIL_MAX = 20;
const CLIENT_HEADER = 'x-lamsa-client';
const TOUCH_INTERVAL_MS = 30 * 1000;
const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.webmanifest': 'application/manifest+json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.ico': 'image/x-icon',
    '.woff2': 'font/woff2',
    '.woff': 'font/woff',
    '.txt': 'text/plain; charset=utf-8'
};
const SECURITY_HEADERS = {
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'x-frame-options': 'DENY',
    'cross-origin-opener-policy': 'same-origin',
    'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=()'
};
const CONTENT_SECURITY_POLICY = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self'",
    "img-src 'self' data: blob:",
    "connect-src 'self'",
    "manifest-src 'self'",
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'"
].join('; ');

const STATIC_PREFIXES = ['/ops/', '/js/ops/', '/js/platform/', '/shared/'];
const STATIC_FILES = new Set(['/js/ui-utils.js']);
const STATIC_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function normalizeOrigin(value) {
    try {
        const url = new URL(String(value));
        if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
        return url.origin;
    } catch { return null; }
}

function parseOrigins(value) {
    const list = String(value || '').split(',').map(item => item.trim()).filter(Boolean);
    if (list.includes('*')) {
        throw new Error("ALLOWED_ORIGINS='*' غير مسموح — حدّد أصولاً صريحة (مثال: https://ops.example.com)");
    }
    return [...new Set(list.map(normalizeOrigin).filter(Boolean))];
}

function parseHosts(value) {
    return String(value || '').split(',').map(item => item.trim().toLowerCase()).filter(Boolean);
}

function isLoopbackHost(host) {
    const clean = String(host || '').replace(/^\[|\]$/g, '').toLowerCase();
    return clean === 'localhost' || clean === '::1' || clean.startsWith('127.');
}

function isLoopbackBind(host) {
    return isLoopbackHost(host);
}

function lanAddress() {
    for (const addresses of Object.values(networkInterfaces())) {
        for (const address of addresses || []) {
            if (address.family === 'IPv4' && !address.internal) return address.address;
        }
    }
    return null;
}

function clientIp(req) {
    return String(req.socket?.remoteAddress || '').replace(/^::ffff:/, '');
}

function json(res, status, body) {
    const payload = JSON.stringify(body);
    res.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'content-length': Buffer.byteLength(payload),
        'cache-control': 'no-store'
    });
    res.end(payload);
}

function readBody(req) {
    return new Promise((resolve, reject) => {
        let size = 0;
        const chunks = [];
        req.on('data', chunk => {
            size += chunk.length;
            if (size > MAX_BODY) { reject(Object.assign(new Error('body too large'), { status: 413 })); req.destroy(); return; }
            chunks.push(chunk);
        });
        req.on('end', () => {
            if (!chunks.length) return resolve({});
            try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
            catch { reject(Object.assign(new Error('invalid json'), { status: 400 })); }
        });
        req.on('error', reject);
    });
}

function corsHeaders(origin) {
    if (!origin) return {};
    return {
        'access-control-allow-origin': origin,
        'access-control-allow-methods': 'GET,POST,PATCH,OPTIONS',
        'access-control-allow-headers': `content-type,x-device-key,authorization,x-tenant-id,x-app-version,x-device-platform,${CLIENT_HEADER}`,
        'access-control-max-age': '600',
        vary: 'origin'
    };
}

function permissionsForRole(role, explicit = null) {
    if (Array.isArray(explicit) && explicit.length) return explicit;
    const resolved = resolveRolePermissions({ role, scope: 'tenant' });
    return Array.isArray(resolved) ? resolved : [];
}

function saleError(code, message, status = 400) {
    return Object.assign(new Error(message), { status, code });
}

function moneyMinor(value) {
    const number = Number(value);
    if (!Number.isFinite(number) || number < 0) return null;
    return Math.round(number * 100);
}

const PAYMENT_METHODS = new Set(['cash', 'card', 'transfer', 'wallet', 'loyalty', 'gift_card']);

/** سياسة قنوات SSE: القناة تحدد الصلاحية وما يُقبل من أنواع الأحداث. */
const EVENT_CHANNELS = Object.freeze({
    all: {
        permission: null,
        accepts: type => !String(type).startsWith('kitchen.')
    },
    kitchen: {
        permission: 'kitchen.view',
        accepts: type => String(type).startsWith('kitchen.')
    }
});

/** أدوار إدارية تملك كل الفروع ما لم يُضبط لها نطاق صريح. */
const ALL_BRANCH_ROLES = new Set(['owner', 'manager', 'accountant']);

/**
 * سياسة قراءة /api/state لكل مخزن. Deny by default لمخزن غير معروف.
 * permissions: أي واحدة تكفي. any:true = كل مستخدم مسجل (بيانات تشغيل أساسية).
 * branch: نوع ربط الفرع للتصفية.
 */
const STATE_STORE_POLICIES = Object.freeze({
    tenant: { any: true },
    settings: { any: true },
    branches: { any: true, branch: 'self' },
    products: { any: true, branch: 'optionalBranchId' },
    categories: { any: true },
    fees: { any: true },
    members: { permissions: ['staff.view', 'staff.manage'], branch: 'branchIds' },
    sales: {
        permissions: ['sales.view', 'reports.view', 'accounting.view', 'accounting.journal', 'finance.reports.view'],
        branch: 'branchId'
    },
    payments: { permissions: ['sales.view', 'reports.view', 'accounting.view'], branch: 'branchId' },
    refunds: { permissions: ['sales.view', 'sales.refund', 'reports.view', 'accounting.view'], branch: 'branchId' },
    sessions: { permissions: ['shift.manage', 'pos.use', 'reports.view'], branch: 'branchId' },
    customers: { permissions: ['customers.view', 'customers.manage', 'sales.create', 'reports.view'] },
    coupons: { permissions: ['loyalty.manage', 'customers.view', 'reports.view'] },
    items: { permissions: ['inventory.view', 'inventory.items.manage', 'inventory.receive', 'inventory.count', 'inventory.waste'] },
    levels: { permissions: ['inventory.view', 'inventory.count'] },
    stockMoves: { permissions: ['inventory.view', 'inventory.receive', 'inventory.count', 'inventory.waste'], branch: 'branchId' },
    suppliers: { permissions: ['purchasing.view', 'purchasing.manage'] },
    zones: { any: true },
    expenses: { permissions: ['accounting.view', 'accounting.journal', 'reports.view'], branch: 'branchId' },
    purchaseOrders: { permissions: ['purchasing.view', 'purchasing.manage'], branch: 'branchId' },
    recipes: { permissions: ['recipes.view', 'recipes.manage'] },
    accounts: { permissions: ['accounting.view', 'accounting.journal', 'finance.accounts.view', 'finance.accounts.manage', 'reports.view'] },
    journals: { permissions: ['accounting.view', 'accounting.journal', 'reports.view'], branch: 'branchId' },
    expenses: { permissions: ['accounting.view', 'accounting.journal', 'reports.view'], branch: 'branchId' },
    financialAccounts: { permissions: ['finance.accounts.view', 'finance.accounts.manage', 'accounting.view'], branch: 'optionalBranchId' },
    financialTransfers: { permissions: ['finance.transfers.create', 'finance.transfers.approve', 'finance.accounts.view'], branch: 'branchId' },
    reconciliations: { permissions: ['finance.reconciliation.view', 'finance.reconciliation.manage'], branch: 'branchId' },
    financialPeriods: { permissions: ['finance.periods.view', 'finance.periods.close', 'finance.periods.reopen'], branch: 'branchId' },
    costCenters: { permissions: ['finance.cost-centers.view', 'finance.cost-centers.manage'] },
    costAllocations: { permissions: ['finance.cost-centers.view', 'finance.cost-centers.manage'], branch: 'branchId' },
    employeeAdvances: { permissions: ['staff.advances.view', 'staff.advances.create', 'staff.advances.approve', 'staff.advances.pay', 'staff.advances.settle'], branch: 'branchId' },
    payrollRuns: { permissions: ['staff.payroll.view', 'staff.payroll.manage', 'reports.view'], branch: 'branchId' },
    drivers: { permissions: ['delivery.view', 'delivery.assign', 'delivery.status'] },
    deliveries: { permissions: ['delivery.view', 'delivery.assign', 'delivery.status', 'sales.view', 'reports.view'], branch: 'branchId' },
    diningZones: { permissions: ['tables.view', 'tables.manage', 'tables.operate'], branch: 'branchId' },
    diningTables: { permissions: ['tables.view', 'tables.manage', 'tables.operate'], branch: 'branchId' },
    tableSessions: { permissions: ['tables.view', 'tables.operate', 'reports.view'], branch: 'branchId' },
    reservations: { permissions: ['reservations.view', 'reservations.manage', 'tables.view'], branch: 'branchId' },
    kitchenTickets: { permissions: ['kitchen.view', 'kitchen.update', 'kitchen.manage'], branch: 'branchId' },
    kitchenPrinters: { permissions: ['kitchen.view', 'kitchen.printers.manage', 'kitchen.print'], branch: 'branchId' },
    domains: { permissions: ['domains.manage', 'settings.view', 'settings.manage'] },
    forecasts: { permissions: ['reports.view', 'reports.export'] },
    auditLog: { permissions: ['audit.view'] }
});

function anyPermission(user, permissions = []) {
    const list = user?.permissions || [];
    if (list.includes('*')) return true;
    return permissions.some(permission => list.includes(permission));
}

/** JSON قانوني (مفاتيح مرتبة) لبصمة الطلب — لا يعتمد على ترتيب الحقول */
function stableStringify(value) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
}

function sha256(text) {
    return crypto.createHash('sha256').update(text).digest('hex');
}

function saleIdForToken(token) {
    return `sale_${sha256(`sale:${token}`).slice(0, 24)}`;
}

/** بصمة نية البيع: الأسعار التي يرسلها العميل لا تدخل البصمة ولا التسعير */
function saleRequestFingerprint(body = {}) {
    const rawLines = Array.isArray(body.lines) ? body.lines : [];
    const lines = rawLines.map(raw => {
        const extras = Array.isArray(raw?.extras)
            ? raw.extras
            : (Array.isArray(raw?.modifiers) ? raw.modifiers.map(modifier => (typeof modifier === 'string' ? modifier : modifier?.name)) : []);
        return {
            productId: String(raw?.productId || ''),
            qty: Number(raw?.qty) || 0,
            size: raw?.size == null ? null : String(raw.size),
            extras: [...new Set(extras.filter(Boolean).map(String))].sort()
        };
    }).sort((a, b) => stableStringify(a).localeCompare(stableStringify(b)));
    const payments = (Array.isArray(body.payments) ? body.payments : [])
        .map(payment => ({ method: String(payment?.method || ''), amount: Math.round(Number(payment?.amount) || 0) }))
        .sort((a, b) => `${a.method}:${a.amount}`.localeCompare(`${b.method}:${b.amount}`));
    return sha256(stableStringify({
        branchId: body.branchId == null ? null : String(body.branchId),
        channel: body.channel || 'dine_in',
        lines,
        payments,
        orderDiscountMinor: Number(body.orderDiscountMinor) || 0,
        orderDiscountPct: Number(body.orderDiscountPct) || 0,
        couponCode: body.couponCode ? String(body.couponCode) : null,
        table: body.table ? String(body.table) : null,
        customerName: body.customerName ? String(body.customerName) : null,
        customerPhone: body.customerPhone ? String(body.customerPhone) : null,
        notes: body.notes ? String(body.notes) : '',
        allowCredit: body.allowCredit === true
    }));
}

/** بصمة نية الاسترداد: المبلغ والأصناف والسبب، بلا مفتاح التكرار */
function refundRequestFingerprint(saleId, body = {}) {
    const items = (Array.isArray(body.items) ? body.items : [])
        .map(item => ({
            productId: item?.productId == null ? null : String(item.productId),
            lineIndex: Number.isInteger(item?.lineIndex) ? item.lineIndex : null,
            qty: Number(item?.qty) || 0,
            size: item?.size == null ? null : String(item.size)
        }))
        .sort((a, b) => stableStringify(a).localeCompare(stableStringify(b)));
    return sha256(stableStringify({
        saleId: String(saleId || ''),
        amount: body.amount == null ? null : Math.round(Number(body.amount)),
        reason: String(body.reason || '').slice(0, 200),
        refundAccount: body.refundAccount == null ? null : String(body.refundAccount),
        items
    }));
}


/**
 * بناء مسودة بيع من نية العميل فقط: الأسعار والإضافات والتعديلات تأتي من
 * المنيو المحلي، لا من الحقول المالية المرسلة من المتصفح.
 */
export function buildServerSaleDraft(state, body = {}, { allowCredit = false } = {}) {
    const rawLines = Array.isArray(body.lines) ? body.lines : [];
    if (!rawLines.length) throw saleError('EMPTY_CART', 'السلة فارغة');
    if (rawLines.length > 80) throw saleError('TOO_MANY_LINES', 'عدد أسطر الفاتورة كبير');

    const products = new Map((state.products || []).map(p => [String(p.id), p]));
    const lines = rawLines.map(raw => {
        const product = products.get(String(raw?.productId || ''));
        if (!product) throw saleError('UNKNOWN_PRODUCT', 'صنف غير معروف في المنيو');
        if (product.active === false || product.soldOut === true) {
            throw saleError('PRODUCT_UNAVAILABLE', `الصنف «${product.name || raw.productId}» غير متاح`);
        }
        const qty = Number(raw.qty);
        if (!Number.isInteger(qty) || qty < 1 || qty > 100) {
            throw saleError('INVALID_QTY', 'الكمية يجب أن تكون عدداً صحيحاً بين 1 و100');
        }

        const prices = product.prices && typeof product.prices === 'object' ? product.prices : {};
        let size = raw.size == null ? null : String(raw.size).slice(0, 40);
        let baseMajor;
        if (product.hasSizes) {
            // نقطة البيع لا تختار حجماً افتراضياً: نأخذ M ثم أول حجم معرّف.
            if (!size) size = 'M' in prices ? 'M' : Object.keys(prices)[0];
            if (!size || !(size in prices)) throw saleError('INVALID_SIZE', `حجم غير صالح للصنف «${product.name}»`);
            baseMajor = Number(prices[size]);
        } else {
            size = null;
            baseMajor = Number(prices['عادي'] ?? prices[Object.keys(prices)[0]] ?? product.price ?? 0);
        }
        const unitPrice = moneyMinor(baseMajor);
        if (unitPrice == null) throw saleError('INVALID_PRICE', `سعر الصنف «${product.name}» غير صالح`);

        const availableExtras = Array.isArray(product.extras)
            ? product.extras
            : (product.extraData && product.extraData.name ? [product.extraData] : []);
        const requestedExtras = Array.isArray(raw.extras)
            ? raw.extras
            : (Array.isArray(raw.modifiers) ? raw.modifiers.map(m => m?.name) : []);
        const wantedExtras = [...new Set(requestedExtras.filter(Boolean).map(String))];
        if (wantedExtras.length > 12) throw saleError('TOO_MANY_EXTRAS', 'عدد الإضافات كبير');
        const modifiers = wantedExtras.map(name => {
            const extra = availableExtras.find(item => String(item?.name || '').trim() === name);
            if (!extra) throw saleError('INVALID_EXTRA', `إضافة غير معروفة للصنف «${product.name}»`);
            const price = moneyMinor(extra.price ?? 0);
            if (price == null) throw saleError('INVALID_PRICE', 'سعر إضافة غير صالح');
            return { name, price };
        });

        return {
            productId: product.id,
            name: product.name || 'صنف',
            qty,
            unitPrice,
            size,
            modifiers
        };
    });

    const branchId = body.branchId ? String(body.branchId) : (state.branches?.[0]?.id || null);
    if (!branchId || !(state.branches || []).some(branch => branch.id === branchId)) {
        throw saleError('UNKNOWN_BRANCH', 'الفرع غير معروف');
    }

    // الوردية سلطة سيرفر: لا نقبل sessionId عشوائياً، ونربط الفاتورة
    // بالوردية المفتوحة لنفس الفرع إن وُجدت.
    const openSession = (state.sessions || []).find(session => session.branchId === branchId && session.status === 'open');
    // فرض الوردية سلطة سيرفر: لا يُقبل البيع بلا وردية مفتوحة لنفس الفرع
    // عندما يفعّل المدير settings.shift.requireOpen. الغياب = سلوك قديم متوافق.
    const requireOpen = state.settings?.shift?.requireOpen;
    if ((requireOpen === true || requireOpen === 'true') && !openSession) {
        throw saleError('SHIFT_REQUIRED', 'يجب فتح وردية لهذا الفرع قبل تسجيل البيع');
    }
    let sessionId = null;
    if (body.sessionId != null && body.sessionId !== '') {
        const requested = (state.sessions || []).find(session => session.id === String(body.sessionId));
        if (!requested || requested.status !== 'open' || requested.branchId !== branchId) {
            throw saleError('INVALID_SESSION', 'الوردية غير مفتوحة أو لا تتبع هذا الفرع');
        }
        sessionId = requested.id;
    } else if (openSession) {
        sessionId = openSession.id;
    }

    const payments = Array.isArray(body.payments)
        ? body.payments.slice(0, 8).map(p => {
            const method = String(p?.method || '');
            if (!PAYMENT_METHODS.has(method) && !(allowCredit && method === 'credit')) {
                throw saleError('INVALID_PAYMENT_METHOD', 'طريقة دفع غير مدعومة');
            }
            const amount = Number(p.amount);
            if (!Number.isInteger(amount) || amount < 0 || amount > 100_000_000) {
                throw saleError('INVALID_PAYMENT', 'مبلغ دفع غير صالح');
            }
            return { method, amount };
        })
        : undefined;

    const orderDiscountMinor = body.orderDiscountMinor == null ? 0 : Number(body.orderDiscountMinor);
    if (!Number.isInteger(orderDiscountMinor) || orderDiscountMinor < 0) {
        throw saleError('INVALID_DISCOUNT', 'قيمة خصم غير صالحة');
    }
    const orderDiscountPct = body.orderDiscountPct == null ? 0 : Number(body.orderDiscountPct);
    if (!Number.isFinite(orderDiscountPct) || orderDiscountPct < 0 || orderDiscountPct > 100) {
        throw saleError('INVALID_DISCOUNT', 'نسبة خصم غير صالحة');
    }

    const channel = ['dine_in', 'takeaway', 'delivery'].includes(body.channel) ? body.channel : 'dine_in';
    const draft = {
        branchId,
        lines,
        channel,
        payments,
        orderDiscountMinor,
        orderDiscountPct,
        couponCode: body.couponCode ? String(body.couponCode).slice(0, 40) : null,
        customerPhone: body.customerPhone ? String(body.customerPhone).slice(0, 40) : null,
        customerName: body.customerName ? String(body.customerName).slice(0, 120) : null,
        notes: body.notes ? String(body.notes).slice(0, 500) : '',
        table: body.table ? String(body.table).slice(0, 40) : null,
        tableId: body.tableId ? String(body.tableId).slice(0, 80) : null,
        guestCount: body.guestCount == null ? null : Math.max(1, Math.min(100, Math.round(Number(body.guestCount) || 1))),
        allowCredit,
        orderId: body.orderId ? String(body.orderId).slice(0, 120) : null,
        sessionId
    };
    if (draft.tableId) {
        const table = (state.diningTables || []).find(entry => entry.id === draft.tableId);
        if (!table || table.branchId !== branchId || table.active === false) {
            throw saleError('UNKNOWN_TABLE', 'الطاولة غير معروفة أو لا تتبع هذا الفرع');
        }
        if (!draft.table) draft.table = table.number;
        const openSession = (state.tableSessions || []).find(session => session.tableId === table.id
            && ['open', 'billing'].includes(session.status));
        if (openSession) throw saleError('TABLE_HAS_OPEN_SESSION', 'الطاولة عليها جلسة مفتوحة — سوِّ الفاتورة من شاشة النادل');
    }
    if (draft.couponCode && !(state.coupons || []).some(c => c.code === draft.couponCode && c.active !== false)) {
        throw saleError('INVALID_COUPON', 'كوبون غير صالح');
    }
    return draft;
}

/** حالة خادمية كاملة من وثائق SQLite — نفس محرك المجال المستخدم في العميل */
export function stateForServerSale(docs, tenantId) {
    const state = stateFromDocs((docs || []).filter(doc => !doc.deleted));
    state.tenant = { ...(state.tenant || {}), slug: tenantId };
    state.meta = { version: 1, service: true };
    const sequences = (state.sales || [])
        .map(sale => Number(String(sale.number || '').split('-').pop()))
        .filter(Number.isFinite);
    // عدّادات القيود تُشتق من الأرقام الموجودة حتى لا يتصادم JV بين
    // فاتورة وإقفال وردية داخل نفس المعاملة.
    const journalSequences = (state.journals || [])
        .map(journal => Number(String(journal.id || '').split('-').pop()))
        .filter(Number.isFinite);
    const purchaseSequences = (state.purchaseOrders || [])
        .map(order => Number(String(order.number || '').split('-').pop()))
        .filter(Number.isFinite);
    const advanceMax = (state.employeeAdvances || [])
        .map(advance => Number(String(advance.number || '').split('-').pop()))
        .filter(Number.isFinite);
    const settlementMax = (state.employeeAdvances || [])
        .flatMap(advance => (advance.settlements || []).map(entry => Number(String(entry.number || '').split('-').pop())))
        .filter(Number.isFinite);
    const sequenceMax = (rows, field = 'number') => {
        const values = (rows || []).map(row => Number(String(row?.[field] || '').split('-').pop())).filter(Number.isFinite);
        return values.length ? Math.max(...values) : 0;
    };
    state.counters = {
        ...(state.counters || {}),
        sales: sequences.length ? Math.max(...sequences) : 0,
        journal: journalSequences.length ? Math.max(...journalSequences) : 0,
        purchase: purchaseSequences.length ? Math.max(...purchaseSequences) : 0,
        advance: advanceMax.length ? Math.max(...advanceMax) : 0,
        settlement: settlementMax.length ? Math.max(...settlementMax) : 0,
        session: sequenceMax(state.tableSessions),
        reservation: sequenceMax(state.reservations),
        ticket: sequenceMax(state.kitchenTickets)
    };
    return state;
}

/** أي قيد يُكتب عبر /api/commit يجب أن يكون متوازناً ومكوّناته صالحة */
function invalidJournal(op) {
    if (op.type === 'delete' || op.store !== 'journals') return null;
    const lines = op.payload?.lines;
    if (!Array.isArray(lines) || !lines.length || lines.length > 100) return 'قيد بلا سطور صالحة';
    let debit = 0;
    let credit = 0;
    for (const line of lines) {
        const d = Number(line?.debit || 0);
        const c = Number(line?.credit || 0);
        if (!String(line?.account || '').trim()) return 'قيد بلا حساب';
        if (!Number.isInteger(d) || !Number.isInteger(c) || d < 0 || c < 0) return 'مبالغ قيد غير صالحة';
        if (d > 0 && c > 0) return 'سطر قيد مدين ودائن معاً';
        debit += d;
        credit += c;
    }
    if (debit !== credit) return 'قيد غير متوازن';
    return null;
}

/**
 * opts: { tenantId, dataDir, deviceKey?, allowedOrigins?, logger?,
 *         platformPublicKey?, requireConfig?, allowedHosts?, tls?,
 *         serveOps?, staticDir?, allowInsecureNetwork?, desktopMode?,
 *         desktopDeviceKey?, localCaPem?, shutdownToken?, onShutdownRequest?,
 *         startupConfig? }
 *
 * الأمان الافتراضي:
 *   - لا CORS لأي أصل خارجي (قائمة صريحة فقط).
 *   - الاستماع على 127.0.0.1 افتراضياً؛ الشبكة المحلية تتطلب TLS أو
 *     موافقة صريحة allowInsecureNetwork (للتطوير فقط).
 *   - كل طلب تغيير يتطلب JSON + ترويسة x-lamsa-client، ويُرفض أي
 *     Origin غير مسموح حتى قبل قراءة الجسم (حماية CSRF).
 *   - فحص Host لمنع DNS rebinding، وتوصيل الرمز بالجهاز وبإصدار الجلسة.
 */
export function createLocalService({
    tenantId,
    dataDir,
    deviceKey = null,
    allowedOrigins = '',
    logger = console,
    platformPublicKey = null,
    requireConfig = true,
    allowedHosts = '',
    tls = null,
    serveOps = true,
    staticDir = STATIC_ROOT,
    allowInsecureNetwork = false,
    desktopMode = false,
    desktopDeviceKey = null,
    // شهادة CA العامة لتنزيلها على أجهزة LAN (ليست سراً).
    localCaPem = null,
    localCaFingerprint = null,
    tlsFingerprint = null,
    identitySigner = null,
    caPublicKeyDer = null,
    // إيقاف صريح للخدمة من الواجهة المحلية فقط، برمز عشوائي في runtime.json.
    shutdownToken = null,
    onShutdownRequest = null,
    // إعداد ترخيص محفوظ يُطبّق عند الإقلاع قبل فتح الجلسة (للعمل بلا واجهة).
    startupConfig = null,
    allowUnsignedConfig = false,
    // اختبارات التخزين فقط: تسمح بكتابة المبيعات عبر /api/commit.
    // الخدمة الحقيقية ترفضها وتُلزم الجميع بـ /api/v1/sales.
    allowLegacyFinancialWrites = false,
    // مسار التوافق القديم: مُعطّل في الإنتاج، ويُفعّل في اختبارات التخزين فقط.
    allowLegacyCommit = false,
    // في الاختبارات نغلّق العامل التلقائي ونشغّل runOnce يدوياً.
    autoStartDelivery = true,
    autoStartOutbox = true,
    autoLicenseAgent = true,
    autoStartPrint = true,
    // حدود المصادقة قابلة للضبط في الاختبارات فقط؛ القيم الافتراضية إنتاجية.
    loginWindowMs = LOGIN_WINDOW_MS,
    loginMaxAttempts = LOGIN_MAX_ATTEMPTS,
    loginIpWindowMs = LOGIN_WINDOW_MS,
    loginIpMaxAttempts = 40,
    deviceFailWindowMs = DEVICE_FAIL_WINDOW_MS,
    deviceFailMax = DEVICE_FAIL_MAX,
    rateLimitMaxKeys = 5000
} = {}) {
    const insecureNetworkAllowed = allowInsecureNetwork === true;
    const desktopEdition = desktopMode === true;
    const unsignedConfigAllowed = allowUnsignedConfig === true;
    const configRequired = requireConfig === true;
    if (!tenantId) throw new Error('tenantId مطلوب');
    if (!dataDir) throw new Error('dataDir مطلوب');
    const allowedOriginsList = parseOrigins(allowedOrigins);
    const allowedHostsList = parseHosts(allowedHosts);
    const rootDir = path.resolve(staticDir);
    let db = openTenantDatabase({ dataDir, tenantId, deviceKey });
    if (startupConfig) {
        try {
            if (!startupConfig || startupConfig.tenantId !== tenantId) throw new Error('إعداد لمطعم آخر');
            if (platformPublicKey) {
                if (!startupConfig.signature) throw new Error('الإعداد المحفوظ غير موقّع');
                const verdict = verifyTenantConfigWithKeys(startupConfig, Array.isArray(platformPublicKey) ? platformPublicKey : [platformPublicKey]);
                if (!verdict.ok) throw new Error(`توقيع الإعداد المحفوظ غير صالح: ${verdict.reason}`);
            } else if (!unsignedConfigAllowed) {
                throw new Error('مفتاح المنصة العام غير مضبوط');
            }
            const current = db.getConfig();
            if (!current?.issuedAt || !startupConfig.issuedAt || new Date(startupConfig.issuedAt) >= new Date(current.issuedAt)) {
                db.setConfig(startupConfig);
            }
        } catch (error) {
            logger.warn?.(`[license] لم يُطبّق إعداد الإقلاع: ${error?.message || String(error)}`);
        }
    }
    if (db.deviceKeyPlain) {
        logger.warn('[lamsa] مفتاح جهاز جديد (يُعرض مرة واحدة فقط):');
        logger.warn(`         ${db.deviceKeyPlain}`);
    }
    let outbox = createOutbox({ db, logger });
    // رموز إقران أجهزة الشبكة: في الذاكرة فقط، لمرة واحدة، وتنتهي تلقائياً.
    const pairingCodes = new Map();
    const PAIRING_TTL_MS = 10 * 60 * 1000;
    const prunePairingCodes = () => {
        const now = Date.now();
        for (const [code, entry] of pairingCodes) {
            if (!entry || entry.expiresAt <= now || entry.usedAt) pairingCodes.delete(code);
        }
    };
    // قرار منتج صارم: لا نسخ احتياطي سحابي لبيانات المطعم إطلاقاً،
    // ولا حتى خلف متغير بيئة. النسخ المحلي فقط.
    const cloudBackupEnabled = () => false;

    function outboxHandlers() {
        return {
            'menu.publish': async payload => {
                const endpoint = process.env.LAMSA_PUBLISH_URL || null;
                const secret = process.env.LAMSA_PUBLISH_SECRET || null;
                if (!endpoint || !secret) throw Object.assign(new Error('النشر غير مهيأ'), { code: 'PUBLISH_NOT_CONFIGURED' });
                return createPublishingAgent({ db, endpoint, secret }).publish({
                    tenantId, force: payload?.force === true, actor: payload?.actor || 'outbox'
                });
            },
            'backup.upload': async payload => {
                if (!cloudBackupEnabled()) throw Object.assign(new Error('النسخ السحابي معطّل بقرار صريح'), { code: 'CLOUD_BACKUP_DISABLED' });
                const endpoint = process.env.LAMSA_CLOUD_BACKUP_URL || null;
                const secret = process.env.LAMSA_BACKUP_UPLOAD_SECRET || null;
                if (!endpoint || !secret) throw Object.assign(new Error('رفع النسخ غير مهيأ'), { code: 'CLOUD_BACKUP_NOT_CONFIGURED' });
                return createBackupAgent({ db, endpoint, secret }).upload(payload?.name || null);
            },
            'license.register': async payload => {
                const agent = getLicenseAgent();
                const result = await agent.register(payload || {});
                // بعد نجاح التسجيل نجدول تجديد اليوم فوراً (لا مهمة مكررة: المفتاح اليومي).
                agent.enqueueDue(outbox);
                return result;
            },
            'license.refresh': async () => getLicenseAgent().refresh(),
            'orders.delivery': async () => {
                const result = await getDeliveryWorker().runOnce();
                if (result?.ok === false) throw Object.assign(new Error(result.message || result.error), { code: result.error || 'DELIVERY_FAILED' });
                return result;
            }
        };
    }

    if (!platformPublicKey) {
        if (unsignedConfigAllowed) {
            logger.warn('[lamsa] وضع تطوير: لا مفتاح منصة — يُسمح بإعداد غير موقّع (لا تستخدمه في الإنتاج)');
        } else {
            logger.warn('[lamsa] لا مفتاح منصة — سيُرفض أي إعداد غير موقّع. اضبط --public-key أو استخدم --allow-unsigned-config للتطوير فقط');
        }
    }

    const tenantSlug = db.tenantId;
    const eventClients = new Set();
    let deliveryWorker = null;
    let licenseAgent = null;

    // سجل الأحداث والطباعة مرتبطان بملف SQLite الحالي؛ يُعاد بناؤهما بعد الاستعادة.
    let eventLog = createEventLog({ db });
    let printQueue = createPrintQueue({ db, tenantId: tenantSlug });
    let printWorker = null;
    try { eventLog.trim(); } catch (error) { logger.warn?.('[events] trim failed', error?.message); }

    function currentKitchenState() {
        return stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
    }

    function currentPrinters() {
        return currentKitchenState().kitchenPrinters || [];
    }

    /**
     * نطاق الفروع الفعلي للمستخدم على السيرفر. لا يأتي من عميل أبداً:
     *   - owner: كل الفروع دائماً.
     *   - branch_ids صريح: هو النطاق ([] = كل الفروع للإداريين).
     *   - null (مستخدم قديم): يُقرأ من members بنفس البريد إن وُجد،
     *     ثم سياسة الدور: إداري = الكل، تشغيلي = الفرع الأساسي فقط.
     * النتيجة: { all, ids, primary, source }.
     */
    function resolveUserBranchScope(user) {
        const state = currentKitchenState();
        const allIds = (state.branches || []).map(branch => String(branch.id)).filter(Boolean);
        const permissions = Array.isArray(user?.permissions) ? user.permissions : [];
        const isOwner = user?.role === 'owner' || permissions.includes('*');
        if (isOwner) return { all: true, ids: allIds, primary: allIds[0] || null, source: 'owner' };
        let configured = Array.isArray(user?.branchIds) ? user.branchIds : null;
        if (configured == null && user?.email) {
            const email = String(user.email).trim().toLowerCase();
            const member = (state.members || []).find(entry => String(entry.email || '').trim().toLowerCase() === email);
            if (member && Array.isArray(member.branchIds)) configured = member.branchIds;
        }
        const valid = [...new Set((configured || []).filter(id => allIds.includes(String(id))).map(String))];
        if (valid.length) {
            return { all: valid.length === allIds.length, ids: valid, primary: valid[0], source: 'user' };
        }
        if (ALL_BRANCH_ROLES.has(user?.role)) {
            return { all: true, ids: allIds, primary: allIds[0] || null, source: 'role' };
        }
        // تشغيلي بلا نطاق صريح: فرع أساسي واحد فقط، لا «كل الفروع».
        const primary = allIds[0] || null;
        return { all: false, ids: primary ? [primary] : [], primary, source: 'default-primary' };
    }

    function branchScopeAllows(scope, branchId) {
        if (!scope) return false;
        if (!branchId) return scope.all;
        return scope.all || scope.ids.includes(String(branchId));
    }

    /** طلب صندوق بلا فرع لا يظهر لمستخدم مقيّد بفرع. */
    function inboxOrderVisible(scope, order) {
        const branchId = order?.branchId || order?.branch || null;
        if (!branchId) return Boolean(scope?.all);
        return branchScopeAllows(scope, branchId);
    }

    /** فرع استعلام مقيّد: null = كل المسموح، أو {error} عند طلب خارج النطاق. */
    function scopedBranchQuery(user, url) {
        const scope = resolveUserBranchScope(user);
        const requested = url.searchParams.get('branchId');
        if (requested === 'all') return scope.all ? { branchId: null } : { error: 'BRANCH_FORBIDDEN' };
        if (requested) {
            return branchScopeAllows(scope, requested)
                ? { branchId: requested }
                : { error: 'BRANCH_FORBIDDEN' };
        }
        if (!scope.all && !scope.primary) return { error: 'NO_BRANCH_ACCESS' };
        return { branchId: scope.all ? null : scope.primary };
    }

    /** قائمة فروع للاستعلام: null = بلا قيد (كل المسموح)، [] = لا شيء. */
    function branchIdsForQuery(scope, requested = null) {
        if (requested) return branchScopeAllows(scope, requested) ? [String(requested)] : null;
        return scope.all ? null : scope.ids;
    }

    function branchFromRequest(url) {
        const raw = url.searchParams.get('branchId');
        if (raw == null) return null;
        const value = String(raw).trim();
        return value || null;
    }

    function canReadStateStore(user, store) {
        if (!store) return false;
        if ((user?.permissions || []).includes('*')) return true;
        const policy = STATE_STORE_POLICIES[store];
        if (!policy) return false; // Deny by default لأي مخزن غير مصرّح به.
        if (policy.any === true) return true;
        return anyPermission(user, policy.permissions || []);
    }

    function stateDocBranchAllowed(store, id, data, scope) {
        if (!scope || scope.all) return true;
        const policy = STATE_STORE_POLICIES[store];
        if (!policy?.branch) return true;
        if (policy.branch === 'self') return scope.ids.includes(String(id));
        if (policy.branch === 'branchId') {
            const branchId = data?.branchId == null ? null : String(data.branchId);
            return Boolean(branchId) && scope.ids.includes(branchId);
        }
        if (policy.branch === 'optionalBranchId') {
            const branchId = data?.branchId == null ? null : String(data.branchId);
            return !branchId || scope.ids.includes(branchId);
        }
        if (policy.branch === 'branchIds') {
            const ids = Array.isArray(data?.branchIds) ? data.branchIds.map(String) : [];
            if (!ids.length) return false;
            return ids.some(branchId => scope.ids.includes(branchId));
        }
        return false;
    }

    /** إخفاء التكلفة/الربح عمن لا يملك تقارير أو محاسبة، مع إبقاء بيانات البيع. */
    function redactStateDoc(user, doc) {
        if (!doc?.data || typeof doc.data !== 'object') return doc;
        if (!['sales', 'refunds', 'payments'].includes(doc.store)) return doc;
        if (anyPermission(user, ['reports.view', 'accounting.view', 'accounting.journal', 'finance.reports.view'])) return doc;
        const clone = { ...doc.data };
        for (const key of ['costTotal', 'cost', 'profit', 'grossProfit', 'margin', 'marginPct', 'costFees', 'costFeeTotal']) {
            delete clone[key];
        }
        if (Array.isArray(clone.items)) {
            clone.items = clone.items.map(item => {
                if (!item || typeof item !== 'object') return item;
                const line = { ...item };
                for (const key of ['cost', 'costTotal', 'recipeCost', 'profit', 'margin']) delete line[key];
                return line;
            });
        }
        return { ...doc, data: clone };
    }

    function projectStateDoc(user, doc, scope) {
        if (!doc || !canReadStateStore(user, doc.store)) return null;
        if (!stateDocBranchAllowed(doc.store, doc.id, doc.data, scope)) return null;
        return redactStateDoc(user, doc);
    }

    /** كتابة قديمة: نرفض أي تغيير صريح على فرع خارج النطاق. */
    function findLegacyBranchViolation(scope, ops, current) {
        if (!scope || scope.all) return null;
        for (const op of ops || []) {
            const store = String(op.store || '');
            if (store === 'branches') {
                if (!scope.ids.includes(String(op.id))) return { store, id: op.id };
                continue;
            }
            const policy = STATE_STORE_POLICIES[store];
            if (!policy?.branch || policy.branch === 'self') continue;
            const data = op.type === 'delete'
                ? (current?.[store] || []).find(doc => String(doc.id) === String(op.id))
                : op.payload;
            if (!data || typeof data !== 'object') continue;
            if (policy.branch === 'branchIds') {
                const ids = Array.isArray(data.branchIds) ? data.branchIds.map(String) : [];
                if (ids.length && !ids.some(branchId => scope.ids.includes(branchId))) return { store, id: op.id };
                continue;
            }
            const branchId = data.branchId == null ? null : String(data.branchId);
            if (branchId && !scope.ids.includes(branchId)) return { store, id: op.id };
        }
        return null;
    }

    /** أي تغيير في مخزن مرتبط بالفرع يجب أن يقع داخل نطاق المستخدم. */
    function findOutOfScopeChange(scope, changes, current) {
        if (!scope || scope.all) return null;
        for (const change of changes || []) {
            const policy = STATE_STORE_POLICIES[change.store];
            if (!policy?.branch) continue;
            const data = change.type === 'delete'
                ? (current?.[change.store] || []).find(doc => String(doc.id) === String(change.id))
                : change.payload;
            if (!stateDocBranchAllowed(change.store, change.id, data, scope)) {
                return { store: change.store, id: change.id };
            }
        }
        return null;
    }

    /** تحقق من نطاق فروع مُرسل من إدارة الموظفين. undefined = لا تغيير. */
    function cleanBranchScopeInput(value, knownBranchIds) {
        if (value === undefined) return { ok: true, value: undefined };
        if (value === null) return { ok: true, value: null };
        if (!Array.isArray(value) || value.length > 50) {
            return { ok: false, error: 'INVALID_BRANCH_SCOPE' };
        }
        const unique = [...new Set(value.map(item => String(item || '').trim()).filter(Boolean))];
        if (unique.some(id => id.length > 80 || !knownBranchIds.includes(id))) {
            return { ok: false, error: 'UNKNOWN_BRANCH' };
        }
        return { ok: true, value: unique };
    }

    function createKitchenWorker() {
        try { printQueue.recoverStale(); } catch (error) { logger.warn?.('[print] recover failed', error?.message); }
        const worker = createPrintWorker({
            queue: printQueue,
            getPrinters: currentPrinters,
            adapter: createPrintAdapter({ allowSystem: Boolean(desktopMode) }),
            intervalMs: 3000,
            onJob: ({ job, ok }) => {
                if (!job) return;
                try {
                    broadcastEvent('kitchen.printer.status', {
                        printerId: job.printerId,
                        jobId: job.id,
                        status: job.status,
                        ticketId: job.ticketId
                    }, { branchId: job.branchId, actor: 'printer-worker' });
                } catch { /* لا يفشل الطباعة بسبب البث */ }
            }
        });
        if (autoStartPrint) worker.start();
        return worker;
    }
    printWorker = createKitchenWorker();

    function getLicenseAgent() {
        if (!licenseAgent) {
            licenseAgent = createLicenseAgent({
                db,
                endpoint: process.env.LAMSA_LICENSE_URL || null,
                secret: process.env.LAMSA_LICENSE_SECRET || null,
                tenantId
            });
        }
        return licenseAgent;
    }

    /** بعد استبدال ملف SQLite يجب إعادة بناء كل ما يحمل مرجعاً للقاعدة القديمة. */
    function rebindAfterRestore() {
        try { outbox.stop(); } catch { /* ignore */ }
        try { deliveryWorker?.stop(); } catch { /* ignore */ }
        try { printWorker?.stop(); } catch { /* ignore */ }
        deliveryWorker = null;
        licenseAgent = null;
        eventLog = createEventLog({ db });
        printQueue = createPrintQueue({ db, tenantId: tenantSlug });
        printWorker = createKitchenWorker();
        outbox = createOutbox({ db, logger });
        if (autoStartOutbox) {
            try { outbox.start({ handlers: outboxHandlers() }); } catch (error) { logger.warn?.('[outbox] restart failed', error?.message); }
            if (autoLicenseAgent) { try { getLicenseAgent().schedule(outbox); } catch (error) { logger.warn?.('[license] restart failed', error?.message); } }
        }
        if (autoStartDelivery) {
            try { getDeliveryWorker().start(); } catch (error) { logger.warn?.('[orders] restart failed', error?.message); }
        }
    }

    function getDeliveryWorker() {
        if (!deliveryWorker) {
            deliveryWorker = createOrderDeliveryWorker({
                db,
                endpoint: process.env.LAMSA_DELIVERY_URL || null,
                secret: process.env.LAMSA_DELIVERY_SECRET || null,
                tenantId,
                logger
            });
        }
        return deliveryWorker;
    }

    /**
     * كتابة الحدث في SQLite أولاً ثم بثه للمشتركين. لا يرمي خطأ إلى مسار
     * البيع/الإجراء؛ غياب البث أو فشل الطابعة لا يلغي عملية ناجحة.
     */
    function broadcastEvent(type, data, { branchId = null, actor = null } = {}) {
        let row = null;
        try {
            row = eventLog.append({ tenantId, type, data, branchId, actor });
        } catch (error) {
            logger.warn?.('[events] persist failed', error?.message);
        }
        const frame = row
            ? `id: ${row.id}\nevent: ${type}\ndata: ${JSON.stringify(data)}\n\n`
            : `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
        for (const client of [...eventClients]) {
            const policy = EVENT_CHANNELS[client.channels];
            if (!policy || !policy.accepts(type)) continue;
            if (client.branchId && branchId && client.branchId !== branchId) continue;
            // نُعيد التحقق من المستخدم عند كل حدث: تعطيل الحساب أو سحب
            // الصلاحية يجب أن يقطع البث فوراً لا عند إعادة الاتصال.
            let fresh = null;
            try { fresh = db.getUser(client.userId); } catch { fresh = null; }
            if (!fresh || !fresh.active) { closeEventClient(client); continue; }
            if (policy.permission && !hasPermission(fresh, policy.permission)) {
                closeEventClient(client);
                continue;
            }
            // تغيير نطاق الفروع أثناء الاتصال يقطع البث بدل الاستمرار بنطاق قديم.
            let scope = null;
            try { scope = resolveUserBranchScope(fresh); } catch { scope = null; }
            if (!scope
                || (!client.branchId && !scope.all)
                || (client.branchId && !branchScopeAllows(scope, client.branchId))) {
                closeEventClient(client);
                continue;
            }
            try { client.res.write(frame); } catch { eventClients.delete(client); }
        }
        return row;
    }

    function closeEventClient(client) {
        eventClients.delete(client);
        try { client.res.end(); } catch { /* ignore */ }
    }

    function publishTicketEvent(action, ticket, actor = null) {
        if (!ticket) return null;
        const type = `kitchen.ticket.${action}`;
        try {
            db.audit({ actor: actor || 'system', action: type, detail: `${ticket.number || ticket.id} • ${ticket.station || ''}` });
        } catch { /* التدقيق لا يمنع البث */ }
        return broadcastEvent(type, { ticket, branchId: ticket.branchId || null }, {
            branchId: ticket.branchId || null, actor
        });
    }

    function publishTickets(tickets = [], actor = null) {
        const rows = [];
        for (const ticket of tickets) {
            const row = publishTicketEvent('created', ticket, actor);
            if (row) rows.push(row);
        }
        return rows;
    }

    function publishTicketStatus(ticket, actor = null) {
        if (!ticket) return null;
        const action = ticket.status === 'cancelled' ? 'cancelled'
            : ticket.status === 'ready' ? 'ready' : 'updated';
        return publishTicketEvent(action, ticket, actor);
    }

    /** طابور الطباعة fail-open: لا يُفشل تذكرة أو بيعاً. */
    function queuePrintJobs(tickets = [], actor = null) {
        if (!Array.isArray(tickets) || !tickets.length) return [];
        try {
            const state = currentKitchenState();
            const branchNames = Object.fromEntries((state.branches || []).map(branch => [branch.id, branch.name || branch.id]));
            return printQueue.enqueueTickets(tickets, {
                printers: state.kitchenPrinters || [],
                tenantName: state.tenant?.name || '',
                branchNames,
                createdBy: actor || 'system'
            });
        } catch (error) {
            logger.warn?.('[print] enqueue failed', error?.message);
            return [];
        }
    }

    /**
     * قبول طلب أونلاين = إنشاء تذاكر المطبخ في معاملة ذرّية، ثم وسم الصندوق.
     * الطلب غير المقبول لا ينتج تذكرة. التكرار لا يضاعف (dedupeKey + ops_log).
     */
    function createTicketsForInboxOrder(row, actor = 'system') {
        let order = null;
        try { order = JSON.parse(row.payload || '{}'); } catch { order = null; }
        if (!order || !Array.isArray(order.items) || !order.items.length) return [];
        const current = currentKitchenState();
        const requestedBranch = order.branchId == null ? null : String(order.branchId).trim();
        if (requestedBranch && !(current.branches || []).some(branch => branch.id === requestedBranch)) {
            // لا نوجّه طلباً إلى فرع افتراضي عند إرسال فرع غير معروف.
            throw Object.assign(new Error('فرع الطلب غير معروف — الطلب ما زال معلّقاً'), {
                status: 422, code: 'UNKNOWN_BRANCH'
            });
        }
        const branchId = requestedBranch || (current.branches?.[0]?.id || 'main');
        const items = order.items.map(item => {
            const product = (current.products || []).find(entry => String(entry.id) === String(item.productId || item.id));
            const modifiers = Array.isArray(item.modifiers)
                ? item.modifiers.map(entry => entry?.name || entry).filter(Boolean).join('، ')
                : '';
            return {
                productId: item.productId || item.id || product?.id || null,
                name: item.name || product?.name || 'صنف',
                qty: item.qty ?? item.quantity ?? 1,
                note: [item.note || item.notes || '', modifiers].filter(Boolean).join(' — ')
            };
        });
        const reference = order.location || order.table || order.number || order.orderNumber || null;
        const next = structuredClone(current);
        const tickets = appendKitchenTickets(next, {
            items,
            branchId,
            source: 'online',
            orderId: row.cloud_id,
            tableNumber: reference ? String(reference).slice(0, 40) : null,
            tableName: reference ? String(reference).slice(0, 40) : null,
            customerName: order.customerName || null,
            tenantId
        }, { by: actor, dedupeKey: `order:${row.cloud_id}` });
        if (!tickets.length) {
            // سبق إنشاء التذاكر (إعادة محاولة بعد انقطاع) — نعيد الموجود فعلاً.
            return (current.kitchenTickets || []).filter(ticket =>
                ticket.source === 'online' && ticket.orderId === row.cloud_id);
        }
        const ops = diffState(current, next);
        if (!ops.length) return [];
        const committed = db.applyCommit({
            idempotencyKey: `inbox:kitchen:${row.id}`,
            actor,
            ops,
            atomic: true
        });
        if (committed.conflicts?.length) {
            throw Object.assign(new Error('تعارض أثناء إنشاء تذاكر الطلب'), { status: 409 });
        }
        if (committed.duplicate) {
            // طلب متزامن/إعادة محاولة: لا تبثّ وتطبع تذاكر لم تُثبَّت في هذه المعاملة.
            return (currentKitchenState().kitchenTickets || []).filter(ticket =>
                ticket.source === 'online' && ticket.orderId === row.cloud_id);
        }
        db.audit({ actor, action: 'order.inbox.tickets', detail: `${row.cloud_id} • ${tickets.length}` });
        publishTickets(tickets, actor);
        queuePrintJobs(tickets, actor);
        return tickets;
    }

    function requestHostname(req) {
        const raw = String(req.headers.host || '').trim().toLowerCase();
        if (!raw) return '';
        if (raw.startsWith('[')) return raw.slice(1, raw.indexOf(']'));
        return raw.split(':')[0];
    }

    function hostAllowed(req) {
        const host = requestHostname(req);
        if (!host) return false;
        if (allowedHostsList.includes(host)) return true;
        if (host === 'localhost' || host.endsWith('.localhost')) return true;
        if (net.isIP(host)) return true; // لا اعتماد على أسماء نطاقات قابلة لإعادة التوجيه
        return false;
    }

    function originAllowed(req, origin) {
        if (!origin) return true;
        if (origin === 'null') return false;
        if (allowedOriginsList.includes(origin)) return true;
        try {
            const parsed = new URL(origin);
            const host = String(req.headers.host || '').toLowerCase();
            const scheme = tls || req.socket?.encrypted ? 'https' : 'http';
            return parsed.host.toLowerCase() === host && parsed.protocol === `${scheme}:`;
        } catch { return false; }
    }

    function applySecurityHeaders(res, { html = false } = {}) {
        for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
        if (tls) res.setHeader('strict-transport-security', 'max-age=15552000');
        if (html) res.setHeader('content-security-policy', CONTENT_SECURITY_POLICY);
    }

    function serveStatic(req, res, url) {
        if (!serveOps || (req.method !== 'GET' && req.method !== 'HEAD')) {
            json(res, 404, { ok: false, error: 'NOT_FOUND' });
            return;
        }
        let pathname;
        try { pathname = decodeURIComponent(url.pathname); } catch { json(res, 400, { ok: false, error: 'BAD_PATH' }); return; }
        if (pathname === '/' || pathname === '/ops') {
            res.writeHead(302, { location: '/ops/', ...SECURITY_HEADERS });
            res.end();
            return;
        }
        if ((!STATIC_PREFIXES.some(prefix => pathname.startsWith(prefix)) && !STATIC_FILES.has(pathname)) || pathname.includes('\0')) {
            json(res, 404, { ok: false, error: 'NOT_FOUND' });
            return;
        }
        let filePath = path.resolve(rootDir, `.${pathname}`);
        const relative = path.relative(rootDir, filePath);
        const insideAllowed = relative === 'ops' || relative.startsWith(`ops${path.sep}`)
            || relative === path.join('js', 'ops') || relative.startsWith(`js${path.sep}ops${path.sep}`)
            || relative === path.join('js', 'platform') || relative.startsWith(`js${path.sep}platform${path.sep}`)
            || relative === 'shared' || relative.startsWith(`shared${path.sep}`)
            || relative === path.join('js', 'ui-utils.js');
        if (relative.startsWith('..') || path.isAbsolute(relative) || !insideAllowed) {
            json(res, 403, { ok: false, error: 'FORBIDDEN' });
            return;
        }
        if (existsSync(filePath) && statSync(filePath).isDirectory()) filePath = path.join(filePath, 'index.html');
        if (!existsSync(filePath) || !statSync(filePath).isFile()) {
            json(res, 404, { ok: false, error: 'NOT_FOUND' });
            return;
        }
        const extension = path.extname(filePath).toLowerCase();
        const isHtml = extension === '.html';
        applySecurityHeaders(res, { html: isHtml });
        res.setHeader('content-type', MIME[extension] || 'application/octet-stream');
        // ملفات القشرة والخدمة يجب أن تُتحقق دائماً حتى يصل التحديث للمتصفح
        res.setHeader('cache-control', 'no-cache');
        if (pathname === '/ops/sw.js') res.setHeader('service-worker-allowed', '/ops/');
        if (req.method === 'HEAD') {
            res.writeHead(200, { 'content-length': statSync(filePath).size });
            res.end();
            return;
        }
        res.writeHead(200);
        res.end(readFileSync(filePath));
    }

    function entitlements() {
        const config = db.getConfig();
        if (!config) return null;
        const ent = resolveLocalEntitlements(config);
        let cloud = null;
        try { cloud = JSON.parse(db.raw.prepare('SELECT value FROM meta WHERE key = ?').get('license_cloud')?.value || 'null'); } catch { cloud = null; }
        if (cloud && (cloud.revoked === true || (cloud.tenantStatus && cloud.tenantStatus !== 'active'))) {
            const reason = cloud.revoked === true ? 'revoked' : cloud.tenantStatus;
            return {
                config,
                ent: {
                    ...ent,
                    status: reason === 'revoked' ? 'revoked' : ent.status,
                    writable: false,
                    license: {
                        ...(ent.license || {}),
                        state: reason === 'revoked' ? 'revoked' : ent.license?.state,
                        active: false,
                        writable: false,
                        label: reason === 'revoked' ? 'الجهاز ملغى من المنصة' : 'المطعم موقوف من المنصة',
                        cloudCheckedAt: cloud.at || cloud.checkedAt || null
                    }
                }
            };
        }
        return { config, ent };
    }

    function authenticate(req, device) {
        const header = req.headers.authorization || '';
        const token = header.startsWith('Bearer ') ? header.slice(7) : null;
        if (!token) return { error: 'UNAUTHENTICATED', status: 401 };
        const payload = verifyToken(token, db.serviceSecret());
        if (!payload) return { error: 'SESSION_EXPIRED', status: 401 };
        // الجلسة مربوطة بالجهاز وبإصدار جلسة المستخدم
        if (!device || payload.did !== device.id) return { error: 'SESSION_EXPIRED', status: 401 };
        const user = db.getUser(payload.uid);
        if (!user || !user.active) return { error: 'MEMBERSHIP_INACTIVE', status: 403 };
        if (Number(payload.epoch || 1) !== Number(db.sessionEpoch(user.id))) {
            return { error: 'SESSION_EXPIRED', status: 401 };
        }
        // تدوير مفتاح الجهاز يُبطل كل رموز الجلسة القديمة لذلك الجهاز
        if (Number(payload.de || 1) !== Number(device.keyEpoch || 1)) {
            return { error: 'SESSION_EXPIRED', status: 401 };
        }
        return { user, token: payload };
    }

    function forbidden(res, code, message, details = {}) {
        json(res, 403, { ok: false, error: code, message, ...details });
    }

    function requireOpenFinancialPeriod(res, current, date = new Date()) {
        try {
            assertFinancialPeriodOpen(current, new Date(`${String(date).slice(0, 10)}T12:00:00`));
            return true;
        } catch (error) {
            json(res, 409, {
                ok: false, error: error.code || 'FINANCIAL_PERIOD_CLOSED',
                message: error.message || 'الفترة المالية مقفلة — لا يمكن الترحيل فيها',
                period: error.period || null
            });
            return false;
        }
    }

    function hasPermission(user, permission) {
        const list = user?.permissions || [];
        return list.includes('*') || list.includes(permission);
    }

    function requirePermission(res, user, permission) {
        if (hasPermission(user, permission)) return true;
        forbidden(res, 'PERMISSION_DENIED', 'لا تملك صلاحية لهذه العملية', { permission });
        return false;
    }

    /** التحقق من الترخيص والميزة على السيرفر قبل الكتابة */
    function authorizeOps(res, user, ops) {
        const state = entitlements();
        if (!state && configRequired) {
            forbidden(res, 'CONFIG_REQUIRED', 'الخدمة لم تُجهّز بعد — يجب تطبيق إعداد موقّع من المنصة');
            return false;
        }
        if (state) {
            if (state.ent.status === 'suspended') {
                forbidden(res, 'TENANT_INACTIVE', 'المطعم موقوف من المنصة');
                return false;
            }
            if (!state.ent.writable) {
                forbidden(res, 'LICENSE_INACTIVE', 'الترخيص غير فعّال — الكتابة متوقفة', { license: state.ent.license?.state });
                return false;
            }
        }
        for (const op of ops) {
            const access = accessForOperation(op);
            if (state) {
                const gate = canWriteStore(state.ent, op.store, access.feature);
                if (!gate.ok) {
                    forbidden(res, gate.reason, 'هذه الميزة غير مشمولة في اشتراك المطعم', { store: op.store, feature: gate.feature });
                    return false;
                }
            }
            const list = user.permissions || [];
            if (!list.includes('*') && !list.includes(access.permission)) {
                forbidden(res, 'PERMISSION_DENIED', 'لا تملك صلاحية لهذه العملية', { store: op.store, permission: access.permission });
                return false;
            }
        }
        return true;
    }

    const LIMIT_LABELS = {
        products: 'الأصناف', branches: 'الفروع', users: 'المستخدمون',
        devices: 'الأجهزة', monthlyOrders: 'الطلبات الشهرية', storageMb: 'التخزين'
    };

    function limitFor(key) {
        const value = entitlements()?.ent?.limits?.[key];
        if (value === null || value === undefined) return null;
        const numeric = Number(value);
        return Number.isFinite(numeric) ? numeric : null;
    }

    /**
     * بوابة الحدود المركزية: current + adding يجب ألا يتجاوز الحد.
     * تُستخدم في كل مسار إنشاء على السيرفر (لا تعتمد على الواجهة).
     */
    function ensureCapacity(res, key, current, adding = 1) {
        const limit = limitFor(key);
        if (limit === null) return true;
        const used = Math.max(0, Number(current) || 0);
        const extra = Math.max(0, Number(adding) || 0);
        if (used + extra <= limit) return true;
        json(res, 409, {
            ok: false,
            error: 'LIMIT_EXCEEDED',
            message: `تجاوزت حد ${LIMIT_LABELS[key] || key} في الاشتراك`,
            resource: key,
            limit,
            current: used,
            requested: extra
        });
        return false;
    }

    function newDocCount(ops, store) {
        const ids = new Set();
        for (const op of ops) {
            if (op?.store !== store || op.type === 'delete') continue;
            const exists = db.getDoc(store, op.id);
            if (!exists) ids.add(String(op.id));
        }
        return ids.size;
    }

    function saleMonth(op) {
        const payload = op?.payload || {};
        const at = payload.createdAt || payload.date || payload.issuedAt || new Date().toISOString();
        return String(at).slice(0, 7);
    }

    function newSalesThisMonth(ops) {
        const month = new Date().toISOString().slice(0, 7);
        const ids = new Set();
        for (const op of ops) {
            if (op?.store !== 'sales' || op.type === 'delete') continue;
            if (saleMonth(op) !== month) continue;
            if (!db.getDoc('sales', op.id)) ids.add(String(op.id));
        }
        return ids.size;
    }

    /** كل حدود الإنشاء على دفعة واحدة — قبل أي كتابة ذرّية */
    function assertCommitLimits(res, ops) {
        const checks = [
            { key: 'products', store: 'products', current: () => db.countStore('products') },
            { key: 'branches', store: 'branches', current: () => db.countStore('branches') },
            { key: 'monthlyOrders', count: () => newSalesThisMonth(ops), current: () => db.countMonthlySales() }
        ];
        for (const check of checks) {
            const adding = check.count ? check.count() : newDocCount(ops, check.store);
            if (!adding) continue;
            if (!ensureCapacity(res, check.key, check.current(), adding)) return false;
        }
        const storageLimit = limitFor('storageMb');
        if (storageLimit !== null) {
            const bytesLimit = storageLimit * 1024 * 1024;
            const incoming = ops.reduce((total, op) => {
                if (op.type === 'delete') return total;
                return total + Buffer.byteLength(JSON.stringify(op.payload ?? {}), 'utf8') + 512;
            }, 0);
            const currentBytes = db.databaseBytes();
            if (currentBytes + incoming > bytesLimit) {
                json(res, 409, {
                    ok: false, error: 'LIMIT_EXCEEDED', message: 'تجاوزت حد التخزين في الاشتراك',
                    resource: 'storageMb', limit: storageLimit,
                    current: Math.round(currentBytes / 1024 / 1024 * 100) / 100,
                    requested: Math.round(incoming / 1024 / 1024 * 100) / 100
                });
                return false;
            }
            // حدّ صارم على مستوى SQLite: حتى لو أخطأ التقدير لن تُكتب بيانات تتجاوز الحد
            db.setMaxBytes(bytesLimit);
        }
        return true;
    }

    function isLoopbackRequest(req) {
        const address = String(req.socket.remoteAddress || '');
        const isLoopback = address === '::1' || address === '127.0.0.1' || address.endsWith('127.0.0.1');
        if (!isLoopback) return false;
        const originHost = (() => {
            try { return req.headers.origin ? new URL(req.headers.origin).hostname : null; }
            catch { return 'invalid'; }
        })();
        return !originHost || originHost === '127.0.0.1' || originHost === '::1' || originHost === 'localhost';
    }

    async function applyPlatformConfig(req, res) {
        const body = await readBody(req);
        const config = body.config;
        if (!config || config.tenantId !== tenantSlug) {
            json(res, 400, { ok: false, error: 'INVALID_CONFIG', message: 'إعداد لمطعم آخر أو ناقص' });
            return;
        }
        if (platformPublicKey) {
            if (!config.signature) {
                json(res, 403, { ok: false, error: 'BAD_SIGNATURE', reason: 'UNSIGNED_CONFIG', message: 'الإعداد غير موقّع — مطلوب توقيع المنصة' });
                return;
            }
            const verdict = verifyTenantConfigWithKeys(config, Array.isArray(platformPublicKey) ? platformPublicKey : [platformPublicKey]);
            if (!verdict.ok) {
                json(res, 403, { ok: false, error: 'BAD_SIGNATURE', message: 'توقيع الإعداد غير صالح', reason: verdict.reason });
                return;
            }
        } else if (!unsignedConfigAllowed) {
            json(res, 503, {
                ok: false,
                error: 'SIGNING_KEY_REQUIRED',
                message: 'لا يمكن التحقق من الإعداد: مفتاح المنصة العام غير مضبوط. اضبط --public-key قبل تطبيق أي إعداد.'
            });
            return;
        }
        const current = db.getConfig();
        if (current?.issuedAt && config.issuedAt && new Date(config.issuedAt) < new Date(current.issuedAt)) {
            json(res, 409, { ok: false, error: 'STALE_CONFIG', message: 'إعداد أقدم من المطبّق حالياً — رفض لإعادة التراجع' });
            return;
        }
        db.setConfig(config);
        const state = entitlements();
        json(res, 200, { ok: true, license: state.ent.license.state, features: state.ent.enabled.length });
    }

    /**
     * تثبيت عملية مالية: idempotency + تفويض مخازن + diffState + applyCommit.
     * يعيد true إذا أرسل الرد، حتى يعود المسار مباشرة.
     */
    function commitFinance(res, { current, next, action, token, user, body = {}, result = {}, detail = '', authorizeStores = null, onCommitted = null }) {
        const ops = diffState(current, next);
        if (!ops.length) {
            json(res, 200, { ok: true, duplicate: true, ...result });
            return true;
        }
        // القيود هنا نظامية ناتجة عن العملية المالية وليست كتابة يدوية؛
        // نتحقق من صلاحية المخزن المالي/الفترة نفسها، لا من accounting.journal.
        let gateOps = ops.filter(op => !['journals', 'auditLog'].includes(String(op.store))
            && !(op.store === 'financialAccounts' && op.payload?.system === true));
        // عمليات مركّبة (مثل تسوية طاولة) تُفحص على مخازنها الجوهرية فقط؛
        // قيود المحاسبة والمخزون نظامية وتُنتج عن البيع نفسه.
        if (Array.isArray(authorizeStores)) gateOps = gateOps.filter(op => authorizeStores.includes(op.store));
        if (gateOps.length && !authorizeOps(res, user, gateOps)) return true;
        const outOfScope = findOutOfScopeChange(resolveUserBranchScope(user), ops, current);
        if (outOfScope) {
            json(res, 403, { ok: false, error: 'BRANCH_FORBIDDEN', message: 'العملية تمس فرعاً خارج نطاقك', store: outOfScope.store });
            return true;
        }
        const fingerprint = sha256(stableStringify({ ...body, idempotencyKey: undefined }));
        const key = `finance:${action}:${token}:${fingerprint.slice(0, 16)}`;
        // فرق مهم: db.applyCommit يكتب سطر _commit بالمفتاح الكامل، وسطراً
        // لكل عملية بلاحقة. نبحث عن _commit أولاً ثم عن إعادة استخدام التوكن.
        const committedBefore = db.raw.prepare('SELECT result FROM ops_log WHERE key = ?').get(key);
        if (committedBefore) {
            let stored = null;
            try { stored = JSON.parse(committedBefore.result || 'null'); } catch { stored = null; }
            json(res, 200, { ok: true, duplicate: true, result: stored });
            return true;
        }
        const prior = db.raw.prepare('SELECT key FROM ops_log WHERE key LIKE ? LIMIT 1').get(`finance:${action}:${token}:%`);
        if (prior) {
            json(res, 409, { ok: false, error: 'IDEMPOTENCY_CONFLICT', message: 'نفس مفتاح العملية استُخدم لطلب مالي مختلف' });
            return true;
        }
        let committed;
        try {
            committed = db.applyCommit({ idempotencyKey: key, actor: user.email, ops, atomic: true });
        } catch (error) {
            json(res, error?.status || 500, { ok: false, error: error?.code || 'COMMIT_FAILED', message: error?.message || 'تعذر تثبيت العملية المالية' });
            return true;
        }
        if (committed.conflicts?.length) {
            json(res, 409, { ok: false, error: 'CONFLICT', message: 'تغيّرت البيانات المالية أثناء العملية', conflicts: committed.conflicts });
            return true;
        }
        // نخزّن نتيجة العملية نفسها في سطر _commit حتى تُعيد إعادة المحاولة
        // النتيجة الأصلية (رقم الفاتورة/الجلسة) لا سجل العمليات فقط.
        try {
            db.raw.prepare('UPDATE ops_log SET result = ? WHERE key = ?').run(JSON.stringify(result), key);
        } catch { /* السجل ليس جزءاً من الذرّية المالية */ }
        db.audit({ actor: user.email, action: `finance.${action}.v1`, detail: detail || action });
        // الأحداث/الطباعة بعد التثبيت فقط. أي فشل هنا لا يلغي العملية الناجحة.
        try { onCommitted?.({ committed, result, current, next }); } catch (error) { logger.warn?.('[events] post-commit', error?.message); }
        json(res, 200, { ok: true, duplicate: Boolean(committed.duplicate), ...result });
        return true;
    }

    const requestHandler = async (req, res) => {
        let route = `${req.method} ${String(req.url || '').split('?')[0]}`;
        try {
            applySecurityHeaders(res);
            // منع DNS rebinding: لا نقبل Host عشوائياً
            if (!hostAllowed(req)) {
                json(res, 421, { ok: false, error: 'HOST_NOT_ALLOWED', message: 'اسم المضيف غير مسموح لهذه الخدمة' });
                return;
            }

            const url = new URL(req.url, 'http://local');
            const isApi = url.pathname.startsWith('/api/') || url.pathname === '/health'
                || (localCaPem && url.pathname === '/lamsa-ca.pem');
            if (!isApi) { serveStatic(req, res, url); return; }

            const origin = req.headers.origin || '';
            if (!originAllowed(req, origin)) {
                json(res, 403, { ok: false, error: 'ORIGIN_NOT_ALLOWED', message: 'أصل الطلب غير مسموح' });
                return;
            }
            const cors = corsHeaders(origin);
            for (const [name, value] of Object.entries(cors)) res.setHeader(name, value);

            if (req.method === 'OPTIONS') {
                res.writeHead(204, { ...SECURITY_HEADERS, ...cors, vary: 'origin' });
                res.end();
                return;
            }

            // حماية CSRF: الطلبات المتغيّرة JSON + ترويسة مخصصة لا تستطيع
            // نماذج HTML إرسالها، وpreflight من أصل غير مسموح يُرفض أعلاه.
            const mutating = !['GET', 'HEAD'].includes(req.method);
            if (mutating) {
                const contentType = String(req.headers['content-type'] || '').toLowerCase();
                if (!contentType.startsWith('application/json')) {
                    json(res, 415, { ok: false, error: 'UNSUPPORTED_MEDIA_TYPE', message: 'يجب إرسال JSON' });
                    return;
                }
                if (!CLIENT_HEADER || !/^[a-z0-9._-]{3,40}$/i.test(String(req.headers[CLIENT_HEADER] || ''))) {
                    json(res, 403, { ok: false, error: 'CSRF_HEADER_REQUIRED', message: 'ترويسة العميل المخصصة مطلوبة' });
                    return;
                }
            }

            route = `${req.method} ${url.pathname}`;
            if (route === 'GET /lamsa-ca.pem' && localCaPem) {
                res.writeHead(200, {
                    ...SECURITY_HEADERS,
                    'content-type': 'application/x-pem-file; charset=utf-8',
                    'content-disposition': 'inline; filename="lamsa-ca.pem"',
                    'cache-control': 'no-store'
                });
                res.end(localCaPem);
                return;
            }
            if (desktopEdition && route === 'GET /api/local/identity') {
                json(res, 200, {
                    ok: true,
                    edition: 'desktop',
                    tenantId: tenantSlug,
                    caFingerprint: localCaFingerprint,
                    caKeyFingerprint: caKeyFingerprint(),
                    tlsFingerprint,
                    caUrl: localCaPem ? '/lamsa-ca.pem' : null,
                    issuedAt: new Date().toISOString()
                });
                return;
            }
            // إثبات ملكية CA: يوقّع تحدياً بمفتاح CA الخاص (لا يخرج المفتاح).
            // يمنع خادماً مزيّفاً ينسخ شهادة CA العامة فقط.
            if (desktopEdition && route === 'POST /api/local/identity') {
                const challengeLimit = db.hitRateLimit({
                    scope: 'identity-challenge', identifier: clientIp(req) || 'unknown',
                    windowMs: 60000, max: 60, maxKeys: 2000
                });
                if (!challengeLimit.allowed) {
                    json(res, 429, { ok: false, error: 'TOO_MANY_ATTEMPTS' });
                    return;
                }
                const body = await readBody(req);
                const challenge = String(body.challenge || '');
                if (!/^[A-Za-z0-9._~-]{16,256}$/.test(challenge)) {
                    json(res, 400, { ok: false, error: 'INVALID_CHALLENGE' });
                    return;
                }
                if (typeof identitySigner !== 'function') {
                    json(res, 503, { ok: false, error: 'IDENTITY_SIGNER_MISSING' });
                    return;
                }
                let signature = null;
                try { signature = identitySigner(challenge); } catch { /* below */ }
                if (!signature) {
                    json(res, 503, { ok: false, error: 'IDENTITY_SIGNER_FAILED' });
                    return;
                }
                json(res, 200, {
                    ok: true, tenantId: tenantSlug,
                    caFingerprint: localCaFingerprint,
                    caKeyFingerprint: caKeyFingerprint(),
                    tlsFingerprint,
                    challenge,
                    algorithm: 'RSASSA-PKCS1-v1_5-SHA256',
                    signature,
                    caPublicKey: typeof caPublicKeyDer === 'string' ? caPublicKeyDer : null
                });
                return;
            }
            if (route === 'GET /health') {
                const state = entitlements();
                json(res, 200, {
                    ok: true,
                    tenantId: tenantSlug,
                    storage: 'local-sqlite',
                    schema: SCHEMA_VERSION,
                    provisioned: Boolean(state),
                    license: state?.ent?.license?.state || null,
                    edition: desktopEdition ? 'desktop' : 'network',
                    cursor: db.stats().cursor,
                    time: new Date().toISOString()
                });
                return;
            }

            // إيقاف صريح للخدمة: loopback + رمز runtime فقط. هذا هو المسار
            // الذي يستخدمه Tray لإغلاق SQLite بأمان بدل قتل العملية.
            if (desktopEdition && route === 'POST /api/local/shutdown') {
                if (!isLoopbackRequest(req)) {
                    json(res, 403, { ok: false, error: 'LOOPBACK_ONLY', message: 'إيقاف الخدمة متاح على هذا الجهاز فقط' });
                    return;
                }
                if (!shutdownToken || String(req.headers['x-lamsa-shutdown'] || '') !== shutdownToken) {
                    json(res, 403, { ok: false, error: 'SHUTDOWN_FORBIDDEN', message: 'رمز إيقاف الخدمة غير صالح' });
                    return;
                }
                if (typeof onShutdownRequest !== 'function') {
                    json(res, 503, { ok: false, error: 'SHUTDOWN_UNAVAILABLE', message: 'لا يوجد معالج إيقاف' });
                    return;
                }
                json(res, 202, { ok: true, stopping: true });
                res.once('finish', () => setImmediate(() => {
                    Promise.resolve().then(onShutdownRequest).catch(error => logger.error?.('[lifecycle] shutdown', error?.message));
                }));
                return;
            }

            // جلسة سطح المكتب: تُصدر تلقائياً لطلبات loopback فقط.
            // لا تُتاح هذه النقطة في وضع الشبكة العادي إطلاقاً.
            if (desktopEdition && route === 'POST /api/local/session') {
                if (!isLoopbackRequest(req)) {
                    json(res, 403, { ok: false, error: 'LOOPBACK_ONLY', message: 'جلسة سطح المكتب متاحة على هذا الجهاز فقط' });
                    return;
                }
                const key = desktopDeviceKey;
                const row = key ? db.deviceByKey(key) : null;
                const owner = db.listUsers().find(u => u.role === 'owner' && u.active !== false);
                if (!row || row.status !== 'active' || !owner) {
                    json(res, 503, { ok: false, error: 'DESKTOP_NOT_READY', message: 'نسخة سطح المكتب لم تُجهّز بعد' });
                    return;
                }
                if (!db.getConfig()) {
                    json(res, 503, {
                        ok: false, error: 'LICENSE_REQUIRED',
                        message: 'يلزم تطبيق إعداد ترخيص موقّع من المنصة قبل بدء الجلسة'
                    });
                    return;
                }
                const device = db.getDevice(row.id);
                // الجلسة التلقائية لا تتجاوز حد الأجهزة في خطة الاشتراك.
                const deviceLimit = limitFor('devices');
                const activeDevices = db.countDevices({ status: 'active' });
                if (deviceLimit !== null && activeDevices > deviceLimit) {
                    json(res, 403, {
                        ok: false, error: 'LIMIT_EXCEEDED', resource: 'devices',
                        limit: deviceLimit, current: activeDevices,
                        message: 'تجاوزت خطة الاشتراك حد الأجهزة — أوقف جهازاً آخر أولاً'
                    });
                    return;
                }
                const { token, expiresAt } = issueToken({
                    uid: owner.id,
                    secret: db.serviceSecret(),
                    deviceId: device.id,
                    epoch: owner.sessionEpoch,
                    deviceEpoch: device.keyEpoch
                });
                db.audit({ actor: owner.email, action: 'login', detail: 'جلسة سطح مكتب تلقائية' });
                json(res, 200, { ok: true, token, expiresAt, user: owner, tenantId: tenantSlug, deviceKey: key, edition: 'desktop' });
                return;
            }

            // إقران جهاز شبكة: توليد الرمز من loopback فقط (Tray/الإعدادات).
            // لا يُنشئ جهازاً بعد؛ الجهاز يُنشأ عند المطالبة بالرمز من LAN.
            if (desktopEdition && route === 'POST /api/local/pair') {
                if (!isLoopbackRequest(req)) {
                    json(res, 403, { ok: false, error: 'LOOPBACK_ONLY', message: 'توليد رمز الإقران متاح على جهاز الخادم فقط' });
                    return;
                }
                if (!shutdownToken || String(req.headers['x-lamsa-admin'] || '') !== shutdownToken) {
                    json(res, 403, { ok: false, error: 'PAIR_FORBIDDEN', message: 'رمز إدارة الخدمة غير صالح' });
                    return;
                }
                if (!db.getConfig()) {
                    json(res, 503, { ok: false, error: 'LICENSE_REQUIRED', message: 'أكمل تفعيل الترخيص قبل إقران أجهزة' });
                    return;
                }
                if (!localCaFingerprint) {
                    json(res, 503, { ok: false, error: 'CA_FINGERPRINT_MISSING', message: 'بصمة شهادة الخادم غير متاحة' });
                    return;
                }
                if (typeof identitySigner !== 'function' || !caPublicKeyDer) {
                    json(res, 503, { ok: false, error: 'CA_IDENTITY_UNAVAILABLE', message: 'لا يمكن إثبات هوية الخادم — مفتاح CA غير متاح' });
                    return;
                }
                prunePairingCodes();
                let code = '';
                for (let attempt = 0; attempt < 20; attempt += 1) {
                    const candidate = String(crypto.randomInt(0, 100000000)).padStart(8, '0');
                    if (!pairingCodes.has(candidate)) { code = candidate; break; }
                }
                if (!code) {
                    json(res, 503, { ok: false, error: 'PAIR_BUSY', message: 'تعذّر توليد رمز إقران الآن' });
                    return;
                }
                const expiresAt = Date.now() + PAIRING_TTL_MS;
                pairingCodes.set(code, { code, expiresAt, createdAt: Date.now(), usedAt: null, by: clientIp(req) });
                const scheme = tls || req.socket?.encrypted ? 'https' : 'http';
                const service = `${scheme}://${req.headers.host}`;
                json(res, 200, {
                    ok: true, code, expiresIn: Math.floor(PAIRING_TTL_MS / 1000),
                    expiresAt: new Date(expiresAt).toISOString(),
                    tenantId: tenantSlug, service,
                    caFingerprint: localCaFingerprint,
                    caKeyFingerprint: caKeyFingerprint()
                });
                return;
            }

            // مطالبة جهاز جديد برمز إقران: من LAN، بدون كلمة مرور، لكن رمز
            // لمرة واحدة + حد محاولات + حد أجهزة الخطة + ترخيص فعّال.
            if (desktopEdition && route === 'POST /api/local/pair/claim') {
                if (!db.getConfig()) {
                    json(res, 503, { ok: false, error: 'LICENSE_REQUIRED', message: 'الخدمة غير مفعّلة بعد' });
                    return;
                }
                const attempt = db.hitRateLimit({
                    scope: 'pair-claim', identifier: clientIp(req) || 'unknown',
                    windowMs: 10 * 60 * 1000, max: 12, maxKeys: 2000
                });
                if (!attempt.allowed) {
                    json(res, 429, { ok: false, error: 'TOO_MANY_ATTEMPTS', message: 'محاولات إقران كثيرة — أعد المحاولة لاحقاً' });
                    return;
                }
                const body = await readBody(req);
                const suppliedFingerprint = String(body.caFingerprint || '').replace(/:/g, '').toLowerCase();
                if (!localCaFingerprint || suppliedFingerprint !== localCaFingerprint.replace(/:/g, '').toLowerCase()) {
                    json(res, 409, {
                        ok: false, error: 'CA_FINGERPRINT_MISMATCH',
                        message: 'بصمة شهادة الخادم لا تطابق البصمة الموثوقة في رمز الإقران — لا تتصل بهذا الخادم'
                    });
                    return;
                }
                const suppliedKeyFingerprint = String(body.caKeyFingerprint || '').replace(/:/g, '').toLowerCase();
                if (!suppliedKeyFingerprint || suppliedKeyFingerprint !== caKeyFingerprint()) {
                    json(res, 409, {
                        ok: false, error: 'CA_KEY_FINGERPRINT_MISMATCH',
                        message: 'مفتاح هوية الخادم لا يطابق المفتاح الموثوق في رمز الإقران'
                    });
                    return;
                }
                const code = String(body.code || '').replace(/\D/g, '');
                prunePairingCodes();
                const entry = pairingCodes.get(code);
                if (!entry) {
                    json(res, 404, { ok: false, error: 'PAIR_CODE_INVALID', message: 'رمز الإقران غير صالح أو منتهٍ' });
                    return;
                }
                const deviceLimit = limitFor('devices');
                const activeDevices = db.countDevices({ status: 'active' });
                if (deviceLimit !== null && activeDevices >= deviceLimit) {
                    json(res, 409, {
                        ok: false, error: 'LIMIT_EXCEEDED', resource: 'devices',
                        limit: deviceLimit, current: activeDevices,
                        message: 'تجاوزت خطة الاشتراك حد الأجهزة — أوقف جهازاً آخر أولاً'
                    });
                    return;
                }
                const name = String(body.name || 'جهاز شبكة').trim().slice(0, 60) || 'جهاز شبكة';
                const created = db.createDevice({
                    name,
                    platform: String(body.platform || 'lan-browser').slice(0, 40),
                    actor: `pairing:${clientIp(req)}`
                });
                entry.usedAt = Date.now();
                pairingCodes.delete(code);
                const scheme = tls || req.socket?.encrypted ? 'https' : 'http';
                const service = `${scheme}://${req.headers.host}`;
                db.audit({ actor: 'pairing', action: 'device.pair', detail: created.device.id, meta: { name } });
                json(res, 200, {
                    ok: true, deviceKey: created.key, deviceId: created.device.id,
                    tenantId: tenantSlug, service,
                    caUrl: `${service}/lamsa-ca.pem`,
                    caFingerprint: localCaFingerprint,
                    caKeyFingerprint: caKeyFingerprint()
                });
                return;
            }

            // استيراد الترخيص في نسخة سطح المكتب يسبق وجود جلسة أو جهاز مرخّص:
            // الملف موقّع من المنصة ويُتحقق منه بالمفتاح العام، ولا يُقبل من خارج loopback.
            if (desktopEdition && route === 'POST /api/platform/config' && isLoopbackRequest(req)) {
                await applyPlatformConfig(req, res);
                return;
            }

            // كل ما يلي يتطلب مفتاح جهاز فعّال (الجهاز مرخّص داخل شبكة المطعم).
            // الأجهزة الملغاة تُرفض هنا قبل أي وصول لبيانات المطعم.
            const provided = req.headers['x-device-key'];
            const failKey = clientIp(req) || 'unknown';
            const deviceLimit = {
                scope: 'device-ip', identifier: failKey,
                windowMs: deviceFailWindowMs, max: deviceFailMax, maxKeys: rateLimitMaxKeys
            };
            const deviceState = db.hitRateLimit({ ...deviceLimit, increment: false });
            if (!deviceState.allowed) {
                json(res, 429, { ok: false, error: 'TOO_MANY_ATTEMPTS', message: 'محاولات جهاز كثيرة — أعد المحاولة لاحقاً' });
                return;
            }
            const deviceRow = provided ? db.deviceByKey(String(provided)) : null;
            if (!deviceRow) {
                db.hitRateLimit(deviceLimit);
                json(res, 401, { ok: false, error: 'UNAUTHORIZED', message: 'مفتاح الجهاز غير صالح' });
                return;
            }
            if (deviceRow.status !== 'active') {
                json(res, 403, { ok: false, error: 'DEVICE_REVOKED', message: 'هذا الجهاز ملغى من لوحة المطعم' });
                return;
            }
            db.resetRateLimit({ scope: 'device-ip', identifier: failKey });
            const device = db.getDevice(deviceRow.id);
            const appVersionHeader = req.headers['x-app-version'] || null;
            const lastSeen = device.lastSeenAt ? new Date(device.lastSeenAt).getTime() : 0;
            if (!lastSeen || Date.now() - lastSeen > TOUCH_INTERVAL_MS || (appVersionHeader && appVersionHeader !== device.appVersion)) {
                db.touchDevice(device.id, {
                    appVersion: appVersionHeader,
                    platform: req.headers['x-device-platform'] || null,
                    ip: clientIp(req)
                });
            }

            const requestedTenant = req.headers['x-tenant-id'] || url.searchParams.get('tenant') || tenantSlug;
            if (String(requestedTenant).toLowerCase() !== tenantSlug) {
                json(res, 403, { ok: false, error: 'TENANT_MISMATCH', message: 'هذه الخدمة لمطعم آخر' });
                return;
            }

            // بوابة عامة للترخيص: عند الإلغاء/انتهاء السماح تُمنع الكتابات الجديدة،
            // مع إبقاء الدخول والقراءة والتصدير والنسخ الاحتياطي المحلي ووكيل الترخيص.
            const licenseBypass = url.pathname === '/api/auth/login'
                || url.pathname === '/api/local/session'
                || url.pathname === '/api/platform/config'
                || url.pathname === '/api/import/preview'
                || url.pathname.startsWith('/api/v1/licensing')
                || url.pathname.startsWith('/api/v1/outbox')
                || url.pathname === '/api/backup'
                || url.pathname.startsWith('/api/backups')
                || url.pathname.startsWith('/api/v1/backups');
            if (!['GET', 'HEAD'].includes(req.method) && !licenseBypass) {
                const gate = entitlements();
                if (gate && (gate.ent.status === 'suspended' || !gate.ent.writable)) {
                    if (gate.ent.status === 'suspended') {
                        forbidden(res, 'TENANT_INACTIVE', 'المطعم موقوف من المنصة — الكتابة متوقفة');
                    } else {
                        forbidden(res, 'LICENSE_INACTIVE', 'الترخيص غير فعّال — الكتابة متوقفة والقراءة والنسخ متاحة', {
                            license: gate.ent.license?.state
                        });
                    }
                    return;
                }
            }

            // ---- تسجيل الدخول ----
            if (route === 'POST /api/auth/login') {
                const body = await readBody(req);
                const emailKey = String(body.email || '').trim().toLowerCase() || '(blank)';
                const ipKey = clientIp(req) || 'unknown';
                const now = Date.now();
                const byEmail = db.hitRateLimit({
                    scope: 'login-email', identifier: emailKey,
                    windowMs: loginWindowMs, max: loginMaxAttempts, now, maxKeys: rateLimitMaxKeys
                });
                const byIp = db.hitRateLimit({
                    scope: 'login-ip', identifier: ipKey,
                    windowMs: loginIpWindowMs, max: loginIpMaxAttempts, now, maxKeys: rateLimitMaxKeys
                });
                if (!byEmail.allowed || !byIp.allowed) {
                    const retryAfterMs = Math.max(byEmail.retryAfterMs || 0, byIp.retryAfterMs || 0);
                    res.setHeader('retry-after', String(Math.max(1, Math.ceil(retryAfterMs / 1000))));
                    json(res, 429, {
                        ok: false, error: 'TOO_MANY_ATTEMPTS',
                        message: 'محاولات كثيرة — أعد المحاولة لاحقاً',
                        retryAfterMs
                    });
                    return;
                }
                const credentials = db.userCredentials(body.email);
                const valid = credentials && credentials.active
                    ? await verifyPassword(body.password, { salt: credentials.salt, hash: credentials.passwordHash })
                    : false;
                if (!valid) {
                    json(res, 401, { ok: false, error: 'INVALID_CREDENTIALS', message: 'بيانات دخول غير صحيحة' });
                    return;
                }
                db.resetRateLimit({ scope: 'login-email', identifier: emailKey });
                db.resetRateLimit({ scope: 'login-ip', identifier: ipKey });
                const { token, expiresAt } = issueToken({
                    uid: credentials.id,
                    secret: db.serviceSecret(),
                    deviceId: device.id,
                    epoch: credentials.sessionEpoch,
                    deviceEpoch: device.keyEpoch
                });
                const user = db.getUser(credentials.id);
                const branchScope = resolveUserBranchScope(user);
                db.audit({ actor: credentialEmail(credentials), action: 'login', detail: 'تسجيل دخول ناجح' });
                json(res, 200, {
                    ok: true, token, expiresAt,
                    user: { ...user, branchAccess: { all: branchScope.all, ids: branchScope.ids, primary: branchScope.primary } }
                });
                return;
            }

            // ---- تطبيق إعداد المنصة الموقّع ----
            if (route === 'POST /api/platform/config') {
                await applyPlatformConfig(req, res);
                return;
            }

            // ---- جلسة ----
            const session = authenticate(req, device);
            if (session.error) {
                json(res, session.status, { ok: false, error: session.error, message: 'يلزم تسجيل الدخول' });
                return;
            }
            const user = session.user;

            if (route === 'POST /api/v1/monitoring/heartbeat' || route === 'GET /api/v1/monitoring/status') {
                if (!requirePermission(res, user, 'settings.manage')) return;
                const lastRaw = db.raw.prepare('SELECT value FROM meta WHERE key = ?').get('monitoring_last');
                if (route === 'GET /api/v1/monitoring/status') {
                    let last = null;
                    try { last = JSON.parse(lastRaw?.value || 'null'); } catch { last = null; }
                    json(res, 200, { ok: true, configured: Boolean(process.env.LAMSA_MONITORING_URL && process.env.LAMSA_MONITORING_SECRET), last });
                    return;
                }
                const endpoint = process.env.LAMSA_MONITORING_URL || null;
                const secret = process.env.LAMSA_MONITORING_SECRET || null;
                if (!endpoint || !secret) {
                    json(res, 503, { ok: false, error: 'MONITORING_NOT_CONFIGURED', message: 'LAMSA_MONITORING_URL/SECRET غير مهيأين' });
                    return;
                }
                const state = entitlements();
                const payload = buildMonitoringPayload({
                    tenantId,
                    installationId: db.installationId(),
                    version: String(req.headers['x-app-version'] || ''),
                    license: { state: state?.ent?.license?.state || 'unknown', writable: state?.ent?.writable !== false },
                    health: {
                        // لا تُرسل مبيعات/طوابير تشغيل إلى السحابة — حدود البيانات.
                        databaseBytes: db.databaseBytes(),
                        devicesActive: db.countDevices ? db.countDevices() : 0
                    },
                    alerts: state?.ent?.writable === false ? ['license_read_only'] : []
                });
                let response;
                try {
                    response = await fetch(endpoint, {
                        method: 'POST',
                        headers: {
                            'content-type': 'application/json',
                            'x-lamsa-signature': monitoringSignature(payload, secret)
                        },
                        body: JSON.stringify(payload)
                    });
                } catch (error) {
                    json(res, 502, { ok: false, error: 'MONITORING_FAILED', message: error?.message || 'تعذر الاتصال بالمراقبة' });
                    return;
                }
                const body = await response.json().catch(() => ({}));
                if (!response.ok) {
                    json(res, 502, { ok: false, error: body.error || 'MONITORING_FAILED', message: body.message || 'رفضت المراقبة الطلب' });
                    return;
                }
                const record = { ok: true, at: payload.at, alerts: payload.alerts };
                db.raw.prepare('INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
                    .run('monitoring_last', JSON.stringify(record));
                db.audit({ actor: user.email, action: 'monitoring.heartbeat', detail: payload.license.state });
                json(res, 200, { ok: true, ...record });
                return;
            }

            if (route === 'GET /api/v1/events') {
                const channels = url.searchParams.get('channels') || 'all';
                const policy = EVENT_CHANNELS[channels];
                if (!policy) {
                    json(res, 400, { ok: false, error: 'INVALID_CHANNEL' });
                    return;
                }
                // قناة المطبخ خاصة: الصلاحية تُفحص قبل الاشتراك وقبل الإعادة،
                // ثم تُعاد عند كل حدث في broadcastEvent.
                if (policy.permission && !requirePermission(res, user, policy.permission)) return;

                const requestedBranch = branchFromRequest(url);
                const scope = resolveUserBranchScope(user);
                if (!scope.all && !scope.ids.length) {
                    forbidden(res, 'NO_BRANCH_ACCESS', 'لا يوجد فرع مصرّح لهذا المستخدم');
                    return;
                }
                if (requestedBranch) {
                    if (!branchScopeAllows(scope, requestedBranch)) {
                        forbidden(res, 'BRANCH_FORBIDDEN', 'هذا الفرع خارج نطاق صلاحيتك', { branchId: requestedBranch });
                        return;
                    }
                    const branchExists = db.getDoc('branches', requestedBranch)
                        || db.state({ since: 0 }).docs.some(doc => doc.store === 'branches' && doc.id === requestedBranch && !doc.deleted);
                    if (!branchExists) {
                        json(res, 400, { ok: false, error: 'UNKNOWN_BRANCH', message: 'الفرع غير معروف' });
                        return;
                    }
                }
                // لا يُعامل غياب branchId كـ«كل الفروع» إلا لمن يملكها فعلاً.
                const branchId = requestedBranch || (scope.all ? null : scope.primary);

                const lastRaw = req.headers['last-event-id'] || url.searchParams.get('lastEventId');
                let lastId = null;
                if (lastRaw != null && String(lastRaw).trim() !== '') {
                    const parsed = Number(lastRaw);
                    if (!Number.isInteger(parsed) || parsed < 0) {
                        json(res, 400, { ok: false, error: 'INVALID_LAST_EVENT_ID' });
                        return;
                    }
                    lastId = parsed;
                }
                const bounds = eventLog.bounds();
                const latest = bounds.latest || 0;
                // فلترة القناة: kitchen يرى kitchen.* فقط، وall لا يرى kitchen.* أبداً.
                const prefix = channels === 'kitchen' ? 'kitchen.' : null;
                const excludePrefix = channels === 'all' ? 'kitchen.' : null;
                res.writeHead(200, {
                    'content-type': 'text/event-stream; charset=utf-8',
                    'cache-control': 'no-cache, no-transform',
                    connection: 'keep-alive',
                    'x-accel-buffering': 'no'
                });
                res.write('retry: 3000\n');
                const client = { res, channels, branchId, userId: user.id, lastId: lastId ?? latest };
                eventClients.add(client);
                let replayed = 0;
                let reset = false;
                if (lastId != null && lastId < latest) {
                    // فجوة في السجل (تقليم/انقطاع طويل): نطلب لقطة كاملة بدل بث ناقص.
                    if (bounds.oldest && lastId + 1 < bounds.oldest) {
                        reset = true;
                    } else {
                        let cursor = lastId;
                        for (let page = 0; page < 4; page += 1) {
                            const result = eventLog.listAfter({
                                afterId: cursor,
                                limit: 500,
                                prefix,
                                excludePrefix,
                                branchId
                            });
                            if (!result.events.length) break;
                            for (const event of result.events) {
                                res.write(`id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event.data)}\n\n`);
                                cursor = event.id;
                                replayed += 1;
                            }
                            if (!result.hasMore) break;
                        }
                        const remaining = eventLog.listAfter({
                            afterId: cursor, limit: 1,
                            prefix, excludePrefix, branchId
                        });
                        if (remaining.events.length) reset = true;
                        client.lastId = cursor;
                    }
                }
                if (reset) {
                    res.write(`id: ${latest}\nevent: reset\ndata: ${JSON.stringify({ reason: 'EVENT_GAP', latest })}\n\n`);
                    client.lastId = latest;
                }
                res.write(`id: ${latest}\nevent: ready\ndata: ${JSON.stringify({
                    at: new Date().toISOString(), tenantId, channels, branchId,
                    branchScope: { all: scope.all, ids: scope.ids, primary: scope.primary, source: scope.source },
                    replayed, reset
                })}\n\n`);
                const timer = setInterval(() => {
                    try { res.write(`: ping ${Date.now()}\n\n`); } catch { /* ignore */ }
                }, 15000);
                timer.unref?.();
                req.on('close', () => {
                    clearInterval(timer);
                    eventClients.delete(client);
                });
                return;
            }

            if (route === 'GET /api/me') {
                const state = entitlements();
                const branchScope = resolveUserBranchScope(user);
                json(res, 200, {
                    ok: true,
                    user: { ...user, branchAccess: { all: branchScope.all, ids: branchScope.ids, primary: branchScope.primary } },
                    entitlements: state ? {
                        license: state.ent.license,
                        features: state.ent.enabled,
                        limits: state.ent.limits,
                        writable: state.ent.writable,
                        storage: state.config?.tenant?.storage || null
                    } : null
                });
                return;
            }

            // ---- صندوق صادر متين (Phase 6) ----
            if (url.pathname === '/api/v1/outbox' || url.pathname.startsWith('/api/v1/outbox/')) {
                if (url.pathname === '/api/v1/outbox' && req.method === 'GET') {
                    if (!requirePermission(res, user, 'settings.view')) return;
                    const status = url.searchParams.get('status');
                    const type = url.searchParams.get('type');
                    const limit = url.searchParams.get('limit');
                    if (status && !['pending', 'running', 'done', 'failed'].includes(status)) {
                        json(res, 400, { ok: false, error: 'INVALID_STATUS' });
                        return;
                    }
                    json(res, 200, {
                        ok: true,
                        jobs: outbox.list({ status, type, limit: Number(limit || 100) }),
                        stats: outbox.stats(),
                        types: outbox.types
                    });
                    return;
                }
                if (url.pathname === '/api/v1/outbox' && req.method === 'POST') {
                    if (!requirePermission(res, user, 'settings.manage')) return;
                    const body = await readBody(req);
                    let result;
                    try {
                        result = outbox.enqueue(String(body.type || ''), body.payload && typeof body.payload === 'object' ? body.payload : {}, {
                            idempotencyKey: body.idempotencyKey ? String(body.idempotencyKey).slice(0, 160) : null,
                            maxAttempts: Number(body.maxAttempts || 8),
                            actor: user.email
                        });
                    } catch (error) {
                        json(res, error?.status || 400, { ok: false, error: error?.code || 'OUTBOX_REJECTED', message: error?.message || 'مهمة غير صالحة' });
                        return;
                    }
                    json(res, 200, { ok: true, ...result });
                    return;
                }
                if (url.pathname === '/api/v1/outbox/drain' && req.method === 'POST') {
                    if (!requirePermission(res, user, 'settings.manage')) return;
                    const results = await outbox.drainOnce({ handlers: outboxHandlers(), limit: 10 });
                    json(res, 200, { ok: true, results, stats: outbox.stats() });
                    return;
                }
                const match = url.pathname.match(/^\/api\/v1\/outbox\/([A-Za-z0-9:_-]+)(?:\/(retry|cancel))?$/);
                if (match) {
                    if (!requirePermission(res, user, 'settings.manage')) return;
                    const job = outbox.get(match[1]);
                    if (!job) {
                        json(res, 404, { ok: false, error: 'JOB_NOT_FOUND' });
                        return;
                    }
                    if (!match[2] && req.method === 'GET') {
                        json(res, 200, { ok: true, job });
                        return;
                    }
                    if (match[2] && req.method === 'POST') {
                        try {
                            const updated = match[2] === 'retry'
                                ? outbox.retry(job.id, { actor: user.email })
                                : outbox.cancel(job.id, { actor: user.email });
                            json(res, 200, { ok: true, job: updated });
                        } catch (error) {
                            json(res, error?.status || 400, { ok: false, error: error?.code || 'JOB_STATE_INVALID' });
                        }
                        return;
                    }
                }
                json(res, 405, { ok: false, error: 'METHOD_NOT_ALLOWED' });
                return;
            }

            // ---- كتالوج المنيو المحلي: تصنيفات وأصناف (Phase 1/2) ----
            if (url.pathname === '/api/v1/categories' || url.pathname.startsWith('/api/v1/categories/')
                || url.pathname === '/api/v1/products' || url.pathname.startsWith('/api/v1/products/')) {
                const isCategory = url.pathname.startsWith('/api/v1/categories');
                const basePath = isCategory ? '/api/v1/categories' : '/api/v1/products';
                const tail = url.pathname.slice(basePath.length).replace(/^\//, '');
                const id = tail || null;
                if (!requirePermission(res, user, 'menu.manage')) return;
                const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);

                if (req.method === 'GET' && !id) {
                    if (isCategory) {
                        json(res, 200, { ok: true, rows: listCategories(current), total: (current.categories || []).length });
                        return;
                    }
                    const rawLimit = url.searchParams.get('limit');
                    const rawCursor = url.searchParams.get('cursor');
                    if (rawLimit != null && (!/^[1-9][0-9]*$/.test(rawLimit) || Number(rawLimit) > 500)) {
                        json(res, 400, { ok: false, error: 'INVALID_LIMIT', message: 'حد الصفحة بين 1 و500' });
                        return;
                    }
                    if (rawCursor != null && !/^(0|[1-9][0-9]*)$/.test(rawCursor)) {
                        json(res, 400, { ok: false, error: 'INVALID_CURSOR', message: 'cursor غير صالح' });
                        return;
                    }
                    const categoryId = url.searchParams.get('categoryId') || null;
                    const activeParam = url.searchParams.get('active');
                    json(res, 200, {
                        ok: true,
                        ...listProducts(current, {
                            categoryId,
                            active: activeParam == null ? null : activeParam === '1' || activeParam === 'true',
                            limit: Number(rawLimit || 500),
                            cursor: Number(rawCursor || 0)
                        })
                    });
                    return;
                }

                if (req.method === 'GET' && id) {
                    const item = isCategory
                        ? (current.categories || []).find(entry => entry.id === id)
                        : (current.products || []).find(entry => entry.id === id);
                    if (!item) {
                        json(res, 404, { ok: false, error: isCategory ? 'CATEGORY_NOT_FOUND' : 'PRODUCT_NOT_FOUND' });
                        return;
                    }
                    json(res, 200, { ok: true, [isCategory ? 'category' : 'product']: item });
                    return;
                }

                if (!['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method)) {
                    json(res, 405, { ok: false, error: 'METHOD_NOT_ALLOWED' });
                    return;
                }
                const body = req.method === 'DELETE' ? {} : await readBody(req);
                if (!authorizeOps(res, user, [{ store: isCategory ? 'categories' : 'products' }])) return;
                const token = String(body.idempotencyKey || req.headers['x-idempotency-key'] || url.searchParams.get('idempotencyKey') || '').trim();
                if (!/^[A-Za-z0-9:_-]{8,120}$/.test(token)) {
                    json(res, 400, { ok: false, error: 'IDEMPOTENCY_KEY_REQUIRED', message: 'مفتاح idempotency مطلوب' });
                    return;
                }
                const action = isCategory
                    ? (req.method === 'POST' ? 'category.create' : req.method === 'DELETE' ? 'category.delete' : 'category.update')
                    : (req.method === 'POST' ? 'product.create' : req.method === 'DELETE' ? 'product.delete' : 'product.update');
                const targetId = id || 'new';
                const fingerprint = sha256(stableStringify({ action, targetId, ...body, idempotencyKey: undefined })).slice(0, 16);
                const idempotencyKey = `catalog:${action}:${targetId}:${token}:${fingerprint}`;
                const priorKey = db.raw.prepare('SELECT key FROM ops_log WHERE key LIKE ? LIMIT 1').get(`catalog:${action}:${targetId}:${token}:%`);
                if (priorKey) {
                    if (priorKey.key !== idempotencyKey) {
                        json(res, 409, { ok: false, error: 'IDEMPOTENCY_CONFLICT', message: 'نفس المفتاح استُخدم لطلب مختلف' });
                        return;
                    }
                    const latest = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                    const item = isCategory
                        ? (latest.categories || []).find(entry => entry.id === targetId)
                        : (latest.products || []).find(entry => entry.id === targetId);
                    json(res, 200, { ok: true, duplicate: true, [isCategory ? 'category' : 'product']: item || null });
                    return;
                }
                let result;
                try {
                    if (isCategory) {
                        if (req.method === 'POST') result = createCategory(current, body);
                        else if (req.method === 'DELETE') result = deleteCategory(current, id);
                        else {
                            if (!id) throw Object.assign(new Error('معرّف التصنيف مطلوب'), { status: 400, code: 'ID_REQUIRED' });
                            result = updateCategory(current, id, body);
                        }
                    } else if (req.method === 'POST') {
                        result = createProduct(current, body);
                    } else if (req.method === 'DELETE') {
                        result = deleteProduct(current, id);
                    } else {
                        if (!id) throw Object.assign(new Error('معرّف الصنف مطلوب'), { status: 400, code: 'ID_REQUIRED' });
                        result = updateProduct(current, id, body);
                    }
                } catch (error) {
                    json(res, error?.status || 400, {
                        ok: false, error: error?.code || 'CATALOG_REJECTED',
                        message: error?.message || 'بيانات غير صالحة'
                    });
                    return;
                }
                const ops = diffState(current, result.next);
                let committed;
                try {
                    committed = db.applyCommit({ idempotencyKey, actor: user.email, ops, atomic: true });
                } catch (error) {
                    json(res, error?.status || 500, { ok: false, error: error?.code || 'COMMIT_FAILED', message: error?.message || 'تعذر الحفظ' });
                    return;
                }
                if (committed.conflicts?.length) {
                    json(res, 409, { ok: false, error: 'CONFLICT', message: 'تغيّر الكتالوج — أعد المحاولة', conflicts: committed.conflicts });
                    return;
                }
                const item = isCategory ? result.category : result.product;
                db.audit({ actor: user.email, action: `catalog.${action}`, detail: item.id });
                broadcastEvent('catalog.updated', { action, id: item.id });
                json(res, 200, {
                    ok: true,
                    duplicate: Boolean(committed.duplicate),
                    [isCategory ? 'category' : 'product']: item,
                    [isCategory ? 'categories' : 'products']: isCategory ? result.next.categories : result.next.products
                });
                return;
            }

            // ---- الفروع: إضافة/تعديل بيانات الفرع ومركز التكلفة ----
            if (url.pathname === '/api/v1/branches') {
                if (!requirePermission(res, user, 'settings.manage')) return;
                if (req.method !== 'POST' && req.method !== 'PATCH') {
                    json(res, 405, { ok: false, error: 'METHOD_NOT_ALLOWED' });
                    return;
                }
                const body = await readBody(req);
                const token = String(body.idempotencyKey || req.headers['x-idempotency-key'] || '').trim();
                if (!/^[A-Za-z0-9:_-]{8,120}$/.test(token)) {
                    json(res, 400, { ok: false, error: 'IDEMPOTENCY_KEY_REQUIRED', message: 'مفتاح idempotency مطلوب' });
                    return;
                }
                const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                const wantedId = String(body.id || '').trim();
                const existing = wantedId ? (current.branches || []).find(b => b.id === wantedId) : null;
                let branch;
                try {
                    branch = normalizeBranchInput(body, existing, { id: existing?.id || wantedId || `br-${crypto.randomUUID()}` });
                } catch (error) {
                    json(res, error?.status || 400, { ok: false, error: error?.code || 'BRANCH_REJECTED', message: error?.message || 'بيانات الفرع غير صالحة' });
                    return;
                }
                if (branch.managerId && !(current.members || []).some(m => m.id === branch.managerId)) {
                    json(res, 400, { ok: false, error: 'MANAGER_NOT_FOUND', message: 'مدير الفرع غير موجود في الفريق' });
                    return;
                }
                const fingerprint = sha256(stableStringify({ id: branch.id, name: branch.name, code: branch.code })).slice(0, 16);
                const idempotencyKey = `branch:${branch.id}:${token}:${fingerprint}`;
                const prior = db.raw.prepare('SELECT key FROM ops_log WHERE key = ? LIMIT 1').get(idempotencyKey);
                if (prior) {
                    json(res, 200, { ok: true, duplicate: true, branch });
                    return;
                }
                let committed;
                try {
                    committed = db.applyCommit({
                        idempotencyKey,
                        actor: user.email,
                        atomic: true,
                        ops: [{ type: 'set', store: 'branches', id: branch.id, payload: branch }]
                    });
                } catch (error) {
                    json(res, error?.status || 500, { ok: false, error: error?.code || 'COMMIT_FAILED', message: error?.message || 'تعذر حفظ الفرع' });
                    return;
                }
                db.audit({ actor: user.email, action: existing ? 'branch.update' : 'branch.create', detail: branch.id });
                broadcastEvent('branch.updated', { id: branch.id });
                json(res, 200, { ok: true, duplicate: Boolean(committed.duplicate), branch });
                return;
            }

            // ---- إعدادات النظام: ضريبة، إيصال، فاتورة، ولاء، مخزون ----
            if (url.pathname === '/api/v1/settings') {
                if (!requirePermission(res, user, 'settings.manage')) return;
                if (!['PATCH', 'POST'].includes(req.method)) {
                    json(res, 405, { ok: false, error: 'METHOD_NOT_ALLOWED' });
                    return;
                }
                const body = await readBody(req);
                const token = String(body.idempotencyKey || req.headers['x-idempotency-key'] || '').trim();
                if (!/^[A-Za-z0-9:_-]{8,120}$/.test(token)) {
                    json(res, 400, { ok: false, error: 'IDEMPOTENCY_KEY_REQUIRED', message: 'مفتاح idempotency مطلوب' });
                    return;
                }
                let next;
                try {
                    const current = db.getDoc('settings', 'ops')?.data || {};
                    next = normalizeSettingsPatch(body.patch || body, current);
                } catch (error) {
                    json(res, error?.status || 400, { ok: false, error: error?.code || 'SETTINGS_REJECTED', message: error?.message || 'إعدادات غير صالحة' });
                    return;
                }
                const fingerprint = sha256(stableStringify({ ...next, idempotencyKey: undefined })).slice(0, 16);
                const idempotencyKey = `settings:ops:${token}:${fingerprint}`;
                const prior = db.raw.prepare('SELECT key FROM ops_log WHERE key = ? LIMIT 1').get(idempotencyKey);
                if (prior) {
                    json(res, 200, { ok: true, duplicate: true, settings: next });
                    return;
                }
                let committed;
                try {
                    committed = db.applyCommit({
                        idempotencyKey,
                        actor: user.email,
                        atomic: true,
                        ops: [{ type: 'set', store: 'settings', id: 'ops', payload: next }]
                    });
                } catch (error) {
                    json(res, error?.status || 500, { ok: false, error: error?.code || 'COMMIT_FAILED', message: error?.message || 'تعذر حفظ الإعدادات' });
                    return;
                }
                db.audit({ actor: user.email, action: 'settings.update', detail: Object.keys(body.patch || body).join(',') });
                broadcastEvent('settings.updated', { fields: Object.keys(next) });
                json(res, 200, { ok: true, duplicate: Boolean(committed.duplicate), settings: next });
                return;
            }

            // ---- ملف المنشأة: حقول محددة تُحفظ في SQLite ----
            if (url.pathname === '/api/v1/tenant/profile') {
                if (!requirePermission(res, user, 'settings.manage')) return;
                if (!['PATCH', 'POST'].includes(req.method)) {
                    json(res, 405, { ok: false, error: 'METHOD_NOT_ALLOWED' });
                    return;
                }
                const body = await readBody(req);
                const token = String(body.idempotencyKey || req.headers['x-idempotency-key'] || '').trim();
                if (!/^[A-Za-z0-9:_-]{8,120}$/.test(token)) {
                    json(res, 400, { ok: false, error: 'IDEMPOTENCY_KEY_REQUIRED', message: 'مفتاح idempotency مطلوب' });
                    return;
                }
                let next;
                try {
                    const current = db.getDoc('tenant', 'ops')?.data || {};
                    next = normalizeTenantPatch(body.patch || body, current);
                } catch (error) {
                    json(res, error?.status || 400, { ok: false, error: error?.code || 'PROFILE_REJECTED', message: error?.message || 'بيانات غير صالحة' });
                    return;
                }
                const fingerprint = sha256(stableStringify({ tenantId: tenantSlug, ...next })).slice(0, 16);
                const idempotencyKey = `tenant:profile:${token}:${fingerprint}`;
                const prior = db.raw.prepare('SELECT key FROM ops_log WHERE key = ? LIMIT 1').get(idempotencyKey);
                if (prior) {
                    json(res, 200, { ok: true, duplicate: true, tenant: next });
                    return;
                }
                let committed;
                try {
                    committed = db.applyCommit({
                        idempotencyKey,
                        actor: user.email,
                        atomic: true,
                        ops: [{ type: 'set', store: 'tenant', id: 'ops', payload: next }]
                    });
                } catch (error) {
                    json(res, error?.status || 500, { ok: false, error: error?.code || 'COMMIT_FAILED', message: error?.message || 'تعذر حفظ بيانات المنشأة' });
                    return;
                }
                db.audit({ actor: user.email, action: 'tenant.profile.update', detail: Object.keys(body.patch || body).join(',') });
                broadcastEvent('tenant.updated', { fields: Object.keys(next) });
                json(res, 200, { ok: true, duplicate: Boolean(committed.duplicate), tenant: next });
                return;
            }

            // ---- العملاء: إضافة/تعديل من لوحة التشغيل ----
            if (url.pathname === '/api/v1/customers') {
                if (!requirePermission(res, user, 'customers.manage')) return;
                if (req.method !== 'POST' && req.method !== 'PATCH') {
                    json(res, 405, { ok: false, error: 'METHOD_NOT_ALLOWED' });
                    return;
                }
                const body = await readBody(req);
                const token = String(body.idempotencyKey || req.headers['x-idempotency-key'] || '').trim();
                if (!/^[A-Za-z0-9:_-]{8,120}$/.test(token)) {
                    json(res, 400, { ok: false, error: 'IDEMPOTENCY_KEY_REQUIRED', message: 'مفتاح idempotency مطلوب' });
                    return;
                }
                const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                const customers = current.customers || [];
                const wantedId = String(body.id || '').trim();
                const phoneKey = value => String(value || '').replace(/\D/g, '').slice(-9);
                const wantedPhone = phoneKey(body.phone);
                const existing = (wantedId && customers.find(c => c.id === wantedId))
                    || (wantedPhone && customers.find(c => phoneKey(c.phone) === wantedPhone))
                    || null;
                let customer;
                try {
                    customer = normalizeCustomerInput(body, existing, {
                        id: existing?.id || wantedId || `cust-${crypto.randomUUID()}`
                    });
                } catch (error) {
                    json(res, error?.status || 400, { ok: false, error: error?.code || 'CUSTOMER_REJECTED', message: error?.message || 'بيانات العميل غير صالحة' });
                    return;
                }
                const fingerprint = sha256(stableStringify({ id: customer.id, name: customer.name, phone: customer.phone, email: customer.email })).slice(0, 16);
                const idempotencyKey = `customer:${customer.id}:${token}:${fingerprint}`;
                const prior = db.raw.prepare('SELECT key FROM ops_log WHERE key = ? LIMIT 1').get(idempotencyKey);
                if (prior) {
                    json(res, 200, { ok: true, duplicate: true, customer });
                    return;
                }
                let committed;
                try {
                    committed = db.applyCommit({
                        idempotencyKey,
                        actor: user.email,
                        atomic: true,
                        ops: [{ type: 'set', store: 'customers', id: customer.id, payload: customer }]
                    });
                } catch (error) {
                    json(res, error?.status || 500, { ok: false, error: error?.code || 'COMMIT_FAILED', message: error?.message || 'تعذر حفظ العميل' });
                    return;
                }
                db.audit({ actor: user.email, action: existing ? 'customer.update' : 'customer.create', detail: customer.id });
                broadcastEvent('customer.updated', { id: customer.id });
                json(res, 200, { ok: true, duplicate: Boolean(committed.duplicate), customer });
                return;
            }

            // ---- صندوق طلبات القنوات السحابية (M2.5) ----
            if (url.pathname === '/api/v1/orders/inbox/sync' || url.pathname === '/api/v1/orders/inbox/sync/status') {
                if (req.method === 'GET') {
                    if (!requirePermission(res, user, 'settings.manage')) return;
                    json(res, 200, { ok: true, ...getDeliveryWorker().status() });
                    return;
                }
                if (req.method === 'POST') {
                    if (!requirePermission(res, user, 'sales.create')) return;
                    const result = await getDeliveryWorker().runOnce();
                    json(res, result.configured === false ? 503 : 200, result);
                    return;
                }
                json(res, 405, { ok: false, error: 'METHOD_NOT_ALLOWED' });
                return;
            }

            const inboxAck = url.pathname.match(/^\/api\/v1\/orders\/inbox\/([A-Za-z0-9:_\-.]+)\/ack$/);
            if (url.pathname === '/api/v1/orders/inbox' || inboxAck) {
                if (req.method === 'POST' && inboxAck) {
                    if (!requirePermission(res, user, 'sales.create')) return;
                    const row = db.raw.prepare('SELECT * FROM online_order_inbox WHERE id = ?').get(inboxAck[1]);
                    if (!row) {
                        json(res, 404, { ok: false, error: 'ORDER_NOT_FOUND', message: 'الطلب غير موجود في الصندوق' });
                        return;
                    }
                    let inboxOrder = {};
                    try { inboxOrder = JSON.parse(row.payload) || {}; } catch { inboxOrder = {}; }
                    if (!inboxOrderVisible(resolveUserBranchScope(user), inboxOrder)) {
                        json(res, 403, { ok: false, error: 'BRANCH_FORBIDDEN', message: 'الطلب يتبع فرعاً خارج نطاقك' });
                        return;
                    }
                    if (row.status === 'acked') {
                        json(res, 200, { ok: true, duplicate: true, order: { id: row.id, cloudId: row.cloud_id, status: row.status, ackAt: row.ack_at } });
                        return;
                    }
                    const at = new Date().toISOString();
                    let tickets = [];
                    try {
                        tickets = createTicketsForInboxOrder(row, user.email);
                    } catch (error) {
                        json(res, error?.status || 500, {
                            ok: false, error: error?.code || 'KITCHEN_TICKETS_FAILED',
                            message: error?.message || 'تعذر إنشاء تذاكر المطبخ — الطلب ما زال معلّقاً'
                        });
                        return;
                    }
                    db.raw.prepare("UPDATE online_order_inbox SET status = 'acked', ack_at = ?, ack_by = ? WHERE id = ? AND status = 'pending'")
                        .run(at, user.email, row.id);
                    db.audit({ actor: user.email, action: 'order.inbox.ack', detail: row.cloud_id });
                    broadcastEvent('order.ack', { id: row.id, cloudId: row.cloud_id, status: 'acked', ackAt: at });
                    json(res, 200, {
                        ok: true, duplicate: false,
                        order: { id: row.id, cloudId: row.cloud_id, status: 'acked', ackAt: at },
                        kitchenTicketIds: tickets.map(ticket => ticket.id)
                    });
                    return;
                }
                if (req.method === 'GET') {
                    if (!requirePermission(res, user, 'sales.view')) return;
                    const rawLimit = url.searchParams.get('limit');
                    const rawCursor = url.searchParams.get('cursor');
                    if (rawLimit != null && (!/^[1-9][0-9]*$/.test(rawLimit) || Number(rawLimit) > 100)) {
                        json(res, 400, { ok: false, error: 'INVALID_LIMIT', message: 'حد الصفحة بين 1 و100' });
                        return;
                    }
                    if (rawCursor != null && !/^(0|[1-9][0-9]*)$/.test(rawCursor)) {
                        json(res, 400, { ok: false, error: 'INVALID_CURSOR', message: 'cursor غير صالح' });
                        return;
                    }
                    const status = url.searchParams.get('status') || 'pending';
                    if (!['pending', 'acked', 'all'].includes(status)) {
                        json(res, 400, { ok: false, error: 'INVALID_STATUS', message: 'حالة غير معروفة' });
                        return;
                    }
                    const limit = Number(rawLimit || 50);
                    const cursor = Number(rawCursor || 0);
                    const where = status === 'all' ? '' : 'WHERE status = ?';
                    const params = status === 'all' ? [] : [status];
                    const inboxScope = resolveUserBranchScope(user);
                    // الترشيح بالفرع يسبق الترقيم: total/hasMore/nextCursor
                    // يجب أن تصف الصفوف المسموح بها فقط، لا كل صفوف القاعدة.
                    const permitted = db.raw.prepare(`SELECT * FROM online_order_inbox ${where} ORDER BY received_at DESC, id DESC LIMIT 10000`)
                        .all(...params)
                        .map(row => {
                            let order = {};
                            try { order = JSON.parse(row.payload) || {}; } catch { order = {}; }
                            return {
                                id: row.id, cloudId: row.cloud_id, source: row.source, status: row.status,
                                receivedAt: row.received_at, ackAt: row.ack_at, ackBy: row.ack_by,
                                order
                            };
                        })
                        .filter(row => inboxOrderVisible(inboxScope, row.order));
                    const total = permitted.length;
                    const rows = permitted.slice(cursor, cursor + limit);
                    const hasMore = cursor + limit < total;
                    json(res, 200, {
                        ok: true, rows, total, hasMore,
                        nextCursor: hasMore ? cursor + limit : null
                    });
                    return;
                }
                if (req.method === 'POST') {
                    if (!requirePermission(res, user, 'sales.create')) return;
                    const body = await readBody(req);
                    const order = body.order && typeof body.order === 'object' ? body.order : body;
                    const cloudId = String(body.cloudId || order.id || order.orderId || '').trim();
                    if (!cloudId || cloudId.length > 120) {
                        json(res, 400, { ok: false, error: 'CLOUD_ID_REQUIRED', message: 'معرّف الطلب السحابي مطلوب' });
                        return;
                    }
                    const payload = JSON.stringify(order);
                    if (Buffer.byteLength(payload, 'utf8') > 64 * 1024) {
                        json(res, 413, { ok: false, error: 'ORDER_TOO_LARGE', message: 'حجم الطلب كبير' });
                        return;
                    }
                    // التوقيع إلزامي حتى على مسار الاستقبال المباشر: لا كتابة SQLite
                    // لطلب سحابي قبل التحقق من الهوية والحمولة والوقت.
                    const deliverySecret = process.env.LAMSA_DELIVERY_SECRET || null;
                    if (!deliverySecret) {
                        json(res, 503, { ok: false, error: 'DELIVERY_SECRET_MISSING', message: 'سر تسليم الطلبات غير مهيأ' });
                        return;
                    }
                    const verdict = checkOrderEntry({
                        entry: {
                            cloudId,
                            tenantId: body.tenantId || tenantId,
                            order,
                            signature: body.signature,
                            signatureVersion: body.signatureVersion,
                            signedAt: body.signedAt
                        },
                        tenantId,
                        secret: deliverySecret
                    });
                    if (!verdict.ok) {
                        const status = ['TENANT_MISMATCH', 'BAD_ORDER_SIGNATURE', 'MISSING_ORDER_SIGNATURE', 'UNSUPPORTED_SIGNATURE_VERSION', 'EXPIRED_ORDER_SIGNATURE'].includes(verdict.error) ? 403 : 400;
                        json(res, status, { ok: false, error: verdict.error, message: 'توقيع الطلب غير صالح أو منتهٍ' });
                        return;
                    }
                    const existing = db.raw.prepare('SELECT * FROM online_order_inbox WHERE cloud_id = ?').get(cloudId);
                    if (existing) {
                        json(res, 200, {
                            ok: true, duplicate: true,
                            order: { id: existing.id, cloudId: existing.cloud_id, status: existing.status, ackAt: existing.ack_at }
                        });
                        return;
                    }
                    const id = `ord_${sha256(cloudId).slice(0, 24)}`;
                    const at = new Date().toISOString();
                    db.raw.prepare('INSERT INTO online_order_inbox(id, cloud_id, source, payload, status, received_at) VALUES(?,?,?,?,?,?)')
                        .run(id, cloudId, String(body.source || 'online').slice(0, 40), payload, 'pending', at);
                    db.audit({ actor: user.email, action: 'order.inbox.receive', detail: cloudId });
                    broadcastEvent('order.inbox', { id, cloudId, status: 'pending', receivedAt: at });
                    json(res, 200, { ok: true, duplicate: false, order: { id, cloudId, status: 'pending', receivedAt: at, order } });
                    return;
                }
                json(res, 405, { ok: false, error: 'METHOD_NOT_ALLOWED' });
                return;
            }

            if (url.pathname === '/api/v1/publishing/preview' || url.pathname === '/api/v1/publishing/status'
                || url.pathname === '/api/v1/publishing/history' || url.pathname === '/api/v1/publishing/rollback'
                || url.pathname === '/api/v1/publishing/menu') {
                if (req.method === 'GET' && url.pathname === '/api/v1/publishing/preview') {
                    if (!requirePermission(res, user, 'settings.view')) return;
                    const agent = createPublishingAgent({ db, endpoint: process.env.LAMSA_PUBLISH_URL || null, secret: process.env.LAMSA_PUBLISH_SECRET || null });
                    const { catalog, hash } = agent.snapshot({ tenantId });
                    json(res, 200, { ok: true, hash, catalog });
                    return;
                }
                if (req.method === 'GET' && url.pathname === '/api/v1/publishing/status') {
                    if (!requirePermission(res, user, 'settings.view')) return;
                    const agent = createPublishingAgent({ db, endpoint: process.env.LAMSA_PUBLISH_URL || null, secret: process.env.LAMSA_PUBLISH_SECRET || null });
                    json(res, 200, { ok: true, ...agent.status() });
                    return;
                }
                if (req.method === 'GET' && url.pathname === '/api/v1/publishing/history') {
                    if (!requirePermission(res, user, 'settings.view')) return;
                    const agent = createPublishingAgent({ db, endpoint: process.env.LAMSA_PUBLISH_URL || null, secret: process.env.LAMSA_PUBLISH_SECRET || null });
                    json(res, 200, { ok: true, history: agent.history() });
                    return;
                }
                if (req.method === 'POST' && url.pathname === '/api/v1/publishing/rollback') {
                    if (!requirePermission(res, user, 'settings.manage')) return;
                    const body = await readBody(req);
                    const endpoint = process.env.LAMSA_PUBLISH_URL || null;
                    const secret = process.env.LAMSA_PUBLISH_SECRET || null;
                    if (!endpoint || !secret) {
                        json(res, 503, { ok: false, error: 'PUBLISH_NOT_CONFIGURED', message: 'LAMSA_PUBLISH_URL/SECRET غير مهيأين' });
                        return;
                    }
                    const agent = createPublishingAgent({ db, endpoint, secret });
                    try {
                        const result = await agent.rollback(Number(body.version), { tenantId, actor: user.email });
                        json(res, 200, { ok: true, ...result });
                    } catch (error) {
                        json(res, error?.status || 502, { ok: false, error: error?.code || 'PUBLISH_ROLLBACK_FAILED', message: error?.message || 'فشل التراجع' });
                    }
                    return;
                }
                if (req.method === 'POST' && url.pathname === '/api/v1/publishing/menu') {
                    if (!requirePermission(res, user, 'settings.manage')) return;
                    const body = await readBody(req);
                    if (body.queue === true) {
                        const queued = outbox.enqueue('menu.publish', { force: body.force === true, actor: user.email }, {
                            idempotencyKey: body.idempotencyKey ? String(body.idempotencyKey).slice(0, 160) : null,
                            actor: user.email
                        });
                        json(res, 202, { ok: true, queued: true, job: queued.job, duplicate: queued.duplicate });
                        return;
                    }
                    const endpoint = process.env.LAMSA_PUBLISH_URL || null;
                    const secret = process.env.LAMSA_PUBLISH_SECRET || null;
                    if (!endpoint || !secret) {
                        json(res, 503, { ok: false, error: 'PUBLISH_NOT_CONFIGURED', message: 'LAMSA_PUBLISH_URL/SECRET غير مهيأين' });
                        return;
                    }
                    const agent = createPublishingAgent({ db, endpoint, secret });
                    try {
                        const result = await agent.publish({ tenantId, force: body.force === true, actor: user.email });
                        json(res, 200, { ok: true, ...result });
                    } catch (error) {
                        json(res, error?.code === 'PUBLISH_NOT_CONFIGURED' ? 503 : 502, { ok: false, error: error?.code || 'PUBLISH_FAILED', message: error?.message || 'فشل النشر' });
                    }
                    return;
                }
                json(res, 405, { ok: false, error: 'METHOD_NOT_ALLOWED' });
                return;
            }

            if (route === 'POST /api/v1/licensing/register' || route === 'POST /api/v1/licensing/refresh') {
                if (!requirePermission(res, user, 'settings.manage')) return;
                const body = await readBody(req);
                const agent = getLicenseAgent();
                try {
                    const result = route.endsWith('/register')
                        ? await agent.register({
                            deviceId: device.id,
                            platform: String(body.platform || req.headers['x-device-platform'] || '').slice(0, 40) || null,
                            appVersion: String(body.appVersion || req.headers['x-app-version'] || '').slice(0, 40) || null
                        })
                        : await agent.refresh();
                    json(res, 200, { ok: true, ...result, local: agent.state() });
                } catch (error) {
                    const status = error?.code === 'LICENSE_NOT_CONFIGURED' ? 503
                        : error?.code === 'BAD_LICENSE_RESPONSE_SIGNATURE' ? 502
                        : error?.status || 502;
                    json(res, status, { ok: false, error: error?.code || 'LICENSE_CHECK_FAILED', message: error?.message || 'تعذر التحقق من الترخيص' });
                }
                return;
            }

            if (route === 'GET /api/v1/licensing/status' || route === 'POST /api/v1/licensing/heartbeat') {
                const state = entitlements();
                const last = db.raw.prepare('SELECT value FROM meta WHERE key = ?').get('last_heartbeat_at');
                const license = state?.ent?.license || null;
                if (route === 'POST /api/v1/licensing/heartbeat') {
                    const body = await readBody(req);
                    const at = new Date().toISOString();
                    const clock = body.clock ? new Date(body.clock) : null;
                    const skewSeconds = clock && Number.isFinite(clock.getTime())
                        ? Math.round((Date.now() - clock.getTime()) / 1000) : 0;
                    db.raw.prepare('INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
                        .run('last_heartbeat_at', at);
                    db.raw.prepare('INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
                        .run('last_heartbeat_meta', JSON.stringify({
                            at, by: user.email, appVersion: String(body.appVersion || '').slice(0, 40),
                            platform: String(body.platform || '').slice(0, 40), clockSkewSeconds: skewSeconds
                        }));
                    db.audit({ actor: user.email, action: 'license.heartbeat', detail: String(body.appVersion || '') });
                    json(res, 200, {
                        ok: true,
                        at,
                        clockSkewSeconds: skewSeconds,
                        clockSkewSuspicious: Math.abs(skewSeconds) > 300,
                        installationId: db.installationId(),
                        tenantId,
                        status: state?.ent?.status || null,
                        license,
                        writable: state?.ent?.writable !== false
                    });
                    return;
                }
                json(res, 200, {
                    ok: true,
                    installationId: db.installationId(),
                    tenantId,
                    status: state?.ent?.status || null,
                    license,
                    features: state?.ent?.enabled || [],
                    limits: state?.ent?.limits || {},
                    writable: state?.ent?.writable !== false,
                    lastHeartbeatAt: last?.value || null,
                    cloud: getLicenseAgent().state()
                });
                return;
            }

            if (route === 'POST /api/auth/password') {
                const body = await readBody(req);
                if (String(body.currentPassword || '').length === 0) {
                    json(res, 400, { ok: false, error: 'INVALID_INPUT', message: 'كلمة المرور الحالية مطلوبة' });
                    return;
                }
                const credentials = db.userCredentials(user.email);
                const valid = await verifyPassword(body.currentPassword, { salt: credentials.salt, hash: credentials.passwordHash });
                if (!valid) { json(res, 403, { ok: false, error: 'INVALID_CREDENTIALS' }); return; }
                const { salt, hash } = await hashPassword(body.newPassword);
                db.setUserPassword(user.id, { passwordHash: hash, salt });
                // تغيير كلمة المرور يبطل كل الجلسات السابقة، ونمنح جلسة جديدة للجهاز الحالي
                const renewed = issueToken({
                    uid: user.id, secret: db.serviceSecret(),
                    deviceId: device.id, epoch: db.sessionEpoch(user.id),
                    deviceEpoch: device.keyEpoch
                });
                db.audit({ actor: user.email, action: 'auth.password', detail: 'تغيير كلمة المرور' });
                json(res, 200, { ok: true, token: renewed.token, expiresAt: renewed.expiresAt });
                return;
            }

            if (route === 'GET /api/config') {
                const config = db.getConfig();
                json(res, 200, { ok: true, provisioned: Boolean(config), config });
                return;
            }

            if (route === 'GET /api/state') {
                const rawSince = url.searchParams.get('since');
                const rawCursor = url.searchParams.get('cursor');
                if (rawSince != null && rawCursor != null && rawSince !== rawCursor) {
                    json(res, 400, { ok: false, error: 'INVALID_CURSOR', message: 'since وcursor متعارضان' });
                    return;
                }
                const raw = rawSince ?? rawCursor ?? '0';
                if (!/^(0|[1-9][0-9]*)$/.test(raw) || !Number.isSafeInteger(Number(raw))) {
                    json(res, 400, { ok: false, error: 'INVALID_CURSOR', message: 'قيمة since/cursor غير صالحة' });
                    return;
                }
                const rawLimit = url.searchParams.get('limit');
                let limit = STATE_MAX_PAGE;
                if (rawLimit != null) {
                    if (!/^[1-9][0-9]*$/.test(rawLimit) || !Number.isSafeInteger(Number(rawLimit)) || Number(rawLimit) > STATE_MAX_PAGE) {
                        json(res, 400, {
                            ok: false, error: 'INVALID_LIMIT',
                            message: `حد الصفحة يجب أن يكون بين 1 و${STATE_MAX_PAGE}`
                        });
                        return;
                    }
                    limit = Number(rawLimit);
                }
                try {
                    // قراءة مقيّدة: لا نُرسل كامل قاعدة البيانات إلى أي مستخدم.
                    // كل مخزن له صلاحية قراءة، ثم نطاق الفروع، ثم تنقيح الحقول الحساسة.
                    const scope = resolveUserBranchScope(user);
                    const docs = [];
                    let cursor = Number(raw);
                    let hasMore = false;
                    let pages = 0;
                    do {
                        const remaining = Math.max(1, limit - docs.length);
                        const page = db.state({ since: cursor, limit: remaining });
                        for (const doc of page.docs || []) {
                            const projected = projectStateDoc(user, doc, scope);
                            if (projected) docs.push(projected);
                        }
                        cursor = page.cursor;
                        hasMore = Boolean(page.hasMore);
                        pages += 1;
                    } while (hasMore && docs.length < limit && pages < 25);
                    json(res, 200, {
                        ok: true,
                        tenantId: db.tenantId,
                        cursor,
                        docs,
                        hasMore,
                        pageSize: limit,
                        nextCursor: hasMore ? cursor : null,
                        branchScope: { all: scope.all, ids: scope.ids, primary: scope.primary, source: scope.source }
                    });
                } catch (error) {
                    json(res, 400, { ok: false, error: 'INVALID_STATE_QUERY', message: error.message || 'استعلام حالة غير صالح' });
                }
                return;
            }

            if (route === 'GET /api/stats') {
                json(res, 200, { ok: true, stats: db.stats() });
                return;
            }

            if (route === 'GET /api/audit') {
                if (!requirePermission(res, user, 'audit.view')) return;
                const limit = Number(url.searchParams.get('limit') || 100);
                json(res, 200, { ok: true, entries: db.listAudit({ limit }) });
                return;
            }

            // ---- بيع خادمي: العميل يرسل النية فقط، والسيرفر يسعّر ويكتب ----
            if (route === 'POST /api/v1/sales') {
                if (!requirePermission(res, user, 'sales.create')) return;
                const body = await readBody(req);
                const draftInput = body.draft || body;
                const token = String(body.idempotencyKey || body.saleToken || '').trim();
                if (!/^[A-Za-z0-9:_-]{8,120}$/.test(token)) {
                    json(res, 400, { ok: false, error: 'IDEMPOTENCY_KEY_REQUIRED', message: 'مفتاح idempotency مطلوب (8 أحرف على الأقل)' });
                    return;
                }
                const fingerprint = saleRequestFingerprint(draftInput);
                // الفرع سلطة سيرفر: لا يُقبل branchId من العميل خارج نطاق المستخدم.
                const saleScope = resolveUserBranchScope(user);
                const requestedBranch = draftInput.branchId == null || draftInput.branchId === ''
                    ? null
                    : String(draftInput.branchId);
                if (requestedBranch && !branchScopeAllows(saleScope, requestedBranch)) {
                    json(res, 403, { ok: false, error: 'BRANCH_FORBIDDEN', message: 'لا تملك صلاحية البيع في هذا الفرع' });
                    return;
                }
                const effectiveBranchId = requestedBranch || saleScope.primary;
                if (!effectiveBranchId) {
                    json(res, 422, { ok: false, error: 'NO_BRANCH_ACCESS', message: 'لا يوجد فرع متاح لهذا المستخدم' });
                    return;
                }
                if (effectiveBranchId !== draftInput.branchId) draftInput.branchId = effectiveBranchId;
                const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                if (!requireOpenFinancialPeriod(res, current, draftInput.date || new Date())) return;
                try {
                    for (const payment of draftInput.payments || []) assertPaymentMethodActive(current, payment.method);
                } catch (error) {
                    json(res, 409, { ok: false, error: 'FINANCIAL_ACCOUNT_DISABLED', message: error.message });
                    return;
                }
                const existing = (current.sales || []).find(sale => sale.saleToken === token);
                if (existing) {
                    if (!branchScopeAllows(saleScope, existing.branchId)) {
                        json(res, 403, { ok: false, error: 'BRANCH_FORBIDDEN', message: 'الفاتورة تتبع فرعاً خارج نطاقك' });
                        return;
                    }
                    if (!existing.saleFingerprint || existing.saleFingerprint !== fingerprint) {
                        json(res, 409, {
                            ok: false,
                            error: 'IDEMPOTENCY_CONFLICT',
                            message: 'نفس مفتاح البيع استُخدم لطلب مختلف أو غير قابل للتحقق',
                            saleId: existing.id
                        });
                        return;
                    }
                    json(res, 200, {
                        ok: true, duplicate: true, sale: existing,
                        totals: {
                            subtotal: existing.subtotal, discount: existing.discountTotal,
                            tax: existing.taxTotal, total: existing.total, paid: existing.paid
                        }
                    });
                    return;
                }

                // البيع الآجل صلاحية إدارية صريحة، لا يختارها الكاشير وحده
                const allowCredit = Boolean(body.allowCredit)
                    && (['owner', 'manager'].includes(String(user.role || ''))
                        || (user.permissions || []).includes('*')
                        || (user.permissions || []).includes('sales.credit'));
                const saleId = saleIdForToken(token);
                let draft;
                try {
                    draft = buildServerSaleDraft(current, draftInput, { allowCredit });
                    draft.saleId = saleId;
                } catch (error) {
                    json(res, error.status || 400, { ok: false, error: error.code || 'INVALID_SALE', message: error.message });
                    return;
                }

                let result;
                try {
                    result = commitSale(current, draft, { by: user.email });
                } catch (error) {
                    json(res, 400, { ok: false, error: 'SALE_REJECTED', message: error.message || 'تعذر تنفيذ الفاتورة' });
                    return;
                }

                if (!allowCredit && Number(result.sale.due) > 0) {
                    json(res, 400, { ok: false, error: 'UNDERPAYMENT', message: 'المبلغ المدفوع أقل من إجمالي الفاتورة' });
                    return;
                }

                const sale = {
                    ...result.sale,
                    id: saleId,
                    saleToken: token,
                    saleFingerprint: fingerprint,
                    source: body.source ? String(body.source).slice(0, 40) : 'pos'
                };
                result.state.sales = result.state.sales.map(item => (item.id === saleId ? sale : item));
                const operations = diffState(current, result.state);
                let committed;
                try {
                    committed = db.applyCommit({
                        idempotencyKey: `sale:${token}`,
                        actor: user.email,
                        ops: operations,
                        atomic: true
                    });
                } catch (error) {
                    const status = error?.status || 500;
                    json(res, status, { ok: false, error: error?.code || 'COMMIT_FAILED', message: error?.message || 'تعذر تثبيت الفاتورة' });
                    return;
                }
                if (committed.conflicts?.length) {
                    json(res, 409, { ok: false, error: 'CONFLICT', message: 'تعارض في البيانات — أعد المحاولة', conflicts: committed.conflicts });
                    return;
                }

                // لا نُعلن النجاح إلا إذا وُجدت الفاتورة فعلاً بعد التثبيت.
                // إعادة إرسال متزامنة تعيد نتيجة العملية الأولى لا عملية جديدة.
                const appliedSale = (committed.applied || []).some(item => item.store === 'sales' && item.id === saleId);
                const stored = db.getDoc('sales', saleId);
                if (!stored) {
                    if (committed.duplicate) {
                        json(res, 409, { ok: false, error: 'IDEMPOTENCY_CONFLICT', message: 'المفتاح مرتبط بعملية سابقة غير قابلة للتحقق' });
                    } else {
                        json(res, 500, { ok: false, error: 'COMMIT_NOT_VERIFIED', message: 'لم تُثبت الفاتورة — أعد المحاولة' });
                    }
                    return;
                }
                const saved = { id: stored.id, ...(stored.data || {}) };
                if (saved.saleFingerprint !== fingerprint) {
                    json(res, 409, { ok: false, error: 'IDEMPOTENCY_CONFLICT', message: 'نفس مفتاح البيع استُخدم لطلب مختلف', saleId: saved.id });
                    return;
                }
                if (committed.duplicate || !appliedSale) {
                    json(res, 200, {
                        ok: true, duplicate: true, sale: saved,
                        totals: {
                            subtotal: saved.subtotal, discount: saved.discountTotal,
                            tax: saved.taxTotal, total: saved.total, paid: saved.paid
                        },
                        cursor: committed.cursor
                    });
                    return;
                }
                db.audit({ actor: user.email, action: 'sale.v1', detail: `${saved.number || saved.id} • ${((saved.total || 0) / 100).toFixed(2)}` });
                // التذاكر أُثبتت مع الفاتورة. البث والطباعة بعد التثبيت فقط.
                const saleTickets = (result.state.kitchenTickets || []).filter(ticket => (saved.kitchenTicketIds || []).includes(ticket.id));
                if (saleTickets.length) {
                    publishTickets(saleTickets, user.email);
                    queuePrintJobs(saleTickets, user.email);
                }
                json(res, 200, {
                    ok: true,
                    duplicate: false,
                    sale: saved,
                    totals: {
                        subtotal: saved.subtotal,
                        discount: saved.discountTotal,
                        tax: saved.taxTotal,
                        total: saved.total,
                        paid: saved.paid
                    },
                    warnings: result.warnings || [],
                    cursor: committed.cursor
                });
                return;
            }

            if (route === 'POST /api/v1/refunds') {
                if (!requirePermission(res, user, 'sales.refund')) return;
                const body = await readBody(req);
                const token = String(body.idempotencyKey || body.refundToken || '').trim();
                if (!/^[A-Za-z0-9:_-]{8,120}$/.test(token)) {
                    json(res, 400, { ok: false, error: 'IDEMPOTENCY_KEY_REQUIRED', message: 'مفتاح idempotency مطلوب (8 أحرف على الأقل)' });
                    return;
                }
                const saleId = String(body.saleId || '').trim();
                if (!saleId) {
                    json(res, 400, { ok: false, error: 'SALE_ID_REQUIRED', message: 'معرّف الفاتورة مطلوب' });
                    return;
                }
                if (body.items != null && !Array.isArray(body.items)) {
                    json(res, 400, { ok: false, error: 'INVALID_REFUND_ITEMS', message: 'قائمة الأصناف المرتجعة غير صالحة' });
                    return;
                }
                if (Array.isArray(body.items) && body.items.length > 100) {
                    json(res, 400, { ok: false, error: 'INVALID_REFUND_ITEMS', message: 'عدد الأصناف المرتجعة كبير' });
                    return;
                }
                const refundAccount = body.refundAccount == null || body.refundAccount === ''
                    ? null
                    : String(body.refundAccount);
                if (refundAccount && !['1000', '1010', '1020', '1030'].includes(refundAccount)) {
                    json(res, 400, { ok: false, error: 'INVALID_REFUND_ACCOUNT', message: 'حساب رد المبلغ غير مدعوم' });
                    return;
                }
                const fingerprint = refundRequestFingerprint(saleId, body);
                const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                const sale = (current.sales || []).find(item => item.id === saleId);
                if (!sale) {
                    json(res, 404, { ok: false, error: 'SALE_NOT_FOUND', message: 'الفاتورة غير موجودة' });
                    return;
                }
                if (!branchScopeAllows(resolveUserBranchScope(user), sale.branchId)) {
                    json(res, 403, { ok: false, error: 'BRANCH_FORBIDDEN', message: 'الفاتورة تتبع فرعاً خارج نطاقك' });
                    return;
                }
                if (!requireOpenFinancialPeriod(res, current, body.date || new Date())) return;
                try { assertPaymentMethodActive(current, refundAccount || 'cash'); }
                catch (error) { json(res, 409, { ok: false, error: 'FINANCIAL_ACCOUNT_DISABLED', message: error.message }); return; }

                // مفتاح الاسترداد عالمي: لا يُعاد استخدامه لفاتورة أخرى ولا لطلب مختلف.
                let tokenOwner = null;
                for (const candidate of current.sales || []) {
                    const entry = (candidate.refunds || []).find(refund => refund.token === token);
                    if (entry) { tokenOwner = { sale: candidate, refund: entry }; break; }
                    if (candidate.refundToken === token) { tokenOwner = { sale: candidate, refund: null }; break; }
                }
                if (tokenOwner) {
                    const sameSale = tokenOwner.sale.id === saleId;
                    const sameIntent = Boolean(tokenOwner.refund?.fingerprint)
                        && tokenOwner.refund.fingerprint === fingerprint;
                    if (!sameSale || !sameIntent) {
                        json(res, 409, {
                            ok: false,
                            error: 'IDEMPOTENCY_CONFLICT',
                            message: 'مفتاح الاسترداد مرتبط بفاتورة أو طلب مختلف',
                            saleId: tokenOwner.sale.id
                        });
                        return;
                    }
                    json(res, 200, {
                        ok: true,
                        duplicate: true,
                        sale: tokenOwner.sale,
                        refund: tokenOwner.refund,
                        totals: {
                            refunded: tokenOwner.refund?.amount || tokenOwner.sale.refund?.amount || 0,
                            refundedTotal: tokenOwner.sale.refundedTotal || tokenOwner.sale.refund?.amount || 0,
                            total: tokenOwner.sale.total
                        }
                    });
                    return;
                }

                if (sale.status === 'void') {
                    json(res, 409, { ok: false, error: 'SALE_VOID', message: 'فاتورة ملغاة لا تُسترد' });
                    return;
                }
                const total = Math.round(Number(sale.total) || 0);
                const refundedTotal = Math.max(
                    Number(sale.refundedTotal) || 0,
                    (sale.refunds || []).reduce((sum, refund) => sum + (Number(refund.amount) || 0), 0),
                    Number(sale.refund?.amount) || 0
                );
                const remaining = total - refundedTotal;
                if (remaining <= 0) {
                    json(res, 409, { ok: false, error: 'ALREADY_REFUNDED', message: 'الفاتورة مستردة بالكامل' });
                    return;
                }
                const requested = body.amount == null ? remaining : Math.round(Number(body.amount));
                if (!Number.isFinite(requested) || requested <= 0 || requested > remaining) {
                    json(res, 400, {
                        ok: false,
                        error: 'INVALID_REFUND_AMOUNT',
                        message: 'قيمة الاسترداد غير صالحة أو تتجاوز المتبقي',
                        remaining
                    });
                    return;
                }

                let result;
                try {
                    result = refundSaleCompletely(current, saleId, {
                        amount: body.amount == null ? null : requested,
                        reason: String(body.reason || '').slice(0, 200),
                        by: user.email,
                        items: body.items || null,
                        token,
                        fingerprint,
                        refundAccount
                    });
                } catch (error) {
                    json(res, 400, { ok: false, error: 'REFUND_REJECTED', message: error.message || 'تعذر الاسترداد' });
                    return;
                }

                const idx = result.state.sales.findIndex(item => item.id === saleId);
                result.state.sales[idx] = { ...result.state.sales[idx], refundToken: token };
                const currentSaleDoc = db.getDoc('sales', saleId);
                if (!currentSaleDoc) {
                    json(res, 409, { ok: false, error: 'SALE_NOT_FOUND', message: 'الفاتورة غير موجودة' });
                    return;
                }
                const operations = diffState(current, result.state).map(op => (
                    op.store === 'sales' && op.id === saleId
                        ? { ...op, baseVersion: currentSaleDoc.version }
                        : op
                ));
                let committed;
                try {
                    committed = db.applyCommit({
                        idempotencyKey: `refund:${token}`,
                        actor: user.email,
                        ops: operations,
                        atomic: true,
                        // الاسترداد يحدّث الفاتورة الأصلية (حالة/مبلغ/قيد/كميات)
                        // وسجل التوصيل عند رد نقد العهدة.
                        overwriteStores: ['sales', 'deliveries']
                    });
                } catch (error) {
                    const status = error?.status || 500;
                    json(res, status, { ok: false, error: error?.code || 'COMMIT_FAILED', message: error?.message || 'تعذر تثبيت الاسترداد' });
                    return;
                }
                if (committed.conflicts?.length) {
                    json(res, 409, { ok: false, error: 'CONFLICT', message: 'تغيّرت الفاتورة أثناء الاسترداد — أعد المحاولة', conflicts: committed.conflicts });
                    return;
                }

                // النجاح مشروط بوجود الاسترداد فعلاً في الفاتورة المثبتة.
                const stored = db.getDoc('sales', saleId);
                if (!stored) {
                    json(res, 500, { ok: false, error: 'COMMIT_NOT_VERIFIED', message: 'لم تُثبت الفاتورة — أعد المحاولة' });
                    return;
                }
                const saved = { id: stored.id, ...(stored.data || {}) };
                const savedRefund = (saved.refunds || []).find(refund => refund.token === token);
                if (!savedRefund) {
                    json(res, 500, { ok: false, error: 'COMMIT_NOT_VERIFIED', message: 'لم يُثبت الاسترداد — أعد المحاولة' });
                    return;
                }
                if (savedRefund.fingerprint !== fingerprint) {
                    json(res, 409, { ok: false, error: 'IDEMPOTENCY_CONFLICT', message: 'مفتاح الاسترداد مرتبط بطلب مختلف' });
                    return;
                }
                const applied = (committed.applied || []).some(item => item.store === 'sales' && item.id === saleId);
                if (committed.duplicate || !applied) {
                    json(res, 200, {
                        ok: true,
                        duplicate: true,
                        sale: saved,
                        refund: savedRefund,
                        totals: {
                            refunded: savedRefund.amount,
                            refundedTotal: saved.refundedTotal,
                            total: saved.total
                        },
                        cursor: committed.cursor
                    });
                    return;
                }
                db.audit({ actor: user.email, action: 'refund.v1', detail: `${saved.number || saved.id} • ${(requested / 100).toFixed(2)}` });
                json(res, 200, {
                    ok: true,
                    duplicate: false,
                    sale: saved,
                    refund: savedRefund,
                    journal: result.journal,
                    totals: {
                        refunded: savedRefund.amount,
                        refundedTotal: saved.refundedTotal,
                        remaining: Math.max(0, Math.round(saved.total || 0) - (saved.refundedTotal || 0)),
                        total: saved.total
                    },
                    cursor: committed.cursor
                });
                return;
            }

            const collectPath = url.pathname.match(/^\/api\/v1\/sales\/([A-Za-z0-9:_\-.]{1,120})\/collect$/);
            if (collectPath && req.method === 'POST') {
                if (!requirePermission(res, user, 'sales.create')) return;
                const saleId = collectPath[1];
                const body = await readBody(req);
                const token = String(body.idempotencyKey || '').trim();
                if (!/^[A-Za-z0-9:_-]{8,120}$/.test(token)) {
                    json(res, 400, { ok: false, error: 'IDEMPOTENCY_KEY_REQUIRED', message: 'مفتاح idempotency مطلوب' });
                    return;
                }
                const amount = Number(body.amount);
                if (!Number.isInteger(amount) || amount <= 0 || amount > 100_000_000) {
                    json(res, 400, { ok: false, error: 'INVALID_AMOUNT', message: 'قيمة التحصيل غير صالحة' });
                    return;
                }
                const paymentAccount = String(body.paymentAccount || '1000');
                if (!['1000', '1010', '1020'].includes(paymentAccount)) {
                    json(res, 400, { ok: false, error: 'INVALID_PAYMENT_ACCOUNT', message: 'حساب التحصيل غير مدعوم' });
                    return;
                }
                const date = body.date ? String(body.date).slice(0, 10) : null;
                if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
                    json(res, 400, { ok: false, error: 'INVALID_DATE', message: 'تاريخ التحصيل غير صالح' });
                    return;
                }
                const memo = String(body.memo || '').slice(0, 240);
                const fingerprint = sha256(stableStringify({ saleId, amount, paymentAccount, date, memo })).slice(0, 16);
                const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                const sale = (current.sales || []).find(item => item.id === saleId);
                if (!sale) {
                    json(res, 404, { ok: false, error: 'SALE_NOT_FOUND', message: 'الفاتورة غير موجودة' });
                    return;
                }
                const existing = (sale.collections || []).find(entry => entry.token === token);
                if (existing) {
                    if (existing.fingerprint && existing.fingerprint !== fingerprint) {
                        json(res, 409, { ok: false, error: 'IDEMPOTENCY_CONFLICT', message: 'نفس مفتاح التحصيل استُخدم لطلب مختلف' });
                        return;
                    }
                    json(res, 200, {
                        ok: true,
                        duplicate: true,
                        sale,
                        journal: (current.journals || []).find(entry => entry.id === existing.journalId) || null
                    });
                    return;
                }
                if (sale.status === 'void') {
                    json(res, 409, { ok: false, error: 'SALE_VOID', message: 'فاتورة ملغاة لا تُحصَّل' });
                    return;
                }
                if (sale.status === 'refunded') {
                    json(res, 409, { ok: false, error: 'SALE_REFUNDED', message: 'فاتورة مستردة بالكامل لا تُحصَّل' });
                    return;
                }
                const due = Math.max(0, Math.round(Number(sale.due) || 0));
                if (due <= 0) {
                    json(res, 409, { ok: false, error: 'NOTHING_DUE', message: 'لا يوجد مبلغ مستحق على هذه الفاتورة' });
                    return;
                }
                if (amount > due) {
                    json(res, 400, { ok: false, error: 'OVERPAYMENT', message: 'قيمة التحصيل تتجاوز المتبقي على الفاتورة', due });
                    return;
                }

                let result;
                try {
                    result = collectReceivable(current, saleId, {
                        amount, paymentAccount, date, memo,
                        by: user.email, token, fingerprint
                    });
                } catch (error) {
                    json(res, 400, { ok: false, error: 'COLLECTION_REJECTED', message: error.message || 'تعذر التحصيل' });
                    return;
                }
                const currentSaleDoc = db.getDoc('sales', saleId);
                if (!currentSaleDoc) {
                    json(res, 404, { ok: false, error: 'SALE_NOT_FOUND', message: 'الفاتورة غير موجودة' });
                    return;
                }
                const operations = diffState(current, result.state).map(op => (
                    op.store === 'sales' && op.id === saleId
                        ? { ...op, baseVersion: currentSaleDoc.version }
                        : op
                ));
                let committed;
                try {
                    committed = db.applyCommit({
                        idempotencyKey: `receivable:${saleId}:${token}`,
                        actor: user.email,
                        ops: operations,
                        atomic: true,
                        // التحصيل يحدّث فاتورة أصلية (مبيعات ليست append-only عند التحديث)
                        overwriteStores: ['sales']
                    });
                } catch (error) {
                    json(res, error?.status || 500, { ok: false, error: error?.code || 'COMMIT_FAILED', message: error?.message || 'تعذر تثبيت التحصيل' });
                    return;
                }
                if (committed.conflicts?.length) {
                    json(res, 409, { ok: false, error: 'CONFLICT', message: 'تغيّرت الفاتورة أثناء التحصيل — أعد المحاولة', conflicts: committed.conflicts });
                    return;
                }
                const stored = db.getDoc('sales', saleId);
                const saved = stored ? { id: stored.id, ...(stored.data || {}) } : null;
                const savedCollection = (saved?.collections || []).find(entry => entry.token === token);
                if (!saved || !savedCollection) {
                    json(res, 500, { ok: false, error: 'COMMIT_NOT_VERIFIED', message: 'لم يُثبت التحصيل — أعد المحاولة' });
                    return;
                }
                db.audit({ actor: user.email, action: 'receivable.collect.v1', detail: `${saved.number || saleId} • ${(amount / 100).toFixed(2)}` });
                json(res, 200, {
                    ok: true,
                    duplicate: Boolean(committed.duplicate),
                    sale: saved,
                    journal: result.journal,
                    collection: savedCollection,
                    cursor: committed.cursor
                });
                return;
            }

            // ---- رصيد دائن/دفعة مقدمة للعميل، وخصمه على فاتورة ----
            const advancePath = url.pathname.match(/^\/api\/v1\/customers\/([A-Za-z0-9:_\-.]{1,120})\/advance$/);
            const creditApplyPath = url.pathname.match(/^\/api\/v1\/customers\/([A-Za-z0-9:_\-.]{1,120})\/credit-apply$/);
            if ((advancePath || creditApplyPath) && req.method === 'POST') {
                if (!requirePermission(res, user, 'sales.create')) return;
                const customerId = (advancePath || creditApplyPath)[1];
                const body = await readBody(req);
                const token = String(body.idempotencyKey || '').trim();
                if (!/^[A-Za-z0-9:_-]{8,120}$/.test(token)) {
                    json(res, 400, { ok: false, error: 'IDEMPOTENCY_KEY_REQUIRED', message: 'مفتاح idempotency مطلوب' });
                    return;
                }
                const amount = Number(body.amount);
                if (!Number.isInteger(amount) || amount <= 0 || amount > 100_000_000) {
                    json(res, 400, { ok: false, error: 'INVALID_AMOUNT', message: 'القيمة غير صالحة' });
                    return;
                }
                const date = body.date ? String(body.date).slice(0, 10) : null;
                if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
                    json(res, 400, { ok: false, error: 'INVALID_DATE', message: 'التاريخ غير صالح' });
                    return;
                }
                const memo = String(body.memo || '').slice(0, 240);
                const branchId = body.branchId ? String(body.branchId).slice(0, 40) : null;
                const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                const customer = (current.customers || []).find(entry => entry.id === customerId);
                if (!customer) {
                    json(res, 404, { ok: false, error: 'CUSTOMER_NOT_FOUND', message: 'العميل غير موجود' });
                    return;
                }
                let result;
                let paymentAccount = null;
                let saleId = null;
                try {
                    if (advancePath) {
                        paymentAccount = String(body.paymentAccount || '1000');
                        if (!['1000', '1010', '1020'].includes(paymentAccount)) {
                            json(res, 400, { ok: false, error: 'INVALID_PAYMENT_ACCOUNT', message: 'حساب الاستلام غير مدعوم' });
                            return;
                        }
                        const fingerprint = sha256(stableStringify({ customerId, amount, paymentAccount, date, memo })).slice(0, 16);
                        result = recordCustomerAdvance(current, {
                            customerId, amount, paymentAccount, date, memo, branchId,
                            by: user.email, token, fingerprint
                        });
                        if (result.duplicate) {
                            const storedDoc = db.getDoc('customers', customerId);
                            json(res, 200, {
                                ok: true,
                                duplicate: true,
                                customer: storedDoc ? { id: storedDoc.id, ...(storedDoc.data || {}) } : result.customer,
                                journal: result.journal,
                                entry: result.entry
                            });
                            return;
                        }
                        const currentDoc = db.getDoc('customers', customerId);
                        const operations = diffState(current, result.state).map(op => (
                            op.store === 'customers' && op.id === customerId
                                ? { ...op, baseVersion: currentDoc?.version }
                                : op
                        ));
                        const committed = db.applyCommit({
                            idempotencyKey: `customer-advance:${customerId}:${token}`,
                            actor: user.email,
                            ops: operations,
                            atomic: true,
                            overwriteStores: ['customers']
                        });
                        if (committed.conflicts?.length) {
                            json(res, 409, { ok: false, error: 'CONFLICT', message: 'تغيّر العميل أثناء الحفظ — أعد المحاولة', conflicts: committed.conflicts });
                            return;
                        }
                        const stored = db.getDoc('customers', customerId);
                        const saved = stored ? { id: stored.id, ...(stored.data || {}) } : null;
                        const entry = (saved?.creditLedger || []).find(item => item.token === token);
                        if (!entry) {
                            json(res, 500, { ok: false, error: 'COMMIT_NOT_VERIFIED', message: 'لم تُثبت الدفعة المقدمة — أعد المحاولة' });
                            return;
                        }
                        db.audit({ actor: user.email, action: 'customer.advance.v1', detail: `${customerId} • ${(amount / 100).toFixed(2)}` });
                        json(res, 200, { ok: true, duplicate: Boolean(committed.duplicate), customer: saved, journal: result.journal, entry, cursor: committed.cursor });
                        return;
                    }
                    saleId = String(body.saleId || '').trim();
                    const sale = (current.sales || []).find(item => item.id === saleId);
                    if (!sale) {
                        json(res, 404, { ok: false, error: 'SALE_NOT_FOUND', message: 'الفاتورة غير موجودة' });
                        return;
                    }
                    const fingerprint = sha256(stableStringify({ customerId, saleId, amount, date, memo })).slice(0, 16);
                    result = applyCustomerCredit(current, {
                        customerId, saleId, amount, date, memo,
                        by: user.email, token, fingerprint
                    });
                    if (result.duplicate) {
                        const storedSaleDoc = db.getDoc('sales', saleId);
                        const storedCustomerDoc = db.getDoc('customers', customerId);
                        json(res, 200, {
                            ok: true,
                            duplicate: true,
                            customer: storedCustomerDoc ? { id: storedCustomerDoc.id, ...(storedCustomerDoc.data || {}) } : result.customer,
                            sale: storedSaleDoc ? { id: storedSaleDoc.id, ...(storedSaleDoc.data || {}) } : result.sale,
                            journal: result.journal,
                            collection: result.collection
                        });
                        return;
                    }
                    const currentSaleDoc = db.getDoc('sales', saleId);
                    const currentCustomerDoc = db.getDoc('customers', customerId);
                    const operations = diffState(current, result.state).map(op => {
                        if (op.store === 'sales' && op.id === saleId) return { ...op, baseVersion: currentSaleDoc?.version };
                        if (op.store === 'customers' && op.id === customerId) return { ...op, baseVersion: currentCustomerDoc?.version };
                        return op;
                    });
                    const committed = db.applyCommit({
                        idempotencyKey: `customer-credit:${customerId}:${token}`,
                        actor: user.email,
                        ops: operations,
                        atomic: true,
                        overwriteStores: ['customers', 'sales']
                    });
                    if (committed.conflicts?.length) {
                        json(res, 409, { ok: false, error: 'CONFLICT', message: 'تغيّرت الفاتورة/العميل أثناء الخصم — أعد المحاولة', conflicts: committed.conflicts });
                        return;
                    }
                    const storedSale = db.getDoc('sales', saleId);
                    const savedSale = storedSale ? { id: storedSale.id, ...(storedSale.data || {}) } : null;
                    const collection = (savedSale?.collections || []).find(item => item.token === token);
                    if (!collection) {
                        json(res, 500, { ok: false, error: 'COMMIT_NOT_VERIFIED', message: 'لم يُثبت خصم الرصيد — أعد المحاولة' });
                        return;
                    }
                    const storedCustomer = db.getDoc('customers', customerId);
                    const savedCustomer = storedCustomer ? { id: storedCustomer.id, ...(storedCustomer.data || {}) } : null;
                    db.audit({ actor: user.email, action: 'customer.credit-apply.v1', detail: `${saleId} • ${(amount / 100).toFixed(2)}` });
                    json(res, 200, { ok: true, duplicate: Boolean(committed.duplicate), customer: savedCustomer, sale: savedSale, journal: result.journal, collection, cursor: committed.cursor });
                    return;
                } catch (error) {
                    json(res, error?.status || 400, { ok: false, error: error?.code || 'CREDIT_REJECTED', message: error?.message || 'تعذر تنفيذ العملية' });
                    return;
                }
            }

            // ---- سلف الموظفين: إنشاء/اعتماد/صرف/تسوية/إلغاء ----
            const staffAdvancePath = url.pathname.match(/^\/api\/v1\/staff\/advances(?:\/([A-Za-z0-9:_\-.]{1,120})\/(edit|approve|pay|settle|cancel))?$/);
            if (staffAdvancePath && req.method === 'POST') {
                const advanceId = staffAdvancePath[1] || null;
                const action = staffAdvancePath[2] || 'create';
                const permission = {
                    create: 'staff.advances.create', edit: 'staff.advances.create', approve: 'staff.advances.approve',
                    pay: 'staff.advances.pay', settle: 'staff.advances.settle', cancel: 'staff.advances.cancel'
                }[action];
                if (!requirePermission(res, user, permission)) return;
                const body = await readBody(req);
                const token = String(body.idempotencyKey || '').trim();
                if (!/^[A-Za-z0-9:_-]{8,120}$/.test(token)) {
                    json(res, 400, { ok: false, error: 'IDEMPOTENCY_KEY_REQUIRED', message: 'مفتاح idempotency مطلوب' });
                    return;
                }
                const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                const fingerprint = sha256(stableStringify({
                    action, advanceId, employeeId: body.employeeId || null,
                    amount: body.amount ?? null, method: body.method || null,
                    paymentAccount: body.paymentAccount || null, date: body.date || null
                })).slice(0, 16);
                let result;
                try {
                    if (action === 'create') {
                        result = createEmployeeAdvance(current, {
                            employeeId: String(body.employeeId || '').trim(),
                            amount: Number(body.amount),
                            date: body.date || null,
                            dueDate: body.dueDate || null,
                            reason: String(body.reason || '').slice(0, 240),
                            notes: String(body.notes || '').slice(0, 500),
                            branchId: body.branchId ? String(body.branchId).slice(0, 40) : null,
                            by: user.email, token
                        });
                    } else if (action === 'edit') {
                        result = updateEmployeeAdvance(current, advanceId, {
                            amount: body.amount == null ? null : Number(body.amount),
                            date: body.date || null,
                            dueDate: body.dueDate === undefined ? undefined : (body.dueDate || null),
                            reason: body.reason == null ? null : String(body.reason).slice(0, 240),
                            notes: body.notes == null ? null : String(body.notes).slice(0, 500),
                            branchId: body.branchId === undefined ? undefined : (body.branchId || null),
                            by: user.email
                        });
                    } else if (action === 'approve') {
                        result = approveEmployeeAdvance(current, advanceId, { by: user.email });
                    } else if (action === 'pay') {
                        result = payEmployeeAdvance(current, advanceId, {
                            paymentAccount: String(body.paymentAccount || '1000'),
                            date: body.date || null, by: user.email, token, fingerprint
                        });
                    } else if (action === 'settle') {
                        result = settleEmployeeAdvance(current, advanceId, {
                            amount: Number(body.amount), method: String(body.method || 'cash'),
                            date: body.date || null, notes: String(body.notes || '').slice(0, 500),
                            approvedBy: body.approvedBy ? String(body.approvedBy).slice(0, 120) : user.email,
                            by: user.email, token, fingerprint
                        });
                    } else {
                        result = cancelEmployeeAdvance(current, advanceId, {
                            by: user.email, reason: String(body.reason || '').slice(0, 240)
                        });
                    }
                } catch (error) {
                    json(res, error?.status || 400, { ok: false, error: error?.code || 'ADVANCE_REJECTED', message: error?.message || 'تعذر تنفيذ العملية' });
                    return;
                }
                const advance = result.advance;
                if (result.duplicate) {
                    const storedDoc = db.getDoc('employeeAdvances', advance.id);
                    json(res, 200, {
                        ok: true, duplicate: true,
                        advance: storedDoc ? { id: storedDoc.id, ...(storedDoc.data || {}) } : advance,
                        journal: result.journal || null, settlement: result.settlement || null
                    });
                    return;
                }
                const currentDoc = db.getDoc('employeeAdvances', advance.id);
                const operations = diffState(current, result.state).map(op => (
                    op.store === 'employeeAdvances' && op.id === advance.id
                        ? { ...op, baseVersion: currentDoc?.version }
                        : op
                ));
                const committed = db.applyCommit({
                    idempotencyKey: `staff-advance:${action}:${advance.id}:${token}`,
                    actor: user.email, ops: operations, atomic: true
                });
                if (committed.conflicts?.length) {
                    json(res, 409, { ok: false, error: 'CONFLICT', message: 'تغيّر سجل السلفة أثناء الحفظ — أعد المحاولة', conflicts: committed.conflicts });
                    return;
                }
                const stored = db.getDoc('employeeAdvances', advance.id);
                const saved = stored ? { id: stored.id, ...(stored.data || {}) } : null;
                if (!saved) {
                    json(res, 500, { ok: false, error: 'COMMIT_NOT_VERIFIED', message: 'لم تُثبت السلفة — أعد المحاولة' });
                    return;
                }
                db.audit({ actor: user.email, action: `staff.advance.${action}.v1`, detail: `${advance.number} • ${(Number(advance.amount) / 100).toFixed(2)}` });
                json(res, 200, {
                    ok: true, duplicate: Boolean(committed.duplicate), advance: saved,
                    journal: result.journal || null, settlement: result.settlement || null, cursor: committed.cursor
                });
                return;
            }

            // ---- رواتب أساسية: معاينة/تشغيل/صرف ----
            if (req.method === 'GET' && url.pathname === '/api/v1/payroll') {
                if (!requirePermission(res, user, 'staff.payroll.view')) return;
                const month = String(url.searchParams.get('month') || new Date().toISOString().slice(0, 7));
                const requested = String(url.searchParams.get('branchId') || '').trim() || null;
                const scope = resolveUserBranchScope(user);
                const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                const branchId = requested || scope.primary || (current.branches?.[0]?.id || null);
                if (!branchId || !(current.branches || []).some(branch => branch.id === branchId)) {
                    json(res, 400, { ok: false, error: 'UNKNOWN_BRANCH', message: 'الفرع غير معروف' });
                    return;
                }
                if (!branchScopeAllows(scope, branchId)) {
                    json(res, 403, { ok: false, error: 'BRANCH_FORBIDDEN', message: 'الفرع خارج نطاقك' });
                    return;
                }
                let preview;
                try {
                    preview = previewPayroll(current, { month, branchId });
                } catch (error) {
                    json(res, error?.status || 400, { ok: false, error: error?.code || 'PAYROLL_REJECTED', message: error?.message });
                    return;
                }
                json(res, 200, {
                    ok: true,
                    ...preview,
                    runs: (current.payrollRuns || [])
                        .filter(run => (!branchId || run.branchId === branchId))
                        .slice(0, 24)
                });
                return;
            }

            if (req.method === 'POST' && url.pathname === '/api/v1/payroll/run') {
                if (!requirePermission(res, user, 'staff.payroll.manage')) return;
                const body = await readBody(req);
                const token = String(body.idempotencyKey || '').trim();
                if (!/^[A-Za-z0-9:_-]{8,120}$/.test(token)) {
                    json(res, 400, { ok: false, error: 'IDEMPOTENCY_KEY_REQUIRED', message: 'مفتاح idempotency مطلوب' });
                    return;
                }
                const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                const requested = String(body.branchId || '').trim() || null;
                const scope = resolveUserBranchScope(user);
                const branchId = requested || scope.primary || (current.branches?.[0]?.id || null);
                if (!branchId || !(current.branches || []).some(branch => branch.id === branchId)) {
                    json(res, 400, { ok: false, error: 'UNKNOWN_BRANCH', message: 'الفرع غير معروف' });
                    return;
                }
                if (!branchScopeAllows(scope, branchId)) {
                    json(res, 403, { ok: false, error: 'BRANCH_FORBIDDEN', message: 'الفرع خارج نطاقك' });
                    return;
                }
                const month = String(body.month || '').trim();
                const existing = (current.payrollRuns || []).find(run => run.token === token);
                if (existing) {
                    const journal = (current.journals || []).find(entry => entry.id === existing.journalId) || null;
                    json(res, 200, { ok: true, duplicate: true, run: existing, journal });
                    return;
                }
                let result;
                try {
                    result = commitPayrollRun(current, { month, branchId, by: user.email, token });
                } catch (error) {
                    json(res, error?.status || 400, { ok: false, error: error?.code || 'PAYROLL_REJECTED', message: error?.message || 'تعذر تشغيل الرواتب' });
                    return;
                }
                const ops = diffState(current, result.state);
                let committed;
                try {
                    committed = db.applyCommit({ idempotencyKey: `payroll:run:${token}`, actor: user.email, ops, atomic: true });
                } catch (error) {
                    json(res, error?.status || 500, { ok: false, error: error?.code || 'COMMIT_FAILED', message: error?.message || 'تعذر تثبيت كشف الرواتب' });
                    return;
                }
                if (committed.conflicts?.length) {
                    json(res, 409, { ok: false, error: 'CONFLICT', message: 'تغيّرت البيانات أثناء تشغيل الرواتب — أعد المحاولة', conflicts: committed.conflicts });
                    return;
                }
                db.audit({
                    actor: user.email, action: 'payroll.run.v1',
                    detail: `${result.run.number} • ${month} • ${result.run.totals.net}`
                });
                json(res, 200, {
                    ok: true, duplicate: Boolean(committed.duplicate),
                    run: result.run, journal: result.journal, cursor: committed.cursor
                });
                return;
            }

            const payrollPayPath = url.pathname.match(/^\/api\/v1\/payroll\/([A-Za-z0-9:_\-.]{1,160})\/pay$/);
            if (payrollPayPath && req.method === 'POST') {
                if (!requirePermission(res, user, 'staff.payroll.manage')) return;
                const runId = payrollPayPath[1];
                const body = await readBody(req);
                const token = String(body.idempotencyKey || '').trim();
                if (!/^[A-Za-z0-9:_-]{8,120}$/.test(token)) {
                    json(res, 400, { ok: false, error: 'IDEMPOTENCY_KEY_REQUIRED', message: 'مفتاح idempotency مطلوب' });
                    return;
                }
                const paymentAccount = String(body.paymentAccount || '1010');
                if (!['1000', '1010', '1020'].includes(paymentAccount)) {
                    json(res, 400, { ok: false, error: 'INVALID_PAYMENT_ACCOUNT', message: 'حساب صرف الرواتب غير مدعوم' });
                    return;
                }
                const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                const run = (current.payrollRuns || []).find(entry => entry.id === runId);
                if (!run) {
                    json(res, 404, { ok: false, error: 'PAYROLL_NOT_FOUND', message: 'كشف الرواتب غير موجود' });
                    return;
                }
                if (!branchScopeAllows(resolveUserBranchScope(user), run.branchId)) {
                    json(res, 403, { ok: false, error: 'BRANCH_FORBIDDEN', message: 'كشف الرواتب خارج نطاقك' });
                    return;
                }
                if (run.payToken === token) {
                    const journal = (current.journals || []).find(entry => entry.id === run.paymentJournalId) || null;
                    json(res, 200, { ok: true, duplicate: true, run, journal });
                    return;
                }
                let result;
                try {
                    result = payPayrollRun(current, runId, {
                        paymentAccount, date: body.date || null, by: user.email, token
                    });
                } catch (error) {
                    json(res, error?.status || 400, { ok: false, error: error?.code || 'PAYROLL_REJECTED', message: error?.message || 'تعذر صرف الرواتب' });
                    return;
                }
                const ops = diffState(current, result.state);
                let committed;
                try {
                    committed = db.applyCommit({ idempotencyKey: `payroll:pay:${runId}:${token}`, actor: user.email, ops, atomic: true });
                } catch (error) {
                    json(res, error?.status || 500, { ok: false, error: error?.code || 'COMMIT_FAILED', message: error?.message || 'تعذر تثبيت صرف الرواتب' });
                    return;
                }
                if (committed.conflicts?.length) {
                    json(res, 409, { ok: false, error: 'CONFLICT', message: 'تغيّر كشف الرواتب أثناء الصرف — أعد المحاولة', conflicts: committed.conflicts });
                    return;
                }
                db.audit({ actor: user.email, action: 'payroll.pay.v1', detail: `${result.run.number} • ${result.run.paidAmount}` });
                json(res, 200, {
                    ok: true, duplicate: Boolean(committed.duplicate),
                    run: result.run, journal: result.journal, cursor: committed.cursor
                });
                return;
            }

            // ---- دفعات مقدمة للمورد وخصمها من المستحقات ----
            const prepayPath = url.pathname.match(/^\/api\/v1\/suppliers\/([A-Za-z0-9:_\-.]{1,120})\/prepay$/);
            const prepayApplyPath = url.pathname.match(/^\/api\/v1\/suppliers\/([A-Za-z0-9:_\-.]{1,120})\/prepay-apply$/);
            if ((prepayPath || prepayApplyPath) && req.method === 'POST') {
                if (!requirePermission(res, user, 'accounting.journal')) return;
                const supplierId = (prepayPath || prepayApplyPath)[1];
                const body = await readBody(req);
                const token = String(body.idempotencyKey || '').trim();
                if (!/^[A-Za-z0-9:_-]{8,120}$/.test(token)) {
                    json(res, 400, { ok: false, error: 'IDEMPOTENCY_KEY_REQUIRED', message: 'مفتاح idempotency مطلوب' });
                    return;
                }
                const amount = Number(body.amount);
                if (!Number.isInteger(amount) || amount <= 0 || amount > 100_000_000) {
                    json(res, 400, { ok: false, error: 'INVALID_AMOUNT', message: 'القيمة غير صالحة' });
                    return;
                }
                const date = body.date ? String(body.date).slice(0, 10) : null;
                if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
                    json(res, 400, { ok: false, error: 'INVALID_DATE', message: 'التاريخ غير صالح' });
                    return;
                }
                const memo = String(body.memo || '').slice(0, 240);
                const branchId = body.branchId ? String(body.branchId).slice(0, 40) : null;
                const paymentAccount = String(body.paymentAccount || '1000');
                if (prepayPath && !['1000', '1010', '1020'].includes(paymentAccount)) {
                    json(res, 400, { ok: false, error: 'INVALID_PAYMENT_ACCOUNT', message: 'حساب الدفع غير مدعوم' });
                    return;
                }
                const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                if (!(current.suppliers || []).some(entry => entry.id === supplierId)) {
                    json(res, 404, { ok: false, error: 'SUPPLIER_NOT_FOUND', message: 'المورد غير موجود' });
                    return;
                }
                try {
                    const fingerprint = sha256(stableStringify({ supplierId, amount, paymentAccount, date, memo, apply: Boolean(prepayApplyPath) })).slice(0, 16);
                    const result = prepayPath
                        ? recordSupplierPrepayment(current, { supplierId, amount, paymentAccount, date, memo, branchId, by: user.email, token, fingerprint })
                        : applySupplierPrepayment(current, { supplierId, amount, date, memo, branchId, by: user.email, token, fingerprint });
                    if (result.duplicate) {
                        const storedDoc = db.getDoc('suppliers', supplierId);
                        json(res, 200, {
                            ok: true,
                            duplicate: true,
                            supplier: storedDoc ? { id: storedDoc.id, ...(storedDoc.data || {}) } : result.supplier,
                            journal: result.journal,
                            entry: result.entry
                        });
                        return;
                    }
                    const currentDoc = db.getDoc('suppliers', supplierId);
                    const operations = diffState(current, result.state).map(op => (
                        op.store === 'suppliers' && op.id === supplierId
                            ? { ...op, baseVersion: currentDoc?.version }
                            : op
                    ));
                    const committed = db.applyCommit({
                        idempotencyKey: `supplier-prepay:${supplierId}:${token}`,
                        actor: user.email,
                        ops: operations,
                        atomic: true,
                        overwriteStores: ['suppliers']
                    });
                    if (committed.conflicts?.length) {
                        json(res, 409, { ok: false, error: 'CONFLICT', message: 'تغيّر المورد أثناء الحفظ — أعد المحاولة', conflicts: committed.conflicts });
                        return;
                    }
                    const stored = db.getDoc('suppliers', supplierId);
                    const saved = stored ? { id: stored.id, ...(stored.data || {}) } : null;
                    const entry = (saved?.prepaidLedger || []).find(item => item.token === token);
                    if (!entry) {
                        json(res, 500, { ok: false, error: 'COMMIT_NOT_VERIFIED', message: 'لم تُثبت العملية — أعد المحاولة' });
                        return;
                    }
                    db.audit({ actor: user.email, action: prepayPath ? 'supplier.prepay.v1' : 'supplier.prepay-apply.v1', detail: `${supplierId} • ${(amount / 100).toFixed(2)}` });
                    json(res, 200, { ok: true, duplicate: Boolean(committed.duplicate), supplier: saved, journal: result.journal, entry, cursor: committed.cursor });
                    return;
                } catch (error) {
                    json(res, error?.status || 400, { ok: false, error: error?.code || 'PREPAY_REJECTED', message: error?.message || 'تعذر تنفيذ العملية' });
                    return;
                }
            }

            // ---- المحاسبة: قيود متوازنة وميزان مراجعة (M1.7) ----
            if (req.method === 'GET' && (url.pathname === '/api/v1/journals' || url.pathname === '/api/v1/accounting/trial-balance')) {
                if (!requirePermission(res, user, 'accounting.view')) return;
                const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                const requestedBranch = url.searchParams.get('branchId');
                const scope = resolveUserBranchScope(user);
                if (requestedBranch && !(current.branches || []).some(branch => branch.id === requestedBranch)) {
                    json(res, 400, { ok: false, error: 'UNKNOWN_BRANCH', message: 'الفرع غير معروف' });
                    return;
                }
                if (requestedBranch && !branchScopeAllows(scope, requestedBranch)) {
                    json(res, 403, { ok: false, error: 'BRANCH_FORBIDDEN', message: 'الفرع خارج نطاقك' });
                    return;
                }
                const branchId = requestedBranch || (scope.all ? null : scope.primary);
                if (!branchId && !scope.all) {
                    json(res, 422, { ok: false, error: 'NO_BRANCH_ACCESS', message: 'لا يوجد فرع متاح' });
                    return;
                }
                if (url.pathname === '/api/v1/accounting/trial-balance') {
                    json(res, 200, { ok: true, branchId: branchId || null, ...trialBalance(current, { branchId: branchId || null }) });
                    return;
                }
                const rawLimit = url.searchParams.get('limit');
                const rawCursor = url.searchParams.get('cursor');
                if (rawLimit != null && (!/^[1-9][0-9]*$/.test(rawLimit) || Number(rawLimit) > 200)) {
                    json(res, 400, { ok: false, error: 'INVALID_LIMIT', message: 'حد الصفحة بين 1 و200' });
                    return;
                }
                if (rawCursor != null && !/^(0|[1-9][0-9]*)$/.test(rawCursor)) {
                    json(res, 400, { ok: false, error: 'INVALID_CURSOR', message: 'cursor غير صالح' });
                    return;
                }
                json(res, 200, {
                    ok: true,
                    branchId: branchId || null,
                    ...journalList(current, {
                        branchId: branchId || null,
                        from: url.searchParams.get('from') || null,
                        to: url.searchParams.get('to') || null,
                        limit: Number(rawLimit || 50),
                        cursor: Number(rawCursor || 0)
                    })
                });
                return;
            }

            if (req.method === 'POST' && url.pathname === '/api/v1/journals') {
                if (!requirePermission(res, user, 'accounting.journal')) return;
                const body = await readBody(req);
                const token = String(body.idempotencyKey || '').trim();
                if (!/^[A-Za-z0-9:_-]{8,120}$/.test(token)) {
                    json(res, 400, { ok: false, error: 'IDEMPOTENCY_KEY_REQUIRED', message: 'مفتاح idempotency مطلوب' });
                    return;
                }
                const fingerprint = sha256(stableStringify({ ...body, idempotencyKey: undefined }));
                const idempotencyKey = `journal:create:${token}:${fingerprint.slice(0, 16)}`;
                const priorKey = db.raw.prepare('SELECT key FROM ops_log WHERE key LIKE ? LIMIT 1').get(`journal:create:${token}:%`);
                const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                if (priorKey) {
                    if (priorKey.key !== idempotencyKey) {
                        json(res, 409, { ok: false, error: 'IDEMPOTENCY_CONFLICT', message: 'نفس مفتاح القيد استُخدم لطلب مختلف' });
                        return;
                    }
                    const stored = db.raw.prepare('SELECT result FROM ops_log WHERE key = ?').get(idempotencyKey);
                    const previous = stored ? JSON.parse(stored.result || '{}') : null;
                    // إعادة الطلب الناجح نفسه تُرجع القيد الأصلي من الحالة الحالية، بلا قيد أو أثر رصيد جديد.
                    const appliedJournal = (previous?.applied || []).find(entry => entry.store === 'journals');
                    const journal = appliedJournal
                        ? (current.journals || []).find(entry => entry.id === appliedJournal.id) || null
                        : null;
                    json(res, 200, { ok: true, duplicate: true, journal, result: previous });
                    return;
                }
                const branchId = body.branchId ? String(body.branchId) : null;
                if (branchId && !(current.branches || []).some(branch => branch.id === branchId)) {
                    json(res, 400, { ok: false, error: 'UNKNOWN_BRANCH', message: 'الفرع غير معروف' });
                    return;
                }
                let normalized;
                try {
                    normalized = validateJournalInput(current, { ...body, branchId });
                } catch (error) {
                    json(res, error?.status || 400, {
                        ok: false, error: error?.code || 'JOURNAL_REJECTED',
                        message: error?.message || 'قيد غير صالح',
                        debit: error?.debit, credit: error?.credit
                    });
                    return;
                }
                try {
                    assertFinancialPeriodOpen(current, new Date(`${normalized.date}T12:00:00`), 'الفترة المالية مقفلة — لا يمكن إضافة قيد في تاريخ مقفل');
                    for (const line of normalized.lines) assertGlAccountActive(current, line.account);
                } catch (error) {
                    json(res, 409, { ok: false, error: error.code || 'FINANCIAL_PERIOD_CLOSED', message: error.message, period: error.period || null });
                    return;
                }
                const supplierId = body.supplierId ? String(body.supplierId) : null;
                const supplier = supplierId ? (current.suppliers || []).find(entry => entry.id === supplierId) : null;
                if (supplierId && !supplier) {
                    json(res, 400, { ok: false, error: 'UNKNOWN_SUPPLIER', message: 'المورد غير موجود' });
                    return;
                }
                // أثر السداد على الذمم الدائنة: مدين 2000 يخفّض الرصيد، دائن 2000 يرفعه.
                const payableLines = normalized.lines.filter(line => line.account === '2000');
                const payableDebit = payableLines.reduce((total, line) => total + (Number(line.debit) || 0), 0);
                const payableCredit = payableLines.reduce((total, line) => total + (Number(line.credit) || 0), 0);
                const settled = Math.max(0, Math.round(payableDebit - payableCredit));
                let supplierBase = 0;
                if (supplier) {
                    // نحسب من دفاتر السيرفر نفسها (أوامر الشراء + السدادات المرتبطة) وليس من رصيد الواجهة.
                    // من قراءة current حتى applyCommit لا يوجد await، لذلك الطلبات المتزامنة تُسلسل
                    // على حلقة الحدث ولا يستطيع طلبان تجاوز الرصيد معاً.
                    supplierBase = supplierBalance(current, supplierId);
                    const projected = supplierBase + payableCredit - payableDebit;
                    if (projected < 0) {
                        json(res, 409, {
                            ok: false,
                            error: 'SUPPLIER_OVERPAYMENT',
                            message: `المبلغ يتجاوز الرصيد المستحق للمورد (${(supplierBase / 100).toFixed(2)})`,
                            balance: supplierBase,
                            requested: settled,
                            maxAllowed: Math.max(0, supplierBase + payableCredit)
                        });
                        return;
                    }
                }
                const number = Math.max(0, Number(current.counters?.journal) || 0) + 1;
                const journal = createJournal({
                    date: new Date(`${normalized.date}T12:00:00.000Z`),
                    memo: normalized.memo,
                    lines: normalized.lines,
                    refType: supplierId ? 'supplier' : 'manual',
                    refId: supplierId,
                    branchId,
                    createdBy: user.email
                });
                journal.id = sequenceRef('JV', number, Number(normalized.date.slice(0, 4)));
                let next = { ...current, journals: [...(current.journals || []), journal] };
                if (supplier) {
                    const balance = Math.max(0, Math.round(supplierBase + payableCredit - payableDebit));
                    const suppliers = (current.suppliers || []).map(entry => entry.id === supplierId
                        ? {
                            ...entry,
                            balance,
                            payments: settled > 0
                                ? [...(entry.payments || []), {
                                    journalId: journal.id,
                                    at: normalized.date,
                                    amount: settled,
                                    memo: normalized.memo,
                                    branchId
                                }]
                                : (entry.payments || []),
                            lastPaymentAt: settled > 0 ? normalized.date : entry.lastPaymentAt || null
                        }
                        : entry);
                    next = { ...next, suppliers };
                }
                const ops = diffState(current, next);
                let committed;
                try {
                    committed = db.applyCommit({ idempotencyKey, actor: user.email, ops, atomic: true });
                } catch (error) {
                    json(res, error?.status || 500, { ok: false, error: error?.code || 'COMMIT_FAILED', message: error?.message || 'تعذر تثبيت القيد' });
                    return;
                }
                if (committed.conflicts?.length) {
                    json(res, 409, { ok: false, error: 'CONFLICT', message: 'تعارض في القيود', conflicts: committed.conflicts });
                    return;
                }
                db.audit({ actor: user.email, action: 'journal.create.v1', detail: `${journal.id} • ${normalized.debit}` });
                json(res, 200, {
                    ok: true,
                    duplicate: Boolean(committed.duplicate),
                    journal,
                    trialBalance: trialBalance({ ...next, journals: [...(current.journals || []), journal] }, { branchId })
                });
                return;
            }

            // ---- ضريبة القيمة المضافة والفترات المالية (M1.8) ----
            if (req.method === 'GET' && (url.pathname === '/api/v1/vat/summary' || url.pathname === '/api/v1/fiscal-periods')) {
                if (!requirePermission(res, user, 'accounting.view')) return;
                const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                const scopedBranch = scopedBranchQuery(user, url);
                if (scopedBranch.error) {
                    json(res, 403, { ok: false, error: scopedBranch.error, message: 'الفرع خارج نطاقك' });
                    return;
                }
                const branchId = scopedBranch.branchId;
                if (branchId && !(current.branches || []).some(branch => branch.id === branchId)) {
                    json(res, 400, { ok: false, error: 'UNKNOWN_BRANCH', message: 'الفرع غير معروف' });
                    return;
                }
                if (url.pathname === '/api/v1/fiscal-periods') {
                    json(res, 200, { ok: true, periods: fiscalPeriods(current), financePeriods: financialPeriodsOf(current) });
                    return;
                }
                json(res, 200, {
                    ok: true,
                    ...vatSummary(current, {
                        from: url.searchParams.get('from') || null,
                        to: url.searchParams.get('to') || null,
                        branchId: branchId || null
                    })
                });
                return;
            }

            if (req.method === 'POST' && url.pathname === '/api/v1/vat/settlements') {
                if (!requirePermission(res, user, 'accounting.vat')) return;
                const body = await readBody(req);
                const token = String(body.idempotencyKey || '').trim();
                if (!/^[A-Za-z0-9:_-]{8,120}$/.test(token)) {
                    json(res, 400, { ok: false, error: 'IDEMPOTENCY_KEY_REQUIRED', message: 'مفتاح idempotency مطلوب' });
                    return;
                }
                const fingerprint = sha256(stableStringify({ ...body, idempotencyKey: undefined }));
                const idempotencyKey = `vat:settle:${token}:${fingerprint.slice(0, 16)}`;
                const priorKey = db.raw.prepare('SELECT key FROM ops_log WHERE key LIKE ? LIMIT 1').get(`vat:settle:${token}:%`);
                const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                if (priorKey) {
                    if (priorKey.key !== idempotencyKey) {
                        json(res, 409, { ok: false, error: 'IDEMPOTENCY_CONFLICT', message: 'نفس مفتاح الإقفال استُخدم لطلب مختلف' });
                        return;
                    }
                    const stored = db.raw.prepare('SELECT result FROM ops_log WHERE key = ?').get(idempotencyKey);
                    json(res, 200, { ok: true, duplicate: true, result: stored ? JSON.parse(stored.result || '{}') : null });
                    return;
                }
                const branchId = body.branchId ? String(body.branchId) : null;
                if (branchId && !(current.branches || []).some(branch => branch.id === branchId)) {
                    json(res, 400, { ok: false, error: 'UNKNOWN_BRANCH', message: 'الفرع غير معروف' });
                    return;
                }
                let period;
                try {
                    period = validatePeriod(body);
                } catch (error) {
                    json(res, error.status || 400, { ok: false, error: error.code || 'INVALID_PERIOD', message: error.message });
                    return;
                }
                const closed = periodOverlap(fiscalPeriods(current), { ...period, branchId });
                if (closed) {
                    json(res, 409, {
                        ok: false, error: 'PERIOD_CLOSED',
                        message: 'الفترة مقفلة مسبقاً', period: closed
                    });
                    return;
                }
                const summary = vatSummary(current, { ...period, branchId });
                if (summary.outputVat === 0 && summary.inputVat === 0) {
                    json(res, 422, { ok: false, error: 'NO_VAT', message: 'لا توجد ضريبة لإقفالها في الفترة' });
                    return;
                }
                const number = Math.max(0, Number(current.counters?.journal) || 0) + 1;
                const journal = createJournal({
                    date: new Date(`${period.to}T12:00:00.000Z`),
                    memo: `إقفال ضريبة القيمة المضافة ${period.from} → ${period.to}`,
                    lines: journalForVatSettlement({ outputVat: summary.outputVat, inputVat: summary.inputVat }),
                    refType: 'vat_settlement',
                    refId: null,
                    branchId,
                    createdBy: user.email
                });
                journal.id = sequenceRef('JV', number, Number(period.to.slice(0, 4)));
                const record = {
                    id: `vat_${sha256(`${token}:${period.from}:${period.to}`).slice(0, 20)}`,
                    from: period.from,
                    to: period.to,
                    branchId,
                    status: 'closed',
                    journalId: journal.id,
                    outputVat: summary.outputVat,
                    inputVat: summary.inputVat,
                    due: summary.due,
                    closedAt: new Date().toISOString(),
                    closedBy: user.email
                };
                const next = {
                    ...current,
                    journals: [...(current.journals || []), journal],
                    settings: {
                        ...(current.settings || {}),
                        fiscalPeriods: [...fiscalPeriods(current), record]
                    }
                };
                const ops = diffState(current, next);
                let committed;
                try {
                    committed = db.applyCommit({ idempotencyKey, actor: user.email, ops, atomic: true });
                } catch (error) {
                    json(res, error?.status || 500, { ok: false, error: error?.code || 'COMMIT_FAILED', message: error?.message || 'تعذر إقفال الضريبة' });
                    return;
                }
                if (committed.conflicts?.length) {
                    json(res, 409, { ok: false, error: 'CONFLICT', message: 'تغيّرت القيود أثناء الإقفال', conflicts: committed.conflicts });
                    return;
                }
                db.audit({ actor: user.email, action: 'vat.settle.v1', detail: `${period.from}→${period.to} • ${summary.due}` });
                json(res, 200, {
                    ok: true, duplicate: Boolean(committed.duplicate),
                    journal, period: record, summary
                });
                return;
            }

            const reopenPath = url.pathname.match(/^\/api\/v1\/fiscal-periods\/([A-Za-z0-9:_\-.]+)\/reopen$/);
            if (req.method === 'POST' && reopenPath) {
                if (!requirePermission(res, user, 'settings.manage')) return;
                const periodId = reopenPath[1];
                const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                const period = fiscalPeriods(current).find(entry => entry.id === periodId);
                if (!period) {
                    json(res, 404, { ok: false, error: 'PERIOD_NOT_FOUND', message: 'الفترة غير موجودة' });
                    return;
                }
                if (period.status !== 'closed') {
                    json(res, 200, { ok: true, duplicate: true, period });
                    return;
                }
                const reopened = { ...period, status: 'reopened', reopenedAt: new Date().toISOString(), reopenedBy: user.email };
                const next = {
                    ...current,
                    settings: {
                        ...(current.settings || {}),
                        fiscalPeriods: fiscalPeriods(current).map(entry => entry.id === periodId ? reopened : entry)
                    }
                };
                const ops = diffState(current, next);
                const committed = db.applyCommit({ idempotencyKey: `vat:reopen:${periodId}`, actor: user.email, ops, atomic: true });
                if (committed.conflicts?.length) {
                    json(res, 409, { ok: false, error: 'CONFLICT', message: 'تعارض أثناء إعادة الفتح' });
                    return;
                }
                db.audit({ actor: user.email, action: 'vat.reopen.v1', detail: periodId });
                json(res, 200, { ok: true, duplicate: Boolean(committed.duplicate), period: reopened });
                return;
            }

            // ---- مركز الحسابات المالية والتحويلات والمطابقة والفترات ومراكز التكلفة (Batch 03) ----
            if (req.method === 'GET' && url.pathname === '/api/v1/finance/accounts') {
                if (!requirePermission(res, user, 'finance.accounts.view')) return;
                const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                json(res, 200, { ok: true, kinds: FIN_ACCOUNT_KINDS, ...financialAccountsOverview(current) });
                return;
            }

            if (req.method === 'GET' && url.pathname === '/api/v1/finance/summary') {
                if (!requirePermission(res, user, 'finance.accounts.view')) return;
                const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                const scopedBranch = scopedBranchQuery(user, url);
                if (scopedBranch.error) {
                    json(res, 403, { ok: false, error: scopedBranch.error, message: 'الفرع خارج نطاقك' });
                    return;
                }
                json(res, 200, {
                    ok: true,
                    ...financeSummary(current, {
                        from: url.searchParams.get('from') || null,
                        to: url.searchParams.get('to') || null,
                        branchId: scopedBranch.branchId
                    })
                });
                return;
            }

            if (req.method === 'POST' && url.pathname === '/api/v1/finance/accounts') {
                if (!requirePermission(res, user, 'finance.accounts.manage')) return;
                const body = await readBody(req);
                const token = String(body.idempotencyKey || '').trim();
                if (!/^[A-Za-z0-9:_-]{8,120}$/.test(token)) {
                    json(res, 400, { ok: false, error: 'IDEMPOTENCY_KEY_REQUIRED', message: 'مفتاح idempotency مطلوب' });
                    return;
                }
                const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                let created;
                try {
                    created = createFinancialAccount(current, { ...body, by: user.email });
                } catch (error) {
                    json(res, 422, { ok: false, error: error.code || 'FINANCE_ACCOUNT_REJECTED', message: error.message });
                    return;
                }
                const journal = created.account.openingJournalId
                    ? (created.state.journals || []).find(entry => entry.id === created.account.openingJournalId) || null
                    : null;
                commitFinance(res, {
                    current, next: created.state, action: 'accounts.create', token, user, body,
                    result: { account: created.account, journal },
                    detail: `${created.account.code} • ${created.account.name}`
                });
                return;
            }

            const financeAccountPath = url.pathname.match(/^\/api\/v1\/finance\/accounts\/([A-Za-z0-9_-]+)(\/statement|\/toggle)?$/);
            if (financeAccountPath) {
                const accountId = financeAccountPath[1];
                const suffix = financeAccountPath[2] || '';
                if (req.method === 'GET' && !suffix) {
                    if (!requirePermission(res, user, 'finance.accounts.view')) return;
                    const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                    const account = financialAccountById(current, accountId);
                    if (!account) { json(res, 404, { ok: false, error: 'ACCOUNT_NOT_FOUND', message: 'الحساب المالي غير موجود' }); return; }
                    json(res, 200, { ok: true, account: { ...account, balance: financialAccountsOverview(current).accounts.find(item => item.id === account.id)?.balance || 0 } });
                    return;
                }
                if (req.method === 'GET' && suffix === '/statement') {
                    if (!requirePermission(res, user, 'finance.accounts.view')) return;
                    const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                    const account = financialAccountById(current, accountId);
                    if (!account) { json(res, 404, { ok: false, error: 'ACCOUNT_NOT_FOUND', message: 'الحساب المالي غير موجود' }); return; }
                    json(res, 200, {
                        ok: true,
                        ...financialAccountStatement(current, account, {
                            from: url.searchParams.get('from') || null,
                            to: url.searchParams.get('to') || null
                        })
                    });
                    return;
                }
                if (req.method === 'PATCH' && !suffix) {
                    if (!requirePermission(res, user, 'finance.accounts.manage')) return;
                    const body = await readBody(req);
                    const token = String(body.idempotencyKey || '').trim();
                    if (!/^[A-Za-z0-9:_-]{8,120}$/.test(token)) { json(res, 400, { ok: false, error: 'IDEMPOTENCY_KEY_REQUIRED', message: 'مفتاح idempotency مطلوب' }); return; }
                    const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                    let updated;
                    try { updated = updateFinancialAccount(current, accountId, { ...body, by: user.email }); }
                    catch (error) { json(res, 422, { ok: false, error: error.code || 'FINANCE_ACCOUNT_REJECTED', message: error.message }); return; }
                    commitFinance(res, { current, next: updated.state, action: 'accounts.update', token, user, body, result: { account: updated.account } });
                    return;
                }
                if (req.method === 'POST' && suffix === '/toggle') {
                    if (!requirePermission(res, user, 'finance.accounts.manage')) return;
                    const body = await readBody(req);
                    const token = String(body.idempotencyKey || '').trim();
                    if (!/^[A-Za-z0-9:_-]{8,120}$/.test(token)) { json(res, 400, { ok: false, error: 'IDEMPOTENCY_KEY_REQUIRED', message: 'مفتاح idempotency مطلوب' }); return; }
                    const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                    let toggled;
                    try { toggled = toggleFinancialAccount(current, accountId, { by: user.email, active: body.active }); }
                    catch (error) { json(res, 422, { ok: false, error: error.code || 'FINANCE_ACCOUNT_REJECTED', message: error.message }); return; }
                    commitFinance(res, { current, next: toggled.state, action: 'accounts.toggle', token, user, body, result: { account: toggled.account } });
                    return;
                }
            }

            if (req.method === 'GET' && url.pathname === '/api/v1/finance/transfers') {
                if (!requirePermission(res, user, 'finance.accounts.view')) return;
                const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                const scopedBranch = scopedBranchQuery(user, url);
                if (scopedBranch.error) {
                    json(res, 403, { ok: false, error: scopedBranch.error, message: 'الفرع خارج نطاقك' });
                    return;
                }
                json(res, 200, {
                    ok: true,
                    ...transferReport(current, {
                        from: url.searchParams.get('from') || null,
                        to: url.searchParams.get('to') || null,
                        branchId: scopedBranch.branchId
                    })
                });
                return;
            }

            if (req.method === 'POST' && url.pathname === '/api/v1/finance/transfers') {
                if (!requirePermission(res, user, 'finance.transfers.create')) return;
                const body = await readBody(req);
                const token = String(body.idempotencyKey || '').trim();
                if (!/^[A-Za-z0-9:_-]{8,120}$/.test(token)) { json(res, 400, { ok: false, error: 'IDEMPOTENCY_KEY_REQUIRED', message: 'مفتاح idempotency مطلوب' }); return; }
                const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                let created;
                try {
                    created = createTransfer(current, {
                        ...body, by: user.email, token,
                        fingerprint: sha256(stableStringify({ ...body, idempotencyKey: undefined })).slice(0, 16)
                    });
                } catch (error) {
                    json(res, 422, { ok: false, error: error.code || 'TRANSFER_REJECTED', message: error.message });
                    return;
                }
                if (created.duplicate) { json(res, 200, { ok: true, duplicate: true, transfer: created.transfer }); return; }
                commitFinance(res, {
                    current, next: created.state, action: 'transfers.create', token, user, body,
                    result: { transfer: created.transfer, journal: created.journal },
                    detail: `${created.transfer.number} • ${created.transfer.amount}`
                });
                return;
            }

            const financeTransferPath = url.pathname.match(/^\/api\/v1\/finance\/transfers\/([A-Za-z0-9_-]+)\/(approve|cancel)$/);
            if (req.method === 'POST' && financeTransferPath) {
                if (!requirePermission(res, user, 'finance.transfers.approve')) return;
                const body = await readBody(req);
                const token = String(body.idempotencyKey || '').trim();
                if (!/^[A-Za-z0-9:_-]{8,120}$/.test(token)) { json(res, 400, { ok: false, error: 'IDEMPOTENCY_KEY_REQUIRED', message: 'مفتاح idempotency مطلوب' }); return; }
                const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                let changed;
                try {
                    changed = financeTransferPath[2] === 'approve'
                        ? approveTransfer(current, financeTransferPath[1], { by: user.email, token })
                        : cancelTransfer(current, financeTransferPath[1], { by: user.email, reason: body.reason, status: body.status === 'failed' ? 'failed' : 'cancelled' });
                } catch (error) {
                    json(res, 422, { ok: false, error: error.code || 'TRANSFER_REJECTED', message: error.message });
                    return;
                }
                if (changed.duplicate) { json(res, 200, { ok: true, duplicate: true, transfer: changed.transfer }); return; }
                commitFinance(res, {
                    current, next: changed.state, action: `transfers.${financeTransferPath[2]}`, token, user, body,
                    result: { transfer: changed.transfer, journal: changed.journal },
                    detail: changed.transfer.number
                });
                return;
            }

            const walletPath = url.pathname.match(/^\/api\/v1\/finance\/wallets\/([A-Za-z0-9_-]+)\/(fee|deposit|withdraw)$/);
            if (req.method === 'POST' && walletPath) {
                const action = walletPath[2];
                if (!requirePermission(res, user, action === 'fee' ? 'finance.transfers.approve' : 'finance.transfers.create')) return;
                const body = await readBody(req);
                const token = String(body.idempotencyKey || '').trim();
                if (!/^[A-Za-z0-9:_-]{8,120}$/.test(token)) { json(res, 400, { ok: false, error: 'IDEMPOTENCY_KEY_REQUIRED', message: 'مفتاح idempotency مطلوب' }); return; }
                const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                const walletId = walletPath[1];
                let changed;
                try {
                    if (action === 'fee') {
                        changed = recordWalletFee(current, walletId, { amount: body.amount, date: body.date, notes: body.notes, by: user.email, token });
                    } else {
                        const wallet = financialAccountById(current, walletId);
                        if (!wallet) throw new Error('المحفظة غير موجودة');
                        const otherId = String(body.accountId || '');
                        if (!otherId) throw new Error('اختر الحساب المقابل للعملية');
                        const fromAccountId = action === 'deposit' ? otherId : walletId;
                        const toAccountId = action === 'deposit' ? walletId : otherId;
                        changed = createTransfer(current, {
                            fromAccountId, toAccountId, amount: body.amount, fee: 0,
                            date: body.date, reference: body.reference, reason: body.reason || (action === 'deposit' ? 'إيداع في المحفظة' : 'سحب من المحفظة'),
                            notes: body.notes, status: 'posted', by: user.email, token, kind: 'wallet_transfer'
                        });
                    }
                } catch (error) {
                    json(res, 422, { ok: false, error: error.code || 'WALLET_REJECTED', message: error.message });
                    return;
                }
                if (changed.duplicate) { json(res, 200, { ok: true, duplicate: true, transfer: changed.transfer }); return; }
                commitFinance(res, {
                    current, next: changed.state, action: `wallets.${action}`, token, user, body,
                    result: { transfer: changed.transfer, journal: changed.journal },
                    detail: `${action} • ${walletId}`
                });
                return;
            }

            if (req.method === 'GET' && (url.pathname === '/api/v1/finance/reconciliations' || url.pathname === '/api/v1/finance/unmatched')) {
                if (!requirePermission(res, user, 'finance.reconciliation.view')) return;
                const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                if (url.pathname === '/api/v1/finance/unmatched') {
                    json(res, 200, {
                        ok: true,
                        rows: unmatchedReport(current, {
                            accountId: url.searchParams.get('accountId') || null,
                            from: url.searchParams.get('from') || null,
                            to: url.searchParams.get('to') || null
                        })
                    });
                    return;
                }
                const rows = (current.reconciliations || []).map(record => reconciliationReport(current, record));
                json(res, 200, { ok: true, rows, reconciliations: current.reconciliations || [] });
                return;
            }

            if (req.method === 'POST' && (url.pathname === '/api/v1/finance/reconciliations/preview' || url.pathname === '/api/v1/finance/reconciliations')) {
                if (!requirePermission(res, user, 'finance.reconciliation.manage')) return;
                const body = await readBody(req);
                const token = String(body.idempotencyKey || '').trim();
                const preview = url.pathname.endsWith('/preview');
                if (!preview && !/^[A-Za-z0-9:_-]{8,120}$/.test(token)) { json(res, 400, { ok: false, error: 'IDEMPOTENCY_KEY_REQUIRED', message: 'مفتاح idempotency مطلوب' }); return; }
                const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                let built;
                try {
                    built = buildReconciliation(current, {
                        accountId: body.accountId, from: body.from, to: body.to,
                        rows: body.rows || [], csv: body.csv || null,
                        openingBalance: body.openingBalance, notes: body.notes, by: user.email
                    });
                } catch (error) {
                    json(res, 422, { ok: false, error: error.code || 'RECONCILIATION_REJECTED', message: error.message });
                    return;
                }
                if (preview) {
                    json(res, 200, { ok: true, preview: true, ...built });
                    return;
                }
                const next = saveReconciliation(current, built.reconciliation, { by: user.email });
                commitFinance(res, {
                    current, next, action: 'reconciliation.create', token, user, body,
                    result: { reconciliation: built.reconciliation, autoMatched: built.autoMatched },
                    detail: `${built.reconciliation.accountName} • ${built.reconciliation.from}→${built.reconciliation.to}`
                });
                return;
            }

            const reconPath = url.pathname.match(/^\/api\/v1\/finance\/reconciliations\/([A-Za-z0-9_-]+)$/);
            if (req.method === 'GET' && reconPath) {
                if (!requirePermission(res, user, 'finance.reconciliation.view')) return;
                const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                const record = reconciliationById(current, reconPath[1]);
                if (!record) { json(res, 404, { ok: false, error: 'RECONCILIATION_NOT_FOUND', message: 'سجل المطابقة غير موجود' }); return; }
                json(res, 200, { ok: true, reconciliation: record, report: reconciliationReport(current, record) });
                return;
            }

            const reconActionPath = url.pathname.match(/^\/api\/v1\/finance\/reconciliations\/([A-Za-z0-9_-]+)\/(match|unmatch|variance|close)$/);
            if (req.method === 'POST' && reconActionPath) {
                const action = reconActionPath[2];
                const permission = action === 'close' ? 'finance.reconciliation.close' : 'finance.reconciliation.manage';
                if (!requirePermission(res, user, permission)) return;
                const body = await readBody(req);
                const token = String(body.idempotencyKey || '').trim();
                if (!/^[A-Za-z0-9:_-]{8,120}$/.test(token)) { json(res, 400, { ok: false, error: 'IDEMPOTENCY_KEY_REQUIRED', message: 'مفتاح idempotency مطلوب' }); return; }
                const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                let next;
                let result;
                try {
                    if (action === 'match') {
                        next = manualMatch(current, reconActionPath[1], body.externalRowId, { internalIds: body.internalIds, by: user.email, reason: body.reason, partial: Boolean(body.partial) });
                        result = { reconciliation: reconciliationById(next, reconActionPath[1]) };
                    } else if (action === 'unmatch') {
                        next = unmatch(current, reconActionPath[1], body.externalRowId, { by: user.email, reason: body.reason });
                        result = { reconciliation: reconciliationById(next, reconActionPath[1]) };
                    } else if (action === 'variance') {
                        const changed = recordVariance(current, reconActionPath[1], {
                            type: body.type, externalRowId: body.externalRowId, internalId: body.internalId,
                            amount: body.amount, note: body.note, by: user.email, action: body.action,
                            contraAccount: body.contraAccount, date: body.date, createJournalEntry: Boolean(body.createJournalEntry)
                        });
                        next = changed.state;
                        result = { variance: changed.variance, reconciliation: changed.reconciliation };
                    } else {
                        next = closeReconciliation(current, reconActionPath[1], { by: user.email, notes: body.notes });
                        result = { reconciliation: reconciliationById(next, reconActionPath[1]), report: reconciliationReport(next, reconciliationById(next, reconActionPath[1])) };
                    }
                } catch (error) {
                    json(res, 422, { ok: false, error: error.code || 'RECONCILIATION_REJECTED', message: error.message });
                    return;
                }
                commitFinance(res, { current, next, action: `reconciliation.${action}`, token, user, body, result, detail: reconActionPath[1] });
                return;
            }

            if (req.method === 'GET' && url.pathname === '/api/v1/finance/periods') {
                if (!requirePermission(res, user, 'finance.periods.view')) return;
                const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                const periods = financialPeriodsOf(current).map(period => ({ ...period, preflight: periodPreflight(current, period) }));
                json(res, 200, { ok: true, periods, current: financialPeriodFor(current, new Date()) });
                return;
            }

            if (req.method === 'POST' && url.pathname === '/api/v1/finance/periods/ensure') {
                if (!requirePermission(res, user, 'finance.periods.close')) return;
                const body = await readBody(req);
                const token = String(body.idempotencyKey || '').trim();
                if (!/^[A-Za-z0-9:_-]{8,120}$/.test(token)) { json(res, 400, { ok: false, error: 'IDEMPOTENCY_KEY_REQUIRED', message: 'مفتاح idempotency مطلوب' }); return; }
                const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                const year = Number(body.year) || new Date().getFullYear();
                const next = { ...current, financialPeriods: ensureFinancialPeriods(current, year) };
                commitFinance(res, { current, next, action: 'periods.ensure', token, user, body, result: { periods: financialPeriodsOf(next) }, detail: String(year) });
                return;
            }

            const periodPath = url.pathname.match(/^\/api\/v1\/finance\/periods\/([A-Za-z0-9_-]+)\/(close|reopen)$/);
            if (req.method === 'POST' && periodPath) {
                if (!requirePermission(res, user, periodPath[2] === 'close' ? 'finance.periods.close' : 'finance.periods.reopen')) return;
                const body = await readBody(req);
                const token = String(body.idempotencyKey || '').trim();
                if (!/^[A-Za-z0-9:_-]{8,120}$/.test(token)) { json(res, 400, { ok: false, error: 'IDEMPOTENCY_KEY_REQUIRED', message: 'مفتاح idempotency مطلوب' }); return; }
                const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                let next;
                try {
                    next = periodPath[2] === 'close'
                        ? closeFinancialPeriod(current, periodPath[1], { by: user.email, reason: body.reason, exceptionReason: body.exceptionReason, exceptionApprovedBy: body.exceptionApprovedBy || user.email })
                        : reopenFinancialPeriod(current, periodPath[1], { by: user.email, reason: body.reason });
                } catch (error) {
                    json(res, 422, { ok: false, error: error.code || 'PERIOD_REJECTED', message: error.message, issues: error.issues });
                    return;
                }
                const period = financialPeriodsOf(next).find(entry => entry.id === periodPath[1]);
                commitFinance(res, { current, next, action: `periods.${periodPath[2]}`, token, user, body, result: { period }, detail: periodPath[1] });
                return;
            }

            if (req.method === 'GET' && (url.pathname === '/api/v1/finance/cost-centers' || url.pathname === '/api/v1/finance/cost-centers/report' || url.pathname === '/api/v1/finance/cost-allocations')) {
                if (!requirePermission(res, user, 'finance.cost-centers.view')) return;
                const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                if (url.pathname === '/api/v1/finance/cost-centers/report') {
                    const scopedBranch = scopedBranchQuery(user, url);
                    if (scopedBranch.error) {
                        json(res, 403, { ok: false, error: scopedBranch.error, message: 'الفرع خارج نطاقك' });
                        return;
                    }
                    json(res, 200, {
                        ok: true,
                        ...costCenterReport(current, {
                            from: url.searchParams.get('from') || null,
                            to: url.searchParams.get('to') || null,
                            branchId: scopedBranch.branchId
                        })
                    });
                    return;
                }
                if (url.pathname === '/api/v1/finance/cost-allocations') {
                    json(res, 200, { ok: true, allocations: allocationsOf(current) });
                    return;
                }
                json(res, 200, { ok: true, centers: costCentersOf(current), tree: costCenterTree(current), methods: ALLOCATION_METHODS });
                return;
            }

            if (req.method === 'POST' && (url.pathname === '/api/v1/finance/cost-centers' || url.pathname === '/api/v1/finance/cost-allocations')) {
                if (!requirePermission(res, user, 'finance.cost-centers.manage')) return;
                const body = await readBody(req);
                const token = String(body.idempotencyKey || '').trim();
                if (!/^[A-Za-z0-9:_-]{8,120}$/.test(token)) { json(res, 400, { ok: false, error: 'IDEMPOTENCY_KEY_REQUIRED', message: 'مفتاح idempotency مطلوب' }); return; }
                const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                let next;
                let result;
                try {
                    if (url.pathname === '/api/v1/finance/cost-centers') {
                        next = saveCostCenter(current, { ...body, by: user.email });
                        const center = costCentersOf(next).find(entry => entry.code === String(body.code || '').trim().toUpperCase());
                        result = { center };
                    } else {
                        next = saveAllocation(current, { ...body, by: user.email });
                        result = { allocation: allocationsOf(next).slice(-1)[0] };
                    }
                } catch (error) {
                    json(res, 422, { ok: false, error: error.code || 'COST_CENTER_REJECTED', message: error.message });
                    return;
                }
                commitFinance(res, { current, next, action: url.pathname.endsWith('centers') ? 'cost-centers.save' : 'cost-allocations.save', token, user, body, result, detail: body.code || body.sourceCenterId || '' });
                return;
            }

            const costTogglePath = url.pathname.match(/^\/api\/v1\/finance\/cost-centers\/([A-Za-z0-9_-]+)\/toggle$/);
            if (req.method === 'POST' && costTogglePath) {
                if (!requirePermission(res, user, 'finance.cost-centers.manage')) return;
                const body = await readBody(req);
                const token = String(body.idempotencyKey || '').trim();
                if (!/^[A-Za-z0-9:_-]{8,120}$/.test(token)) { json(res, 400, { ok: false, error: 'IDEMPOTENCY_KEY_REQUIRED', message: 'مفتاح idempotency مطلوب' }); return; }
                const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                let next;
                try { next = toggleCostCenter(current, costTogglePath[1]); }
                catch (error) { json(res, 422, { ok: false, error: error.code || 'COST_CENTER_REJECTED', message: error.message }); return; }
                commitFinance(res, { current, next, action: 'cost-centers.toggle', token, user, body, result: { center: costCentersOf(next).find(entry => entry.id === costTogglePath[1]) }, detail: costTogglePath[1] });
                return;
            }

            if (req.method === 'GET' && (url.pathname === '/api/v1/finance/reports' || url.pathname === '/api/v1/finance/reports/cash-flow' || url.pathname === '/api/v1/finance/reports/commissions' || url.pathname === '/api/v1/finance/reports/branches' || url.pathname === '/api/v1/finance/reports/liquidity')) {
                if (!requirePermission(res, user, 'finance.reports.view')) return;
                const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                const scopedBranch = scopedBranchQuery(user, url);
                if (scopedBranch.error) {
                    json(res, 403, { ok: false, error: scopedBranch.error, message: 'الفرع خارج نطاقك' });
                    return;
                }
                const range = defaultReportRange();
                const options = {
                    from: url.searchParams.get('from') || range.from,
                    to: url.searchParams.get('to') || range.to,
                    branchId: scopedBranch.branchId,
                    costCenterId: url.searchParams.get('costCenterId') || null,
                    accountId: url.searchParams.get('accountId') || null
                };
                if (url.pathname.endsWith('/cash-flow')) { json(res, 200, { ok: true, ...cashFlowReport(current, options) }); return; }
                if (url.pathname.endsWith('/commissions')) { json(res, 200, { ok: true, ...commissionsReport(current, options) }); return; }
                if (url.pathname.endsWith('/branches')) { json(res, 200, { ok: true, ...branchComparison(current, options) }); return; }
                if (url.pathname.endsWith('/liquidity')) { json(res, 200, { ok: true, ...liquidityReport(current) }); return; }
                const report = unifiedFinanceReport(current, options);
                if (url.searchParams.get('format') === 'csv') {
                    res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="finance-report.csv"' });
                    res.end(reportCsv(report));
                    return;
                }
                json(res, 200, { ok: true, ...report });
                return;
            }

            // ---- الصالة والطاولات والحجوزات (الدفعة 4) ----
            if (req.method === 'GET' && url.pathname === '/api/v1/tables') {
                if (!requirePermission(res, user, 'tables.view')) return;
                const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                const requestedBranch = url.searchParams.get('branchId') || null;
                const scope = resolveUserBranchScope(user);
                if (requestedBranch === 'all' && !scope.all) {
                    json(res, 403, { ok: false, error: 'BRANCH_FORBIDDEN', message: 'عرض كل الفروع غير مسموح' });
                    return;
                }
                if (requestedBranch && requestedBranch !== 'all' && !(current.branches || []).some(branch => branch.id === requestedBranch)) {
                    json(res, 400, { ok: false, error: 'UNKNOWN_BRANCH', message: 'الفرع غير معروف' });
                    return;
                }
                if (requestedBranch && requestedBranch !== 'all' && !branchScopeAllows(scope, requestedBranch)) {
                    json(res, 403, { ok: false, error: 'BRANCH_FORBIDDEN', message: 'الفرع خارج نطاقك' });
                    return;
                }
                const branchId = requestedBranch || (scope.all ? null : scope.primary);
                if (!branchId && !scope.all) {
                    json(res, 422, { ok: false, error: 'NO_BRANCH_ACCESS', message: 'لا يوجد فرع متاح' });
                    return;
                }
                const now = new Date();
                const inBranch = row => !branchId || branchId === 'all' || row.branchId === branchId;
                json(res, 200, {
                    ok: true,
                    branchId,
                    now: now.toISOString(),
                    zones: (current.diningZones || []).filter(inBranch),
                    tables: (current.diningTables || []).filter(inBranch),
                    sessions: (current.tableSessions || []).filter(inBranch),
                    reservations: (current.reservations || []).filter(inBranch),
                    floor: floorSnapshot(current, { branchId, now }),
                    upcoming: upcomingReservations(current, { branchId, days: 7 })
                });
                return;
            }

            if (req.method === 'GET' && url.pathname === '/api/v1/kitchen') {
                if (!requirePermission(res, user, 'kitchen.view')) return;
                const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                const scope = resolveUserBranchScope(user);
                const requestedBranch = branchFromRequest(url);
                if (requestedBranch && !branchScopeAllows(scope, requestedBranch)) {
                    forbidden(res, 'BRANCH_FORBIDDEN', 'هذا الفرع خارج نطاق صلاحيتك', { branchId: requestedBranch });
                    return;
                }
                if (!scope.all && !scope.ids.length) {
                    forbidden(res, 'NO_BRANCH_ACCESS', 'لا يوجد فرع مصرّح لهذا المستخدم');
                    return;
                }
                // المشرف المقيّد لا يحصل على لوحة كل الفروع عند غياب branchId.
                const branchId = requestedBranch || (scope.all ? null : scope.primary);
                const station = url.searchParams.get('station') || null;
                json(res, 200, {
                    ok: true,
                    branchId,
                    branchScope: { all: scope.all, ids: scope.ids, primary: scope.primary },
                    station,
                    stations: current.settings?.kitchenStations || DEFAULT_KITCHEN_STATIONS,
                    board: kitchenBoard(current, { branchId, station })
                });
                return;
            }

            if (req.method === 'POST' && url.pathname === '/api/v1/tables/actions') {
                const body = await readBody(req);
                const action = String(body.action || '').trim();
                const allowed = {
                    'zone.save': ['tables.manage'], 'zone.toggle': ['tables.manage'], 'zone.delete': ['tables.manage'],
                    'table.save': ['tables.manage'], 'table.delete': ['tables.manage'], 'table.clean': ['tables.operate'],
                    'session.open': ['tables.operate'], 'session.add-item': ['tables.operate'],
                    'session.update-item': ['tables.operate'], 'session.send': ['tables.operate'],
                    'session.bill': ['tables.operate'], 'session.transfer': ['tables.operate'],
                    'session.merge': ['tables.operate'], 'session.split': ['tables.operate'],
                    'session.cancel': ['tables.operate'],
                    'session.settle': ['tables.operate', 'sales.create'],
                    'reservation.create': ['reservations.manage'], 'reservation.status': ['reservations.manage'],
                    'ticket.status': ['kitchen.update'],
                    'ticket.reopen': ['kitchen.update', 'kitchen.manage'],
                    'ticket.item.cancel': ['kitchen.update']
                }[action];
                if (!allowed) {
                    json(res, 400, { ok: false, error: 'UNKNOWN_TABLE_ACTION', message: 'إجراء صالة غير معروف' });
                    return;
                }
                for (const permission of allowed) {
                    if (!requirePermission(res, user, permission)) return;
                }
                const token = String(body.idempotencyKey || req.headers['x-idempotency-key'] || '').trim();
                if (!/^[A-Za-z0-9:_-]{8,120}$/.test(token)) {
                    json(res, 400, { ok: false, error: 'IDEMPOTENCY_KEY_REQUIRED', message: 'مفتاح idempotency مطلوب' });
                    return;
                }
                // idempotency قبل التنفيذ: إعادة الطلب نفسه تُعيد النتيجة الأولى
                // حتى لو كانت العملية الأصلية غيّرت الحالة (فتح طاولة، تسوية…).
                const fingerprint = sha256(stableStringify({ ...body, idempotencyKey: undefined })).slice(0, 16);
                const operationKey = `finance:tables.${action}:${token}:${fingerprint}`;
                const committedBefore = db.raw.prepare('SELECT result FROM ops_log WHERE key = ?').get(operationKey);
                if (committedBefore) {
                    let stored = null;
                    try { stored = JSON.parse(committedBefore.result || 'null'); } catch { stored = null; }
                    json(res, 200, { ok: true, duplicate: true, result: stored });
                    return;
                }
                const prior = db.raw.prepare('SELECT key FROM ops_log WHERE key LIKE ? LIMIT 1').get(`finance:tables.${action}:${token}:%`);
                if (prior) {
                    json(res, 409, { ok: false, error: 'IDEMPOTENCY_CONFLICT', message: 'نفس مفتاح العملية استُخدم لطلب صالة مختلف' });
                    return;
                }
                const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                let changed;
                try {
                    changed = dispatchTableAction(current, action, body, { by: user.email });
                } catch (error) {
                    json(res, error?.status || 422, { ok: false, error: error?.code || 'TABLE_OPERATION_REJECTED', message: error?.message || 'تعذر تنفيذ إجراء الصالة' });
                    return;
                }
                const { state: next, ...result } = changed;
                if (!next) {
                    json(res, 500, { ok: false, error: 'EMPTY_STATE', message: 'لم تُعد العملية حالة صالحة' });
                    return;
                }
                const tableScope = resolveUserBranchScope(user);
                const outOfScope = findOutOfScopeChange(tableScope, diffState(current, next), current);
                if (outOfScope) {
                    json(res, 403, { ok: false, error: 'BRANCH_FORBIDDEN', message: 'العملية تمس فرعاً خارج نطاقك', store: outOfScope.store });
                    return;
                }
                commitFinance(res, {
                    current, next, action: `tables.${action}`, token, user, body,
                    result, detail: action,
                    authorizeStores: action === 'session.settle'
                        ? ['sales', 'tableSessions', 'diningTables', 'reservations', 'kitchenTickets']
                        : null,
                    onCommitted: ({ current: before, next: after }) => {
                        const beforeTickets = new Map((before.kitchenTickets || []).map(ticket => [ticket.id, ticket]));
                        const created = [];
                        for (const ticket of after.kitchenTickets || []) {
                            const previousTicket = beforeTickets.get(ticket.id);
                            if (!previousTicket) {
                                created.push(ticket);
                                publishTicketEvent('created', ticket, user.email);
                            } else if (JSON.stringify(previousTicket) !== JSON.stringify(ticket)) {
                                publishTicketStatus(ticket, user.email);
                                if (Number(ticket.printSeq) > Number(previousTicket.printSeq)) queuePrintJobs([ticket], user.email);
                            }
                        }
                        if (created.length) queuePrintJobs(created, user.email);
                    }
                });
                return;
            }

            // ---- تشغيل المطبخ: محطات، طابعات، وطابور طباعة ----
            if (url.pathname === '/api/v1/kitchen/stations' && req.method === 'GET') {
                if (!requirePermission(res, user, 'kitchen.view')) return;
                const state = currentKitchenState();
                json(res, 200, { ok: true, stations: state.settings?.kitchenStations || DEFAULT_KITCHEN_STATIONS });
                return;
            }

            if (url.pathname === '/api/v1/kitchen/stations' && req.method === 'POST') {
                if (!requirePermission(res, user, 'kitchen.manage')) return;
                const body = await readBody(req);
                const stations = Array.isArray(body.stations) ? body.stations : [];
                const seen = new Set();
                let clean = [];
                try {
                    clean = stations.slice(0, 30).map((station, index) => {
                        const id = String(station?.id || '').trim().slice(0, 30).replace(/[^a-zA-Z0-9_-]/g, '');
                        const name = String(station?.name || '').trim().slice(0, 60);
                        if (!id || !name) throw new Error('لكل محطة معرّف واسم');
                        if (seen.has(id)) throw new Error(`معرّف المحطة مكرر: ${id}`);
                        seen.add(id);
                        return { id, name, order: Math.max(0, Math.round(Number(station.order) || (index + 1) * 10)), active: station.active !== false };
                    });
                } catch (error) {
                    json(res, 400, { ok: false, error: 'STATIONS_REJECTED', message: error.message });
                    return;
                }
                if (!clean.length) {
                    json(res, 400, { ok: false, error: 'STATIONS_REQUIRED', message: 'أضف محطة واحدة على الأقل' });
                    return;
                }
                const settingsDoc = db.getDoc('settings', 'ops')?.data || {};
                const next = { ...settingsDoc, kitchenStations: clean };
                if (!authorizeOps(res, user, [{ store: 'settings', id: 'ops', type: 'set' }])) return;
                const token = String(body.idempotencyKey || '').trim();
                const key = /^[A-Za-z0-9:_-]{8,120}$/.test(token)
                    ? `kitchen:stations:${token}`
                    : `kitchen:stations:${crypto.randomUUID()}`;
                let committed;
                try {
                    committed = db.applyCommit({
                        idempotencyKey: key, actor: user.email, atomic: true,
                        ops: [{ type: 'set', store: 'settings', id: 'ops', payload: next }]
                    });
                } catch (error) {
                    json(res, error?.status || 500, { ok: false, error: error?.code || 'COMMIT_FAILED', message: error?.message || 'تعذر حفظ المحطات' });
                    return;
                }
                db.audit({ actor: user.email, action: 'kitchen.stations.update', detail: `${clean.length}` });
                broadcastEvent('kitchen.station.updated', { stations: clean }, { actor: user.email });
                json(res, 200, { ok: true, duplicate: Boolean(committed.duplicate), stations: clean });
                return;
            }

            if (url.pathname === '/api/v1/kitchen/printers' && req.method === 'GET') {
                if (!requirePermission(res, user, 'kitchen.view')) return;
                const state = currentKitchenState();
                const scope = resolveUserBranchScope(user);
                const requestedBranch = branchFromRequest(url);
                const branchIds = branchIdsForQuery(scope, requestedBranch);
                if (requestedBranch && !branchIds) {
                    forbidden(res, 'BRANCH_FORBIDDEN', 'هذا الفرع خارج نطاق صلاحيتك', { branchId: requestedBranch });
                    return;
                }
                const jobs = printQueue.list({
                    branchId: requestedBranch,
                    branchIds: requestedBranch ? null : branchIds,
                    limit: 200
                });
                const lastByPrinter = new Map();
                for (const job of jobs) if (!lastByPrinter.has(job.printerId)) lastByPrinter.set(job.printerId, job);
                const printers = (state.kitchenPrinters || [])
                    .filter(printer => branchScopeAllows(scope, printer.branchId))
                    .filter(printer => !requestedBranch || printer.branchId === requestedBranch)
                    .map(printer => ({
                        ...printer,
                        lastJob: lastByPrinter.get(printer.id) || null
                    }));
                json(res, 200, {
                    ok: true, printers,
                    branchScope: { all: scope.all, ids: scope.ids, primary: scope.primary },
                    stats: printQueue.stats({ branchId: requestedBranch, branchIds: requestedBranch ? null : branchIds })
                });
                return;
            }

            if (url.pathname === '/api/v1/kitchen/printers' && req.method === 'POST') {
                const body = await readBody(req);
                const action = String(body.action || 'save');
                if (!['save', 'delete', 'test'].includes(action)) {
                    json(res, 400, { ok: false, error: 'UNKNOWN_PRINTER_ACTION' });
                    return;
                }
                if (!requirePermission(res, user, 'kitchen.printers.manage')) return;
                if (action === 'test' && !requirePermission(res, user, 'kitchen.print')) return;
                const current = currentKitchenState();
                const scope = resolveUserBranchScope(user);
                const requestedBranch = String(body.branchId || '').trim() || null;
                if (requestedBranch && !branchScopeAllows(scope, requestedBranch)) {
                    forbidden(res, 'BRANCH_FORBIDDEN', 'هذا الفرع خارج نطاق صلاحيتك', { branchId: requestedBranch });
                    return;
                }
                if (action === 'delete') {
                    const id = String(body.id || '').trim();
                    const printer = (current.kitchenPrinters || []).find(entry => entry.id === id);
                    if (!printer || (requestedBranch && printer.branchId !== requestedBranch)) {
                        json(res, 404, { ok: false, error: 'PRINTER_NOT_FOUND' });
                        return;
                    }
                    if (!branchScopeAllows(scope, printer.branchId)) {
                        forbidden(res, 'BRANCH_FORBIDDEN', 'هذه الطابعة في فرع خارج نطاق صلاحيتك', { branchId: printer.branchId });
                        return;
                    }
                    if (!authorizeOps(res, user, [{ store: 'kitchenPrinters', id, type: 'delete' }])) return;
                    db.applyCommit({
                        idempotencyKey: `kitchen:printer:delete:${id}:${crypto.randomUUID()}`,
                        actor: user.email, atomic: true,
                        ops: [{ type: 'delete', store: 'kitchenPrinters', id }]
                    });
                    // لا نترك مهام معلّقة تشير إلى طابعة محذوفة.
                    const cancelledJobs = printQueue.cancelByPrinter(id, { by: user.email, branchId: printer.branchId });
                    db.audit({ actor: user.email, action: 'kitchen.printer.delete', detail: id });
                    broadcastEvent('kitchen.printer.updated', { id, deleted: true, cancelledJobs }, { branchId: printer.branchId, actor: user.email });
                    json(res, 200, { ok: true, deleted: id, cancelledJobs });
                    return;
                }
                if (action === 'test') {
                    const printer = (current.kitchenPrinters || []).find(entry => entry.id === String(body.id || '') && (!requestedBranch || entry.branchId === requestedBranch));
                    if (!printer) {
                        json(res, 404, { ok: false, error: 'PRINTER_NOT_FOUND' });
                        return;
                    }
                    if (!branchScopeAllows(scope, printer.branchId)) {
                        forbidden(res, 'BRANCH_FORBIDDEN', 'هذه الطابعة في فرع خارج نطاق صلاحيتك', { branchId: printer.branchId });
                        return;
                    }
                    const job = printQueue.enqueueTest(printer, { createdBy: user.email });
                    db.audit({ actor: user.email, action: 'kitchen.printer.test', detail: `${printer.id} • ${job.id}` });
                    broadcastEvent('kitchen.printer.updated', { id: printer.id, testJobId: job.id }, { branchId: printer.branchId, actor: user.email });
                    json(res, 200, { ok: true, job });
                    return;
                }
                let printer;
                try {
                    const wanted = body.printer && typeof body.printer === 'object' ? body.printer : body;
                    printer = normalizeKitchenPrinter({ ...wanted, id: wanted.id || `prn_${crypto.randomUUID().slice(0, 12)}` }, {
                        state: current, now: new Date()
                    });
                } catch (error) {
                    json(res, error?.status || 400, { ok: false, error: error?.code || 'PRINTER_REJECTED', message: error?.message || 'بيانات الطابعة غير صالحة' });
                    return;
                }
                if (!branchScopeAllows(scope, printer.branchId)) {
                    forbidden(res, 'BRANCH_FORBIDDEN', 'لا يمكنك إدارة طابعة في فرع خارج نطاق صلاحيتك', { branchId: printer.branchId });
                    return;
                }
                const token = String(body.idempotencyKey || '').trim();
                const key = /^[A-Za-z0-9:_-]{8,120}$/.test(token)
                    ? `kitchen:printer:${token}`
                    : `kitchen:printer:${crypto.randomUUID()}`;
                let committed;
                const printOps = [{ type: 'set', store: 'kitchenPrinters', id: printer.id, payload: printer }];
                if (printer.active && printer.isDefault) {
                    for (const other of current.kitchenPrinters || []) {
                        if (other.id === printer.id || other.branchId !== printer.branchId || other.station !== printer.station) continue;
                        if (other.isDefault) printOps.push({
                            type: 'set', store: 'kitchenPrinters', id: other.id,
                            payload: { ...other, id: undefined, isDefault: false, updatedAt: new Date().toISOString() }
                        });
                    }
                }
                if (!authorizeOps(res, user, printOps)) return;
                try {
                    committed = db.applyCommit({
                        idempotencyKey: key, actor: user.email, atomic: true,
                        ops: printOps
                    });
                } catch (error) {
                    json(res, error?.status || 500, { ok: false, error: error?.code || 'COMMIT_FAILED', message: error?.message || 'تعذر حفظ الطابعة' });
                    return;
                }
                db.audit({ actor: user.email, action: 'kitchen.printer.save', detail: `${printer.name} • ${printer.station}` });
                broadcastEvent('kitchen.printer.updated', { printer }, { branchId: printer.branchId, actor: user.email });
                json(res, 200, { ok: true, duplicate: Boolean(committed.duplicate), printer });
                return;
            }

            if (url.pathname === '/api/v1/kitchen/print-jobs' && req.method === 'GET') {
                if (!requirePermission(res, user, 'kitchen.print')) return;
                const status = url.searchParams.get('status');
                if (status && !['queued', 'printing', 'printed', 'failed', 'cancelled'].includes(status)) {
                    json(res, 400, { ok: false, error: 'INVALID_STATUS' });
                    return;
                }
                const limit = Math.max(1, Math.min(500, Number(url.searchParams.get('limit') || 100)));
                const offset = Math.max(0, Number(url.searchParams.get('offset') || 0));
                const scope = resolveUserBranchScope(user);
                const requestedBranch = branchFromRequest(url);
                const branchIds = branchIdsForQuery(scope, requestedBranch);
                if (requestedBranch && !branchIds) {
                    forbidden(res, 'BRANCH_FORBIDDEN', 'هذا الفرع خارج نطاق صلاحيتك', { branchId: requestedBranch });
                    return;
                }
                json(res, 200, {
                    ok: true,
                    jobs: printQueue.list({
                        status, branchId: requestedBranch,
                        branchIds: requestedBranch ? null : branchIds,
                        limit, offset
                    }),
                    branchScope: { all: scope.all, ids: scope.ids, primary: scope.primary },
                    stats: printQueue.stats({ branchId: requestedBranch, branchIds: requestedBranch ? null : branchIds })
                });
                return;
            }

            if (url.pathname === '/api/v1/kitchen/print-jobs' && req.method === 'POST') {
                const body = await readBody(req);
                const action = String(body.action || '').trim();
                const id = String(body.id || '').trim();
                const allowed = {
                    retry: 'kitchen.print', cancel: 'kitchen.printers.manage',
                    reprint: 'kitchen.reprint', 'mark-printed': 'kitchen.print'
                };
                const permission = allowed[action];
                if (!permission) {
                    json(res, 400, { ok: false, error: 'UNKNOWN_PRINT_ACTION' });
                    return;
                }
                if (!requirePermission(res, user, permission)) return;
                if (!id) {
                    json(res, 400, { ok: false, error: 'JOB_ID_REQUIRED' });
                    return;
                }
                const scope = resolveUserBranchScope(user);
                const branchId = String(body.branchId || '').trim() || null;
                const existing = printQueue.get(id);
                if (!existing) {
                    json(res, 404, { ok: false, error: 'JOB_NOT_FOUND' });
                    return;
                }
                if (!branchScopeAllows(scope, existing.branchId)) {
                    // 404 بدل 403 لا يكشف وجود مهمة فرع آخر.
                    json(res, 404, { ok: false, error: 'JOB_NOT_FOUND' });
                    return;
                }
                if (branchId && existing.branchId && existing.branchId !== branchId) {
                    json(res, 404, { ok: false, error: 'JOB_NOT_FOUND' });
                    return;
                }
                let job;
                try {
                    job = action === 'retry' ? printQueue.retry(id, { by: user.email })
                        : action === 'cancel' ? printQueue.cancel(id, { by: user.email })
                            : action === 'reprint' ? printQueue.reprint(id, { by: user.email })
                                : printQueue.markBrowserPrinted(id, { by: user.email });
                } catch (error) {
                    json(res, error?.status || 400, { ok: false, error: error?.code || 'PRINT_ACTION_FAILED', message: error?.message || 'تعذر تنفيذ إجراء الطباعة' });
                    return;
                }
                broadcastEvent('kitchen.printer.status', {
                    printerId: job.printerId, jobId: job.id, status: job.status, ticketId: job.ticketId
                }, { branchId: job.branchId, actor: user.email });
                json(res, 200, { ok: true, job });
                return;
            }

            // ---- الوصفات والتكلفة: سلطة السيرفر (M1.6) ----
            if (req.method === 'GET' && (url.pathname === '/api/v1/recipes' || url.pathname.startsWith('/api/v1/recipes/'))) {
                if (!requirePermission(res, user, 'recipes.view')) return;
                const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                const branchId = url.searchParams.get('branchId');
                if (branchId && !(current.branches || []).some(branch => branch.id === branchId)) {
                    json(res, 400, { ok: false, error: 'UNKNOWN_BRANCH', message: 'الفرع غير معروف' });
                    return;
                }
                const id = url.pathname === '/api/v1/recipes' ? null : url.pathname.slice('/api/v1/recipes/'.length).replace(/\/cost$/, '');
                if (id) {
                    const recipe = (current.recipes || []).find(entry => entry.productId === id || entry.id === id);
                    if (!recipe) {
                        json(res, 404, { ok: false, error: 'RECIPE_NOT_FOUND', message: 'الوصفة غير موجودة' });
                        return;
                    }
                    json(res, 200, { ok: true, recipe: recipeCostView(current, recipe, { branchId: branchId || null }) });
                    return;
                }
                json(res, 200, {
                    ok: true,
                    branchId: branchId || null,
                    recipes: (current.recipes || []).map(recipe => recipeCostView(current, recipe, { branchId: branchId || null }))
                });
                return;
            }

            const recipePath = url.pathname.match(/^\/api\/v1\/recipes\/([A-Za-z0-9:_\-.]{1,120})$/);
            if (req.method === 'PUT' && recipePath) {
                if (!requirePermission(res, user, 'recipes.manage')) return;
                const productId = recipePath[1];
                const body = await readBody(req);
                const token = String(body.idempotencyKey || '').trim();
                if (!/^[A-Za-z0-9:_-]{8,120}$/.test(token)) {
                    json(res, 400, { ok: false, error: 'IDEMPOTENCY_KEY_REQUIRED', message: 'مفتاح idempotency مطلوب' });
                    return;
                }
                const fingerprint = sha256(stableStringify({ productId, ...body, idempotencyKey: undefined }));
                const idempotencyKey = `recipe:save:${productId}:${token}:${fingerprint.slice(0, 16)}`;
                const priorKey = db.raw.prepare('SELECT key FROM ops_log WHERE key LIKE ? LIMIT 1').get(`recipe:save:${productId}:${token}:%`);
                const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                if (priorKey) {
                    if (priorKey.key !== idempotencyKey) {
                        json(res, 409, { ok: false, error: 'IDEMPOTENCY_CONFLICT', message: 'نفس مفتاح الوصفة استُخدم لطلب مختلف' });
                        return;
                    }
                    const recipe = (current.recipes || []).find(entry => entry.productId === productId);
                    json(res, 200, { ok: true, duplicate: true, recipe: recipeCostView(current, recipe, { branchId: body.branchId || null }) });
                    return;
                }
                const product = (current.products || []).find(entry => entry.id === productId);
                if (!product) {
                    json(res, 404, { ok: false, error: 'PRODUCT_NOT_FOUND', message: 'الصنف غير موجود' });
                    return;
                }
                let normalized;
                try {
                    normalized = normalizeRecipeInput(current, body);
                } catch (error) {
                    json(res, error?.status || 400, { ok: false, error: error?.code || 'RECIPE_REJECTED', message: error?.message || 'وصفة غير صالحة' });
                    return;
                }
                const branchId = body.branchId ? String(body.branchId) : (current.branches?.[0]?.id || null);
                if (branchId && !(current.branches || []).some(branch => branch.id === branchId)) {
                    json(res, 400, { ok: false, error: 'UNKNOWN_BRANCH', message: 'الفرع غير معروف' });
                    return;
                }
                const recipe = createRecipe({ ...normalized, productId, id: productId, name: product.name || productId });
                const cost = recipeCostView(current, recipe, { branchId });
                recipe.costSnapshot = {
                    at: new Date().toISOString(),
                    branchId,
                    materialPerPortion: cost.cost.materialPerPortion,
                    laborPerPortion: cost.cost.laborPerPortion,
                    overheadPerPortion: cost.cost.overheadPerPortion,
                    totalCostPerPortion: cost.cost.totalCostPerPortion
                };
                const next = {
                    ...current,
                    recipes: [...(current.recipes || []).filter(entry => entry.productId !== productId), recipe],
                    products: (current.products || []).map(entry => entry.id === productId
                        ? { ...entry, hasRecipe: true, recipeUpdatedAt: recipe.updatedAt }
                        : entry)
                };
                const ops = diffState(current, next);
                let committed;
                try {
                    committed = db.applyCommit({ idempotencyKey, actor: user.email, ops, atomic: true });
                } catch (error) {
                    json(res, error?.status || 500, { ok: false, error: error?.code || 'COMMIT_FAILED', message: error?.message || 'تعذر تثبيت الوصفة' });
                    return;
                }
                if (committed.conflicts?.length) {
                    json(res, 409, { ok: false, error: 'CONFLICT', message: 'تغيّرت الوصفة — أعد المحاولة', conflicts: committed.conflicts });
                    return;
                }
                db.audit({ actor: user.email, action: 'recipe.save.v1', detail: `${productId} • تكلفة ${cost.cost.totalCostPerPortion}` });
                json(res, 200, {
                    ok: true,
                    duplicate: Boolean(committed.duplicate),
                    recipe: recipeCostView(next, recipe, { branchId }),
                    costSnapshot: recipe.costSnapshot
                });
                return;
            }

            // ---- المشتريات: أوامر شراء واستلام جزئي/كامل (M1.5) ----
            if (req.method === 'GET' && url.pathname === '/api/v1/purchase-orders') {
                if (!requirePermission(res, user, 'purchasing.view')) return;
                const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                const requestedBranch = url.searchParams.get('branchId');
                const scope = resolveUserBranchScope(user);
                if (requestedBranch && !(current.branches || []).some(branch => branch.id === requestedBranch)) {
                    json(res, 400, { ok: false, error: 'UNKNOWN_BRANCH', message: 'الفرع غير معروف' });
                    return;
                }
                if (requestedBranch && !branchScopeAllows(scope, requestedBranch)) {
                    json(res, 403, { ok: false, error: 'BRANCH_FORBIDDEN', message: 'الفرع خارج نطاقك' });
                    return;
                }
                const branchId = requestedBranch || (scope.all ? null : scope.primary);
                if (!branchId && !scope.all) {
                    json(res, 422, { ok: false, error: 'NO_BRANCH_ACCESS', message: 'لا يوجد فرع متاح' });
                    return;
                }
                const rawLimit = url.searchParams.get('limit');
                const rawCursor = url.searchParams.get('cursor');
                if (rawLimit != null && (!/^[1-9][0-9]*$/.test(rawLimit) || Number(rawLimit) > 200)) {
                    json(res, 400, { ok: false, error: 'INVALID_LIMIT', message: 'حد الصفحة بين 1 و200' });
                    return;
                }
                if (rawCursor != null && !/^(0|[1-9][0-9]*)$/.test(rawCursor)) {
                    json(res, 400, { ok: false, error: 'INVALID_CURSOR', message: 'cursor غير صالح' });
                    return;
                }
                json(res, 200, {
                    ok: true,
                    ...purchaseOrders(current, {
                        branchId: branchId || null,
                        status: url.searchParams.get('status') || null,
                        supplierId: url.searchParams.get('supplierId') || null,
                        limit: Number(rawLimit || 50),
                        cursor: Number(rawCursor || 0)
                    })
                });
                return;
            }

            if (req.method === 'POST' && url.pathname === '/api/v1/purchase-orders') {
                if (!requirePermission(res, user, 'purchasing.manage')) return;
                const body = await readBody(req);
                const token = String(body.idempotencyKey || '').trim();
                if (!/^[A-Za-z0-9:_-]{8,120}$/.test(token)) {
                    json(res, 400, { ok: false, error: 'IDEMPOTENCY_KEY_REQUIRED', message: 'مفتاح idempotency مطلوب (8 أحرف على الأقل)' });
                    return;
                }
                const fingerprint = sha256(stableStringify({ ...body, idempotencyKey: undefined }));
                const idempotencyKey = `purchase:create:${token}:${fingerprint.slice(0, 16)}`;
                const priorKey = db.raw.prepare('SELECT key FROM ops_log WHERE key LIKE ? LIMIT 1').get(`purchase:create:${token}:%`);
                const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                if (priorKey) {
                    if (priorKey.key !== idempotencyKey) {
                        json(res, 409, { ok: false, error: 'IDEMPOTENCY_CONFLICT', message: 'نفس مفتاح أمر الشراء استُخدم لطلب مختلف' });
                        return;
                    }
                    const stored = db.raw.prepare('SELECT result FROM ops_log WHERE key = ?').get(idempotencyKey);
                    json(res, 200, { ok: true, duplicate: true, idempotencyKey, result: stored ? JSON.parse(stored.result || '{}') : null });
                    return;
                }
                let result;
                try {
                    const purchaseScope = resolveUserBranchScope(user);
                    const requestedBranch = body.branchId ? String(body.branchId) : null;
                    if (requestedBranch && !branchScopeAllows(purchaseScope, requestedBranch)) {
                        throw Object.assign(new Error('الفرع خارج نطاقك'), { status: 403, code: 'BRANCH_FORBIDDEN' });
                    }
                    const branchId = requestedBranch || purchaseScope.primary || (current.branches?.[0]?.id || null);
                    if (!branchId || !(current.branches || []).some(branch => branch.id === branchId)) {
                        throw Object.assign(new Error('الفرع غير معروف'), { status: 400, code: 'UNKNOWN_BRANCH' });
                    }
                    const supplierId = body.supplierId ? String(body.supplierId) : null;
                    if (supplierId && !(current.suppliers || []).some(supplier => supplier.id === supplierId)) {
                        throw Object.assign(new Error('المورد غير معروف'), { status: 400, code: 'UNKNOWN_SUPPLIER' });
                    }
                    const lines = normalizePurchaseLines(current, { lines: body.lines, branchId });
                    result = createPurchaseOrder(current, {
                        supplierId, branchId, lines,
                        notes: String(body.notes || '').slice(0, 500),
                        createdBy: user.email
                    });
                } catch (error) {
                    json(res, error?.status || 400, { ok: false, error: error?.code || 'PURCHASE_REJECTED', message: error?.message || 'تعذر إنشاء أمر الشراء' });
                    return;
                }
                const ops = diffState(current, result.state);
                let committed;
                try {
                    committed = db.applyCommit({ idempotencyKey, actor: user.email, ops, atomic: true });
                } catch (error) {
                    json(res, error?.status || 500, { ok: false, error: error?.code || 'COMMIT_FAILED', message: error?.message || 'تعذر تثبيت أمر الشراء' });
                    return;
                }
                if (committed.conflicts?.length) {
                    json(res, 409, { ok: false, error: 'CONFLICT', message: 'تعارض في البيانات', conflicts: committed.conflicts });
                    return;
                }
                db.audit({ actor: user.email, action: 'purchase.create.v1', detail: result.purchaseOrder.number });
                json(res, 200, { ok: true, duplicate: Boolean(committed.duplicate), purchaseOrder: result.purchaseOrder });
                return;
            }

            const purchasePath = url.pathname.match(/^\/api\/v1\/purchase-orders\/([A-Za-z0-9:_\-.]{1,120})\/(send|receive)$/);
            if (purchasePath && req.method === 'POST') {
                if (!requirePermission(res, user, 'purchasing.manage')) return;
                const poId = purchasePath[1];
                const action = purchasePath[2];
                const body = await readBody(req);
                const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                const order = (current.purchaseOrders || []).find(item => item.id === poId);
                if (!order) {
                    json(res, 404, { ok: false, error: 'PURCHASE_NOT_FOUND', message: 'أمر الشراء غير موجود' });
                    return;
                }
                if (!branchScopeAllows(resolveUserBranchScope(user), order.branchId)) {
                    json(res, 403, { ok: false, error: 'BRANCH_FORBIDDEN', message: 'أمر الشراء خارج نطاقك' });
                    return;
                }
                if (action === 'send') {
                    if (order.status === 'received') {
                        json(res, 409, { ok: false, error: 'PURCHASE_RECEIVED', message: 'أمر الشراء مستلم' });
                        return;
                    }
                    if (order.status === 'sent' || order.status === 'partially_received') {
                        json(res, 200, { ok: true, duplicate: true, purchaseOrder: order });
                        return;
                    }
                    let result;
                    try {
                        result = sendPurchaseOrder(current, poId, user.email);
                    } catch (error) {
                        json(res, 400, { ok: false, error: 'PURCHASE_REJECTED', message: error.message });
                        return;
                    }
                    const ops = diffState(current, result.state);
                    const committed = db.applyCommit({
                        idempotencyKey: `purchase:send:${poId}`, actor: user.email, ops, atomic: true,
                        overwriteStores: ['purchaseOrders']
                    });
                    if (committed.conflicts?.length) {
                        json(res, 409, { ok: false, error: 'CONFLICT', message: 'تعارض في أمر الشراء', conflicts: committed.conflicts });
                        return;
                    }
                    db.audit({ actor: user.email, action: 'purchase.send.v1', detail: order.number });
                    json(res, 200, { ok: true, duplicate: Boolean(committed.duplicate), purchaseOrder: result.purchaseOrder });
                    return;
                }

                const token = String(body.idempotencyKey || '').trim();
                if (!/^[A-Za-z0-9:_-]{8,120}$/.test(token)) {
                    json(res, 400, { ok: false, error: 'IDEMPOTENCY_KEY_REQUIRED', message: 'مفتاح idempotency مطلوب' });
                    return;
                }
                const fingerprint = sha256(stableStringify({ poId, ...body, idempotencyKey: undefined }));
                const idempotencyKey = `purchase:receive:${poId}:${token}:${fingerprint.slice(0, 16)}`;
                const priorKey = db.raw.prepare('SELECT key FROM ops_log WHERE key LIKE ? LIMIT 1').get(`purchase:receive:${poId}:${token}:%`);
                if (priorKey) {
                    if (priorKey.key !== idempotencyKey) {
                        json(res, 409, { ok: false, error: 'IDEMPOTENCY_CONFLICT', message: 'نفس مفتاح الاستلام استُخدم لطلب مختلف' });
                        return;
                    }
                    const currentOrder = (stateForServerSale(db.state({ since: 0 }).docs, tenantSlug).purchaseOrders || []).find(item => item.id === poId);
                    json(res, 200, { ok: true, duplicate: true, purchaseOrder: currentOrder });
                    return;
                }
                let result;
                try {
                    const requested = normalizeReceiptLines(order, {
                        lines: body.receivedLines || body.lines || order.lines.map(line => ({
                            itemId: line.itemId,
                            qty: Math.max(0, (Number(line.qty) || 0) - (Number(line.receivedQty) || 0)),
                            unitCost: line.unitCost
                        })).filter(line => line.qty > 0)
                    });
                    const paid = body.paid == null ? 0 : Number(body.paid);
                    if (!Number.isInteger(paid) || paid < 0 || paid > 100_000_000) {
                        throw Object.assign(new Error('المبلغ المدفوع غير صالح'), { status: 400, code: 'INVALID_PAID' });
                    }
                    const method = body.paymentMethod == null ? 'cash' : String(body.paymentMethod);
                    if (!['cash', 'card', 'transfer', 'wallet', 'credit'].includes(method)) {
                        throw Object.assign(new Error('طريقة الدفع غير مدعومة'), { status: 400, code: 'INVALID_PAYMENT_METHOD' });
                    }
                    result = receivePurchaseOrder(current, poId, {
                        receivedLines: requested,
                        paid, paymentMethod: method,
                        invoiceNo: String(body.invoiceNo || '').slice(0, 80),
                        by: user.email
                    });
                } catch (error) {
                    json(res, error?.status || 400, { ok: false, error: error?.code || 'PURCHASE_RECEIPT_REJECTED', message: error?.message || 'تعذر الاستلام' });
                    return;
                }
                const ops = diffState(current, result.state);
                let committed;
                try {
                    committed = db.applyCommit({
                        idempotencyKey, actor: user.email, ops, atomic: true,
                        overwriteStores: ['purchaseOrders']
                    });
                } catch (error) {
                    json(res, error?.status || 500, { ok: false, error: error?.code || 'COMMIT_FAILED', message: error?.message || 'تعذر تثبيت الاستلام' });
                    return;
                }
                if (committed.conflicts?.length) {
                    json(res, 409, { ok: false, error: 'CONFLICT', message: 'تغيّر أمر الشراء أثناء الاستلام', conflicts: committed.conflicts });
                    return;
                }
                db.audit({
                    actor: user.email,
                    action: 'purchase.receive.v1',
                    detail: `${order.number} • ${result.receipt.fullyReceived ? 'كامل' : 'جزئي'}`,
                    meta: { subtotal: result.receipt.subtotal, total: result.receipt.total }
                });
                json(res, 200, {
                    ok: true,
                    duplicate: Boolean(committed.duplicate),
                    purchaseOrder: result.purchaseOrder,
                    receipt: result.receipt,
                    balances: inventoryBalances(result.state, { branchId: order.branchId })
                });
                return;
            }

            // ---- المخزون: أرصدة وحركات بسلطة السيرفر (M1.4) ----
            if (req.method === 'GET' && (url.pathname === '/api/v1/inventory/balances' || url.pathname === '/api/v1/inventory/movements')) {
                if (!requirePermission(res, user, 'inventory.view')) return;
                const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                const requestedBranch = url.searchParams.get('branchId');
                const scope = resolveUserBranchScope(user);
                if (requestedBranch && !(current.branches || []).some(branch => branch.id === requestedBranch)) {
                    json(res, 400, { ok: false, error: 'UNKNOWN_BRANCH', message: 'الفرع غير معروف' });
                    return;
                }
                if (requestedBranch && !branchScopeAllows(scope, requestedBranch)) {
                    json(res, 403, { ok: false, error: 'BRANCH_FORBIDDEN', message: 'الفرع خارج نطاقك' });
                    return;
                }
                const branchId = requestedBranch || (scope.all ? null : scope.primary);
                if (!branchId && !scope.all) {
                    json(res, 422, { ok: false, error: 'NO_BRANCH_ACCESS', message: 'لا يوجد فرع متاح' });
                    return;
                }
                if (url.pathname.endsWith('/balances')) {
                    json(res, 200, {
                        ok: true,
                        branchId: branchId || null,
                        ...inventoryBalances(current, { branchId: branchId || null, lowOnly: url.searchParams.get('low') === '1' })
                    });
                    return;
                }
                const rawLimit = url.searchParams.get('limit');
                const rawCursor = url.searchParams.get('cursor');
                if (rawLimit != null && (!/^[1-9][0-9]*$/.test(rawLimit) || Number(rawLimit) > 500)) {
                    json(res, 400, { ok: false, error: 'INVALID_LIMIT', message: 'حد الصفحة بين 1 و500' });
                    return;
                }
                if (rawCursor != null && !/^(0|[1-9][0-9]*)$/.test(rawCursor)) {
                    json(res, 400, { ok: false, error: 'INVALID_CURSOR', message: 'cursor غير صالح' });
                    return;
                }
                json(res, 200, {
                    ok: true,
                    branchId: branchId || null,
                    itemId: url.searchParams.get('itemId') || null,
                    ...inventoryMovements(current, {
                        branchId: branchId || null,
                        itemId: url.searchParams.get('itemId') || null,
                        limit: Number(rawLimit || 100),
                        cursor: Number(rawCursor || 0)
                    })
                });
                return;
            }

            if (req.method === 'POST' && url.pathname.startsWith('/api/v1/inventory/')) {
                const kind = url.pathname.split('/').pop();
                const permissions = {
                    receipts: 'inventory.receive',
                    waste: 'inventory.waste',
                    count: 'inventory.count',
                    transfers: 'inventory.transfer',
                    items: 'inventory.items.manage'
                };
                const permission = permissions[kind];
                if (!permission) {
                    json(res, 404, { ok: false, error: 'NOT_FOUND', message: 'مسار مخزون غير معروف' });
                    return;
                }
                if (!requirePermission(res, user, permission)) return;
                const body = await readBody(req);
                const token = String(body.idempotencyKey || '').trim();
                if (!/^[A-Za-z0-9:_-]{8,120}$/.test(token)) {
                    json(res, 400, { ok: false, error: 'IDEMPOTENCY_KEY_REQUIRED', message: 'مفتاح idempotency مطلوب (8 أحرف على الأقل)' });
                    return;
                }
                const fingerprint = sha256(stableStringify({ kind, ...body, idempotencyKey: undefined }));
                const idempotencyKey = `inventory:${kind}:${token}:${fingerprint.slice(0, 16)}`;
                // نفس المفتاح بجسم مختلف = تعارض صريح، لا حركة ثانية.
                const priorKey = db.raw.prepare('SELECT key FROM ops_log WHERE key LIKE ? LIMIT 1')
                    .get(`inventory:${kind}:${token}:%`);
                const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                const inventoryScope = resolveUserBranchScope(user);
                const requestedBranch = body.branchId ? String(body.branchId) : null;
                if (requestedBranch && !(current.branches || []).some(branch => branch.id === requestedBranch)) {
                    json(res, 400, { ok: false, error: 'UNKNOWN_BRANCH', message: 'الفرع غير معروف' });
                    return;
                }
                if (requestedBranch && !branchScopeAllows(inventoryScope, requestedBranch)) {
                    json(res, 403, { ok: false, error: 'BRANCH_FORBIDDEN', message: 'الفرع خارج نطاقك' });
                    return;
                }
                const branchId = requestedBranch || inventoryScope.primary || (current.branches?.[0]?.id || null);
                if (!branchId) {
                    json(res, 422, { ok: false, error: 'NO_BRANCH_ACCESS', message: 'لا يوجد فرع متاح' });
                    return;
                }
                if (kind === 'transfers') {
                    const fromBranchId = String(body.fromBranchId || '').trim();
                    const toBranchId = String(body.toBranchId || '').trim();
                    if (!branchScopeAllows(inventoryScope, fromBranchId) || !branchScopeAllows(inventoryScope, toBranchId)) {
                        json(res, 403, { ok: false, error: 'BRANCH_FORBIDDEN', message: 'التحويل يتطلب نطاقاً على الفرعين' });
                        return;
                    }
                }
                if (priorKey) {
                    if (priorKey.key !== idempotencyKey) {
                        json(res, 409, { ok: false, error: 'IDEMPOTENCY_CONFLICT', message: 'نفس مفتاح الحركة استُخدم لطلب مختلف' });
                        return;
                    }
                    json(res, 200, {
                        ok: true, duplicate: true,
                        balances: inventoryBalances(current, { branchId: branchId || null })
                    });
                    return;
                }

                let result;
                try {
                    if (kind === 'receipts') {
                        const lines = normalizeInventoryLines(current, { branchId, lines: body.lines, priced: true });
                        const supplierId = body.supplierId ? String(body.supplierId) : null;
                        if (supplierId && !(current.suppliers || []).some(supplier => supplier.id === supplierId)) {
                            throw Object.assign(new Error('المورد غير معروف'), { status: 400, code: 'UNKNOWN_SUPPLIER' });
                        }
                        const paid = body.paid == null ? 0 : Number(body.paid);
                        if (!Number.isInteger(paid) || paid < 0 || paid > 100_000_000) {
                            throw Object.assign(new Error('المبلغ المدفوع غير صالح'), { status: 400, code: 'INVALID_PAID' });
                        }
                        const method = body.paymentMethod == null ? 'cash' : String(body.paymentMethod);
                        if (!['cash', 'card', 'transfer', 'wallet', 'credit'].includes(method)) {
                            throw Object.assign(new Error('طريقة الدفع غير مدعومة'), { status: 400, code: 'INVALID_PAYMENT_METHOD' });
                        }
                        result = receiveDirect(current, {
                            supplierId, branchId, lines, paid, paymentMethod: method,
                            invoiceNo: String(body.invoiceNo || '').slice(0, 80), by: user.email
                        });
                    } else if (kind === 'waste') {
                        const lines = normalizeInventoryLines(current, { branchId, lines: body.lines || [{ itemId: body.itemId, qty: body.qty }] });
                        const before = new Set((current.stockMoves || []).map(move => move.id));
                        const states = [];
                        let state = current;
                        for (const line of lines) {
                            const step = recordWaste(state, {
                                branchId, itemId: line.itemId, qty: line.qty,
                                reason: String(body.reason || '').slice(0, 200), by: user.email
                            });
                            state = step.state; states.push(step);
                        }
                        result = { state, entries: states, moves: state.stockMoves.filter(move => !before.has(move.id)) };
                    } else if (kind === 'count') {
                        if (!Array.isArray(body.counts) || !body.counts.length || body.counts.length > 200) {
                            throw Object.assign(new Error('قائمة الجرد مطلوبة (الحد 200)'), { status: 400, code: 'INVALID_COUNTS' });
                        }
                        const itemIds = new Set((current.items || []).map(item => String(item.id)));
                        const seenCount = new Set();
                        const counts = body.counts.map(entry => {
                            const itemId = String(entry?.itemId || '').trim();
                            if (seenCount.has(itemId)) throw Object.assign(new Error('تكرار الصنف في الجرد'), { status: 400, code: 'DUPLICATE_ITEM' });
                            seenCount.add(itemId);
                            const countedQty = Number(entry?.countedQty);
                            if (!itemIds.has(itemId)) throw Object.assign(new Error('صنف غير معروف في الجرد'), { status: 400, code: 'UNKNOWN_ITEM' });
                            if (!Number.isFinite(countedQty) || countedQty < 0 || countedQty > 1_000_000) {
                                throw Object.assign(new Error('كمية جرد غير صالحة'), { status: 400, code: 'INVALID_QTY' });
                            }
                            return { itemId, countedQty: Math.round(countedQty * 1000) / 1000 };
                        });
                        result = stockCount(current, { branchId, counts, by: user.email, note: String(body.note || '').slice(0, 200) });
                    } else if (kind === 'transfers') {
                        const fromBranchId = String(body.fromBranchId || '').trim();
                        const toBranchId = String(body.toBranchId || '').trim();
                        if (!fromBranchId || !toBranchId || !(current.branches || []).some(b => b.id === fromBranchId) || !(current.branches || []).some(b => b.id === toBranchId)) {
                            throw Object.assign(new Error('فرع التحويل غير معروف'), { status: 400, code: 'UNKNOWN_BRANCH' });
                        }
                        if (fromBranchId === toBranchId) throw Object.assign(new Error('لا يمكن التحويل لنفس الفرع'), { status: 400, code: 'SAME_BRANCH' });
                        const lines = normalizeInventoryLines(current, { branchId: fromBranchId, lines: body.lines });
                        result = transferStock(current, {
                            fromBranchId, toBranchId, lines,
                            note: String(body.note || '').slice(0, 200), by: user.email
                        });
                    } else {
                        const name = String(body.name || '').trim();
                        if (!name || name.length > 120) {
                            throw Object.assign(new Error('اسم الصنف مطلوب (120 حرفاً)'), { status: 400, code: 'INVALID_NAME' });
                        }
                        const openingQty = body.openingQty == null ? 0 : Number(body.openingQty);
                        if (!Number.isFinite(openingQty) || openingQty < 0 || openingQty > 1_000_000) {
                            throw Object.assign(new Error('الرصيد الافتتاحي غير صالح'), { status: 400, code: 'INVALID_QTY' });
                        }
                        const unit = body.unit || 'piece';
                        if (!UNITS[unit]) throw Object.assign(new Error('وحدة غير معروفة'), { status: 400, code: 'INVALID_UNIT' });
                        const supplierId = body.supplierId ? String(body.supplierId) : null;
                        if (supplierId && !(current.suppliers || []).some(supplier => supplier.id === supplierId)) {
                            throw Object.assign(new Error('المورد غير معروف'), { status: 400, code: 'UNKNOWN_SUPPLIER' });
                        }
                        const itemDraft = {
                            name,
                            sku: String(body.sku || '').slice(0, 80),
                            unit,
                            category: String(body.category || 'عام').slice(0, 80),
                            supplierId,
                            unitCost: body.unitCost,
                            reorderPoint: body.reorderPoint,
                            parLevel: body.parLevel,
                            shelfLifeDays: body.shelfLifeDays,
                            storage: body.storage || 'dry',
                            notes: String(body.notes || '').slice(0, 500)
                        };
                        result = addInventoryItem(current, itemDraft, {
                            branchId, openingQty, by: user.email
                        });
                    }
                } catch (error) {
                    json(res, error?.status || 400, {
                        ok: false, error: error?.code || 'INVENTORY_REJECTED',
                        message: error?.message || 'تعذر تنفيذ حركة المخزون'
                    });
                    return;
                }

                const ops = diffState(current, result.state);
                let committed;
                try {
                    committed = db.applyCommit({ idempotencyKey, actor: user.email, ops, atomic: true });
                } catch (error) {
                    json(res, error?.status || 500, { ok: false, error: error?.code || 'COMMIT_FAILED', message: error?.message || 'تعذر تثبيت حركة المخزون' });
                    return;
                }
                if (committed.conflicts?.length) {
                    json(res, 409, { ok: false, error: 'CONFLICT', message: 'تغيّر المخزون أثناء الحركة — أعد المحاولة', conflicts: committed.conflicts });
                    return;
                }
                db.audit({
                    actor: user.email,
                    action: `inventory.${kind}.v1`,
                    detail: branchId || '',
                    meta: { operations: ops.length, cursor: committed.cursor }
                });
                json(res, 200, {
                    ok: true,
                    duplicate: Boolean(committed.duplicate),
                    kind,
                    branchId,
                    item: result.item || null,
                    purchaseOrder: result.purchaseOrder || null,
                    balances: inventoryBalances(result.state, { branchId: branchId || null }),
                    movements: inventoryMovements(result.state, { branchId: branchId || null, limit: 20 }).rows
                });
                return;
            }

            // ---- ورديات الصندوق: سلطة محلية + تقرير Z ----
            if (req.method === 'POST' && url.pathname === '/api/v1/shifts') {
                if (!requirePermission(res, user, 'shift.manage')) return;
                const body = await readBody(req);
                const token = String(body.idempotencyKey || '').trim();
                if (!/^[A-Za-z0-9:_-]{8,120}$/.test(token)) {
                    json(res, 400, { ok: false, error: 'IDEMPOTENCY_KEY_REQUIRED', message: 'مفتاح idempotency مطلوب (8 أحرف على الأقل)' });
                    return;
                }
                const requestedBranch = String(body.branchId || '').trim();
                const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                const shiftScope = resolveUserBranchScope(user);
                if (!requestedBranch || !(current.branches || []).some(branch => branch.id === requestedBranch)) {
                    json(res, 400, { ok: false, error: 'UNKNOWN_BRANCH', message: 'الفرع غير معروف' });
                    return;
                }
                if (!branchScopeAllows(shiftScope, requestedBranch)) {
                    json(res, 403, { ok: false, error: 'BRANCH_FORBIDDEN', message: 'الفرع خارج نطاقك' });
                    return;
                }
                const branchId = requestedBranch;
                const sessionId = `shift_${sha256(`shift-open:${token}`).slice(0, 24)}`;
                const stored = db.getDoc('sessions', sessionId);
                if (stored) {
                    json(res, 200, { ok: true, duplicate: true, session: { id: stored.id, ...(stored.data || {}) } });
                    return;
                }
                const alreadyOpen = (current.sessions || []).find(session => session.branchId === branchId && session.status === 'open');
                if (alreadyOpen) {
                    json(res, 409, { ok: false, error: 'SHIFT_ALREADY_OPEN', message: 'هناك وردية مفتوحة لهذا الفرع', session: alreadyOpen });
                    return;
                }
                let result;
                try {
                    result = openShift(current, { branchId, cashier: user.email, openingFloat: body.openingFloat });
                } catch (error) {
                    json(res, 400, { ok: false, error: 'SHIFT_REJECTED', message: error.message || 'تعذر فتح الوردية' });
                    return;
                }
                const generatedId = result.session.id;
                result.state.sessions = result.state.sessions.map(session =>
                    session.id === generatedId ? { ...session, id: sessionId, openedBy: user.email } : session);
                const session = result.state.sessions.find(item => item.id === sessionId);
                const ops = diffState(current, result.state);
                let committed;
                try {
                    committed = db.applyCommit({ idempotencyKey: `shift-open:${token}`, actor: user.email, ops, atomic: true });
                } catch (error) {
                    json(res, error?.status || 500, { ok: false, error: error?.code || 'COMMIT_FAILED', message: error?.message || 'تعذر تثبيت الوردية' });
                    return;
                }
                if (committed.conflicts?.length) {
                    json(res, 409, { ok: false, error: 'CONFLICT', message: 'تعارض في البيانات — أعد المحاولة', conflicts: committed.conflicts });
                    return;
                }
                db.audit({ actor: user.email, action: 'shift.open.v1', detail: `${branchId} • ${session?.openingFloat || 0}` });
                json(res, 200, { ok: true, duplicate: Boolean(committed.duplicate), session });
                return;
            }

            const shiftPath = url.pathname.match(/^\/api\/v1\/shifts\/([A-Za-z0-9:_\-.]{1,120})(\/close|\/z-report)?$/);
            // ---- حركة نقدية صريحة داخل وردية: إيداع بنكي/عهدة/سحب ----
            const shiftCashPath = url.pathname.match(/^\/api\/v1\/shifts\/([A-Za-z0-9:_\-.]{1,120})\/cash$/);
            if (shiftCashPath && req.method === 'POST') {
                if (!requirePermission(res, user, 'shift.manage')) return;
                const sessionId = shiftCashPath[1];
                const body = await readBody(req);
                const token = String(body.idempotencyKey || '').trim();
                if (!/^[A-Za-z0-9:_-]{8,120}$/.test(token)) {
                    json(res, 400, { ok: false, error: 'IDEMPOTENCY_KEY_REQUIRED', message: 'مفتاح idempotency مطلوب' });
                    return;
                }
                const direction = body.direction === 'in' ? 'in' : body.direction === 'out' ? 'out' : null;
                const amount = Number(body.amount);
                const counterAccount = String(body.counterAccount || '').trim();
                const memo = String(body.memo || '').trim().slice(0, 240);
                if (!direction) {
                    json(res, 400, { ok: false, error: 'INVALID_DIRECTION', message: 'اتجاه الحركة يجب أن يكون in أو out' });
                    return;
                }
                if (!Number.isInteger(amount) || amount <= 0 || amount > 100_000_000) {
                    json(res, 400, { ok: false, error: 'INVALID_AMOUNT', message: 'المبلغ يجب أن يكون عدداً صحيحاً بالقرش' });
                    return;
                }
                if (!counterAccount || !memo) {
                    json(res, 400, { ok: false, error: 'INVALID_INPUT', message: 'الحساب المقابل وسبب الحركة مطلوبان' });
                    return;
                }
                const fingerprint = sha256(stableStringify({ direction, amount, counterAccount, memo })).slice(0, 16);
                const key = `shift-cash:${sessionId}:${token}:${fingerprint}`;
                const prior = db.raw.prepare('SELECT key FROM ops_log WHERE key LIKE ? LIMIT 1').get(`shift-cash:${sessionId}:${token}:%`);
                const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                const session = (current.sessions || []).find(item => item.id === sessionId);
                if (!session) {
                    json(res, 404, { ok: false, error: 'SHIFT_NOT_FOUND', message: 'الوردية غير موجودة' });
                    return;
                }
                if (!branchScopeAllows(resolveUserBranchScope(user), session.branchId)) {
                    json(res, 403, { ok: false, error: 'BRANCH_FORBIDDEN', message: 'الوردية خارج نطاقك' });
                    return;
                }
                if (prior) {
                    if (prior.key !== key) {
                        json(res, 409, { ok: false, error: 'IDEMPOTENCY_CONFLICT', message: 'نفس مفتاح الحركة استُخدم لطلب مختلف' });
                        return;
                    }
                    const stored = db.raw.prepare('SELECT result FROM ops_log WHERE key = ?').get(key);
                    const previous = stored ? JSON.parse(stored.result || '{}') : null;
                    const appliedJournal = (previous?.applied || []).find(entry => entry.store === 'journals');
                    const journal = appliedJournal
                        ? (current.journals || []).find(entry => entry.id === appliedJournal.id) || null
                        : null;
                    json(res, 200, {
                        ok: true, duplicate: true, journal,
                        session, totals: shiftSummary(current, session, { useStored: false })
                    });
                    return;
                }
                let result;
                try {
                    result = recordShiftCashMovement(current, {
                        sessionId, direction, amount, counterAccount, memo, by: user.email
                    });
                } catch (error) {
                    json(res, error?.status || 400, { ok: false, error: error?.code || 'SHIFT_CASH_REJECTED', message: error?.message || 'تعذر تسجيل الحركة النقدية' });
                    return;
                }
                const ops = diffState(current, result.state);
                let committed;
                try {
                    committed = db.applyCommit({ idempotencyKey: key, actor: user.email, ops, atomic: true });
                } catch (error) {
                    json(res, error?.status || 500, { ok: false, error: error?.code || 'COMMIT_FAILED', message: error?.message || 'تعذر تثبيت الحركة النقدية' });
                    return;
                }
                if (committed.conflicts?.length) {
                    json(res, 409, { ok: false, error: 'CONFLICT', message: 'تغيّرت الوردية أثناء التسجيل — أعد المحاولة', conflicts: committed.conflicts });
                    return;
                }
                db.audit({
                    actor: user.email,
                    action: `shift.cash_${direction}.v1`,
                    detail: `${sessionId} • ${(amount / 100).toFixed(2)} • ${counterAccount}`,
                    meta: { direction, amount, counterAccount, memo }
                });
                json(res, 200, {
                    ok: true, duplicate: Boolean(committed.duplicate),
                    journal: result.journal, session: result.session, totals: result.totals,
                    cursor: committed.cursor
                });
                return;
            }

            if (shiftPath) {
                const sessionId = shiftPath[1];
                const action = shiftPath[2] || '';
                if (req.method === 'POST' && action === '/close') {
                    if (!requirePermission(res, user, 'shift.manage')) return;
                    const body = await readBody(req);
                    const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                    const existing = (current.sessions || []).find(session => session.id === sessionId);
                    if (!existing) {
                        json(res, 404, { ok: false, error: 'SHIFT_NOT_FOUND', message: 'الوردية غير موجودة' });
                        return;
                    }
                    if (!branchScopeAllows(resolveUserBranchScope(user), existing.branchId)) {
                        json(res, 403, { ok: false, error: 'BRANCH_FORBIDDEN', message: 'الوردية خارج نطاقك' });
                        return;
                    }
                    if (existing.status !== 'open') {
                        json(res, 200, { ok: true, duplicate: true, session: existing, totals: existing.totals || null });
                        return;
                    }
                    const counted = Number(body.countedCash);
                    if (!Number.isInteger(counted) || counted < 0 || counted > 100_000_000) {
                        json(res, 400, { ok: false, error: 'INVALID_COUNTED_CASH', message: 'النقد المعدود غير صالح' });
                        return;
                    }
                    let result;
                    try {
                        result = closeShift(current, {
                            sessionId,
                            countedCash: counted,
                            by: user.email,
                            notes: String(body.notes || '').slice(0, 500)
                        });
                    } catch (error) {
                        json(res, 400, { ok: false, error: 'SHIFT_REJECTED', message: error.message || 'تعذر إقفال الوردية' });
                        return;
                    }
                    const ops = diffState(current, result.state);
                    let committed;
                    try {
                        committed = db.applyCommit({ idempotencyKey: `shift-close:${sessionId}`, actor: user.email, ops, atomic: true });
                    } catch (error) {
                        json(res, error?.status || 500, { ok: false, error: error?.code || 'COMMIT_FAILED', message: error?.message || 'تعذر تثبيت الإقفال' });
                        return;
                    }
                    if (committed.conflicts?.length) {
                        json(res, 409, { ok: false, error: 'CONFLICT', message: 'تغيّرت الوردية أثناء الإقفال — أعد المحاولة', conflicts: committed.conflicts });
                        return;
                    }
                    db.audit({
                        actor: user.email,
                        action: 'shift.close.v1',
                        detail: `${sessionId} • فرق ${result.session.variance}`,
                        meta: { expectedCash: result.session.expectedCash, countedCash: result.session.countedCash, variance: result.session.variance }
                    });
                    json(res, 200, { ok: true, duplicate: Boolean(committed.duplicate), session: result.session, totals: result.totals });
                    return;
                }
                if (req.method === 'GET' && action === '/z-report') {
                    if (!requirePermission(res, user, 'shift.manage')) return;
                    const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                    const session = (current.sessions || []).find(item => item.id === sessionId);
                    if (!session) {
                        json(res, 404, { ok: false, error: 'SHIFT_NOT_FOUND', message: 'الوردية غير موجودة' });
                        return;
                    }
                    if (!branchScopeAllows(resolveUserBranchScope(user), session.branchId)) {
                        json(res, 403, { ok: false, error: 'BRANCH_FORBIDDEN', message: 'الوردية خارج نطاقك' });
                        return;
                    }
                    const sales = (current.sales || []).filter(sale => sale.sessionId === sessionId);
                    const totals = session.status === 'closed' && session.totals
                        ? session.totals
                        : shiftSummary(current, session, { useStored: false });
                    json(res, 200, {
                        ok: true,
                        report: 'Z',
                        session,
                        totals,
                        salesCount: totals.count,
                        sales: sales.map(sale => ({
                            id: sale.id, number: sale.number, total: sale.total,
                            status: sale.status, createdAt: sale.createdAt,
                            payments: (sale.payments || []).map(payment => ({ method: payment.method, amount: payment.amount }))
                        }))
                    });
                    return;
                }
                if (req.method === 'GET' && !action) {
                    if (!requirePermission(res, user, 'shift.manage')) return;
                    const current = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                    const session = (current.sessions || []).find(item => item.id === sessionId);
                    if (!session) {
                        json(res, 404, { ok: false, error: 'SHIFT_NOT_FOUND', message: 'الوردية غير موجودة' });
                        return;
                    }
                    if (!branchScopeAllows(resolveUserBranchScope(user), session.branchId)) {
                        json(res, 403, { ok: false, error: 'BRANCH_FORBIDDEN', message: 'الوردية خارج نطاقك' });
                        return;
                    }
                    json(res, 200, { ok: true, session, totals: shiftSummary(current, session) });
                    return;
                }
            }

            if (route === 'POST /api/commit') {
                if (!allowLegacyCommit) {
                    json(res, 410, {
                        ok: false,
                        error: 'LEGACY_COMMIT_REMOVED',
                        message: 'تمت إزالة الكتابة العامة. استخدم /api/v1/sales والخدمات الخادمية المتخصصة.'
                    });
                    return;
                }
                const body = await readBody(req);
                const ops = Array.isArray(body.ops) ? body.ops : [];
                if (!ops.length) { json(res, 400, { ok: false, error: 'INVALID_INPUT', message: 'لا توجد عمليات' }); return; }
                if (!authorizeOps(res, user, ops)) return;
                const legacyCurrent = stateForServerSale(db.state({ since: 0 }).docs, tenantSlug);
                const legacyViolation = findLegacyBranchViolation(resolveUserBranchScope(user), ops, legacyCurrent);
                if (legacyViolation) {
                    json(res, 403, {
                        ok: false, error: 'BRANCH_FORBIDDEN',
                        message: 'العملية تمس فرعاً خارج نطاقك',
                        store: legacyViolation.store
                    });
                    return;
                }
                // لا كتابة مالية مباشرة: الفواتير والمدفوعات والاستردادات
                // تُنشأ فقط عبر نقاط الخدمة الخادمية التي تسعّر وتقيّد.
                if (!allowLegacyFinancialWrites) {
                    const blocked = ops.find(op => op.type !== 'delete'
                        && ['sales', 'payments', 'refunds'].includes(String(op.store)));
                    if (blocked) {
                        json(res, 403, {
                            ok: false,
                            error: 'SERVER_AUTHORITY_REQUIRED',
                            message: 'العمليات المالية تُسجَّل عبر /api/v1/sales أو /api/v1/refunds فقط'
                        });
                        return;
                    }
                }
                const badJournal = ops.map(invalidJournal).find(Boolean);
                if (badJournal) {
                    json(res, 400, { ok: false, error: 'UNBALANCED_JOURNAL', message: badJournal });
                    return;
                }
                // حتى المسار القديم لا يتجاوز حماية الفترة المقفلة أو حساباً معطّلاً.
                try {
                    for (const op of ops) {
                        if (op.store !== 'journals' || op.type === 'delete') continue;
                        const date = op.payload?.date || new Date();
                        assertFinancialPeriodOpen(legacyCurrent, new Date(`${String(date).slice(0, 10)}T12:00:00`));
                        for (const line of op.payload?.lines || []) assertGlAccountActive(legacyCurrent, line.account);
                    }
                } catch (error) {
                    json(res, 409, { ok: false, error: error.code || 'FINANCIAL_PERIOD_CLOSED', message: error.message, period: error.period || null });
                    return;
                }
                // كل الحدود (أصناف/فروع/طلبات شهرية/تخزين) قبل الكتابة
                if (!assertCommitLimits(res, ops)) return;
                let result;
                try {
                    result = db.applyCommit({
                        idempotencyKey: body.idempotencyKey,
                        actor: user.email,
                        ops,
                        atomic: body.atomic !== false
                    });
                } catch (error) {
                    if (/SQLITE_FULL|database or disk is full/i.test(String(error?.message))) {
                        json(res, 409, {
                            ok: false, error: 'LIMIT_EXCEEDED', message: 'تجاوزت حد التخزين في الاشتراك',
                            resource: 'storageMb'
                        });
                        return;
                    }
                    throw error;
                }
                json(res, result.conflicts?.length ? 409 : 200, { ok: !result.conflicts?.length, ...result });
                return;
            }

            if (route === 'GET /api/ops/pending') {
                // حالة المزامنة: بيانات وصفية فقط افتراضياً. الحمولات الشخصية/المالية
                // لا تُكشف إلا لصلاحية sync.manage ويُسجَّل كل كشف في التدقيق.
                if (!requirePermission(res, user, 'sync.view')) return;
                const view = String(url.searchParams.get('view') || 'metadata').toLowerCase();
                if (!['metadata', 'payload'].includes(view)) {
                    json(res, 400, { ok: false, error: 'INVALID_VIEW', message: 'view يجب أن تكون metadata أو payload' });
                    return;
                }
                const rawLimit = url.searchParams.get('limit');
                if (rawLimit != null && (!/^[1-9][0-9]*$/.test(rawLimit) || Number(rawLimit) > 1000)) {
                    json(res, 400, { ok: false, error: 'INVALID_LIMIT', message: 'حد الصفحة يجب أن يكون بين 1 و1000' });
                    return;
                }
                const rawCursor = url.searchParams.get('cursor');
                if (rawCursor != null && !/^(0|[1-9][0-9]*)$/.test(rawCursor)) {
                    json(res, 400, { ok: false, error: 'INVALID_CURSOR', message: 'cursor غير صالح' });
                    return;
                }
                if (view === 'payload' && !requirePermission(res, user, 'sync.manage')) return;
                const result = db.pendingOps({
                    limit: Number(rawLimit || 200),
                    cursor: Number(rawCursor || 0),
                    includePayload: view === 'payload'
                });
                if (view === 'payload') {
                    db.audit({
                        actor: user.email,
                        action: 'sync.payload.view',
                        detail: `كشف ${result.ops.length} حمولة معلّقة`,
                        meta: { count: result.ops.length, cursor: Number(rawCursor || 0), limit: Number(rawLimit || 200) }
                    });
                }
                json(res, 200, {
                    ok: true,
                    view,
                    redacted: view !== 'payload',
                    ops: result.ops,
                    hasMore: result.hasMore,
                    nextCursor: result.nextCursor
                });
                return;
            }

            if (route === 'POST /api/ops/ack') {
                // التأكيد تعديل حالة مزامنة: يتطلب sync.manage ويُدقَّق بلا كشف المفاتيح.
                if (!requirePermission(res, user, 'sync.manage')) return;
                const body = await readBody(req);
                const keys = body.keys;
                if (!Array.isArray(keys) || keys.length > 1000 || keys.some(key => typeof key !== 'string' || !key || key.length > 200)) {
                    json(res, 400, { ok: false, error: 'INVALID_KEYS', message: 'قائمة مفاتيح غير صالحة (الحد 1000)' });
                    return;
                }
                const updated = db.markPushed(keys);
                db.audit({
                    actor: user.email,
                    action: 'sync.ack',
                    detail: `${updated} عملية مؤكدة`,
                    meta: { requested: keys.length, updated }
                });
                json(res, 200, { ok: true, updated, requested: keys.length });
                return;
            }

            // ---- إدارة الأجهزة ----
            if (route === 'GET /api/devices') {
                if (!requirePermission(res, user, 'devices.view')) return;
                const limit = limitFor('devices');
                const devices = db.listDevices({ includeRevoked: true });
                const activeCount = devices.filter(item => item.status === 'active').length;
                let cloud = null;
                try { cloud = JSON.parse(db.raw.prepare('SELECT value FROM meta WHERE key = ?').get('license_cloud')?.value || 'null'); } catch { cloud = null; }
                const license = entitlements()?.ent?.license || null;
                const history = db.listAudit({ limit: 200 }).filter(entry => String(entry.action || '').startsWith('device.'));
                json(res, 200, {
                    ok: true,
                    tenantId,
                    devices,
                    currentId: device.id,
                    installationId: db.installationId(),
                    registration: cloud ? {
                        installationId: cloud.installationId || db.installationId(),
                        status: cloud.revoked === true ? 'revoked' : 'active',
                        registeredAt: cloud.device?.registeredAt || cloud.at || null,
                        lastCheckAt: cloud.at || null,
                        writeAllowed: cloud.writeAllowed !== false
                    } : null,
                    license,
                    history,
                    limit,
                    activeCount,
                    remaining: limit === null ? null : Math.max(0, limit - activeCount)
                });
                return;
            }

            if (route === 'POST /api/devices') {
                if (!requirePermission(res, user, 'devices.manage')) return;
                const body = await readBody(req);
                if (!ensureCapacity(res, 'devices', db.countDevices({ status: 'active' }), 1)) return;
                const created = db.createDevice({
                    name: body.name || 'جهاز جديد',
                    appVersion: body.appVersion || null,
                    platform: body.platform || null,
                    actor: user.email
                });
                json(res, 201, {
                    ok: true,
                    device: created.device,
                    deviceKey: created.key,
                    notice: 'المفتاح يُعرض مرة واحدة فقط — أدخله في الجهاز الجديد'
                });
                return;
            }

            if (route === 'PATCH /api/devices') {
                if (!requirePermission(res, user, 'devices.manage')) return;
                const body = await readBody(req);
                const target = db.getDevice(body.id);
                if (!target) { json(res, 404, { ok: false, error: 'NOT_FOUND' }); return; }
                if (body.reactivate === true) {
                    if (target.status === 'active') {
                        json(res, 200, { ok: true, duplicate: true, device: target });
                        return;
                    }
                    if (!ensureCapacity(res, 'devices', db.countDevices({ status: 'active' }), 1)) return;
                    const reactivated = db.reactivateDevice(target.id, { actor: user.email });
                    db.audit({ actor: user.email, action: 'device.reactivate.request', detail: target.id });
                    json(res, 200, { ok: true, device: reactivated });
                    return;
                }
                if (body.revoke === true) {
                    if (target.id === device.id) {
                        forbidden(res, 'CURRENT_DEVICE', 'لا يمكنك إلغاء الجهاز الذي تستخدمه الآن');
                        return;
                    }
                    const revoked = db.revokeDevice(target.id, { actor: user.email, reason: body.reason || '' });
                    json(res, 200, { ok: true, device: revoked });
                    return;
                }
                if (body.name) {
                    const renamed = db.renameDevice(target.id, { name: body.name, actor: user.email });
                    json(res, 200, { ok: true, device: renamed });
                    return;
                }
                json(res, 400, { ok: false, error: 'INVALID_INPUT', message: 'لا يوجد تغيير مطلوب' });
                return;
            }

            if (route === 'POST /api/devices/rotate') {
                if (!requirePermission(res, user, 'devices.manage')) return;
                const rotated = db.rotateDeviceKey(device.id, { actor: user.email });
                // رمز جديد لنفس المستخدم/الجهاز حتى لا تنقطع جلسته بعد التدوير
                const renewed = issueToken({
                    uid: user.id, secret: db.serviceSecret(),
                    deviceId: device.id, epoch: db.sessionEpoch(user.id),
                    deviceEpoch: rotated.device.keyEpoch
                });
                json(res, 200, {
                    ok: true,
                    device: rotated.device,
                    deviceKey: rotated.key,
                    token: renewed.token,
                    expiresAt: renewed.expiresAt,
                    notice: 'المفتاح الجديد يُعرض مرة واحدة — حدّث إعداد الجهاز فوراً'
                });
                return;
            }

            // ---- المستخدمون (على السيرفر فقط) ----
            if (route === 'GET /api/users') {
                if (!requirePermission(res, user, 'staff.view')) return;
                json(res, 200, { ok: true, users: db.listUsers() });
                return;
            }

            if (route === 'POST /api/users') {
                if (!requirePermission(res, user, 'staff.manage')) return;
                const body = await readBody(req);
                if (!ensureCapacity(res, 'users', db.listUsers().length, 1)) return;
                if (!isTenantRole(body.role)) {
                    json(res, 400, { ok: false, error: 'INVALID_ROLE', message: 'دور غير معروف' });
                    return;
                }
                if (body.role === 'owner' && !(user.permissions || []).includes('*')) {
                    forbidden(res, 'FORBIDDEN', 'إنشاء مالك جديد يتطلب صلاحية المالك');
                    return;
                }
                const explicit = Array.isArray(body.permissions) ? body.permissions : null;
                const permissions = permissionsForRole(body.role, explicit);
                const knownBranches = (currentKitchenState().branches || []).map(branch => String(branch.id));
                const branchScope = cleanBranchScopeInput(body.branchIds, knownBranches);
                if (!branchScope.ok) {
                    json(res, 400, { ok: false, error: branchScope.error, message: 'نطاق فروع غير صالح' });
                    return;
                }
                const { salt, hash } = await hashPassword(body.password);
                const created = db.createUser({
                    email: body.email, name: body.name || body.email,
                    role: body.role, permissions,
                    branchIds: branchScope.value === undefined ? null : branchScope.value,
                    passwordHash: hash, salt
                });
                json(res, 201, { ok: true, user: created });
                return;
            }

            if (route === 'PATCH /api/users' || route === 'POST /api/users/update') {
                if (!requirePermission(res, user, 'staff.manage')) return;
                const body = await readBody(req);
                const target = db.getUser(body.id);
                if (!target) { json(res, 404, { ok: false, error: 'NOT_FOUND' }); return; }
                if (target.role === 'owner' && !(user.permissions || []).includes('*')) {
                    forbidden(res, 'FORBIDDEN', 'تعديل المالك يتطلب صلاحية المالك');
                    return;
                }
                if (body.role && !isTenantRole(body.role)) {
                    json(res, 400, { ok: false, error: 'INVALID_ROLE' });
                    return;
                }
                const permissions = body.role
                    ? permissionsForRole(body.role, body.permissions || null)
                    : (body.permissions || undefined);
                const knownBranches = (currentKitchenState().branches || []).map(branch => String(branch.id));
                const branchScope = cleanBranchScopeInput(body.branchIds, knownBranches);
                if (!branchScope.ok) {
                    json(res, 400, { ok: false, error: branchScope.error, message: 'نطاق فروع غير صالح' });
                    return;
                }
                const updated = db.updateUser(body.id, {
                    name: body.name, role: body.role,
                    permissions, branchIds: branchScope.value, active: body.active
                });
                json(res, 200, { ok: true, user: updated });
                return;
            }

            // ---- استيراد JSON: تحقق/معاينة ثم تطبيق ذرّي بعد نسخة أمان موثقة ----
            if (route === 'POST /api/import/preview' || route === 'POST /api/import/apply') {
                if (!requirePermission(res, user, 'settings.manage')) return;
                const body = await readBody(req);
                const raw = body.json ?? body.data ?? body.import;
                if (raw == null) {
                    json(res, 400, { ok: false, error: 'IMPORT_REQUIRED', message: 'ملف الاستيراد مطلوب' });
                    return;
                }
                const text = typeof raw === 'string' ? raw : JSON.stringify(raw);
                if (new TextEncoder().encode(text).length > IMPORT_MAX_BYTES) {
                    json(res, 413, { ok: false, error: 'FILE_TOO_LARGE', message: 'حجم ملف الاستيراد كبير' });
                    return;
                }
                const currentState = stateFromDocs(db.state({ since: 0 }).docs);
                const report = validateImport(text, { currentState });
                const response = {
                    ok: report.ok,
                    dryRun: route.endsWith('/preview'),
                    schema: IMPORT_SCHEMA,
                    accepted: report.accepted,
                    plan: report.plan,
                    records: report.records,
                    errors: report.errors,
                    warnings: report.warnings,
                    skipped: report.skipped
                };
                if (!report.ok) {
                    json(res, 422, { ...response, ok: false, error: 'IMPORT_INVALID', message: 'الملف يحتوي أخطاء — لم يُكتب شيء' });
                    return;
                }
                if (route.endsWith('/preview')) {
                    json(res, 200, { ...response, ok: true });
                    return;
                }

                // التطبيق لا يبدأ أبداً بلا نسخة أمان موجودة وسليمة.
                const backupName = String(body.backupName || '').trim();
                const backup = backupName ? db.listBackups().find(item => item.name === backupName) : null;
                if (!backup) {
                    json(res, 400, { ok: false, error: 'BACKUP_REQUIRED', message: 'نسخة أمان SQLite موثقة مطلوبة قبل التطبيق' });
                    return;
                }
                const verdict = db.verifyBackup(backup.file);
                if (!verdict.ok) {
                    json(res, 409, { ok: false, error: 'BACKUP_NOT_VERIFIED', message: 'نسخة الأمان غير سليمة — لم يُكتب شيء', integrity: verdict.integrity });
                    return;
                }

                const key = `import:${sha256(text)}`;
                const prepared = report.ops.map(op => {
                    const existing = op.type === 'set' ? db.getDoc(op.store, op.id) : null;
                    return { ...op, baseVersion: existing ? existing.version : null };
                });
                let committed;
                try {
                    committed = db.applyCommit({ idempotencyKey: key, actor: user.email, ops: prepared, atomic: true });
                } catch (error) {
                    const status = error?.status || 500;
                    json(res, status, { ok: false, error: error?.code || 'IMPORT_FAILED', message: error?.message || 'تعذر تطبيق الاستيراد' });
                    return;
                }
                if (committed.conflicts?.length) {
                    json(res, 409, { ok: false, error: 'CONFLICT', message: 'تغيّرت البيانات أثناء الاستيراد — أعد المعاينة', conflicts: committed.conflicts });
                    return;
                }
                db.audit({
                    actor: user.email,
                    action: 'import.apply',
                    detail: `${backupName} • +${report.plan.additions} ~${report.plan.updates} =${report.plan.unchanged}`,
                    meta: { backup: backupName, checksum: verdict.checksum, records: report.records }
                });
                json(res, 200, {
                    ...response,
                    ok: true,
                    applied: true,
                    duplicate: Boolean(committed.duplicate),
                    backup: { name: backupName, checksum: verdict.checksum, integrity: verdict.integrity }
                });
                return;
            }

            if (route === 'POST /api/backup') {
                if (!requirePermission(res, user, 'settings.manage')) return;
                const body = await readBody(req);
                const encrypt = body.encrypt === true;
                const secret = process.env.LAMSA_BACKUP_KEY || null;
                if (encrypt && !secret) {
                    json(res, 503, { ok: false, error: 'BACKUP_KEY_MISSING', message: 'LAMSA_BACKUP_KEY غير مهيأ على الخدمة' });
                    return;
                }
                const retentionKeep = body.retentionKeep == null ? null : Number(body.retentionKeep);
                if (retentionKeep != null && (!Number.isInteger(retentionKeep) || retentionKeep < 1 || retentionKeep > 365)) {
                    json(res, 400, { ok: false, error: 'INVALID_RETENTION', message: 'الاحتفاظ بين 1 و365 نسخة' });
                    return;
                }
                const backup = await db.createBackup({ encrypt, secret, retentionKeep });
                json(res, 200, { ok: true, backup });
                return;
            }

            if (route === 'GET /api/backups/download') {
                if (!requirePermission(res, user, 'settings.manage')) return;
                const name = String(url.searchParams.get('name') || '').trim();
                if (!/^[A-Za-z0-9._-]{1,160}\.(db|enc)$/.test(name)) {
                    json(res, 400, { ok: false, error: 'INVALID_BACKUP_NAME', message: 'اسم النسخة غير صالح' });
                    return;
                }
                const entry = [...db.listBackups(), ...db.listEncryptedBackups()].find(item => item.name === name);
                if (!entry) {
                    json(res, 404, { ok: false, error: 'BACKUP_NOT_FOUND', message: 'النسخة غير موجودة' });
                    return;
                }
                let payload;
                try { payload = readFileSync(entry.file); }
                catch { json(res, 500, { ok: false, error: 'BACKUP_READ_FAILED', message: 'تعذر قراءة النسخة' }); return; }
                db.audit({ actor: user.email, action: 'backup.download', detail: name });
                res.writeHead(200, {
                    'content-type': 'application/octet-stream',
                    'content-length': payload.length,
                    'content-disposition': `attachment; filename="${name}"`,
                    'cache-control': 'no-store'
                });
                res.end(payload);
                return;
            }

            if (route === 'GET /api/backups') {
                if (!requirePermission(res, user, 'settings.view')) return;
                const cloudAgent = createBackupAgent({
                    db,
                    endpoint: process.env.LAMSA_CLOUD_BACKUP_URL || null,
                    secret: process.env.LAMSA_BACKUP_UPLOAD_SECRET || null
                });
                json(res, 200, {
                    ok: true,
                    backups: db.listBackups(),
                    encrypted: db.listEncryptedBackups(),
                    cloud: {
                        enabled: cloudBackupEnabled(),
                        configured: cloudBackupEnabled() && cloudAgent.configured,
                        last: cloudBackupEnabled() ? cloudAgent.last() : null
                    }
                });
                return;
            }

            if (route === 'POST /api/backups/upload') {
                if (!requirePermission(res, user, 'settings.manage')) return;
                if (!cloudBackupEnabled()) {
                    json(res, 410, { ok: false, error: 'CLOUD_BACKUP_DISABLED', message: 'النسخ السحابي لبيانات المطعم معطّل — استخدم نسخة محلية' });
                    return;
                }
                const body = await readBody(req);
                if (body.queue === true) {
                    const queued = outbox.enqueue('backup.upload', { name: String(body.name || '').trim() || null }, {
                        idempotencyKey: body.idempotencyKey ? String(body.idempotencyKey).slice(0, 160) : null,
                        actor: user.email
                    });
                    json(res, 202, { ok: true, queued: true, job: queued.job, duplicate: queued.duplicate });
                    return;
                }
                const agent = createBackupAgent({
                    db,
                    endpoint: process.env.LAMSA_CLOUD_BACKUP_URL || null,
                    secret: process.env.LAMSA_BACKUP_UPLOAD_SECRET || null
                });
                if (!agent.configured) {
                    json(res, 503, { ok: false, error: 'CLOUD_BACKUP_NOT_CONFIGURED', message: 'LAMSA_CLOUD_BACKUP_URL/SECRET غير مهيأين' });
                    return;
                }
                try {
                    const uploaded = await agent.upload(String(body.name || '').trim());
                    json(res, 200, { ok: true, uploaded });
                } catch (error) {
                    json(res, error?.status || 502, { ok: false, error: error?.code || 'CLOUD_BACKUP_FAILED', message: error?.message || 'فشل الرفع' });
                }
                return;
            }

            if (route === 'POST /api/backups/download') {
                if (!requirePermission(res, user, 'settings.manage')) return;
                if (!cloudBackupEnabled()) {
                    json(res, 410, { ok: false, error: 'CLOUD_BACKUP_DISABLED', message: 'تنزيل النسخ السحابي معطّل — استخدم نسخة محلية' });
                    return;
                }
                const body = await readBody(req);
                const name = String(body.name || '').trim();
                if (!/^[A-Za-z0-9._-]{1,160}\.enc$/.test(name)) {
                    json(res, 400, { ok: false, error: 'INVALID_BACKUP_NAME' });
                    return;
                }
                const agent = createBackupAgent({
                    db,
                    endpoint: process.env.LAMSA_CLOUD_BACKUP_URL || null,
                    secret: process.env.LAMSA_BACKUP_UPLOAD_SECRET || null
                });
                if (!agent.configured) {
                    json(res, 503, { ok: false, error: 'CLOUD_BACKUP_NOT_CONFIGURED', message: 'LAMSA_CLOUD_BACKUP_URL/SECRET غير مهيأين' });
                    return;
                }
                try {
                    const downloaded = await agent.download(name);
                    if (body.restore !== true) {
                        json(res, 200, { ok: true, downloaded });
                        return;
                    }
                    const secret = process.env.LAMSA_BACKUP_KEY || null;
                    if (!secret) {
                        json(res, 503, { ok: false, error: 'BACKUP_KEY_MISSING', message: 'LAMSA_BACKUP_KEY غير مهيأ على الخدمة', downloaded });
                        return;
                    }
                    const safety = await db.createBackup({ prefix: 'safety-' });
                    db = db.restoreEncrypted(downloaded.file, { secret });
                    rebindAfterRestore();
                    json(res, 200, {
                        ok: true,
                        restored: name,
                        downloaded,
                        safety,
                        cursor: db.stats().cursor,
                        integrity: db.restoreInfo?.integrity || 'ok',
                        checksum: db.restoreInfo?.checksum || null
                    });
                } catch (error) {
                    json(res, error?.status || 502, { ok: false, error: error?.code || 'CLOUD_BACKUP_DOWNLOAD_FAILED', message: error?.message || 'فشل التنزيل' });
                }
                return;
            }

            if (route === 'POST /api/backups/verify') {
                if (!requirePermission(res, user, 'settings.view')) return;
                const body = await readBody(req);
                const encrypted = body.encrypted === true;
                const backups = encrypted ? db.listEncryptedBackups() : db.listBackups();
                const target = backups.find(b => b.name === body.name) || backups.find(b => b.file === body.file);
                if (!target) { json(res, 404, { ok: false, error: 'BACKUP_NOT_FOUND', message: 'النسخة غير موجودة' }); return; }
                const secret = process.env.LAMSA_BACKUP_KEY || null;
                if (encrypted && !secret) {
                    json(res, 503, { ok: false, error: 'BACKUP_KEY_MISSING', message: 'LAMSA_BACKUP_KEY غير مهيأ على الخدمة' });
                    return;
                }
                try {
                    const verdict = encrypted
                        ? db.verifyEncryptedBackup(target.file, { secret })
                        : db.verifyBackup(target.file);
                    db.audit({ actor: user.email, action: 'backup.verify', detail: `${target.name}${encrypted ? ' • encrypted' : ''}` });
                    json(res, 200, { ok: true, ...verdict });
                } catch (error) {
                    json(res, error?.status || 400, { ok: false, error: error?.code || 'BACKUP_VERIFY_FAILED', message: error?.message || 'تعذر التحقق من النسخة' });
                }
                return;
            }

            if (route === 'POST /api/restore') {
                if (!requirePermission(res, user, 'settings.manage')) return;
                const body = await readBody(req);
                const encrypted = body.encrypted === true;
                const backups = encrypted ? db.listEncryptedBackups() : db.listBackups();
                const target = backups.find(b => b.name === body.name) || backups.find(b => b.file === body.file);
                if (!target) { json(res, 404, { ok: false, error: 'BACKUP_NOT_FOUND' }); return; }
                const secret = process.env.LAMSA_BACKUP_KEY || null;
                if (encrypted && !secret) {
                    json(res, 503, { ok: false, error: 'BACKUP_KEY_MISSING', message: 'LAMSA_BACKUP_KEY غير مهيأ على الخدمة' });
                    return;
                }
                // نسخة أمان للحالة الحالية قبل أي استبدال — لا استعادة بلا طريق رجوع
                const safety = await db.createBackup({ prefix: 'safety-' });
                db = encrypted ? db.restoreEncrypted(target.file, { secret }) : db.restore(target.file);
                rebindAfterRestore();
                json(res, 200, {
                    ok: true,
                    restored: target.name,
                    encrypted,
                    cursor: db.stats().cursor,
                    integrity: db.restoreInfo?.integrity || 'ok',
                    checksum: db.restoreInfo?.checksum || null,
                    safety
                });
                return;
            }

            json(res, 404, { ok: false, error: 'NOT_FOUND', route });
        } catch (err) {
            const status = err?.status || 500;
            logger.error?.('[lamsa] طلب فاشل', route, err?.message);
            if (!res.headersSent) {
                const code = err?.code || (status === 413 ? 'PAYLOAD_TOO_LARGE'
                    : status === 400 ? 'BAD_REQUEST'
                    : status === 500 ? 'INTERNAL' : 'BAD_REQUEST');
                json(res, status, { ok: false, error: code, message: status === 500 ? 'خطأ داخلي' : (err?.message || 'خطأ') });
            } else {
                try { res.end(); } catch { /* ignore */ }
            }
        }
    };

    const server = tls
        ? https.createServer(tls, requestHandler)
        : http.createServer(requestHandler);

    function listen({ port = 8787, host = '127.0.0.1', allowInsecureNetwork: allowInsecure = insecureNetworkAllowed } = {}) {
        if (!isLoopbackBind(host) && !tls && !allowInsecure) {
            return Promise.reject(new Error(
                'الاستماع على الشبكة بدون TLS ممنوع. استخدم --tls-cert/--tls-key، أو 127.0.0.1، '
                + 'أو --allow-insecure-network للتطوير فقط.'
            ));
        }
        return new Promise((resolve, reject) => {
            server.once('error', reject);
            server.listen(port, host, () => {
                const address = server.address();
                const protocol = tls ? 'https' : 'http';
                if (autoStartDelivery) {
                    try { getDeliveryWorker().start(); } catch (error) { logger.warn?.('[orders] worker start failed', error?.message); }
                }
                if (autoStartOutbox) {
                    try { outbox.start({ handlers: outboxHandlers() }); } catch (error) { logger.warn?.('[outbox] worker start failed', error?.message); }
                    if (autoLicenseAgent) { try { getLicenseAgent().schedule(outbox); } catch (error) { logger.warn?.('[license] worker start failed', error?.message); } }
                }
                resolve({ port: address.port, host: address.address, protocol, secure: Boolean(tls) });
            });
        });
    }

    function reloadTls(nextTls) {
        if (!tls || !nextTls?.cert || !nextTls?.key) throw new Error('لا يمكن تجديد TLS بدون شهادة ومفتاح');
        server.setSecureContext({ cert: nextTls.cert, key: nextTls.key });
        return true;
    }

    /**
     * تحديث هوية CA حياً بعد تدوير الشهادة. لا تُستدعى إلا من المضيف
     * المحلي بعد توليد CA جديد؛ الأجهزة القديمة يجب أن تعيد الإقران.
     */
    function caKeyFingerprint() {
        return typeof caPublicKeyDer === 'string' && caPublicKeyDer
            ? crypto.createHash('sha256').update(Buffer.from(caPublicKeyDer, 'base64')).digest('hex')
            : null;
    }

    function updateIdentity(next = {}) {
        if (Object.prototype.hasOwnProperty.call(next, 'localCaPem')) localCaPem = next.localCaPem;
        if (Object.prototype.hasOwnProperty.call(next, 'localCaFingerprint')) localCaFingerprint = next.localCaFingerprint;
        if (Object.prototype.hasOwnProperty.call(next, 'tlsFingerprint')) tlsFingerprint = next.tlsFingerprint;
        if (Object.prototype.hasOwnProperty.call(next, 'caPublicKeyDer')) caPublicKeyDer = next.caPublicKeyDer;
        if (Object.prototype.hasOwnProperty.call(next, 'identitySigner')) identitySigner = next.identitySigner;
        return { caFingerprint: localCaFingerprint, caKeyFingerprint: caKeyFingerprint(), tlsFingerprint };
    }

    function close() {
        return new Promise(resolve => {
            try { deliveryWorker?.stop(); } catch { /* ignore */ }
            try { printWorker?.stop(); } catch { /* ignore */ }
            try { outbox.stop(); } catch { /* ignore */ }
            server.close(() => { try { db.close(); } catch { /* ignore */ } resolve(); });
        });
    }

    return {
        server, listen, close, reloadTls, updateIdentity, db: () => db, dataDir, tenantId,
        deliveryWorker: getDeliveryWorker,
        outbox: () => outbox,
        licenseAgent: getLicenseAgent,
        printQueue: () => printQueue,
        printWorker: () => printWorker,
        eventLog: () => eventLog,
        platformRoles: PLATFORM_ROLES, tenantRoles: TENANT_ROLES,
        allowedOrigins: allowedOriginsList,
        secure: Boolean(tls)
    };
}

function credentialEmail(credentials) {
    return credentials?.email || 'unknown';
}

// ---------------- تشغيل مباشر ----------------
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
    const args = process.argv.slice(2);
    const getArg = (name, fallback) => {
        const index = args.indexOf(`--${name}`);
        return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
    };
    const tenantId = getArg('tenant', process.env.TENANT_ID);
    const dataDir = path.resolve(getArg('data', process.env.DATA_DIR || './platform-service/data'));
    const port = Number(getArg('port', process.env.PORT || 8787));
    const host = getArg('host', process.env.HOST || '127.0.0.1');
    const allowedOrigins = getArg('origins', process.env.ALLOWED_ORIGINS || '');
    const allowedHosts = getArg('hosts', process.env.ALLOWED_HOSTS || '');
    const allowInsecure = args.includes('--allow-insecure-network') || process.env.ALLOW_INSECURE_NETWORK === '1';
    let publicKey = null;
    const keyPath = getArg('public-key', process.env.PLATFORM_PUBLIC_KEY_FILE);
    if (keyPath) publicKey = readFileSync(path.resolve(keyPath), 'utf8');
    let tls = null;
    const certPath = getArg('tls-cert', process.env.TLS_CERT_FILE);
    const tlsKeyPath = getArg('tls-key', process.env.TLS_KEY_FILE);
    if (Boolean(certPath) !== Boolean(tlsKeyPath)) {
        console.error('يجب توفير --tls-cert و --tls-key معاً');
        process.exit(1);
    }
    if (certPath && tlsKeyPath) {
        tls = { cert: readFileSync(path.resolve(certPath), 'utf8'), key: readFileSync(path.resolve(tlsKeyPath), 'utf8') };
    }
    if (!tenantId) {
        console.error('مطلوب: --tenant <slug>  (معرّف المطعم)');
        process.exit(1);
    }
    if (!isLoopbackBind(host) && !tls && !allowInsecure) {
        console.error('رفض التشغيل: الاستماع على الشبكة بدون TLS يسمح باعتراض المفاتيح والجلسات.');
        console.error('استخدم: --tls-cert <cert.pem> --tls-key <key.pem>  (انظر platform-service/make-cert.mjs)');
        process.exit(1);
    }
    let service;
    try {
        service = createLocalService({
            tenantId, dataDir, deviceKey: process.env.DEVICE_KEY || null,
            allowedOrigins, allowedHosts, platformPublicKey: publicKey,
            tls, allowInsecureNetwork: allowInsecure,
            allowUnsignedConfig: args.includes('--allow-unsigned-config') || process.env.ALLOW_UNSIGNED_CONFIG === '1',
            requireConfig: process.env.ALLOW_UNPROVISIONED !== '1'
        });
    } catch (error) {
        console.error(`تعذّر تشغيل الخدمة: ${error.message}`);
        process.exit(1);
    }
    const address = await service.listen({ port, host });
    const protocol = address.secure ? 'https' : 'http';
    const shownHost = isLoopbackBind(host) ? host : (lanAddress() || '<عنوان-الجهاز>');
    console.log(`\nLamsa local service — ${tenantId}`);
    console.log(`  ${protocol}://${shownHost}:${address.port}/ops/   ← لوحة التشغيل (نفس الأصل، بلا Mixed Content)`);
    console.log(`  ${protocol}://${shownHost}:${address.port}/health`);
    console.log(`  data: ${dataDir}`);
    console.log(`  الأجهزة: ${service.db().listDevices().filter(d => d.status === 'active').length} فعّال`);
    console.log(`  الترخيص: ${service.db().getConfig() ? 'مطبّق' : 'بانتظار إعداد موقّع من المنصة'}`);
    if (!tls) console.log('  تحذير: بلا TLS — مقبول على هذا الجهاز فقط (127.0.0.1).');
    if (!allowedOrigins) console.log('  CORS: لا أصول خارجية مسموحة (الأفضل). أضف --origins عند الحاجة فقط.');
    console.log('');
    const shutdown = async () => { await service.close(); process.exit(0); };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
}
