import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPublicProfile, findSensitiveFields, PUBLIC_TENANT_FIELDS } from '../functions/public-profile-core.js';

test('public profile: يحذف الترخيص والاشتراك والحدود وكل حقل غير مسموح', () => {
    const tenant = {
        slug: 'demo-restaurant',
        name: 'مطعم تجريبي',
        tagline: 'أشهى الأطباق',
        logo: 'https://cdn.example.com/logo.png',
        phone: '0599000000',
        currency: 'ILS',
        active: true,
        plan: 'pro',
        planId: 'pro',
        license: { endsAt: '2027-01-01' },
        subscription: { status: 'active' },
        features: { ai: true },
        limits: { products: 5000 },
        storage: { mode: 'local' },
        provisioning: { owner: 'secret' },
        ownerEmail: 'owner@example.com',
        internalNotes: 'private'
    };
    const profile = buildPublicProfile(tenant);
    assert.equal(profile.name, 'مطعم تجريبي');
    assert.equal(profile.slug, 'demo-restaurant');
    assert.deepEqual(findSensitiveFields(profile), []);
    for (const key of ['plan', 'planId', 'license', 'subscription', 'features', 'limits', 'storage', 'provisioning', 'ownerEmail']) {
        assert.equal(Object.prototype.hasOwnProperty.call(profile, key), false, `${key} must not leak`);
    }
    for (const key of Object.keys(profile)) {
        assert.ok(['schema', 'slug', ...PUBLIC_TENANT_FIELDS].includes(key), `unexpected public field: ${key}`);
    }
});

test('public profile: يرفض الروابط الخطرة ويحافظ على حالة الإيقاف', () => {
    const profile = buildPublicProfile({
        slug: 'demo-restaurant',
        name: 'مطعم',
        logo: 'javascript:alert(1)',
        headerImage: 'data:text/html,<script>',
        mapsUrl: 'https://maps.example.com/x',
        active: false
    });
    assert.equal(profile.logo, undefined);
    assert.equal(profile.headerImage, undefined);
    assert.equal(profile.mapsUrl, 'https://maps.example.com/x');
    assert.equal(profile.active, false);
});

test('public profile: معرّف مطعم غير صالح يُرفض', () => {
    assert.throws(() => buildPublicProfile({ slug: 'Bad Slug!', name: 'x' }), /معرّف مطعم/);
});
