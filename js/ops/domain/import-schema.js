// ============================================================
//  Lamsa — مخطط استيراد JSON صارم ومُصدَّر بنسخة
//  ------------------------------------------------------------
//  الاستيراد مخصص للبيانات الأساسية التشغيلية فقط. لا يقرأ ولا
//  يكتب المبيعات/القيود/الترخيص/الأجهزة/الصلاحيات/البيانات المشتقة.
//  التحقق نقي بلا شبكة أو قاعدة بيانات، ويُستخدم للسيرفر والعميل.
// ============================================================

export const IMPORT_SCHEMA = 'lamsa.import';
export const IMPORT_VERSION = 2;
export const IMPORT_MAX_BYTES = 1024 * 1024;
export const IMPORT_MAX_RECORDS = 2000; // يطابق حد دفعة applyCommit الذرّية
export const IMPORT_MAX_STORE_RECORDS = 2000;
export const IMPORT_MAX_DEPTH = 8;
export const IMPORT_MAX_STRING = 2000;
export const IMPORT_MAX_ARRAY = 500;

const ID_RE = /^[A-Za-z0-9:_\-\.]{1,120}$/;
const PRICE_MAX = 1_000_000;
const QTY_MAX = 1_000_000;
const MONEY_MAX = 100_000_000;

export const MASTER_STORES = Object.freeze({
    branches: ['id', 'name', 'address', 'phone', 'active', 'code', 'manager', 'notes', 'order'],
    categories: ['id', 'name', 'order', 'active', 'color', 'icon', 'desc'],
    products: ['id', 'name', 'cat', 'prices', 'hasSizes', 'extras', 'extraData', 'badge', 'desc', 'image', 'active', 'soldOut', 'sku', 'unit', 'order', 'hasRecipe', 'recipeUpdatedAt', 'station'],
    items: ['id', 'name', 'unit', 'unitCost', 'reorderPoint', 'parLevel', 'active', 'sku', 'notes'],
    recipes: ['productId', 'lines', 'packagingItemId', 'packagingQty', 'yieldQty', 'laborMinutes', 'laborRatePerHour', 'overheadPct', 'targetMarginPct', 'updatedAt'],
    diningZones: ['id', 'branchId', 'name', 'color', 'order', 'active'],
    diningTables: ['id', 'branchId', 'zoneId', 'number', 'name', 'capacity', 'shape', 'x', 'y', 'w', 'h', 'status', 'active'],
    suppliers: ['id', 'name', 'phone', 'email', 'address', 'contact', 'notes', 'active'],
    customers: ['id', 'name', 'phone', 'email', 'address', 'birthday', 'notes', 'tags', 'active'],
    coupons: ['id', 'code', 'type', 'value', 'active', 'maxUses', 'minOrder', 'expiresAt', 'stackable'],
    drivers: ['id', 'name', 'phone', 'active', 'maxConcurrent', 'status', 'notes']
});

const ID_STORES = ['branches', 'categories', 'products', 'items', 'suppliers', 'customers', 'coupons', 'drivers', 'diningZones', 'diningTables'];
const LEGACY_IGNORED = ['sales', 'payments', 'refunds', 'journals', 'stockMoves', 'levels', 'purchaseOrders', 'deliveries', 'sessions', 'members', 'tenant', 'accounts', 'auditLog', 'counters', 'meta', 'settings', 'zones', 'domains', 'tableSessions', 'reservations', 'kitchenTickets'];
const DANGEROUS = new Set(['__proto__', 'constructor', 'prototype']);

const LIMITS = {
    name: 200, desc: 1000, notes: 1000, address: 300, phone: 40, email: 200,
    sku: 80, unit: 40, image: 800, code: 40, icon: 80, color: 40
};

function fail(errors, path, code, message) {
    errors.push({ path, code, message });
}

function isPlainObject(value) {
    return value != null && typeof value === 'object' && !Array.isArray(value);
}

function checkDangerous(value, path, errors, depth = 0) {
    if (depth > IMPORT_MAX_DEPTH) {
        fail(errors, path, 'TOO_DEEP', `التداخل يتجاوز ${IMPORT_MAX_DEPTH} مستويات`);
        return;
    }
    if (typeof value === 'string' && value.length > IMPORT_MAX_STRING) {
        fail(errors, path, 'STRING_TOO_LONG', `النص يتجاوز ${IMPORT_MAX_STRING} حرفاً`);
        return;
    }
    if (Array.isArray(value)) {
        if (value.length > IMPORT_MAX_ARRAY) {
            fail(errors, path, 'ARRAY_TOO_LONG', `المصفوفة تتجاوز ${IMPORT_MAX_ARRAY} عنصراً`);
            return;
        }
        value.forEach((entry, index) => checkDangerous(entry, `${path}[${index}]`, errors, depth + 1));
        return;
    }
    if (!isPlainObject(value)) return;
    for (const key of Object.keys(value)) {
        if (DANGEROUS.has(key)) {
            fail(errors, `${path}.${key}`, 'DANGEROUS_PROPERTY', 'خاصية غير مسموحة');
            continue;
        }
        checkDangerous(value[key], `${path}.${key}`, errors, depth + 1);
    }
}

function pick(record, fields, legacy, path, errors, warnings) {
    const out = {};
    for (const key of Object.keys(record || {})) {
        if (DANGEROUS.has(key)) {
            fail(errors, `${path}.${key}`, 'DANGEROUS_PROPERTY', 'خاصية غير مسموحة');
            continue;
        }
        if (!fields.includes(key)) {
            if (legacy) {
                warnings.push({ path: `${path}.${key}`, code: 'FIELD_IGNORED', message: 'حقل قديم غير مدعوم — تم تجاهله' });
                continue;
            }
            fail(errors, `${path}.${key}`, 'UNKNOWN_FIELD', 'حقل غير مسموح في المخطط');
            continue;
        }
        out[key] = record[key];
    }
    return out;
}

function text(value, path, errors, { required = false, max = 500 } = {}) {
    if (value == null || value === '') {
        if (required) fail(errors, path, 'REQUIRED', 'قيمة مطلوبة');
        return;
    }
    if (typeof value !== 'string') {
        fail(errors, path, 'INVALID_TYPE', 'يجب أن يكون نصاً');
        return;
    }
    if (value.trim().length === 0 && required) fail(errors, path, 'REQUIRED', 'قيمة مطلوبة');
    if (value.length > max) fail(errors, path, 'TOO_LONG', `الحد ${max} حرفاً`);
}

function number(value, path, errors, { min = 0, max = MONEY_MAX, integer = false } = {}) {
    if (value == null) return;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
        fail(errors, path, 'INVALID_NUMBER', `رقم غير صالح (${min}..${max})`);
    }
}

function boolean(value, path, errors) {
    if (value != null && typeof value !== 'boolean') fail(errors, path, 'INVALID_TYPE', 'يجب أن يكون boolean');
}

function array(value, path, errors, max = 100) {
    if (value == null) return;
    if (!Array.isArray(value)) fail(errors, path, 'INVALID_TYPE', 'يجب أن تكون مصفوفة');
    else if (value.length > max) fail(errors, path, 'TOO_MANY', `الحد ${max} عنصراً`);
}

function validateRecord(store, record, path, errors, warnings, legacy) {
    const fields = MASTER_STORES[store];
    const clean = pick(record, fields, legacy, path, errors, warnings);
    for (const key of Object.keys(clean)) {
        const value = clean[key];
        const max = LIMITS[key] || 500;
        if (['name', 'desc', 'notes', 'address', 'phone', 'email', 'sku', 'unit', 'image', 'code', 'icon', 'color', 'manager', 'contact', 'birthday', 'status', 'badge', 'updatedAt', 'recipeUpdatedAt', 'expiresAt'].includes(key)) {
            text(value, `${path}.${key}`, errors, { required: ['name', 'code'].includes(key), max });
        } else if (['active', 'hasSizes', 'soldOut', 'hasRecipe', 'stackable'].includes(key)) {
            boolean(value, `${path}.${key}`, errors);
        } else if (['order', 'unitCost', 'reorderPoint', 'parLevel', 'value', 'maxUses', 'minOrder', 'maxConcurrent', 'packagingQty', 'yieldQty', 'laborMinutes', 'laborRatePerHour', 'overheadPct', 'targetMarginPct'].includes(key)) {
            number(value, `${path}.${key}`, errors, { max: key === 'unitCost' ? MONEY_MAX : QTY_MAX, integer: ['order', 'maxUses', 'maxConcurrent'].includes(key) });
        } else if (key === 'prices') {
            if (!isPlainObject(value) || !Object.keys(value).length) {
                fail(errors, `${path}.prices`, 'INVALID_PRICES', 'الأسعار مطلوبة');
            } else {
                for (const [size, price] of Object.entries(value)) {
                    if (!size || size.length > 40) fail(errors, `${path}.prices`, 'INVALID_SIZE', 'اسم حجم غير صالح');
                    number(price, `${path}.prices.${size}`, errors, { max: PRICE_MAX });
                }
            }
        } else if (key === 'extras') {
            array(value, `${path}.extras`, errors, 100);
            (Array.isArray(value) ? value : []).forEach((extra, index) => {
                if (!isPlainObject(extra)) { fail(errors, `${path}.extras[${index}]`, 'INVALID_EXTRA', 'إضافة غير صالحة'); return; }
                text(extra.name, `${path}.extras[${index}].name`, errors, { required: true, max: 80 });
                number(extra.price, `${path}.extras[${index}].price`, errors, { max: PRICE_MAX });
                for (const keyName of Object.keys(extra)) {
                    if (!['name', 'price'].includes(keyName)) fail(errors, `${path}.extras[${index}].${keyName}`, 'UNKNOWN_FIELD', 'حقل إضافة غير مسموح');
                }
            });
        } else if (key === 'extraData') {
            if (value != null) {
                if (!isPlainObject(value)) fail(errors, `${path}.extraData`, 'INVALID_TYPE', 'extraData غير صالح');
                else {
                    text(value.name, `${path}.extraData.name`, errors, { max: 80 });
                    number(value.price, `${path}.extraData.price`, errors, { max: PRICE_MAX });
                }
            }
        } else if (key === 'tags') {
            array(value, `${path}.tags`, errors, 30);
            (Array.isArray(value) ? value : []).forEach((tag, index) => text(tag, `${path}.tags[${index}]`, errors, { max: 50 }));
        } else if (key === 'lines') {
            array(value, `${path}.lines`, errors, 200);
            (Array.isArray(value) ? value : []).forEach((line, index) => {
                if (!isPlainObject(line)) { fail(errors, `${path}.lines[${index}]`, 'INVALID_LINE', 'سطر وصفة غير صالح'); return; }
                text(line.itemId, `${path}.lines[${index}].itemId`, errors, { required: true, max: 120 });
                number(line.qty, `${path}.lines[${index}].qty`, errors, { min: 0.000001, max: QTY_MAX });
                number(line.wastePct, `${path}.lines[${index}].wastePct`, errors, { min: 0, max: 100 });
                for (const keyName of Object.keys(line)) {
                    if (!['itemId', 'qty', 'wastePct'].includes(keyName)) fail(errors, `${path}.lines[${index}].${keyName}`, 'UNKNOWN_FIELD', 'حقل سطر غير مسموح');
                }
            });
        }
    }
    return clean;
}

/** ترحيل v1 القديم: يحتفظ بالبيانات الأساسية فقط ويستبعد المالية والحساسة. */
function migrateLegacy(parsed, report) {
    const data = {};
    for (const [store, records] of Object.entries(parsed)) {
        if (MASTER_STORES[store]) {
            data[store] = (Array.isArray(records) ? records : []).map(record => {
                if (store === 'products' && record && record.prices == null && Number.isFinite(Number(record.price))) {
                    return { ...record, prices: { 'عادي': Number(record.price) } };
                }
                return record;
            });
        } else if (LEGACY_IGNORED.includes(store)) {
            report.skipped.push({ path: store, code: 'LEGACY_STORE_SKIPPED', message: 'بيانات غير قابلة للاستيراد (مالية/نظامية)' });
        } else {
            report.warnings.push({ path: store, code: 'LEGACY_STORE_IGNORED', message: 'مخزن غير معروف في ملف قديم — تم تجاهله' });
        }
    }
    return { version: 1, source: 'legacy-v1', data, legacy: true };
}

function migrate(parsed, report) {
    if (isPlainObject(parsed) && parsed.schema === IMPORT_SCHEMA) {
        if (parsed.version !== IMPORT_VERSION) {
            report.errors.push({ path: 'version', code: 'UNSUPPORTED_VERSION', message: `إصدار غير مدعوم: ${parsed.version}` });
            return null;
        }
        const allowedTop = ['schema', 'version', 'exportedAt', 'data'];
        for (const key of Object.keys(parsed)) {
            if (!allowedTop.includes(key)) report.errors.push({ path: key, code: 'UNKNOWN_FIELD', message: 'حقل غلاف غير مسموح' });
        }
        if (!isPlainObject(parsed.data)) {
            report.errors.push({ path: 'data', code: 'INVALID_DATA', message: 'بيانات الملف مفقودة' });
            return null;
        }
        return { version: IMPORT_VERSION, source: 'json-v2', data: parsed.data, legacy: false };
    }
    if (isPlainObject(parsed)) return migrateLegacy(parsed, report);
    report.errors.push({ path: '$', code: 'INVALID_ROOT', message: 'الملف يجب أن يكون كائن JSON' });
    return null;
}

export function buildExport(state = {}) {
    const data = {};
    for (const store of Object.keys(MASTER_STORES)) {
        data[store] = (state[store] || []).map(record => {
            const clean = {};
            for (const field of MASTER_STORES[store]) {
                if (record?.[field] !== undefined) clean[field] = record[field];
            }
            return clean;
        });
    }
    return { schema: IMPORT_SCHEMA, version: IMPORT_VERSION, exportedAt: new Date().toISOString(), data };
}

/**
 * تحقق كامل + خطة تغييرات. لا يكتب أي شيء.
 * currentState يُستخدم لتصنيف إضافات/تحديثات/بدون تغيير وللعلاقات.
 */
export function validateImport(input, { currentState = {}, legacy = null } = {}) {
    const report = { errors: [], warnings: [], skipped: [] };
    let parsed = input;
    if (typeof input === 'string') {
        if (new TextEncoder().encode(input).length > IMPORT_MAX_BYTES) {
            report.errors.push({ path: '$', code: 'FILE_TOO_LARGE', message: `الحد ${Math.round(IMPORT_MAX_BYTES / 1024)}KB` });
            return finish(report, [], {});
        }
        try { parsed = JSON.parse(input); } catch (error) {
            report.errors.push({ path: '$', code: 'INVALID_JSON', message: 'JSON غير صالح' });
            return finish(report, [], {});
        }
    }
    checkDangerous(parsed, '$', report.errors);
    const migrated = migrate(parsed, report);
    if (!migrated) return finish(report, [], {});
    const legacyMode = legacy === null ? migrated.legacy : legacy;

    const stores = {};
    const recordsById = new Map();
    let total = 0;
    for (const [store, records] of Object.entries(migrated.data)) {
        if (!MASTER_STORES[store]) {
            fail(report.errors, store, 'UNKNOWN_STORE', 'مخزن غير مدعوم للاستيراد');
            continue;
        }
        if (!Array.isArray(records)) {
            fail(report.errors, store, 'INVALID_STORE', 'يجب أن يكون المخزن مصفوفة');
            continue;
        }
        if (records.length > IMPORT_MAX_STORE_RECORDS) {
            fail(report.errors, store, 'TOO_MANY_RECORDS', `الحد ${IMPORT_MAX_STORE_RECORDS} سجلاً للمخزن`);
            continue;
        }
        total += records.length;
        const seen = new Set();
        stores[store] = [];
        records.forEach((record, index) => {
            const path = `${store}[${index}]`;
            if (!isPlainObject(record)) { fail(report.errors, path, 'INVALID_RECORD', 'السجل يجب أن يكون كائناً'); return; }
            const clean = validateRecord(store, record, path, report.errors, report.warnings, legacyMode);
            const idField = store === 'recipes' ? 'productId' : 'id';
            const id = clean[idField] ?? record[idField];
            if (!id || typeof id !== 'string' || !ID_RE.test(id)) {
                fail(report.errors, `${path}.${idField}`, 'INVALID_ID', 'معرّف غير صالح');
                return;
            }
            if (seen.has(id)) { fail(report.errors, `${path}.${idField}`, 'DUPLICATE_ID', 'معرّف مكرر داخل الملف'); return; }
            seen.add(id);
            if (ID_STORES.includes(store) && !clean.id) clean.id = id;
            if (store === 'recipes' && !clean.productId) clean.productId = id;
            if (store === 'products' && clean.prices == null && clean.hasSizes !== true) {
                // السعر مطلوب للأصناف غير المصنفة بحجم
                fail(report.errors, `${path}.prices`, 'REQUIRED', 'أسعار الصنف مطلوبة');
            }
            stores[store].push(clean);
        });
    }
    if (total > IMPORT_MAX_RECORDS) {
        fail(report.errors, '.', 'TOO_MANY_RECORDS', `الحد ${IMPORT_MAX_RECORDS} سجلاً`);
    }

    // العلاقات: تصنيفات المنتجات، وصفات المنتجات/الأصناف
    const categoryIds = new Set([...(currentState.categories || []).map(item => item.id), ...(stores.categories || []).map(item => item.id)]);
    const productIds = new Set([...(currentState.products || []).map(item => item.id), ...(stores.products || []).map(item => item.id)]);
    const itemIds = new Set([...(currentState.items || []).map(item => item.id), ...(stores.items || []).map(item => item.id)]);
    (stores.products || []).forEach((product, index) => {
        if (product.cat && !categoryIds.has(product.cat)) fail(report.errors, `products[${index}].cat`, 'UNKNOWN_REFERENCE', 'التصنيف غير موجود');
    });
    (stores.recipes || []).forEach((recipe, index) => {
        if (!productIds.has(recipe.productId)) fail(report.errors, `recipes[${index}].productId`, 'UNKNOWN_REFERENCE', 'المنتج غير موجود');
        for (const [lineIndex, line] of (recipe.lines || []).entries()) {
            if (!itemIds.has(line.itemId)) fail(report.errors, `recipes[${index}].lines[${lineIndex}].itemId`, 'UNKNOWN_REFERENCE', 'المادة غير موجودة');
        }
        if (recipe.packagingItemId && !itemIds.has(recipe.packagingItemId)) {
            fail(report.errors, `recipes[${index}].packagingItemId`, 'UNKNOWN_REFERENCE', 'مادة التغليف غير موجودة');
        }
    });

    const plan = { additions: 0, updates: 0, unchanged: 0, conflicts: 0 };
    const ops = [];
    for (const [store, records] of Object.entries(stores)) {
        for (const record of records) {
            const idField = store === 'recipes' ? 'productId' : 'id';
            const id = record[idField];
            const current = (currentState[store] || []).find(item => (item.id ?? item.productId) === id);
            const key = `${store}|${id}`;
            if (!current) { plan.additions += 1; ops.push({ type: 'set', store, id, payload: record, baseVersion: null }); }
            else if (JSON.stringify(current) === JSON.stringify(record)) { plan.unchanged += 1; }
            else { plan.updates += 1; ops.push({ type: 'set', store, id, payload: record, baseVersion: null }); }
            if (recordsById.has(key)) fail(report.errors, `${store}.${id}`, 'DUPLICATE_RECORD', 'سجل مكرر');
            recordsById.set(key, record);
        }
    }
    return finish(report, ops, { stores, plan, skipped: report.skipped, version: migrated.version, source: migrated.source });
}

function finish(report, ops, extra) {
    return {
        ok: report.errors.length === 0,
        errors: report.errors,
        warnings: report.warnings,
        skipped: report.skipped || [],
        accepted: ops.length,
        version: extra.version ?? null,
        source: extra.source ?? null,
        records: Object.fromEntries(Object.entries(extra.stores || {}).map(([store, list]) => [store, list.length])),
        plan: extra.plan || { additions: 0, updates: 0, unchanged: 0, conflicts: 0 },
        ops
    };
}


/** تطبيق خطة الاستيراد على حالة عرض (للعميل) — لا يُستخدم كسلطة سيرفر. */
export function applyImportOps(state = {}, ops = []) {
    const next = { ...state };
    for (const op of ops) {
        if (op.type !== 'set') continue;
        const key = op.store === 'recipes' ? 'productId' : 'id';
        const list = [...(next[op.store] || [])];
        const index = list.findIndex(record => (record.id ?? record.productId) === op.id);
        if (index >= 0) list[index] = { ...list[index], ...op.payload };
        else list.push({ ...op.payload });
        next[op.store] = list;
    }
    return next;
}
