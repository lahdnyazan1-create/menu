// ============================================================
//  أدوات واجهة مشتركة: تنبيهات، نسخ، QR، تجزئة الدفعات
// ============================================================

let toastContainer = null;

function ensureToastContainer() {
    if (!toastContainer) {
        toastContainer = document.createElement('div');
        toastContainer.id = 'ui-toast-container';
        toastContainer.style.cssText = 'position:fixed;bottom:24px;left:50%;transform:translateX(-50%);z-index:99999;display:flex;flex-direction:column;gap:8px;align-items:center;pointer-events:none;';
        document.body.appendChild(toastContainer);
    }
    return toastContainer;
}

export function toast(message, type = 'success') {
    const container = ensureToastContainer();
    const el = document.createElement('div');
    const colors = { success: '#008450', error: '#e74c3c', info: '#1e272e' };
    const icons = { success: '<i class="fa-solid fa-circle-check"></i>', error: '<i class="fa-solid fa-circle-xmark"></i>', info: '<i class="fa-solid fa-circle-info"></i>' };
    el.style.cssText = `background:${colors[type] || colors.info};color:#fff;padding:12px 22px;border-radius:14px;
        font-family:'Cairo',sans-serif;font-weight:700;font-size:0.9rem;box-shadow:0 8px 20px rgba(0,0,0,0.2);
        display:flex;align-items:center;gap:10px;opacity:0;transition:opacity .3s,transform .3s;transform:translateY(10px);max-width:90vw;`;
    el.innerHTML = `<span style="font-size:1rem;">${icons[type] || icons.info}</span><span>${esc(message)}</span>`;
    container.appendChild(el);
    requestAnimationFrame(() => { el.style.opacity = '1'; el.style.transform = 'translateY(0)'; });
    setTimeout(() => {
        el.style.opacity = '0';
        setTimeout(() => el.remove(), 350);
    }, 3200);
}

export async function copyText(text) {
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        return ok;
    }
}

// رسم QR داخل عنصر Canvas (يتطلب تضمين مكتبة qrcode من CDN في الصفحة)
export async function renderQr(canvas, text, size = 240) {
    const lib = globalThis.qrcode || globalThis.QRCode;
    if (!lib || typeof lib.toCanvas !== 'function') throw new Error('QRCode library not loaded');
    await lib.toCanvas(canvas, text, { width: size, margin: 2, color: { dark: '#1e272e', light: '#ffffff' } });
}

export function chunkArray(arr, size) {
    const out = [];
    for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
    return out;
}

// ترميز النصوص قبل حقنها في HTML لمنع كسر الصفحة أو حقن كود
export function esc(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export function fmtDate(value) {
    if (!value) return '—';
    let d = value;
    if (typeof value?.toDate === 'function') d = value.toDate();
    try {
        return new Date(d).toLocaleDateString('ar', { year: 'numeric', month: 'short', day: 'numeric' });
    } catch {
        return '—';
    }
}

// التحقق من صيغة الرابط المختصر للمطعم: حروف إنجليزية صغيرة وأرقام وشرطات
export const SLUG_RE = /^[a-z0-9-]{3,40}$/;

export function isValidSlug(slug) {
    return SLUG_RE.test(String(slug || '').trim());
}


// ============================================================
//  FIX-M2-CSV — تصدير قائمة الأصناف إلى ملف CSV
//  يُفتح في Excel / Google Sheets مباشرة (UTF-8 BOM)
// ============================================================
export function downloadProductsCsv(products, categories, tenantName = "menu") {
    const catMap = new Map((categories || []).map(c => [c.id, c.name]));
    const esc = (v) => `"${String(v == null ? "" : v).replace(/"/g, '""')}"`;
    const rows = [
        ["Name", "Category", "Price", "HasSizes", "S", "M", "L", "HasExtras", "Extra Name", "Extra Price", "Badge", "Description", "Image URL"]
    ];
    (products || []).forEach(p => {
        const prices = p.prices || {};
        const extra = p.extraData || {};
        rows.push([
            p.name || "",
            catMap.get(p.cat) || "",
            p.hasSizes ? "" : (prices["عادي"] || prices["regular"] || ""),
            p.hasSizes ? "yes" : "no",
            p.hasSizes ? (prices.S || "") : "",
            p.hasSizes ? (prices.M || "") : "",
            p.hasSizes ? (prices.L || "") : "",
            p.hasExtras ? "yes" : "no",
            p.hasExtras ? (extra.name || "") : "",
            p.hasExtras ? (extra.price || "") : "",
            p.badge || "",
            p.desc || "",
            p.img || ""
        ]);
    });
    const csv = "\ufeff" + rows.map(r => r.map(esc).join(",")).join("\r\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    const safeName = String(tenantName).replace(/[^\w\u0600-\u06FF-]/g, "_");
    a.href = URL.createObjectURL(blob);
    a.download = `menu-${safeName}-${new Date().toISOString().slice(0,10)}.csv`;
    document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(a.href);
}
