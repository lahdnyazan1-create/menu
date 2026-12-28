// ============================================================
//  بيانات المنشأة والعميل — تطبيع وتحقق نقي (بلا Firebase/SQLite)
//  يُستخدم من خدمة المطعم المحلية قبل أي كتابة.
// ============================================================

const MAX = {
    name: 120,
    nameEn: 120,
    tagline: 200,
    city: 80,
    phone: 40,
    phone2: 40,
    email: 160,
    address: 240,
    taxNumber: 40,
    logo: 40000,
    headerImage: 40000,
    loadingIcon: 40000,
    whatsapp: 40,
    mapsUrl: 800,
    social: 800,
    currency: 8
};

const URL_FIELDS = ['logo', 'headerImage', 'loadingIcon', 'mapsUrl', 'instagram', 'facebook', 'tiktok', 'telegram', 'snapchat'];
const TEXT_FIELDS = ['name', 'nameEn', 'tagline', 'city', 'phone', 'phone2', 'email', 'address', 'taxNumber', 'whatsapp', 'currency'];
const TENANT_FIELDS = [...TEXT_FIELDS, ...URL_FIELDS, 'active'];

function bad(message, code = 'INVALID_PROFILE') {
    return Object.assign(new Error(message), { status: 400, code });
}

function text(value, max) {
    return String(value == null ? '' : value).trim().slice(0, max);
}

function digits(value) {
    return String(value == null ? '' : value).replace(/[^\d+]/g, '').slice(0, 40);
}

function safeUrl(value, field) {
    const raw = text(value, MAX[field] || 800);
    if (!raw) return '';
    if (/^https?:\/\//i.test(raw)) return raw;
    if (raw.startsWith('/') && !raw.startsWith('//')) return raw;
    if (/^data:image\/(png|jpe?g|webp);base64,[A-Za-z0-9+/=]+$/i.test(raw) && raw.length <= (MAX[field] || 800)) return raw;
    throw bad(`حقل ${field} يجب أن يكون رابطاً يبدأ بـ http(s):// أو /`);
}

function safeEmail(value) {
    const raw = text(value, MAX.email).toLowerCase();
    if (!raw) return '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(raw)) throw bad('البريد الإلكتروني غير صالح');
    return raw;
}

function safeDate(value) {
    const raw = text(value, 10);
    if (!raw) return '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) throw bad('تاريخ الميلاد يجب أن يكون YYYY-MM-DD');
    const at = new Date(`${raw}T00:00:00Z`);
    if (Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== raw) throw bad('تاريخ الميلاد غير صالح');
    return raw;
}

/** دمج حقول الملف التعريفي المسموحة فقط مع الوثيقة الحالية. */
export function normalizeTenantPatch(patch = {}, current = {}) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw bad('بيانات المنشأة غير صالحة');
    const next = { ...(current || {}) };
    for (const field of TENANT_FIELDS) {
        if (!(field in patch)) continue;
        const value = patch[field];
        if (field === 'active') {
            next.active = value !== false;
            continue;
        }
        if (field === 'email') { next.email = safeEmail(value); continue; }
        if (URL_FIELDS.includes(field)) { next[field] = safeUrl(value, field); continue; }
        if (field === 'phone' || field === 'phone2' || field === 'whatsapp') {
            next[field] = digits(value);
            continue;
        }
        next[field] = text(value, MAX[field] || 120);
    }
    if ('name' in patch && text(next.name, MAX.name).length < 2) throw bad('اسم المنشأة مطلوب (حرفان على الأقل)');
    if (!text(next.name, MAX.name)) throw bad('اسم المنشأة مطلوب');
    return next;
}

const CUSTOMER_FIELDS = ['name', 'phone', 'email', 'birthday', 'notes', 'address', 'tags', 'creditLimit', 'paymentTermsDays'];

function clampMinor(value) {
    const num = Number(value);
    if (value === undefined || value === null || value === '' || !Number.isFinite(num)) return 0;
    return Math.max(0, Math.min(1_000_000_000, Math.round(num)));
}

/** تطبيع عميل جديد أو تعديل عميل موجود. */
export function normalizeCustomerInput(input = {}, existing = null, { id = null, now = new Date() } = {}) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw bad('بيانات العميل غير صالحة', 'INVALID_CUSTOMER');
    const current = existing || {};
    const name = 'name' in input ? text(input.name, 120) : text(current.name, 120);
    if (name.length < 2) throw bad('اسم العميل مطلوب (حرفان على الأقل)', 'CUSTOMER_NAME_REQUIRED');
    const phone = 'phone' in input ? digits(input.phone) : digits(current.phone);
    if (phone && phone.replace(/\D/g, '').length < 7) throw bad('رقم هاتف العميل غير صالح', 'CUSTOMER_PHONE_INVALID');
    const email = 'email' in input ? safeEmail(input.email) : (current.email || '');
    const birthday = 'birthday' in input ? safeDate(input.birthday) : (current.birthday || '');
    const notes = 'notes' in input ? text(input.notes, 500) : text(current.notes, 500);
    const address = 'address' in input ? text(input.address, 240) : text(current.address, 240);
    const tags = 'tags' in input && Array.isArray(input.tags)
        ? [...new Set(input.tags.map(tag => text(tag, 24)).filter(Boolean))].slice(0, 10)
        : (Array.isArray(current.tags) ? current.tags.slice(0, 10) : []);
    const creditLimit = clampMinor('creditLimit' in input ? input.creditLimit : current.creditLimit);
    const termsRaw = 'paymentTermsDays' in input ? input.paymentTermsDays : current.paymentTermsDays;
    const paymentTermsDays = termsRaw === undefined || termsRaw === null || termsRaw === ''
        ? 30
        : Math.max(0, Math.min(365, Math.round(Number(termsRaw) || 0)));

    return {
        ...current,
        id: current.id || id || input.id || null,
        name,
        phone,
        email,
        birthday,
        notes,
        address,
        tags,
        creditLimit,
        paymentTermsDays,
        creditBalance: Math.max(0, Math.round(Number(current.creditBalance) || 0)),
        points: Number(current.points) || 0,
        totalSpend: Number(current.totalSpend) || 0,
        visits: Number(current.visits) || 0,
        ordersCount: Number(current.ordersCount) || 0,
        tier: current.tier || 'bronze',
        active: current.active !== false,
        createdAt: current.createdAt || now.toISOString(),
        updatedAt: now.toISOString()
    };
}

export const TENANT_PROFILE_FIELDS = Object.freeze(TENANT_FIELDS);
export const CUSTOMER_PROFILE_FIELDS = Object.freeze(CUSTOMER_FIELDS);

const SETTINGS_NUMBER_LIMITS = {
    vatRate: [0, 30],
    roundTo: [0, 10000],
    serviceChargePct: [0, 30],
    leadTimeDays: [0, 60],
    safetyDays: [0, 30],
    pointsPerCurrency: [0, 1000],
    pointsPerCurrencyValue: [1, 10000],
    minRedeemPoints: [0, 1000000],
    maxRedeemPctOfBill: [0, 100],
    expiryDays: [0, 3650],
    referralPoints: [0, 1000000],
    welcomePoints: [0, 1000000],
    birthdayRewardPoints: [0, 1000000],
    birthdayRewardWindowDays: [0, 60],
    copies: [1, 5],
    paperWidth: [40, 120],
    openingFloat: [0, 10000000]
};

function boundedNumber(value, key) {
    const num = Number(value);
    if (!Number.isFinite(num)) throw bad(`قيمة ${key} غير صالحة`, 'INVALID_SETTINGS');
    const [min, max] = SETTINGS_NUMBER_LIMITS[key] || [-1e12, 1e12];
    if (num < min || num > max) throw bad(`قيمة ${key} خارج النطاق المسموح`, 'INVALID_SETTINGS');
    return num;
}

function bool(value) {
    return value === true || value === 'true' || value === 1 || value === '1';
}

function mergeSection(current, patch, allowed, numeric = []) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw bad('إعدادات غير صالحة', 'INVALID_SETTINGS');
    const next = { ...(current || {}) };
    for (const key of allowed) {
        if (!(key in patch)) continue;
        if (numeric.includes(key)) next[key] = boundedNumber(patch[key], key);
        else if (['autoPrint', 'showVat', 'showLogo', 'showQr', 'enabled', 'negativeStockAllowed', 'birthdayRewardEnabled', 'requireOpen', 'autoOpen'].includes(key)) next[key] = bool(patch[key]);
        else next[key] = text(patch[key], 500);
    }
    return next;
}

/** دمج إعدادات النظام المسموحة فقط (ضرائب، إيصال، فاتورة، ولاء، مخزون). */
export function normalizeSettingsPatch(patch = {}, current = {}) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw bad('إعدادات غير صالحة', 'INVALID_SETTINGS');
    const next = { ...(current || {}) };
    if ('currency' in patch) next.currency = text(patch.currency, 8) || 'ILS';
    if ('taxMode' in patch) {
        const mode = text(patch.taxMode, 20);
        if (!['inclusive', 'exclusive'].includes(mode)) throw bad('طريقة الضريبة غير صالحة', 'INVALID_SETTINGS');
        next.taxMode = mode;
    }
    for (const key of ['vatRate', 'roundTo', 'serviceChargePct']) {
        if (key in patch) next[key] = boundedNumber(patch[key], key);
    }
    if ('receipt' in patch) next.receipt = mergeSection(next.receipt, patch.receipt, ['header', 'footer', 'copies', 'paperWidth', 'autoPrint', 'showVat', 'showLogo', 'showQr'], ['copies', 'paperWidth']);
    if ('invoice' in patch) next.invoice = mergeSection(next.invoice, patch.invoice, ['title', 'header', 'footer', 'copies', 'paperWidth', 'autoPrint', 'showVat', 'showLogo', 'showQr'], ['copies', 'paperWidth']);
    if ('inventory' in patch) next.inventory = mergeSection(next.inventory, patch.inventory, ['leadTimeDays', 'safetyDays', 'negativeStockAllowed'], ['leadTimeDays', 'safetyDays']);
    if ('shift' in patch) next.shift = mergeSection(next.shift, patch.shift, ['requireOpen', 'autoOpen', 'openingFloat'], ['openingFloat']);
    if ('loyalty' in patch) {
        next.loyalty = mergeSection(next.loyalty, patch.loyalty, [
            'enabled', 'pointsPerCurrency', 'pointsPerCurrencyValue', 'minRedeemPoints',
            'maxRedeemPctOfBill', 'expiryDays', 'referralPoints', 'welcomePoints',
            'birthdayRewardEnabled', 'birthdayRewardPoints', 'birthdayRewardWindowDays'
        ], ['pointsPerCurrency', 'pointsPerCurrencyValue', 'minRedeemPoints', 'maxRedeemPctOfBill', 'expiryDays', 'referralPoints', 'welcomePoints', 'birthdayRewardPoints', 'birthdayRewardWindowDays']);
        if (Array.isArray(patch.loyalty?.tiers)) {
            next.loyalty.tiers = patch.loyalty.tiers.slice(0, 6).map(tier => ({
                id: text(tier?.id, 20) || 'tier',
                name: text(tier?.name, 40) || 'مستوى',
                minSpend: Math.max(0, Math.round(Number(tier?.minSpend) || 0)),
                multiplier: Math.max(1, Number(tier?.multiplier) || 1),
                perks: Array.isArray(tier?.perks) ? tier.perks.map(perk => text(perk, 80)).filter(Boolean).slice(0, 8) : []
            }));
        }
    }
    return next;
}

/** تطبيع بيانات فرع (إضافة/تعديل). */
export function normalizeBranchInput(input = {}, existing = null, { id = null, now = new Date() } = {}) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw bad('بيانات الفرع غير صالحة', 'INVALID_BRANCH');
    const current = existing || {};
    const name = 'name' in input ? text(input.name, 120) : text(current.name, 120);
    if (name.length < 2) throw bad('اسم الفرع مطلوب (حرفان على الأقل)', 'BRANCH_NAME_REQUIRED');
    const code = text('code' in input ? input.code : current.code, 5).toUpperCase();
    return {
        ...current,
        id: current.id || id || input.id || null,
        name,
        nameEn: text('nameEn' in input ? input.nameEn : current.nameEn, 120),
        code,
        city: text('city' in input ? input.city : current.city, 80),
        address: text('address' in input ? input.address : current.address, 240),
        phone: digits('phone' in input ? input.phone : current.phone),
        phone2: digits('phone2' in input ? input.phone2 : current.phone2),
        email: safeEmail('email' in input ? input.email : current.email),
        taxNumber: text('taxNumber' in input ? input.taxNumber : current.taxNumber, 40),
        managerId: 'managerId' in input ? (input.managerId || null) : (current.managerId || null),
        active: 'active' in input ? input.active !== false : current.active !== false,
        updatedAt: now.toISOString(),
        createdAt: current.createdAt || now.toISOString()
    };
}
