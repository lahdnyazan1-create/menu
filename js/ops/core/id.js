// ============================================================
//  Lamsa Ops — توليد المعرّفات
//  معرّفات قصيرة قابلة للقراءة + رقم مرجعي بشري (INV-2026-0001)
// ============================================================

const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';

export function newId(prefix = '') {
    let body = '';
    let n = Date.now();
    while (n > 0) {
        body = ALPHABET[n % 36] + body;
        n = Math.floor(n / 36);
    }
    const rand = Math.random().toString(36).slice(2, 7).padEnd(5, '0');
    const id = `${body}${rand}`;
    return prefix ? `${prefix}_${id}` : id;
}

/** رقم مستند متسلسل: PO-000123 */
export function sequenceRef(kind, seq, year) {
    const prefix = String(kind || 'DOC').toUpperCase().slice(0, 4);
    const n = String(Math.max(0, Math.floor(Number(seq) || 0))).padStart(6, '0');
    return year ? `${prefix}-${year}-${n}` : `${prefix}-${n}`;
}

export function slugify(text) {
    return String(text || '')
        .trim()
        .toLowerCase()
        .replace(/[\s_]+/g, '-')
        .replace(/[^a-z0-9\u0600-\u06FF-]/g, '')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 50);
}

export const HOSTNAME_RE = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/;

export function normalizeHostname(input) {
    return String(input || '')
        .trim()
        .toLowerCase()
        .replace(/^https?:\/\//, '')
        .replace(/\/.*$/, '')
        .replace(/\.$/, '');
}

export function isValidHostname(input) {
    const host = normalizeHostname(input);
    return HOSTNAME_RE.test(host);
}
