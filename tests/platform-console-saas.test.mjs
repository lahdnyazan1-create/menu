import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const html = readFileSync(new URL('../platform/index.html', import.meta.url), 'utf8');
const now = new Date().toISOString();
const tenant = {
    id: 'al-sham', name: 'مطعم الشام', status: 'active', planId: 'growth',
    license: { startsAt: now, endsAt: new Date(Date.now() + 30 * 86400000).toISOString(), graceDays: 7 },
    subscription: { planId: 'growth', cycle: 'monthly', status: 'active', priceMinor: 9900, currency: 'ILS', renewsAt: now },
    branding: { currency: 'ILS', language: 'ar', menuTemplate: 'modern' }
};

function makeData() {
    return {
        platformOverview: { overview: { totals: { tenants: 1, active: 1, expiringSoon: 0, expired: 0, suspended: 0 }, storageModes: { cloud: 1 }, versions: {} } },
        platformListTenants: { tenants: [tenant] },
        platformListPlans: { plans: [{ id: 'growth', name: 'نمو', priceMonthly: 9900, features: [], limits: {} }] },
        platformSaasOverview: { overview: { totals: { tenants: 1, activeTenants: 1, branches: 1, users: 1, activeSubscriptions: 1, mrrMinor: 9900, outstandingMinor: 5000, invoices: 1, unreadNotifications: 1, releases: 1 }, alerts: [{ id: 'branch:al-sham', severity: 'warning', tenantId: 'al-sham', title: 'لا يوجد فرع نشط', message: 'أضف فرعاً' }], version: '1.2.0' } },
        platformListInvoices: { invoices: [{ id: 'inv1', number: 'INV-001', tenantId: 'al-sham', tenantName: 'مطعم الشام', amountMinor: 5000, currency: 'ILS', status: 'sent', issuedAt: now, dueAt: now }] },
        platformListTemplates: { templates: [{ id: 'modern', name: 'عصري ذهبي', description: 'قالب', active: true, design: { primaryColor: '#AA8800', accentColor: '#112233', backgroundColor: '#FFFFFF', surfaceColor: '#FAFAFA', textColor: '#111111', radius: 20 } }] },
        platformListAddons: { addons: [{ id: 'loyalty-plus', name: 'ولاء متقدم', featureId: 'loyalty', priceMinor: 1500, currency: 'ILS', active: true, description: 'نقاط' }] },
        platformListNotifications: { notifications: [{ id: 'ntf1', type: 'warning', title: 'تجديد قريب', message: 'جدّد', audience: 'all', read: false, createdAt: now }] },
        platformListReleases: { releases: [{ id: 'rel1', version: '1.2.0', channel: 'stable', status: 'published', targetCount: 1, upgradeCount: 1, createdAt: now, notes: 'تحسينات' }] },
        platformListAudit: { entries: [] },
        platformGetOnboarding: { steps: [{ id: 'branch', label: 'الفرع الأول', required: true, done: true, hint: 'فرع' }, { id: 'owner', label: 'دعوة المالك', required: true, done: true, hint: 'مالك' }], completed: 2, required: 2, percent: 100, ready: true },
        platformListBranches: { branches: [{ id: 'br1', name: 'الفرع الرئيسي', code: 'MAIN', status: 'active', isDefault: true, address: 'رام الله' }] },
        platformListMembers: { members: [{ uid: 'u1', name: 'أحمد', email: 'owner@example.com', role: 'owner', permissions: ['*'], active: true }] },
        platformListDevices: { devices: [{ installationId: 'inst-1', name: 'كاشير', status: 'active', platform: 'windows', appVersion: '1.2.0', lastSeenAt: now }] },
        platformGetMenuExperience: { experience: { templateId: 'modern', design: { primaryColor: '#AA8800', accentColor: '#112233', backgroundColor: '#FFFFFF', surfaceColor: '#FAFAFA', textColor: '#111111' }, layout: { headerStyle: 'cover', productsStyle: 'grid', cartStyle: 'bottom-bar' }, visibility: {}, headline: 'المنيو' }, published: { version: 3 }, previewUrl: '/r/al-sham', note: 'تحرير محلي', source: 'local' }
    };
}

async function boot() {
    const dom = new JSDOM(html, { url: 'http://localhost/platform/', runScripts: 'outside-only', pretendToBeVisual: true });
    for (const key of ['window', 'document', 'HTMLElement', 'Blob', 'URL', 'location']) globalThis[key] = dom.window[key];
    const data = makeData();
    const calls = [];
    const sdk = {
        calls,
        callable: name => async payload => {
            calls.push({ name, payload });
            if (!(name in data)) throw new Error(`unknown callable ${name}`);
            return { data: data[name] };
        },
        onAuthStateChanged: async callback => callback({
            email: 'owner@platform.test',
            getIdTokenResult: async () => ({ claims: { platformAdmin: true, platformRole: 'platform_owner' } })
        })
    };
    globalThis.__LAMSA_PLATFORM_SDK = sdk;
    await import(`../js/platform/ui/console.js?saas=${Math.random()}`);
    await new Promise(resolve => setTimeout(resolve, 40));
    return { dom, sdk };
}

test('لوحة SaaS: كل مسارات المنصة تُرسم ببيانات حقيقية ولا تنهار', async () => {
    const { dom } = await boot();
    const routes = {
        onboarding: 'التهيئة الأولى', branches: 'الفرع الرئيسي', users: 'owner@example.com',
        subscriptions: 'الاشتراكات', billing: 'INV-001', templates: 'عصري ذهبي',
        menu: 'استوديو المنيو', addons: 'ولاء متقدم', devices: 'inst-1', licenses: 'التراخيص',
        releases: '1.2.0', notifications: 'تجديد قريب', ops: 'أدلة التشغيل'
    };
    for (const [route, expected] of Object.entries(routes)) {
        dom.window.location.hash = `#/${route}`;
        dom.window.dispatchEvent(new dom.window.Event('hashchange'));
        await new Promise(resolve => setTimeout(resolve, 35));
        const text = dom.window.document.querySelector('#main').textContent;
        assert.ok(text.includes(expected), `المسار ${route} لا يعرض «${expected}» — النص: ${text.slice(0, 120)}`);
    }
    delete globalThis.__LAMSA_PLATFORM_SDK;
});
