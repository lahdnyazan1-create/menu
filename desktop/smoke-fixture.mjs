#!/usr/bin/env node
// توليد ترخيص اختبار موقّع لـ --smoke فقط (مفتاح خاص مؤقت لا يُحفظ في المستودع)
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { generatePlatformKeyPair, signTenantConfig } from '../platform-service/config.mjs';
import { DEFAULT_PLANS } from '../js/platform/plans.js';

const args = process.argv.slice(2);
const out = path.resolve(args[args.indexOf('--out') + 1] || 'dist/smoke');
const tenantId = args[args.indexOf('--tenant') + 1] || process.env.LAMSA_TENANT_ID || 'rest-smoke-ci';
if (!/^[a-z0-9][a-z0-9-]{2,58}$/.test(tenantId)) throw new Error('tenant غير صالح');
const now = Date.now();
const plan = DEFAULT_PLANS.growth;
const config = {
    version: 1,
    tenantId,
    issuedAt: new Date(now).toISOString(),
    plan,
    tenant: {
        id: tenantId,
        name: 'مطعم اختبار الحزمة',
        status: 'active',
        license: {
            startsAt: new Date(now - 86400000).toISOString(),
            endsAt: new Date(now + 30 * 86400000).toISOString(),
            graceDays: 7
        },
        features: {},
        limits: {},
        storage: { mode: 'local' }
    }
};
const keys = generatePlatformKeyPair();
const signed = signTenantConfig(config, keys.privateKey);
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'public.pem'), keys.publicKey, { mode: 0o600 });
fs.writeFileSync(path.join(out, 'config.json'), JSON.stringify(signed, null, 2), { mode: 0o600 });
console.log(`SMOKE_FIXTURE tenant=${tenantId} out=${out}`);
