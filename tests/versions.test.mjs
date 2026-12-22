import test from 'node:test';
import assert from 'node:assert/strict';
import {
    parseVersion, isValidVersion, compareVersions, isNewer,
    buildUpgradePlan, buildRolloutPlan, CHANNELS
} from '../js/platform/versions.js';

test('versions: تحليل ومقارنة الإصدارات', () => {
    assert.equal(parseVersion('1.2.3').major, 1);
    assert.equal(parseVersion('1.2'), null);
    assert.equal(isValidVersion('1.2.3'), true);
    assert.equal(isValidVersion('v1.2.3'), false);
    assert.equal(compareVersions('1.2.3', '1.2.4'), -1);
    assert.equal(compareVersions('2.0.0', '1.9.9'), 1);
    assert.equal(compareVersions('1.0.0', '1.0.0'), 0);
    assert.equal(compareVersions('1.0.0', '1.0.0-beta.1'), 1, 'النهائي أحدث من التجريبي');
    assert.equal(isNewer('1.1.0', '1.0.9'), true);
    assert.equal(isNewer('1.0.0', '1.0.0'), false);
});

test('versions: خطة ترقية تتطلب نسخة احتياطية وترحيلات مرتبة', () => {
    const plan = buildUpgradePlan({
        tenant: { id: 'al-sham', version: { app: '1.0.0' } },
        target: '1.1.0',
        channel: 'stable',
        migrations: [
            { id: '001-init', label: 'تهيئة' },
            { id: '002-sales-index', label: 'فهرس المبيعات' }
        ]
    });
    assert.equal(plan.action, 'upgrade');
    assert.equal(plan.from, '1.0.0');
    assert.equal(plan.to, '1.1.0');
    assert.equal(plan.steps[0].id, 'backup');
    assert.equal(plan.steps[1].id, 'migration:001-init');
    assert.equal(plan.steps.at(-1).id, 'verify');
});

test('versions: منع التخفيض ومنع الإصدار غير الصالح والقناة المجهولة', () => {
    const same = buildUpgradePlan({ tenant: { id: 'a', version: { app: '1.2.0' } }, target: '1.2.0' });
    assert.equal(same.action, 'none');

    const downgrade = buildUpgradePlan({ tenant: { id: 'a', version: { app: '2.0.0' } }, target: '1.9.0' });
    assert.equal(downgrade.action, 'blocked-downgrade');

    assert.throws(() => buildUpgradePlan({ tenant: { id: 'a' }, target: 'abc' }), /غير صالح/);
    assert.throws(() => buildUpgradePlan({ tenant: { id: 'a' }, target: '1.0.0', channel: 'nightly' }), /قناة/);
    assert.throws(() => buildUpgradePlan({ target: '1.0.0' }), /المطعم/);
});

test('versions: خطة نشر جماعي تحسب الحالات', () => {
    const rollout = buildRolloutPlan({
        tenants: [
            { id: 'a', version: { app: '1.0.0' } },
            { id: 'b', version: { app: '1.1.0' } },
            { id: 'c', version: { app: '3.0.0' } }
        ],
        target: '1.1.0',
        channel: CHANNELS.stable.id
    });
    assert.equal(rollout.total, 3);
    assert.equal(rollout.upgrades, 1);
    assert.equal(rollout.unchanged, 1);
    assert.equal(rollout.blocked, 1);
    assert.ok(rollout.plans.every(plan => plan.tenantId));
});

test('versions: مطعم بلا إصدار سابق يُعتبر ترقية', () => {
    const plan = buildUpgradePlan({ tenant: { id: 'new' }, target: '1.0.0', requiresBackup: false });
    assert.equal(plan.action, 'upgrade');
    assert.equal(plan.from, null);
    assert.ok(!plan.steps.some(step => step.id === 'backup'));
});
