#!/usr/bin/env node
// ============================================================
//  إصدار إعداد مطعم موقّع (على جهاز المالك فقط)
//  المفتاح الخاص للمنصة لا يدخل المستودع ولا جهاز المطعم.
//  مثال:
//    node platform-service/issue-config.mjs --tenant tenant.json \
//      --key platform-private.pem --out config.json
// ============================================================
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { signTenantConfig } from './config.mjs';

const args = process.argv.slice(2);
const getArg = (name, fallback) => {
    const index = args.indexOf(`--${name}`);
    return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const tenantFile = getArg('tenant');
const keyFile = getArg('key');
const outFile = getArg('out');
if (!tenantFile || !keyFile || !outFile) {
    console.error('الاستخدام: node platform-service/issue-config.mjs --tenant <tenant.json> --key <private.pem> --out <config.json>');
    process.exit(1);
}

const payload = JSON.parse(readFileSync(path.resolve(tenantFile), 'utf8'));
const privateKey = readFileSync(path.resolve(keyFile), 'utf8');
const config = {
    version: 1,
    tenantId: payload.tenant?.id || payload.id || payload.tenantId,
    issuedAt: new Date().toISOString(),
    plan: payload.plan,
    tenant: payload.tenant || payload
};
const signed = signTenantConfig(config, privateKey);
writeFileSync(path.resolve(outFile), JSON.stringify(signed, null, 2));
console.log(`تم إصدار إعداد موقّع: ${outFile} (tenant=${config.tenantId})`);
