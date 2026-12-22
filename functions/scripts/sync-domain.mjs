// ============================================================
//  ينسخ محرّك العمليات والوحدات المشتركة إلى functions/ops
//  حتى ينشره Firebase مع الدوال (لا يرفع مجلد المشروع كاملاً).
//  التشغيل:  node scripts/sync-domain.mjs
// ============================================================
import { cp, rm, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const functionsDir = path.join(here, '..');
const source = path.join(functionsDir, '..', 'js', 'ops');
const target = path.join(functionsDir, 'ops');
const platformSource = path.join(functionsDir, '..', 'js', 'platform');
const platformTarget = path.join(functionsDir, 'platform');

if (!existsSync(source)) {
    console.error(`[sync-domain] لم يتم العثور على ${source}`);
    process.exit(1);
}

await rm(target, { recursive: true, force: true });
await mkdir(target, { recursive: true });
await cp(source, target, {
    recursive: true,
    filter: (src) => !src.includes('ui') && !src.includes('self-check')
});

if (!existsSync(platformSource)) {
    console.error(`[sync-domain] لم يتم العثور على ${platformSource}`);
    process.exit(1);
}
await rm(platformTarget, { recursive: true, force: true });
await cp(platformSource, platformTarget, { recursive: true });
console.log(`[sync-domain] تم نسخ محرّك العمليات إلى ${path.relative(functionsDir, target)}`);
console.log(`[sync-domain] تم نسخ طبقة المنصة إلى ${path.relative(functionsDir, platformTarget)}`);
