// ============================================================
//  Lamsa Ops — بيانات تجريبية واقعية (Demo Seed)
//  تبني مطعماً كاملاً بثلاثة فروع، مخزون، وصفات، مبيعات 35 يوماً،
//  سائقين، عملاء ولاء، كوبونات، وقيود محاسبية — كل ذلك عبر نفس
//  محرك العمليات المستخدم في الإنتاج (وليس بيانات مزخرفة).
// ============================================================
import { createEmptyState, commitSale, receivePurchaseOrder, createPurchaseOrder, recordWaste, openShift, closeShift, updateDeliveryStatus, assignDelivery } from '../domain/operations.js';
import { mergeChartOfAccounts, DEFAULT_COA, ACCOUNTS } from '../domain/coa.js';
import { sequenceRef } from '../core/id.js';
import { DEFAULT_LOYALTY } from '../domain/loyalty.js';
import { eachDay, dayKey, startOfDay, addDays } from '../core/dates.js';
import { pct } from '../core/money.js';
import { newId } from '../core/id.js';

function mulberry32(seed) {
    let a = seed >>> 0;
    return function random() {
        a |= 0;
        a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const ITEMS = [
    ['itm_chicken', 'دجاج طازج (شاورما)', 'kg', 2200, 'لحوم ودواجن', 4000, 'meat', 'sup_meat'],
    ['itm_beef', 'لحم بقري مفروم', 'kg', 5400, 'لحوم ودواجن', 1500, 'meat', 'sup_meat'],
    ['itm_lamb', 'لحم غنم (مندي)', 'kg', 6800, 'لحوم ودواجن', 1200, 'meat', 'sup_meat'],
    ['itm_bread', 'خبز صاج', 'piece', 150, 'مخبوزات', 400, 'bakery', 'sup_bakery'],
    ['itm_bun', 'خبز برجر', 'piece', 220, 'مخبوزات', 300, 'bakery', 'sup_bakery'],
    ['itm_rice', 'أرز بسمتي', 'kg', 800, 'مواد جافة', 3000, 'dry', 'sup_dry'],
    ['itm_bulgur', 'برغل ناعم', 'kg', 650, 'مواد جافة', 1500, 'dry', 'sup_dry'],
    ['itm_flour', 'طحين', 'kg', 450, 'مواد جافة', 4000, 'dry', 'sup_dry'],
    ['itm_chickpeas', 'حمص حب', 'kg', 700, 'مواد جافة', 2000, 'dry', 'sup_dry'],
    ['itm_fava', 'فول مدمس', 'kg', 600, 'مواد جافة', 1500, 'dry', 'sup_dry'],
    ['itm_tahini', 'طحينة', 'kg', 2800, 'مواد جافة', 800, 'dry', 'sup_dry'],
    ['itm_oliveoil', 'زيت زيتون', 'l', 4500, 'مواد جافة', 600, 'dry', 'sup_dry'],
    ['itm_tomato', 'بندورة', 'kg', 500, 'خضار', 2000, 'fresh', 'sup_veg'],
    ['itm_cucumber', 'خيار', 'kg', 450, 'خضار', 1200, 'fresh', 'sup_veg'],
    ['itm_onion', 'بصل', 'kg', 400, 'خضار', 1500, 'fresh', 'sup_veg'],
    ['itm_potato', 'بطاطا', 'kg', 600, 'خضار', 2500, 'fresh', 'sup_veg'],
    ['itm_lettuce', 'خس', 'kg', 550, 'خضار', 900, 'fresh', 'sup_veg'],
    ['itm_pickle', 'مخلل', 'kg', 900, 'خضار', 700, 'fresh', 'sup_veg'],
    ['itm_lemon', 'ليمون', 'kg', 700, 'خضار', 800, 'fresh', 'sup_veg'],
    ['itm_parsley', 'بقدونس', 'kg', 500, 'خضار', 500, 'fresh', 'sup_veg'],
    ['itm_spices', 'بهارات مشكلة', 'kg', 3500, 'مواد جافة', 400, 'dry', 'sup_dry'],
    ['itm_salt', 'ملح', 'kg', 200, 'مواد جافة', 1000, 'dry', 'sup_dry'],
    ['itm_yogurt', 'لبن زبادي', 'kg', 1100, 'ألبان', 900, 'cold', 'sup_dairy'],
    ['itm_cheese', 'جبنة عكاوي', 'kg', 3800, 'ألبان', 700, 'cold', 'sup_dairy'],
    ['itm_coffee', 'قهوة عربية محمصة', 'kg', 5500, 'مشروبات', 500, 'dry', 'sup_dry'],
    ['itm_tea', 'شاي', 'kg', 3000, 'مشروبات', 300, 'dry', 'sup_dry'],
    ['itm_sugar', 'سكر', 'kg', 420, 'مواد جافة', 2000, 'dry', 'sup_dry'],
    ['itm_cola', 'مشروب غازي (علبة)', 'piece', 150, 'مشروبات', 600, 'dry', 'sup_dry'],
    ['itm_water', 'مياه معدنية', 'piece', 80, 'مشروبات', 800, 'dry', 'sup_dry'],
    ['itm_juice', 'عصير طازج (كأس)', 'piece', 350, 'مشروبات', 400, 'fresh', 'sup_veg'],
    ['itm_pack_box', 'علبة تغليف كبيرة', 'piece', 80, 'تغليف', 2000, 'packaging', 'sup_pack'],
    ['itm_pack_bag', 'كيس ورقي', 'piece', 35, 'تغليف', 3000, 'packaging', 'sup_pack'],
    ['itm_pack_cup', 'كوب ورقي', 'piece', 45, 'تغليف', 1500, 'packaging', 'sup_pack'],
    ['itm_ghee', 'سمنة', 'kg', 3200, 'مواد جافة', 600, 'dry', 'sup_dry'],
    ['itm_pine', 'صنوبر', 'kg', 18000, 'مواد جافة', 150, 'dry', 'sup_dry'],
    ['itm_knafeh', 'كنافة ناعمة', 'kg', 1600, 'حلويات', 800, 'cold', 'sup_dairy'],
    ['itm_honey', 'قطر/عسل', 'l', 1400, 'حلويات', 500, 'dry', 'sup_dry']
];

const PRODUCTS = [
    // [id, name, categoryId, price, popularity, recipe lines [itemId, qty], laborMin]
    ['p_shawarma', 'شاورما دجاج عربي', 'cat_sandwich', 2800, 10, [['itm_chicken', 0.22], ['itm_bread', 1], ['itm_tahini', 0.03], ['itm_potato', 0.06], ['itm_pickle', 0.02], ['itm_pack_bag', 1]], 2],
    ['p_shawarma_meal', 'وجبة شاورما مع بطاطا ومشروب', 'cat_meals', 4200, 6, [['itm_chicken', 0.24], ['itm_bread', 1], ['itm_tahini', 0.035], ['itm_potato', 0.18], ['itm_pickle', 0.03], ['itm_cola', 1], ['itm_pack_box', 1], ['itm_pack_bag', 1]], 3],
    ['p_burger', 'برجر لحم بلدي', 'cat_sandwich', 3500, 8, [['itm_beef', 0.16], ['itm_bun', 1], ['itm_cheese', 0.03], ['itm_lettuce', 0.02], ['itm_tomato', 0.03], ['itm_onion', 0.02], ['itm_pack_bag', 1]], 3],
    ['p_burger_meal', 'وجبة برجر دبل', 'cat_meals', 5200, 5, [['itm_beef', 0.28], ['itm_bun', 2], ['itm_cheese', 0.05], ['itm_potato', 0.18], ['itm_cola', 1], ['itm_pack_box', 1]], 4],
    ['p_mandi', 'مندي لحم غنم', 'cat_main', 6500, 6, [['itm_lamb', 0.32], ['itm_rice', 0.25], ['itm_spices', 0.006], ['itm_ghee', 0.02], ['itm_pine', 0.008], ['itm_yogurt', 0.05], ['itm_pack_box', 1]], 6],
    ['p_musakhan', 'مسخن فرشوح', 'cat_main', 5800, 7, [['itm_chicken', 0.35], ['itm_bread', 2], ['itm_onion', 0.12], ['itm_oliveoil', 0.03], ['itm_spices', 0.005], ['itm_pine', 0.006], ['itm_pack_box', 1]], 5],
    ['p_maqluba', 'مقلوبة دجاج', 'cat_main', 5500, 4, [['itm_chicken', 0.3], ['itm_rice', 0.22], ['itm_tomato', 0.05], ['itm_onion', 0.05], ['itm_spices', 0.005], ['itm_pack_box', 1]], 6],
    ['p_hummus', 'حمص بطحينة', 'cat_mezze', 1800, 9, [['itm_chickpeas', 0.12], ['itm_tahini', 0.03], ['itm_lemon', 0.02], ['itm_oliveoil', 0.008], ['itm_pack_box', 1]], 1],
    ['p_falafel', 'فلافل (6 حبات)', 'cat_mezze', 1500, 8, [['itm_fava', 0.1], ['itm_chickpeas', 0.04], ['itm_parsley', 0.01], ['itm_onion', 0.015], ['itm_pack_bag', 1]], 2],
    ['p_fattoush', 'فتوش', 'cat_salad', 2200, 5, [['itm_lettuce', 0.1], ['itm_tomato', 0.08], ['itm_cucumber', 0.06], ['itm_bread', 0.5], ['itm_lemon', 0.02], ['itm_oliveoil', 0.01], ['itm_pack_box', 1]], 2],
    ['p_tabbouleh', 'تبولة', 'cat_salad', 2000, 4, [['itm_parsley', 0.08], ['itm_bulgur', 0.04], ['itm_tomato', 0.06], ['itm_lemon', 0.02], ['itm_oliveoil', 0.01], ['itm_pack_box', 1]], 2],
    ['p_fries', 'بطاطا مقلية', 'cat_side', 1200, 9, [['itm_potato', 0.22], ['itm_salt', 0.003], ['itm_pack_box', 1]], 1],
    ['p_coffee', 'قهوة عربية', 'cat_hot', 800, 9, [['itm_coffee', 0.012], ['itm_sugar', 0.005], ['itm_pack_cup', 1]], 1],
    ['p_tea', 'شاي بالنعنع', 'cat_hot', 600, 8, [['itm_tea', 0.006], ['itm_sugar', 0.008], ['itm_pack_cup', 1]], 1],
    ['p_turkish', 'قهوة تركية', 'cat_hot', 900, 6, [['itm_coffee', 0.015], ['itm_sugar', 0.005], ['itm_pack_cup', 1]], 1],
    ['p_cola', 'مشروب غازي', 'cat_cold', 700, 8, [['itm_cola', 1]], 0],
    ['p_water', 'مياه معدنية 0.5ل', 'cat_cold', 400, 7, [['itm_water', 1]], 0],
    ['p_lemonade', 'ليمون بالنعنع', 'cat_cold', 1500, 7, [['itm_lemon', 0.12], ['itm_sugar', 0.03], ['itm_pack_cup', 1]], 2],
    ['p_juice', 'عصير برتقال طازج', 'cat_cold', 1800, 5, [['itm_juice', 1], ['itm_pack_cup', 1]], 1],
    ['p_knafeh', 'كنافة ناعمة', 'cat_dessert', 2200, 6, [['itm_knafeh', 0.12], ['itm_cheese', 0.05], ['itm_honey', 0.03], ['itm_pack_box', 1]], 2],
    ['p_baklava', 'بقلاوة (4 قطع)', 'cat_dessert', 1800, 4, [['itm_flour', 0.05], ['itm_ghee', 0.02], ['itm_sugar', 0.03], ['itm_pine', 0.004], ['itm_pack_box', 1]], 1]
];

const CUSTOMER_NAMES = ['أحمد خليل', 'سارة عودة', 'محمد النجار', 'ليلى حمدان', 'عمر شاهين', 'رنا قاسم', 'يوسف أبو زيد', 'هبة سالم', 'خالد مرعي', 'دينا فؤاد', 'سامي حجازي', 'نور الدين', 'ريم الخطيب', 'زياد عبد الله', 'منى درويش', 'باسل عيسى', 'أنس رشيد', 'لينا جبريل', 'طارق ناصر', 'سلمى برغوثي', 'فادي جورج', 'ميرا حداد', 'علاء الشريف', 'هاني زهران', 'غدير عواد', 'بلال صالح', 'إسراء مصطفى', 'يزن أبو حمد', 'سوسن عطا', 'رامي جابر', 'ليث صبري', 'عبير الحسن', 'محمود عرفات', 'سناء القيسي', 'علي دعاس', 'فاطمة يونس', 'سائد عمرو', 'امتنان بدر', 'نضال حربي', 'قصي معروف'];

const DRIVER_NAMES = ['أبو أحمد', 'محمود سائق', 'سامر التوصيل', 'أيمن السريع', 'نبيل الليل'];

export function buildDemoState({ days = 21, seed = 20261221, now = new Date() } = {}) {
    const rand = mulberry32(seed);
    const pick = (arr) => arr[Math.floor(rand() * arr.length)];
    const between = (min, max) => min + Math.floor(rand() * (max - min + 1));

    let state = createEmptyState({
        slug: 'dar-alsham',
        name: 'دار الشام',
        tagline: 'مأكولات شامية أصيلة',
        currency: '₪',
        plan: 'pro'
    });

    // ---------------- الإعدادات ----------------
    state.settings = {
        ...state.settings,
        currency: 'ILS',
        vatRate: 17,
        taxMode: 'inclusive',
        roundTo: 0,
        serviceChargePct: 0,
        loyalty: {
            ...DEFAULT_LOYALTY,
            pointsPerCurrency: 1,
            pointsPerCurrencyValue: 100,
            minRedeemPoints: 200,
            maxRedeemPctOfBill: 50,
            tiers: [
                { id: 'bronze', name: 'فضي', minSpend: 0, multiplier: 1, perks: ['نقطة على كل شيكل'] },
                { id: 'silver', name: 'ذهبي', minSpend: 50000, multiplier: 1.25, perks: ['نقاط ×1.25', 'هدية عيد ميلاد'] },
                { id: 'gold', name: 'بلاتيني', minSpend: 200000, multiplier: 1.5, perks: ['نقاط ×1.5', 'توصيل مجاني', 'أولوية تحضير'] }
            ]
        },
        delivery: { perOrderFlat: 300, commissionPct: 10, tipGoesToDriver: true, minutesPerKm: 4 },
        receipt: { header: 'دار الشام — رام الله', footer: 'شكراً لزيارتكم، نراكم قريباً', showVat: true }
    };

    // ---------------- الحسابات ----------------
    state.accounts = mergeChartOfAccounts(DEFAULT_COA);

    // ---------------- الفروع ----------------
    state.branches = [
        { id: 'br_main', name: 'الفرع الرئيسي — رام الله', code: 'RAM', address: 'شارع ركب، رام الله', phone: '022987654', activeDeliveries: 0, warehouse: 'main', active: true, managerId: 'mem_manager' },
        { id: 'br_balou', name: 'فرع البالوع', code: 'BLU', address: 'دوار البالوع، البيرة', phone: '022987655', warehouse: 'balou', active: true, managerId: 'mem_manager' },
        { id: 'br_nablus', name: 'فرع نابلس', code: 'NBS', address: 'شارع فيصل، نابلس', phone: '092345678', warehouse: 'nablus', active: true, managerId: 'mem_manager' }
    ];

    state.members = [
        { id: 'mem_owner', name: 'مالك المنصة', role: 'owner', branchIds: [], active: true, email: 'owner@lamsa.app' },
        { id: 'mem_manager', name: 'سامر أبو الرب', role: 'manager', branchIds: ['br_main', 'br_balou', 'br_nablus'], active: true, email: 'manager@darsh.com' },
        { id: 'mem_cashier', name: 'رهام قاسم', role: 'cashier', branchIds: ['br_main'], active: true, email: 'cashier@darsh.com' },
        { id: 'mem_accountant', name: 'مروان الحسابات', role: 'accountant', branchIds: [], active: true, email: 'acc@darsh.com' },
        { id: 'mem_chef', name: 'شيف عماد', role: 'kitchen', branchIds: ['br_main'], active: true, email: 'chef@darsh.com' },
        { id: 'mem_store', name: 'أمين المخزن', role: 'inventory', branchIds: ['br_main'], active: true, email: 'store@darsh.com' }
    ];

    // ---------------- الموردون ----------------
    state.suppliers = [
        { id: 'sup_meat', name: 'ملحمة الأمانة', phone: '0599123456', terms: '14 يوم', rating: 4.6 },
        { id: 'sup_veg', name: 'سوق الخضار المركزي', phone: '0599223344', terms: 'نقدي', rating: 4.2 },
        { id: 'sup_dry', name: 'شركة الجمل للمواد الغذائية', phone: '0598334455', terms: '30 يوم', rating: 4.8 },
        { id: 'sup_bakery', name: 'مخبز الرحمة', phone: '0598445566', terms: '7 أيام', rating: 4.4 },
        { id: 'sup_dairy', name: 'ألبان الجبل', phone: '0598556677', terms: 'نقدي', rating: 4.5 },
        { id: 'sup_pack', name: 'مؤسسة التغليف الحديث', phone: '0598667788', terms: '30 يوم', rating: 4.1 }
    ];

    // ---------------- المخزون ----------------
    // الكميات في جدول ITEMS كانت بوحدات صغيرة (غرام/مل) — نحوّلها لوحدات المخزون
    const toStockQty = (unit, qty) => (unit === 'kg' || unit === 'l') ? Math.round(qty) / 100 : Math.round(qty);
    state.items = ITEMS.map(([id, name, unit, unitCost, category, par, storage, supplierId]) => {
        const parLevel = toStockQty(unit, par);
        return {
        id, name, unit, unitCost, category, parLevel, reorderPoint: Math.max(0.5, Math.round(parLevel * 0.25 * 100) / 100),
        shelfLifeDays: storage === 'fresh' ? 5 : storage === 'meat' ? 3 : storage === 'cold' ? 10 : 180,
        storage, supplierId, sku: id.replace('itm_', '').toUpperCase(), active: true, packSize: 0, notes: ''
    };
    });

    // أرصدة افتتاحية لكل فرع (الرئيسي 60% والباقي موزع)
    const shareByBranch = { br_main: 0.6, br_balou: 0.25, br_nablus: 0.15 };
    const openingAt = addDays(now, -days);
    let openingValue = 0;
    for (const branch of state.branches) {
        for (const item of state.items) {
            const qty = Math.round(item.parLevel * shareByBranch[branch.id] * 100) / 100;
            if (qty <= 0) continue;
            state.levels.push({
                branchId: branch.id,
                itemId: item.id,
                qty,
                avgCost: item.unitCost,
                updatedAt: openingAt.toISOString()
            });
            const value = Math.round(qty * item.unitCost);
            openingValue += value;
            state.stockMoves.push({
                id: newId('mv'), itemId: item.id, branchId: branch.id, type: 'receipt',
                qty, unitCost: item.unitCost, value, refType: 'opening', refId: null,
                note: 'رصيد افتتاحي', by: 'seed', at: openingAt.toISOString(), balanceAfter: qty
            });
        }
    }
    // قيد الأرصدة الافتتاحية حتى يطابق دفتر المخزون الجرد الفعلي
    if (openingValue > 0) {
        state.counters.journal = 1;
        state.journals.push({
            id: sequenceRef('JV', 1, openingAt.getFullYear()),
            date: dayKey(openingAt),
            memo: 'أرصدة افتتاحية — مخزون أول المدة',
            lines: [
                { account: ACCOUNTS.INVENTORY, debit: openingValue, credit: 0, memo: 'مخزون افتتاحي' },
                { account: ACCOUNTS.EQUITY, debit: 0, credit: openingValue, memo: 'رأس مال افتتاحي' }
            ],
            refType: 'opening', refId: null, branchId: null,
            createdBy: 'seed', status: 'posted', createdAt: openingAt.toISOString()
        });
    }

    // ---------------- الأقسام والأصناف ----------------
    state.categories = [
        { id: 'cat_sandwich', name: 'سندويشات', order: 1 },
        { id: 'cat_meals', name: 'وجبات', order: 2 },
        { id: 'cat_main', name: 'أطباق رئيسية', order: 3 },
        { id: 'cat_mezze', name: 'مقبلات', order: 4 },
        { id: 'cat_salad', name: 'سلطات', order: 5 },
        { id: 'cat_side', name: 'أطباق جانبية', order: 6 },
        { id: 'cat_hot', name: 'مشروبات ساخنة', order: 7 },
        { id: 'cat_cold', name: 'مشروبات باردة', order: 8 },
        { id: 'cat_dessert', name: 'حلويات', order: 9 }
    ];

    const recipes = [];
    state.products = PRODUCTS.map(([id, name, cat, price, popularity, lines, laborMin]) => {
        const product = {
            id, name, cat,
            prices: { 'عادي': price / 100 },
            hasSizes: false,
            hasExtras: false,
            desc: '',
            img: '',
            popularity,
            active: true,
            createdAt: addDays(now, -90).toISOString()
        };
        recipes.push({
            productId: id,
            name,
            lines: lines.map(([itemId, qty]) => ({ itemId, qty, wastePct: 2, unit: null, note: '' })),
            yieldQty: 1,
            packagingItemId: null,
            packagingQty: 0,
            laborMinutes: laborMin,
            laborRatePerHour: 1800,
            overheadPct: 8,
            targetMarginPct: 65,
            active: true,
            updatedAt: addDays(now, -60).toISOString()
        });
        return product;
    });
    state.recipes = recipes;

    // ---------------- السائقون والمناطق ----------------
    state.zones = [
        { id: 'zone_center', name: 'رام الله المركزية', baseFee: 1000, perKm: 150, minOrder: 2000, freeAbove: 8000, etaMinutes: 25 },
        { id: 'zone_balou', name: 'البالوع / البيرة', baseFee: 1200, perKm: 180, minOrder: 2500, freeAbove: 10000, etaMinutes: 30 },
        { id: 'zone_betunia', name: 'بيتونيا / بيت لقيا', baseFee: 1500, perKm: 200, minOrder: 3000, freeAbove: 12000, etaMinutes: 40 },
        { id: 'zone_qalandia', name: 'قلنديا / كفر عقب', baseFee: 1800, perKm: 220, minOrder: 3500, freeAbove: 0, etaMinutes: 50 }
    ];

    // ---------------- صالة الطعام والطاولات ----------------
    // بيانات تشغيلية حقيقية: لكل فرع مناطق وطاولات قابلة للتخطيط والحجز.
    const diningPlan = {
        br_main: [
            { id: 'dz_main_hall', name: 'الصالة الرئيسية', color: '#c8a24a', count: 8, capacity: 4 },
            { id: 'dz_main_terrace', name: 'التراس', color: '#5b8c6d', count: 4, capacity: 2 },
            { id: 'dz_main_family', name: 'قسم العائلات', color: '#8b6bb1', count: 3, capacity: 6 }
        ],
        br_balou: [
            { id: 'dz_balou_hall', name: 'الصالة', color: '#c8a24a', count: 6, capacity: 4 },
            { id: 'dz_balou_out', name: 'الحديقة', color: '#5b8c6d', count: 4, capacity: 4 }
        ],
        br_nablus: [
            { id: 'dz_nablus_hall', name: 'الصالة', color: '#c8a24a', count: 6, capacity: 4 },
            { id: 'dz_nablus_family', name: 'العائلات', color: '#8b6bb1', count: 2, capacity: 6 }
        ]
    };
    state.diningZones = [];
    state.diningTables = [];
    let tableNo = 1;
    for (const [branchId, zones] of Object.entries(diningPlan)) {
        zones.forEach((zone, zoneIndex) => {
            state.diningZones.push({
                id: zone.id, branchId, name: zone.name, color: zone.color,
                order: zoneIndex, active: true, createdAt: addDays(now, -120).toISOString(), updatedAt: addDays(now, -120).toISOString()
            });
            for (let index = 0; index < zone.count; index += 1) {
                const columns = zone.count > 4 ? 4 : zone.count;
                state.diningTables.push({
                    id: `tbl_${branchId}_${zone.id}_${index + 1}`,
                    branchId, zoneId: zone.id,
                    number: String(tableNo++).padStart(2, '0'),
                    name: `طاولة ${zone.name} ${index + 1}`,
                    capacity: zone.capacity,
                    shape: zone.capacity > 4 ? 'rect' : index % 2 ? 'round' : 'square',
                    x: 24 + (index % columns) * 150,
                    y: 24 + Math.floor(index / columns) * 150,
                    w: zone.capacity > 4 ? 160 : 120,
                    h: zone.capacity > 4 ? 110 : 120,
                    status: index === 0 && branchId === 'br_main' ? 'dirty' : 'available',
                    active: true,
                    createdAt: addDays(now, -120).toISOString(),
                    updatedAt: addDays(now, -2).toISOString()
                });
            }
        });
    }
    // حجزات اليوم/الغد لتظهر الشاشة بعمليات حقيقية قابلة للتجربة.
    const todayKey = dayKey(now);
    const tomorrowKey = dayKey(addDays(now, 1));
    state.reservations = [
        {
            id: 'rsv_demo_1', number: 'RSV-2026-000001', branchId: 'br_main',
            tableId: 'tbl_br_main_dz_main_hall_2', tableNumber: '02',
            customerName: 'عائلة أبو الرب', phone: '0599123456', date: todayKey, time: '20:30',
            durationMinutes: 90, partySize: 4, status: 'confirmed', notes: 'قرب النافذة',
            source: 'phone', createdAt: addDays(now, -2).toISOString(), createdBy: 'mem_manager',
            history: [{ action: 'reservation.create', by: 'mem_manager', at: addDays(now, -2).toISOString() }]
        },
        {
            id: 'rsv_demo_2', number: 'RSV-2026-000002', branchId: 'br_main',
            tableId: 'tbl_br_main_dz_main_family_1', tableNumber: '13',
            customerName: 'شركة النور', phone: '0599234567', date: tomorrowKey, time: '13:00',
            durationMinutes: 120, partySize: 6, status: 'pending', notes: 'فاتورة شركة',
            source: 'whatsapp', createdAt: addDays(now, -1).toISOString(), createdBy: 'mem_manager',
            history: [{ action: 'reservation.create', by: 'mem_manager', at: addDays(now, -1).toISOString() }]
        }
    ];
    // ترقيم الحجوزات الجديد يبدأ بعد الحجوزات التجريبية، لا يعيد استخدام رقمها.
    state.counters.reservation = state.reservations.length;

    state.drivers = DRIVER_NAMES.map((name, i) => ({
        id: `drv_${i + 1}`,
        name,
        phone: `05990000${i + 10}`,
        vehicle: i % 2 === 0 ? 'دراجة نارية' : 'سيارة',
        zoneIds: [state.zones[i % 4].id, state.zones[(i + 1) % 4].id],
        status: i < 3 ? 'available' : (i === 3 ? 'busy' : 'offline'),
        active: true,
        maxConcurrent: 3,
        activeDeliveries: i === 3 ? 2 : 0,
        rating: 4 + Math.round(rand() * 10) / 10,
        cashOnHand: i < 3 ? between(2000, 9000) : 0,
        earningsPending: between(800, 4200),
        deliveriesToday: between(2, 11),
        shiftEndsAt: addDays(now, 0).toISOString(),
        commissionModel: 'flat_plus_pct',
        joinedAt: addDays(now, -between(60, 400)).toISOString()
    }));

    // ---------------- العملاء ----------------
    state.customers = CUSTOMER_NAMES.map((name, i) => {
        const visits = between(1, 28);
        const totalSpend = visits * between(1800, 7200);
        const daysAgo = between(0, 120);
        return {
            id: `cust_${i + 1}`,
            name,
            phone: `059${between(1000000, 9999999)}`,
            points: Math.round(totalSpend / 100),
            totalSpend,
            visits,
            ordersCount: visits,
            totalSaved: Math.round(totalSpend * 0.06),
            tier: totalSpend >= 200000 ? 'gold' : totalSpend >= 50000 ? 'silver' : 'bronze',
            createdAt: addDays(now, -between(30, 400)).toISOString(),
            lastVisitAt: addDays(now, -daysAgo).toISOString(),
            lastEarnAt: addDays(now, -daysAgo).toISOString(),
            source: i % 3 === 0 ? 'pos' : 'menu',
            notes: '',
            couponUses: {}
        };
    });

    // ---------------- كوبونات ----------------
    state.coupons = [
        { code: 'WELCOME10', type: 'percent', value: 10, minSubtotal: 3000, maxDiscount: 1500, maxUses: 500, uses: 87, active: true, stackable: false, expiresAt: addDays(now, 45).toISOString(), perCustomerLimit: 1, description: 'خصم ترحيبي 10%' },
        { code: 'SHAWARMA5', type: 'amount', value: 500, minSubtotal: 2500, maxUses: 1000, uses: 214, active: true, stackable: false, expiresAt: addDays(now, 20).toISOString(), productIds: ['p_shawarma', 'p_shawarma_meal'], description: '5 شيكل على الشاورما' },
        { code: 'FREEDEL', type: 'free_delivery', value: 0, minSubtotal: 5000, maxUses: 300, uses: 41, active: true, stackable: false, expiresAt: addDays(now, 60).toISOString(), channels: ['delivery'], description: 'توصيل مجاني' },
        { code: 'RAMADAN20', type: 'percent', value: 20, minSubtotal: 8000, maxDiscount: 4000, maxUses: 200, uses: 198, active: false, stackable: false, expiresAt: addDays(now, -5).toISOString(), description: 'عرض رمضان (منتهي)' }
    ];

    // ---------------- النطاقات والاشتراك ----------------
    state.domains = [
        { host: 'menu.daralsham.ps', status: 'verified', verifiedAt: addDays(now, -30).toISOString(), ssl: 'active', primary: true },
        { host: 'order.daralsham.ps', status: 'pending_dns', createdAt: addDays(now, -2).toISOString(), ssl: 'pending', primary: false }
    ];
    state.subscription = {
        planId: 'pro',
        status: 'active',
        startedAt: addDays(now, -210).toISOString(),
        currentPeriodStart: addDays(now, -12).toISOString(),
        currentPeriodEnd: addDays(now, 18).toISOString(),
        cycle: 'monthly',
        seats: 6,
        branches: 3
    };
    state.paymentSettings = {
        gateways: {
            stripe: { enabled: true, sandbox: false, publishableKey: 'pk_live_••••4821', connectedAt: addDays(now, -200).toISOString() },
            cash: { enabled: true },
            bank_transfer: { enabled: true, bankName: 'بنك فلسطين', iban: 'PS92PALS000000000123456789' }
        },
        currency: 'ILS',
        autoCapture: true,
        allowTips: true,
        tipOptionsPct: [5, 10, 15]
    };

    // ---------------- المبيعات التاريخية ----------------
    const weekdayBoost = [0.85, 0.8, 0.9, 0.95, 1.15, 1.45, 1.2]; // الأحد..السبت (الجمعة أعلى)
    const startDay = startOfDay(addDays(now, -days));

    for (let d = 0; d < days; d++) {
        const day = addDays(startDay, d);
        const isToday = dayKey(day) === dayKey(now);
        const baseOrders = 22 * weekdayBoost[day.getDay()] * (1 + (d / days) * 0.35);
        const orderCount = Math.max(6, Math.round(baseOrders + (rand() - 0.5) * 8));
        let saleIndex = 0;
        for (let o = 0; o < orderCount; o++) {
            const hour = rand() < 0.35 ? between(11, 15) : between(17, 22);
            const minute = between(0, 59);
            const createdAt = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, minute, between(0, 59));
            if (isToday && createdAt > now) continue;

            const branchRoll = rand();
            const branchId = branchRoll < 0.58 ? 'br_main' : branchRoll < 0.85 ? 'br_balou' : 'br_nablus';
            const channelRoll = rand();
            const channel = channelRoll < 0.42 ? 'dine_in' : channelRoll < 0.7 ? 'takeaway' : 'delivery';
            const lineCount = Math.min(5, 1 + Math.floor(rand() * (channel === 'dine_in' ? 4 : 3)));
            const lines = [];
            const used = new Set();
            for (let l = 0; l < lineCount; l++) {
                const weighted = [];
                for (const p of state.products) for (let k = 0; k < p.popularity; k++) weighted.push(p);
                const product = pick(weighted);
                if (used.has(product.id)) continue;
                used.add(product.id);
                const qty = channel === 'dine_in' ? between(1, 2) : 1;
                lines.push({
                    productId: product.id,
                    name: product.name,
                    qty,
                    unitPrice: Math.round(product.prices['عادي'] * 100),
                    modifiers: [],
                    size: null,
                    note: ''
                });
            }
            if (!lines.length) continue;

            const useCustomer = rand() < 0.38;
            const customer = useCustomer ? pick(state.customers) : null;
            const paymentRoll = rand();
            const method = paymentRoll < 0.48 ? 'cash' : paymentRoll < 0.8 ? 'card' : paymentRoll < 0.95 ? 'wallet' : 'credit';
            const zone = pick(state.zones);

            const draft = {
                lines,
                branchId,
                channel,
                customerId: customer?.id || null,
                customerName: customer?.name || (channel === 'delivery' ? `${pick(['أبو', 'أم'])} ${pick(['خالد', 'سمير', 'نوال', 'رامي'])}` : null),
                customerPhone: customer?.phone || null,
                payments: [],
                allowCredit: method === 'credit',
                paymentMethod: method,
                deliveryFee: channel === 'delivery' ? zone.baseFee + Math.round(zone.perKm * between(1, 5)) : 0,
                deliveryZone: channel === 'delivery' ? zone.id : null,
                address: channel === 'delivery' ? `شارع ${pick(['ركب', 'الإرسال', 'المصيون', 'النهضة'])}، عمارة ${between(1, 40)}` : null,
                tip: channel === 'delivery' && rand() < 0.3 ? between(200, 800) : 0,
                sessionId: `seed_session_${dayKey(day)}_${branchId}`,
                skipKitchen: true,
                table: channel === 'dine_in' ? `طاولة ${between(1, 18)}` : null
            };

            try {
                const result = commitSale(state, draft, { by: 'seed', now: createdAt });
                state = result.state;
                const sale = result.sale;
                // الآجل يبقى مفتوحاً بذمته؛ لا نستبدل مدفوعاته/حالته كأنه نقدي.
                if (method !== 'credit') {
                    const tendered = method === 'cash' ? Math.ceil(sale.total / 500) * 500 : sale.total;
                    state.sales[state.sales.length - 1] = {
                        ...sale,
                        payments: [{ method, amount: sale.total, tendered }],
                        paid: sale.total,
                        change: tendered - sale.total
                    };
                }
                saleIndex++;
            } catch (err) {
                // في حال نقص مخزون غير متوقع نتجاهل الفاتورة بدل كسر البيانات
                if (!/السلة فارغة/.test(String(err?.message))) continue;
            }
        }

        // تعبئة المخزون كل 4 أيام (أوامر شراء مجمّعة)
        if (d % 4 === 3) {
            const linesBySupplier = new Map();
            for (const item of state.items) {
                for (const branch of state.branches) {
                    const level = state.levels.find(l => l.branchId === branch.id && l.itemId === item.id);
                    const target = item.parLevel * shareByBranch[branch.id];
                    if (!level || level.qty > target * 0.45) continue;
                    const qty = Math.round((target - level.qty) * 1.1 * 100) / 100;
                    if (qty <= 0) continue;
                    const key = `${branch.id}::${item.supplierId}`;
                    if (!linesBySupplier.has(key)) linesBySupplier.set(key, { branchId: branch.id, supplierId: item.supplierId, lines: [] });
                    linesBySupplier.get(key).lines.push({ itemId: item.id, qty, unitCost: item.unitCost });
                }
            }
            const purchaseDay = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 8, 30);
            for (const entry of linesBySupplier.values()) {
                try {
                    const created = createPurchaseOrder(state, { ...entry, createdBy: 'seed' });
                    const received = receivePurchaseOrder(created.state, created.purchaseOrder.id, {
                        paid: rand() < 0.5 ? 0 : Math.round(created.purchaseOrder.total * 0.5),
                        paymentMethod: 'cash',
                        invoiceNo: `S-${dayKey(day)}`,
                        by: 'seed',
                        now: purchaseDay
                    });
                    state = received.state;
                } catch { /* تجاهل */ }
            }
        }

        // تالف عشوائي أحياناً
        if (rand() < 0.35) {
            const item = pick(state.items.filter(i => ['fresh', 'meat', 'cold'].includes(i.storage)));
            const level = state.levels.find(l => l.branchId === 'br_main' && l.itemId === item.id);
            const qty = Math.round((level?.qty || 0) * 0.03 * 100) / 100;
            if (qty > 0) {
                try {
                    const res = recordWaste(state, {
                        branchId: 'br_main', itemId: item.id, qty,
                        reason: pick(['انتهاء صلاحية', 'تلف أثناء النقل', 'خطأ تحضير']),
                        by: 'seed', now: addDays(day, 1)
                    });
                    state = res.state;
                } catch { /* تجاهل */ }
            }
        }
    }

    // ---------------- توصيلات نشطة ----------------
    const recentDeliveries = state.deliveries.slice(-8);
    for (let i = 0; i < recentDeliveries.length; i++) {
        const d = recentDeliveries[i];
        if (d.status === 'delivered' && i < 5) {
            try {
                const res = updateDeliveryStatus(state, {
                    deliveryId: d.id, status: 'delivered', by: 'seed', now: addDays(now, -1)
                });
                state = res.state;
            } catch { /* تجاهل */ }
        }
    }
    // توصيلات اليوم في حالات مختلفة
    const pending = state.deliveries.filter(d => d.status === 'pending').slice(0, 4);
    for (let i = 0; i < pending.length; i++) {
        try {
            const res = assignDelivery(state, { deliveryId: pending[i].id, driverId: i % 2 === 0 ? 'drv_1' : 'drv_2', by: 'seed' });
            state = res.state;
            if (i === 0) {
                const next1 = updateDeliveryStatus(state, { deliveryId: pending[i].id, status: 'picked_up', by: 'seed' });
                state = next1.state;
            }
        } catch { /* تجاهل */ }
    }

    // ---------------- وردية مفتوحة اليوم ----------------
    try {
        const opened = openShift(state, { branchId: 'br_main', cashier: 'رهام قاسم', openingFloat: 20000 });
        state = opened.state;
        // إغلاق وردية الأمس بعدّ مطابق للعهدة (لا عجز مصطنع يلوّث حساب الفروقات)
        const closed = closeShift(opened.state, { sessionId: opened.session.id, countedCash: 20000, by: 'seed' });
        // نُغلقها ونعيد فتحها حتى تكون وردية اليوم جاهزة للاستخدام
        state = closed.state;
        const reopened = openShift(state, { branchId: 'br_main', cashier: 'رهام قاسم', openingFloat: 20000 });
        state = reopened.state;
    } catch { /* تجاهل */ }

    // ربط فواتير اليوم بالوردية المفتوحة
    const openSession = state.sessions.find(s => s.status === 'open');
    if (openSession) {
        state.sales = state.sales.map(s => (dayKey(s.createdAt) === dayKey(now) && s.branchId === 'br_main')
            ? { ...s, sessionId: openSession.id }
            : s);
    }

    state.meta = {
        version: 1,
        createdAt: addDays(now, -days).toISOString(),
        demo: true,
        generatedAt: new Date().toISOString(),
        daysGenerated: days
    };
    state.tenant.updatedAt = new Date().toISOString();
    return state;
}
