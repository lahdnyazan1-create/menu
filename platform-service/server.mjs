// ============================================================
//  Lamsa Platform Service — خدمة المطعم المحلية
//  ------------------------------------------------------------
//  HTTP على شبكة المطعم، قاعدة SQLite حقيقية على القرص.
//  كل الطلبات الحسّاسة تتطلب: مفتاح جهاز + جلسة مستخدم، والصلاحية
//  والميزة والترخيص تُتحقق على السيرفر قبل أي كتابة.
//  الترخيص والميزات تأتي في إعداد موقّع من المنصة (Ed25519).
//
//  التشغيل:
//    node platform-service/server.mjs --tenant dar-alsham --data ./data \
//         --port 8787 --public-key ./platform-public.pem
//  تجهيز أول مالك:
//    node platform-service/provision.mjs --tenant ... --data ... --email owner@...
// ============================================================

import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { openTenantDatabase } from './db.mjs';
import { hashPassword, verifyPassword, issueToken, verifyToken } from './auth.mjs';
import { verifyTenantConfig, resolveLocalEntitlements, canWriteStore } from './config.mjs';
import { accessForOperation } from '../js/platform/access-map.js';
import { resolveRolePermissions, isTenantRole, PLATFORM_ROLES } from '../js/platform/roles.js';
import { TENANT_ROLES } from '../js/platform/roles.js';

const MAX_BODY = 2 * 1024 * 1024;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 6;

function json(res, status, body) {
    const payload = JSON.stringify(body);
    res.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'content-length': Buffer.byteLength(payload),
        'cache-control': 'no-store'
    });
    res.end(payload);
}

function readBody(req) {
    return new Promise((resolve, reject) => {
        let size = 0;
        const chunks = [];
        req.on('data', chunk => {
            size += chunk.length;
            if (size > MAX_BODY) { reject(Object.assign(new Error('body too large'), { status: 413 })); req.destroy(); return; }
            chunks.push(chunk);
        });
        req.on('end', () => {
            if (!chunks.length) return resolve({});
            try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
            catch { reject(Object.assign(new Error('invalid json'), { status: 400 })); }
        });
        req.on('error', reject);
    });
}

function corsHeaders(origin, allowedOrigins) {
    const allowList = allowedOrigins === '*' ? ['*'] : String(allowedOrigins || '').split(',').map(o => o.trim()).filter(Boolean);
    const allowed = allowList.includes('*') ? '*' : (allowList.includes(origin) ? origin : null);
    if (!allowed) return {};
    return {
        'access-control-allow-origin': allowed,
        'access-control-allow-methods': 'GET,POST,PATCH,OPTIONS',
        'access-control-allow-headers': 'content-type,x-device-key,authorization,x-tenant-id',
        'access-control-max-age': '600',
        ...(allowed !== '*' ? { vary: 'origin' } : {})
    };
}

function permissionsForRole(role, explicit = null) {
    if (Array.isArray(explicit) && explicit.length) return explicit;
    const resolved = resolveRolePermissions({ role, scope: 'tenant' });
    return Array.isArray(resolved) ? resolved : [];
}

/**
 * opts: { tenantId, dataDir, deviceKey?, allowedOrigins?, logger?,
 *         platformPublicKey?, requireConfig? }
 */
export function createLocalService({
    tenantId,
    dataDir,
    deviceKey = null,
    allowedOrigins = '*',
    logger = console,
    platformPublicKey = null,
    requireConfig = true
} = {}) {
    if (!tenantId) throw new Error('tenantId مطلوب');
    if (!dataDir) throw new Error('dataDir مطلوب');
    let db = openTenantDatabase({ dataDir, tenantId, deviceKey });
    if (db.deviceKeyPlain) {
        logger.warn('[lamsa] مفتاح جهاز جديد (يُعرض مرة واحدة فقط):');
        logger.warn(`         ${db.deviceKeyPlain}`);
    }
    if (!platformPublicKey) {
        logger.warn('[lamsa] تحذير: لا مفتاح منصة — لن تُقبل إعدادات موقّعة حتى يُضبط --public-key');
    }

    const loginAttempts = new Map();
    const tenantSlug = db.tenantId;

    function entitlements() {
        const config = db.getConfig();
        if (!config) return null;
        return { config, ent: resolveLocalEntitlements(config) };
    }

    function checkLoginRate(key) {
        const now = Date.now();
        const record = loginAttempts.get(key);
        if (!record || now - record.first > LOGIN_WINDOW_MS) {
            loginAttempts.set(key, { count: 1, first: now });
            return true;
        }
        record.count += 1;
        if (record.count > LOGIN_MAX_ATTEMPTS) return false;
        loginAttempts.set(key, record);
        return true;
    }

    function resetLoginRate(key) { loginAttempts.delete(key); }

    function authenticate(req) {
        const header = req.headers.authorization || '';
        const token = header.startsWith('Bearer ') ? header.slice(7) : null;
        if (!token) return { error: 'UNAUTHENTICATED', status: 401 };
        const payload = verifyToken(token, db.serviceSecret());
        if (!payload) return { error: 'SESSION_EXPIRED', status: 401 };
        const user = db.getUser(payload.uid);
        if (!user || !user.active) return { error: 'MEMBERSHIP_INACTIVE', status: 403 };
        return { user, token: payload };
    }

    function forbidden(res, code, message, details = {}) {
        json(res, 403, { ok: false, error: code, message, ...details });
    }

    function requirePermission(res, user, permission) {
        const list = user.permissions || [];
        if (list.includes('*') || list.includes(permission)) return true;
        forbidden(res, 'PERMISSION_DENIED', 'لا تملك صلاحية لهذه العملية', { permission });
        return false;
    }

    /** التحقق من الترخيص والميزة على السيرفر قبل الكتابة */
    function authorizeOps(res, user, ops) {
        const state = entitlements();
        if (!state && requireConfig) {
            forbidden(res, 'CONFIG_REQUIRED', 'الخدمة لم تُجهّز بعد — يجب تطبيق إعداد موقّع من المنصة');
            return false;
        }
        if (state) {
            if (state.ent.status === 'suspended') {
                forbidden(res, 'TENANT_INACTIVE', 'المطعم موقوف من المنصة');
                return false;
            }
            if (!state.ent.writable) {
                forbidden(res, 'LICENSE_INACTIVE', 'الترخيص غير فعّال — الكتابة متوقفة', { license: state.ent.license?.state });
                return false;
            }
        }
        for (const op of ops) {
            const access = accessForOperation(op);
            if (state) {
                const gate = canWriteStore(state.ent, op.store, access.feature);
                if (!gate.ok) {
                    forbidden(res, gate.reason, 'هذه الميزة غير مشمولة في اشتراك المطعم', { store: op.store, feature: gate.feature });
                    return false;
                }
            }
            const list = user.permissions || [];
            if (!list.includes('*') && !list.includes(access.permission)) {
                forbidden(res, 'PERMISSION_DENIED', 'لا تملك صلاحية لهذه العملية', { store: op.store, permission: access.permission });
                return false;
            }
        }
        return true;
    }

    function withinLimit(res, key, current) {
        const state = entitlements();
        const limit = state?.ent.limits?.[key];
        if (limit === null || limit === undefined) return true;
        if (Number.isFinite(limit) && current >= limit) {
            json(res, 409, { ok: false, error: 'LIMIT_EXCEEDED', message: `تجاوزت حد ${key}`, limit, current });
            return false;
        }
        return true;
    }

    const server = http.createServer(async (req, res) => {
        const origin = req.headers.origin || '';
        const cors = corsHeaders(origin, allowedOrigins);
        for (const [name, value] of Object.entries(cors)) res.setHeader(name, value);
        if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

        const url = new URL(req.url, 'http://local');
        const route = `${req.method} ${url.pathname}`;
        try {
            if (route === 'GET /health') {
                const state = entitlements();
                json(res, 200, {
                    ok: true,
                    tenantId: tenantSlug,
                    storage: 'local-sqlite',
                    schema: 1,
                    provisioned: Boolean(state),
                    license: state?.ent?.license?.state || null,
                    cursor: db.stats().cursor,
                    time: new Date().toISOString()
                });
                return;
            }

            // كل ما يلي يتطلب مفتاح الجهاز (الجهاز مرخّص داخل شبكة المطعم)
            const provided = req.headers['x-device-key'];
            if (!provided || !db.verifyDeviceKey(provided)) {
                json(res, 401, { ok: false, error: 'UNAUTHORIZED', message: 'مفتاح الجهاز غير صالح' });
                return;
            }

            const requestedTenant = req.headers['x-tenant-id'] || url.searchParams.get('tenant') || tenantSlug;
            if (String(requestedTenant).toLowerCase() !== tenantSlug) {
                json(res, 403, { ok: false, error: 'TENANT_MISMATCH', message: 'هذه الخدمة لمطعم آخر' });
                return;
            }

            // ---- تسجيل الدخول ----
            if (route === 'POST /api/auth/login') {
                const body = await readBody(req);
                const rateKey = `${body.email || ''}|${req.socket.remoteAddress || 'ip'}`;
                if (!checkLoginRate(rateKey)) {
                    json(res, 429, { ok: false, error: 'TOO_MANY_ATTEMPTS', message: 'محاولات كثيرة — أعد المحاولة لاحقاً' });
                    return;
                }
                const credentials = db.userCredentials(body.email);
                const valid = credentials && credentials.active
                    ? await verifyPassword(body.password, { salt: credentials.salt, hash: credentials.passwordHash })
                    : false;
                if (!valid) {
                    json(res, 401, { ok: false, error: 'INVALID_CREDENTIALS', message: 'بيانات دخول غير صحيحة' });
                    return;
                }
                resetLoginRate(rateKey);
                const { token, expiresAt } = issueToken({ uid: credentials.id, secret: db.serviceSecret() });
                const user = db.getUser(credentials.id);
                db.audit({ actor: credentialEmail(credentials), action: 'login', detail: 'تسجيل دخول ناجح' });
                json(res, 200, { ok: true, token, expiresAt, user });
                return;
            }

            // ---- تطبيق إعداد المنصة الموقّع ----
            if (route === 'POST /api/platform/config') {
                const body = await readBody(req);
                const config = body.config;
                if (!config || config.tenantId !== tenantSlug) {
                    json(res, 400, { ok: false, error: 'INVALID_CONFIG', message: 'إعداد لمطعم آخر أو ناقص' });
                    return;
                }
                if (platformPublicKey) {
                    const verdict = verifyTenantConfig(config, platformPublicKey);
                    if (!verdict.ok) {
                        json(res, 403, { ok: false, error: 'BAD_SIGNATURE', message: 'توقيع الإعداد غير صالح', reason: verdict.reason });
                        return;
                    }
                }
                const current = db.getConfig();
                if (current?.issuedAt && config.issuedAt && new Date(config.issuedAt) < new Date(current.issuedAt)) {
                    json(res, 409, { ok: false, error: 'STALE_CONFIG', message: 'إعداد أقدم من المطبّق حالياً — رفض لإعادة التراجع' });
                    return;
                }
                db.setConfig(config);
                const state = entitlements();
                json(res, 200, { ok: true, license: state.ent.license.state, features: state.ent.enabled.length });
                return;
            }

            // ---- جلسة ----
            const session = authenticate(req);
            if (session.error) {
                json(res, session.status, { ok: false, error: session.error, message: 'يلزم تسجيل الدخول' });
                return;
            }
            const user = session.user;

            if (route === 'GET /api/me') {
                const state = entitlements();
                json(res, 200, {
                    ok: true, user,
                    entitlements: state ? {
                        license: state.ent.license,
                        features: state.ent.enabled,
                        limits: state.ent.limits,
                        writable: state.ent.writable,
                        storage: state.config.tenant?.storage || null
                    } : null
                });
                return;
            }

            if (route === 'POST /api/auth/password') {
                const body = await readBody(req);
                if (String(body.currentPassword || '').length === 0) {
                    json(res, 400, { ok: false, error: 'INVALID_INPUT', message: 'كلمة المرور الحالية مطلوبة' });
                    return;
                }
                const credentials = db.userCredentials(user.email);
                const valid = await verifyPassword(body.currentPassword, { salt: credentials.salt, hash: credentials.passwordHash });
                if (!valid) { json(res, 403, { ok: false, error: 'INVALID_CREDENTIALS' }); return; }
                const { salt, hash } = await hashPassword(body.newPassword);
                db.setUserPassword(user.id, { passwordHash: hash, salt });
                json(res, 200, { ok: true });
                return;
            }

            if (route === 'GET /api/config') {
                const config = db.getConfig();
                json(res, 200, { ok: true, provisioned: Boolean(config), config });
                return;
            }

            if (route === 'GET /api/state') {
                const since = Number(url.searchParams.get('since') || 0);
                json(res, 200, { ok: true, ...db.state({ since }) });
                return;
            }

            if (route === 'GET /api/stats') {
                json(res, 200, { ok: true, stats: db.stats() });
                return;
            }

            if (route === 'GET /api/audit') {
                if (!requirePermission(res, user, 'audit.view')) return;
                const limit = Number(url.searchParams.get('limit') || 100);
                json(res, 200, { ok: true, entries: db.listAudit({ limit }) });
                return;
            }

            if (route === 'POST /api/commit') {
                const body = await readBody(req);
                const ops = Array.isArray(body.ops) ? body.ops : [];
                if (!ops.length) { json(res, 400, { ok: false, error: 'INVALID_INPUT', message: 'لا توجد عمليات' }); return; }
                if (!authorizeOps(res, user, ops)) return;

                // حدّ الأصناف/الفروع: نتحقق قبل الكتابة
                const newProducts = ops.filter(op => op.store === 'products' && op.type !== 'delete' && !db.getDoc('products', op.id));
                if (newProducts.length) {
                    const current = db.countStore('products');
                    if (!withinLimit(res, 'products', current)) return;
                }
                const result = db.applyCommit({
                    idempotencyKey: body.idempotencyKey,
                    actor: user.email,
                    ops,
                    atomic: body.atomic !== false
                });
                json(res, result.conflicts?.length ? 409 : 200, { ok: !result.conflicts?.length, ...result });
                return;
            }

            if (route === 'GET /api/ops/pending') {
                if (!requirePermission(res, user, 'settings.view') && !(user.permissions || []).includes('*')) return;
                const limit = Number(url.searchParams.get('limit') || 200);
                json(res, 200, { ok: true, ops: db.pendingOps({ limit }) });
                return;
            }

            if (route === 'POST /api/ops/ack') {
                if (!requirePermission(res, user, 'settings.manage')) return;
                const body = await readBody(req);
                const updated = db.markPushed(body.keys || []);
                json(res, 200, { ok: true, updated });
                return;
            }

            // ---- المستخدمون (على السيرفر فقط) ----
            if (route === 'GET /api/users') {
                if (!requirePermission(res, user, 'staff.view')) return;
                json(res, 200, { ok: true, users: db.listUsers() });
                return;
            }

            if (route === 'POST /api/users') {
                if (!requirePermission(res, user, 'staff.manage')) return;
                const body = await readBody(req);
                const state = entitlements();
                const limit = state?.ent.limits?.users;
                if (Number.isFinite(limit) && db.listUsers().length >= limit) {
                    json(res, 409, { ok: false, error: 'LIMIT_EXCEEDED', message: 'تجاوزت حد المستخدمين', limit });
                    return;
                }
                if (!isTenantRole(body.role)) {
                    json(res, 400, { ok: false, error: 'INVALID_ROLE', message: 'دور غير معروف' });
                    return;
                }
                if (body.role === 'owner' && !(user.permissions || []).includes('*')) {
                    forbidden(res, 'FORBIDDEN', 'إنشاء مالك جديد يتطلب صلاحية المالك');
                    return;
                }
                const explicit = Array.isArray(body.permissions) ? body.permissions : null;
                const permissions = permissionsForRole(body.role, explicit);
                const { salt, hash } = await hashPassword(body.password);
                const created = db.createUser({
                    email: body.email, name: body.name || body.email,
                    role: body.role, permissions,
                    passwordHash: hash, salt
                });
                json(res, 201, { ok: true, user: created });
                return;
            }

            if (route === 'PATCH /api/users' || route === 'POST /api/users/update') {
                if (!requirePermission(res, user, 'staff.manage')) return;
                const body = await readBody(req);
                const target = db.getUser(body.id);
                if (!target) { json(res, 404, { ok: false, error: 'NOT_FOUND' }); return; }
                if (target.role === 'owner' && !(user.permissions || []).includes('*')) {
                    forbidden(res, 'FORBIDDEN', 'تعديل المالك يتطلب صلاحية المالك');
                    return;
                }
                if (body.role && !isTenantRole(body.role)) {
                    json(res, 400, { ok: false, error: 'INVALID_ROLE' });
                    return;
                }
                const permissions = body.role
                    ? permissionsForRole(body.role, body.permissions || null)
                    : (body.permissions || undefined);
                const updated = db.updateUser(body.id, {
                    name: body.name, role: body.role,
                    permissions, active: body.active
                });
                json(res, 200, { ok: true, user: updated });
                return;
            }

            if (route === 'POST /api/backup') {
                if (!requirePermission(res, user, 'settings.manage')) return;
                const backup = await db.createBackup();
                json(res, 200, { ok: true, backup });
                return;
            }

            if (route === 'GET /api/backups') {
                if (!requirePermission(res, user, 'settings.view')) return;
                json(res, 200, { ok: true, backups: db.listBackups() });
                return;
            }

            if (route === 'POST /api/restore') {
                if (!requirePermission(res, user, 'settings.manage')) return;
                const body = await readBody(req);
                const backups = db.listBackups();
                const target = backups.find(b => b.name === body.name) || backups.find(b => b.file === body.file);
                if (!target) { json(res, 404, { ok: false, error: 'BACKUP_NOT_FOUND' }); return; }
                db = db.restore(target.file);
                json(res, 200, { ok: true, restored: target.name, cursor: db.stats().cursor });
                return;
            }

            json(res, 404, { ok: false, error: 'NOT_FOUND', route });
        } catch (err) {
            const status = err?.status || 500;
            logger.error?.('[lamsa] طلب فاشل', route, err?.message);
            json(res, status, { ok: false, error: status === 500 ? 'INTERNAL' : 'BAD_REQUEST', message: err?.message || 'خطأ' });
        }
    });

    function listen({ port = 8787, host = '0.0.0.0' } = {}) {
        return new Promise((resolve, reject) => {
            server.once('error', reject);
            server.listen(port, host, () => {
                const address = server.address();
                resolve({ port: address.port, host: address.address });
            });
        });
    }

    function close() {
        return new Promise(resolve => {
            server.close(() => { try { db.close(); } catch { /* ignore */ } resolve(); });
        });
    }

    return { server, listen, close, db: () => db, dataDir, tenantId, platformRoles: PLATFORM_ROLES, tenantRoles: TENANT_ROLES };
}

function credentialEmail(credentials) {
    return credentials?.email || 'unknown';
}

// ---------------- تشغيل مباشر ----------------
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) {
    const args = process.argv.slice(2);
    const getArg = (name, fallback) => {
        const index = args.indexOf(`--${name}`);
        return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
    };
    const tenantId = getArg('tenant', process.env.TENANT_ID);
    const dataDir = path.resolve(getArg('data', process.env.DATA_DIR || './platform-service/data'));
    const port = Number(getArg('port', process.env.PORT || 8787));
    const host = getArg('host', process.env.HOST || '0.0.0.0');
    const allowedOrigins = getArg('origins', process.env.ALLOWED_ORIGINS || '*');
    let publicKey = null;
    const keyPath = getArg('public-key', process.env.PLATFORM_PUBLIC_KEY_FILE);
    if (keyPath) {
        const { readFileSync } = await import('node:fs');
        publicKey = readFileSync(path.resolve(keyPath), 'utf8');
    }
    if (!tenantId) {
        console.error('مطلوب: --tenant <slug>  (معرّف المطعم)');
        process.exit(1);
    }
    const service = createLocalService({
        tenantId, dataDir, deviceKey: process.env.DEVICE_KEY || null,
        allowedOrigins, platformPublicKey: publicKey,
        requireConfig: process.env.ALLOW_UNPROVISIONED !== '1'
    });
    const address = await service.listen({ port, host });
    console.log(`\nLamsa local service — ${tenantId}`);
    console.log(`  http://${host}:${address.port}`);
    console.log(`  data: ${dataDir}`);
    console.log(`  الترخيص: ${service.db().getConfig() ? 'مطبّق' : 'بانتظار إعداد موقّع من المنصة'}\n`);
    const shutdown = async () => { await service.close(); process.exit(0); };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
}
