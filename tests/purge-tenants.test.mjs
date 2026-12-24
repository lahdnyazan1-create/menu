import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPurgePlan, assertPlanSafe, PURGE_CONFIRMATION } from '../functions/purge-core.js';

const base = {
    keep: 'al-arabi',
    tenantIds: ['al-arabi', 'al-rawnaq', 'al-sham'],
    platformTenantIds: ['al-arabi', 'al-rawnaq'],
    users: [
        { id: 'owner-arabi', tenantId: 'al-arabi', platformAdmin: false },
        { id: 'owner-rawnaq', tenantId: 'al-rawnaq', platformAdmin: false },
        { id: 'platform-owner', tenantId: 'al-rawnaq', platformAdmin: true },
        { id: 'orphan-user', tenantId: null, platformAdmin: false },
        { id: 'platform-support', tenantId: null, platformRole: 'platform_support' }
    ],
    invoices: [
        { id: 'inv-1', tenantId: 'al-arabi' },
        { id: 'inv-2', tenantId: 'al-rawnaq' },
        { id: 'inv-3', tenantId: null }
    ],
    audits: [
        { id: 'aud-1', tenantId: 'al-arabi' },
        { id: 'aud-2', tenantId: 'al-sham' },
        { id: 'aud-3', tenantId: null }
    ],
    notifications: [
        { id: 'n-1', tenantId: 'al-rawnaq' },
        { id: 'n-2', tenantId: 'al-arabi' }
    ],
    legacy: { categories: 18, products: 153 }
};

test('حذف المطاعم: يبقي al-arabi وكل ما يتعلق به', () => {
    const plan = buildPurgePlan(base);
    assert.equal(plan.keep, 'al-arabi');
    assert.deepEqual(plan.deleteTenantIds, ['al-rawnaq', 'al-sham']);
    assert.deepEqual(plan.deletePlatformTenantIds, ['al-rawnaq']);
    assert.equal(plan.users.delete.length, 1);
    assert.deepEqual(plan.users.delete.map(user => user.id), ['owner-rawnaq']);
    const keptReasons = Object.fromEntries(plan.users.kept.map(user => [user.id, user.reason]));
    assert.equal(keptReasons['owner-arabi'], 'kept-tenant');
    assert.equal(keptReasons['platform-owner'], 'platform-admin');
    assert.equal(keptReasons['platform-support'], 'platform-admin');
    assert.equal(keptReasons['orphan-user'], 'no-tenant');
    assert.deepEqual(plan.invoicesToDelete, ['inv-2']);
    assert.deepEqual(plan.auditsToDelete, ['aud-2']);
    assert.deepEqual(plan.notificationsToDelete, ['n-1']);
    assert.equal(plan.legacy.present, true);
    assert.equal(plan.summary.tenants, 2);
    assert.equal(plan.summary.platformTenants, 1);
});

test('حذف المطاعم: لا يحذف المطعم المستهدف أبداً', () => {
    const plan = buildPurgePlan(base);
    assert.equal(plan.deleteTenantIds.includes('al-arabi'), false);
    assert.equal(plan.deletePlatformTenantIds.includes('al-arabi'), false);
    assert.equal(assertPlanSafe(plan), true);
    assert.throws(
        () => assertPlanSafe({ ...plan, deleteTenantIds: [...plan.deleteTenantIds, 'al-arabi'] }),
        /تحاول حذف المطعم المستهدف/
    );
});

test('حذف المطاعم: يرفض معرّفاً غير صالح أو خطة فارغة', () => {
    assert.throws(() => buildPurgePlan({ ...base, keep: 'Al Arabi!' }), /غير صالح/);
    assert.throws(
        () => assertPlanSafe(buildPurgePlan({
            keep: 'al-arabi',
            tenantIds: ['al-arabi'],
            platformTenantIds: ['al-arabi'],
            users: [],
            invoices: [],
            audits: [],
            notifications: [],
            legacy: { categories: 0, products: 0 }
        })),
        /لا يوجد ما يُحذف/
    );
});

test('حذف المطاعم: رمز التأكيد ثابت وواضح', () => {
    assert.equal(PURGE_CONFIRMATION, 'DELETE-OTHER-TENANTS');
});
