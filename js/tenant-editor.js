// ============================================================
//  tenant-editor.js — بيانات المطعم المشتركة بين لوحة المطور ولوحة المدير
//  يشمل: نموذج بيانات المطعم، التحقق، الاستيراد/التصدير JSON
//  ومحرر الأقسام والأصناف (يُركَّب داخل حاوية في أي صفحة)
// ============================================================

import {
    doc, getDoc, setDoc
} from "https://www.gstatic.com/firebasejs/10.0.0/firebase-firestore.js";
import { toast, chunkArray, esc, isValidSlug, copyText } from "./ui-utils.js";

// ---------- أنماط المكوّنات (تُحقن مرة واحدة وتعمل في كل الصفحات) ----------
(function injectSharedStyles() {
    if (document.getElementById('lamsa-shared-css')) return;
    const css = `
.lamsa-component{direction:rtl;font-family:'Cairo',sans-serif;color:#1e272e;}
.lamsa-component .lc-section-block{background:#fdfdfd;border:1px solid #e4e7eb;padding:20px;border-radius:18px;margin-bottom:25px;}
.lamsa-component h3{font-weight:700;margin:0 0 15px 0;color:#1e272e;display:flex;align-items:center;gap:8px;font-size:1.05rem;}
.lamsa-component label{font-weight:700;font-size:0.85rem;display:block;margin-top:12px;color:#3a4550;}
.lamsa-component input,.lamsa-component select,.lamsa-component textarea{width:100%;padding:12px 15px;margin-top:6px;border-radius:12px;border:1px solid #e4e7eb;background:#fafafa;font-size:0.95rem;font-family:inherit;color:#1e272e;box-sizing:border-box;}
.lamsa-component input:focus,.lamsa-component select:focus,.lamsa-component textarea:focus{border-color:#b38f4f;background:#fff;outline:none;}
.lamsa-component .lc-grid-2{display:grid;grid-template-columns:1fr 1fr;gap:15px;}
@media(max-width:600px){.lamsa-component .lc-grid-2{grid-template-columns:1fr;}}
.lamsa-component .lc-hint{font-size:0.72rem;color:#8a8e9b;margin-top:4px;font-weight:600;}
.lamsa-component .lc-btn{background:#008450;color:#fff;border:none;padding:13px 20px;border-radius:13px;font-weight:700;font-size:0.95rem;cursor:pointer;display:inline-flex;justify-content:center;align-items:center;gap:8px;font-family:inherit;transition:filter .2s;}
.lamsa-component .lc-btn:hover{filter:brightness(1.08);}
.lamsa-component .lc-btn:active{transform:scale(0.98);}
.lamsa-component .lc-btn:disabled{background:#aab2bd;cursor:not-allowed;}
.lamsa-component .lc-btn-secondary{background:#7f8c8d;}
.lamsa-component .lc-btn-danger{background:#e74c3c;padding:8px 14px;font-size:0.85rem;border-radius:9px;}
.lamsa-component .lc-btn-gold{background:#b38f4f;}
.lamsa-component .lc-status-row{display:flex;align-items:center;gap:10px;background:#f5f6fa;padding:12px 16px;border-radius:12px;margin-top:16px;flex-wrap:wrap;}
.lamsa-component .lc-toggle{position:relative;width:46px;height:26px;-webkit-appearance:none;appearance:none;background:#ccc;border-radius:50px;cursor:pointer;transition:.25s;margin:0;flex-shrink:0;}
.lamsa-component .lc-toggle:checked{background:#008450;}
.lamsa-component .lc-toggle::after{content:'';position:absolute;top:3px;right:3px;width:20px;height:20px;background:#fff;border-radius:50%;transition:.25s;}
.lamsa-component .lc-toggle:checked::after{transform:translateX(-20px);}
.menu-editor .me-add-cat-row{display:flex;gap:10px;}
.menu-editor .me-add-cat-row input{margin-top:0;}
.menu-editor .me-add-cat-row .me-btn{white-space:nowrap;width:150px;background:#008450;color:#fff;border:none;border-radius:12px;font-weight:700;cursor:pointer;font-family:inherit;font-size:0.9rem;}
.menu-editor .me-cat-list{display:flex;flex-wrap:wrap;gap:10px;margin-top:15px;}
.menu-editor .me-cat-badge{background:#edf2f7;padding:6px 14px;border-radius:50px;display:flex;align-items:center;gap:8px;font-size:0.9rem;font-weight:600;border:1px solid #cbd5e0;}
.menu-editor .me-cat-badge .me-cat-del{color:#e74c3c;cursor:pointer;}
/* FIX-EDIT-CAT */
.menu-editor .me-cat-badge .me-cat-edit{color:#3498db;cursor:pointer;margin-right:4px;}
.menu-editor .me-cat-badge .me-cat-edit:hover{color:#2471a3;}
.menu-editor .me-cat-badge .me-cat-count{background:#b38f4f;color:#fff;border-radius:50px;padding:0 8px;font-size:0.7rem;}
.menu-editor .me-checkbox-group{display:flex;gap:20px;margin:15px 0;background:#f5f6fa;padding:12px;border-radius:12px;}
.menu-editor .me-checkbox-group label{display:flex;align-items:center;gap:8px;margin:0;cursor:pointer;}
.menu-editor .me-checkbox-group input{width:auto;margin:0;accent-color:#008450;}
.menu-editor .me-price-row{display:flex;gap:12px;margin-top:5px;}
.menu-editor .me-price-group{flex:1;}
.menu-editor .me-btn-group{display:flex;gap:10px;margin-top:20px;}
.menu-editor .me-btn-group .me-btn{flex:1;border:none;border-radius:13px;padding:13px;font-weight:700;font-size:0.95rem;cursor:pointer;font-family:inherit;background:#008450;color:#fff;}
.menu-editor .me-btn-group .me-btn-cancel-edit{flex:0 0 auto;background:#7f8c8d;padding:13px 22px;}
.menu-editor .me-list-head{display:flex;justify-content:space-between;align-items:center;gap:15px;margin:25px 0 15px 0;flex-wrap:wrap;}
.menu-editor .me-list-head h3{margin:0;}
.menu-editor .me-list-head .me-search{width:220px;max-width:100%;margin-top:0;}
.menu-editor .me-prod-grid{display:grid;grid-template-columns:1fr;gap:18px;}
@media(min-width:750px){.menu-editor .me-prod-grid{grid-template-columns:1fr 1fr;}}
.menu-editor .me-prod-card{background:#fafafa;border:1px solid #e4e7eb;border-radius:18px;padding:15px;display:flex;flex-direction:column;gap:12px;}
.menu-editor .me-prod-main{display:flex;align-items:center;justify-content:space-between;gap:12px;}
.menu-editor .me-prod-details{display:flex;align-items:center;gap:12px;min-width:0;}
.menu-editor .me-prod-img{width:55px;height:55px;border-radius:12px;object-fit:cover;background:#eee;flex-shrink:0;}
.menu-editor .me-prod-details h4{margin:0;font-size:0.95rem;font-weight:700;}
.menu-editor .me-prod-details p{margin:2px 0 0 0;font-size:0.78rem;color:#7f8c8d;}
.menu-editor .me-prod-cat{color:#b38f4f !important;font-weight:700 !important;}
.menu-editor .me-actions{display:flex;gap:8px;flex-shrink:0;}
.menu-editor .me-action-btn{width:36px;height:36px;border-radius:10px;display:flex;justify-content:center;align-items:center;cursor:pointer;color:#fff;border:none;font-size:0.85rem;}
.menu-editor .me-action-btn.me-edit{background:#3498db;}
.menu-editor .me-action-btn.me-del{background:#e74c3c;}
.menu-editor .me-quick-img{display:flex;gap:6px;}
.menu-editor .me-quick-img input{padding:8px 10px;font-size:0.78rem;margin:0;}
.menu-editor .me-quick-img .me-quick-btn{border:none;border-radius:8px;background:#b38f4f;color:#fff;padding:8px 12px;font-size:0.78rem;font-weight:700;cursor:pointer;white-space:nowrap;font-family:inherit;}
.menu-editor .me-img-preview-wrap{margin-top:10px;}
.menu-editor .me-img-preview-wrap img{width:70px;height:70px;border-radius:12px;object-fit:cover;border:2px solid #b38f4f;}
.menu-editor .me-empty{color:#8a8e9b;font-size:0.9rem;padding:20px;text-align:center;grid-column:1/-1;}
.menu-editor .me-cat-badge .me-cat-badge-lbl{display:inline-block;padding:1px 7px;border-radius:50px;font-size:.58rem;font-weight:800;color:#fff;margin-right:5px;}
.menu-editor .me-cat-badge .me-cat-badge-lbl.cat-new{background:linear-gradient(135deg,#10b981,#008450);}
.menu-editor .me-cat-badge .me-cat-badge-lbl.cat-featured{background:linear-gradient(135deg,#f59e0b,#d97706);}
.menu-editor .me-cat-badge .me-cat-badge-lbl.cat-bestseller{background:linear-gradient(135deg,#ef4444,#b91c1c);}
.menu-editor .me-cat-badge .me-cat-badge-lbl.cat-offer{background:linear-gradient(135deg,#8b5cf6,#6d28d9);}
.menu-editor .me-cat-badge .me-move-btn{background:#fff;border:1px solid #cbd5e0;color:#4a5568;width:22px;height:22px;border-radius:6px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;font-size:.7rem;transition:.15s;padding:0;}
.menu-editor .me-cat-badge .me-move-btn:hover{background:#b38f4f;color:#fff;border-color:#b38f4f;}
.menu-editor .me-cat-badge .me-move-btn:disabled{opacity:.3;cursor:not-allowed;}
.menu-editor .me-move-arrows{display:inline-flex;gap:3px;margin-right:4px;}
.menu-editor .me-cat-badge{flex-wrap:wrap;}
.menu-editor .me-img-upload-row{display:flex;gap:8px;margin-top:6px;align-items:center;flex-wrap:wrap;}
.menu-editor .me-upload-btn{background:#3498db;color:#fff;border:none;padding:11px 16px;border-radius:11px;font-weight:700;font-size:.85rem;cursor:pointer;font-family:inherit;display:inline-flex;align-items:center;gap:7px;white-space:nowrap;}
.menu-editor .me-upload-btn:disabled{background:#aab2bd;cursor:wait;}
.menu-editor .me-upload-btn i{font-size:.9rem;}
.menu-editor .me-upload-progress{font-size:.72rem;color:#3498db;font-weight:700;}
.menu-editor .me-draft-pill{display:inline-flex;align-items:center;gap:5px;font-size:.66rem;color:#008450;background:#e6f6ee;padding:3px 9px;border-radius:50px;font-weight:700;margin-right:8px;opacity:0;transition:opacity .3s ease;}
.menu-editor .me-draft-pill.show{opacity:1;}
.menu-editor .me-draft-pill i{font-size:.68rem;}
.menu-editor .me-cat-badge[draggable="true"]{cursor:grab;transition:transform .2s ease,box-shadow .2s ease,opacity .2s ease;}
.menu-editor .me-cat-badge[draggable="true"]:active{cursor:grabbing;}
.menu-editor .me-cat-badge.dragging{opacity:.35;transform:scale(.95);}
.menu-editor .me-cat-badge.drag-over{box-shadow:0 0 0 3px rgba(179,143,79,.35);transform:scale(1.06);}
.menu-editor .me-prod-card[draggable="true"]{cursor:grab;transition:transform .2s ease,box-shadow .2s ease,opacity .2s ease;}
.menu-editor .me-prod-card[draggable="true"]:active{cursor:grabbing;}
.menu-editor .me-prod-card.dragging{opacity:.35;transform:scale(.97);}
.menu-editor .me-prod-card.drag-over{box-shadow:0 0 0 3px rgba(179,143,79,.35);border-color:#b38f4f;transform:translateY(-2px);}
.menu-editor .me-drag-hint{font-size:.7rem;color:#8a8e9b;font-weight:600;margin-right:8px;background:#f1f2f6;padding:3px 10px;border-radius:50px;display:inline-flex;align-items:center;gap:5px;}
.menu-editor .me-drag-hint i{font-size:.72rem;color:#b38f4f;}
.menu-editor .me-badge-select{width:100%;padding:12px 15px;border-radius:12px;border:1px solid #e4e7eb;background:#fafafa;font-family:inherit;font-size:0.95rem;color:#1e272e;margin-top:6px;box-sizing:border-box;}
.menu-editor .me-badge-select:focus{border-color:#b38f4f;background:#fff;outline:none;}
.menu-editor .me-p-badge{display:inline-block;padding:2px 8px;border-radius:50px;font-size:0.6rem;font-weight:800;color:#fff;margin-right:6px;vertical-align:middle;}
.menu-editor .me-p-badge.badge-new{background:linear-gradient(135deg,#10b981,#008450);}
.menu-editor .me-p-badge.badge-featured{background:linear-gradient(135deg,#f59e0b,#d97706);}
.menu-editor .me-p-badge.badge-bestseller{background:linear-gradient(135deg,#ef4444,#b91c1c);}
.tenant-info-editor .lc-logo-preview{width:80px;height:80px;border-radius:50%;object-fit:cover;border:3px solid #b38f4f;margin-top:8px;}
.tenant-info-editor .lc-link-box{display:flex;gap:8px;background:#f5f6fa;border:1px dashed #cbd5e0;padding:10px;border-radius:12px;direction:ltr;align-items:center;}
.tenant-info-editor .lc-link-box span{flex:1;font-size:0.8rem;color:#555;word-break:break-all;direction:ltr;text-align:left;}
.tenant-info-editor .lc-link-box button{border:none;background:#b38f4f;color:#fff;border-radius:8px;padding:8px 12px;font-size:0.75rem;font-weight:700;cursor:pointer;font-family:inherit;white-space:nowrap;}
`;
    const style = document.createElement('style');
    style.id = 'lamsa-shared-css';
    style.textContent = css;
    document.head.appendChild(style);
})();

// ---------- البنية المعيارية لبيانات مطعم ----------
export function emptyTenant() {
    return {
        slug: "",
        name: "",
        tagline: "أهلاً وسهلاً بكم",
        logo: "",
        headerImage: "",
        currency: "₪",
        whatsapp: "",
        phone: "",
        address: "",
        mapsUrl: "",
        instagram: "",
        facebook: "",
        tiktok: "",
        telegram: "",
        snapchat: "",
        loadingIcon: "",
        active: true,
        createdAt: new Date()
    };
}

// الحقول القابلة للتحرير في النموذج (slug و active يُداران خارجياً في لوحة المدير)
export const TENANT_FIELDS = [
    { key: "name", label: "اسم المطعم / الكافيه", type: "text", placeholder: "مثال: مطعم وكافيه الرونق", required: true },
    { key: "slug", label: "الرابط المختصر (بالإنجليزية فقط)", type: "slug", placeholder: "al-rawnaq", required: true, hint: "حروف إنجليزية صغيرة وأرقام وشرطة فقط — سيصبح رابط المطعم /r/al-rawnaq" },
    { key: "tagline", label: "الجملة الترحيبية", type: "text", placeholder: "أهلاً بك في عالم الضيافة الفاخرة", required: false },
    { key: "logo", label: "رابط الشعار (URL)", type: "url", placeholder: "https://...", required: false },
    { key: "headerImage", label: "صورة الغلاف للهيدر (URL)", type: "url", placeholder: "https://...", required: false },
    { key: "currency", label: "رمز العملة", type: "select", options: ["₪", "$", "€", "JD", "SAR", "AED", "TRY"], required: true },
    { key: "whatsapp", label: "رقم الواتساب (بصيغة دولية بدون +)", type: "tel", placeholder: "972569665050", hint: "مثال: 972569665050 — تصل إليه الطلبات", required: true },
    { key: "phone", label: "رقم الهاتف للاتصال", type: "tel", placeholder: "0599080101", required: false },
    { key: "address", label: "العنوان", type: "text", placeholder: "المدينة، الحي، اسم الشارع", required: false },
    { key: "mapsUrl", label: "رابط الموقع على خرائط جوجل", type: "url", placeholder: "https://maps.app.goo.gl/...", required: false },
    { key: "instagram", label: "رابط انستغرام", type: "url", placeholder: "https://instagram.com/...", required: false },
    { key: "facebook", label: "رابط فيسبوك", type: "url", placeholder: "https://facebook.com/...", required: false },
    { key: "tiktok", label: "رابط تيك توك", type: "url", placeholder: "https://tiktok.com/@...", required: false },
    { key: "telegram", label: "رابط تيليجرام", type: "url", placeholder: "https://t.me/...", required: false },
    { key: "snapchat", label: "رابط سناب شات", type: "url", placeholder: "https://snapchat.com/add/username", required: false },
    { key: "loadingIcon", label: "أيقونة التحميل (اختياري)", type: "url", placeholder: "https://...", required: false, hint: "تظهر أثناء فتح صفحة المنيو وتُملأ تدريجياً — إن تُركت فارغة يُستخدم الشعار" }
];

// التحقق من صحة بيانات مطعم كائن JS (يُستخدم قبل الحفظ وفي الاستيراد)
export function validateTenant(t, { requireSlug = true } = {}) {
    const errors = [];
    if (!t.name || !String(t.name).trim()) errors.push("اسم المطعم مطلوب");
    if (requireSlug) {
        if (!isValidSlug(t.slug)) errors.push("الرابط المختصر غير صالح (٣-٤٠ حرفاً إنجليزياً صغيراً/رقماً/شرطة)");
    }
    if (!t.whatsapp || !/^\d{8,15}$/.test(String(t.whatsapp).replace(/\D/g, ""))) {
        errors.push("رقم الواتساب مطلوب بصيغة دولية (أرقام فقط 8-15 خانة)");
    }
    for (const k of ["logo", "headerImage", "mapsUrl", "instagram", "facebook", "tiktok", "telegram", "snapchat", "loadingIcon"]) {
        const v = String(t[k] || "").trim();
        if (v && !/^https?:\/\//i.test(v)) errors.push(`حقل ${k} يجب أن يكون رابطاً يبدأ بـ http(s)://`);
    }
    return errors;
}

// ---------- تصدير / استيراد JSON ----------
const EXPORTABLE_KEYS = ["slug", "name", "tagline", "logo", "headerImage", "currency", "whatsapp", "phone", "address", "mapsUrl", "instagram", "facebook", "tiktok", "telegram", "snapchat", "loadingIcon", "active"];

export function tenantToJson(tenant, categories, products) {
    const info = {};
    for (const k of EXPORTABLE_KEYS) info[k] = tenant[k] ?? "";
    // slug = معرف المستند — نحفظه ضمنياً ويُستخدم عند الاستيراد لتحديد المطعم
    return {
        slug: tenant.slug,
        info,
        categories: (categories || []).map(c => ({ id: c.id, name: c.name, badge: c.badge || null })),
        products: (products || []).map(p => ({
            id: p.id,
            name: p.name,
            cat: p.cat,
            img: p.img || "",
            desc: p.desc || "",
            hasSizes: !!p.hasSizes,
            hasExtras: !!p.hasExtras,
            prices: p.prices || {},
            extraData: p.extraData || null,
            extras: Array.isArray(p.extras) ? p.extras : (p.extraData ? [p.extraData] : []),
            badge: p.badge || null
        }))
    };
}

// تحويل JSON خام (من ملف أو لصق) إلى { tenant, categories, products, warnings }
// يدعم أيضاً الصيغ القديمة المبسطة ويصلح الأخطاء الشائعة
export function parseImportPayload(rawText) {
    const warnings = [];
    let data;
    try {
        data = JSON.parse(rawText);
    } catch (e) {
        throw new Error("الملف ليس JSON صالحاً: " + e.message);
    }

    // صيغتان مدعومتان: { info, categories, products } أو البنية المسطحة مباشرة
    const info = data.info || data;
    const cats = data.categories || [];
    const prods = data.products || [];

    const tenant = emptyTenant();
    const str = (v) => (v == null ? "" : String(v).trim());

    tenant.slug = str(info.slug).toLowerCase();
    tenant.name = str(info.name);
    tenant.tagline = str(info.tagline) || "أهلاً وسهلاً بكم";
    tenant.logo = str(info.logo);
    tenant.headerImage = str(info.headerImage);
    tenant.currency = str(info.currency) || "₪";
    tenant.whatsapp = String(info.whatsapp || "").replace(/\D/g, "");
    tenant.phone = String(info.phone || "").replace(/\D/g, "");
    tenant.address = str(info.address);
    tenant.mapsUrl = str(info.mapsUrl);
    tenant.instagram = str(info.instagram);
    tenant.facebook = str(info.facebook);
    tenant.tiktok = str(info.tiktok);
    tenant.telegram = str(info.telegram);
    tenant.snapchat = str(info.snapchat);
    tenant.loadingIcon = str(info.loadingIcon);
    tenant.active = info.active !== false;

    // الأقسام: قد تكون سلاسل نصية أو كائنات { name, products }
    // نبني مدخلات الأقسام مع أصنافها المتداخلة، ثم نضيف أصناف المستوى الأعلى إن وجدت
    const catEntries = [];
    const catIdByName = new Map();
    (Array.isArray(cats) ? cats : []).forEach((c, i) => {
        const isStr = typeof c === 'string';
        const name = isStr ? c.trim() : str(c && c.name);
        if (!name) { warnings.push(`تم تجاهل قسم رقم ${i + 1} لعدم وجود اسم`); return; }
        const id = (!isStr && str(c.id)) || `cat-${i + 1}-${Date.now().toString(36)}`;
        const catBadge = (!isStr && ['new','featured','bestseller','offer'].includes(c.badge)) ? c.badge : null;
        catEntries.push({ id, name, badge: catBadge, products: (!isStr && Array.isArray(c.products)) ? c.products : [] });
        if (!catIdByName.has(name)) catIdByName.set(name, id);
    });
    const categories = catEntries.map(e => ({ id: e.id, name: e.name, badge: e.badge || null }));

    // الأصناف: من داخل الأقسام (الصيغة المتداخلة) + من المستوى الأعلى (الصيغة المسطحة)
    const rawProds = [];
    catEntries.forEach(e => e.products.forEach(p => rawProds.push({ p, nestedCatId: e.id })));
    (Array.isArray(prods) ? prods : []).forEach(p => rawProds.push({ p, nestedCatId: null }));

    // معالجة كل صنف: إصلاح الأسماء البديلة للحقول تلقائياً
    const products = [];
    rawProds.forEach(({ p, nestedCatId }, i) => {
        const name = str(p && (p.name || p.title));
        if (!name) { warnings.push(`تم تجاهل صنف رقم ${i + 1} لعدم وجود اسم`); return; }
        let catId = nestedCatId || null;
        if (!catId) {
            const catRaw = p && str(p.cat || p.category || p.catId);
            if (catRaw) {
                // إن كان الاسم موجوداً نربطه، وإلا ننشئ قسماً جديداً تلقائياً
                if (catIdByName.has(catRaw)) catId = catIdByName.get(catRaw);
                else {
                    const newId = `cat-auto-${i}-${Date.now().toString(36)}`;
                    catIdByName.set(catRaw, newId);
                    categories.push({ id: newId, name: catRaw });
                    warnings.push(`تم إنشاء قسم جديد تلقائياً: «${catRaw}»`);
                    catId = newId;
                }
            }
        }
        let prices = (p && p.prices) || {};
        let hasSizes = !!(p && p.hasSizes);
        let hasExtras = !!(p && p.hasExtras);
        // صيغة مبسطة: price موحد أو {S,M,L}
        if (p && p.price != null && Object.keys(prices).length === 0) {
            prices = { "عادي": Number(p.price) || 0 };
        }
        if (p && p.sizes && !hasSizes) { prices = p.sizes; hasSizes = true; }
        // تأكد أسماء المفاتيح للأسعار
        const norm = {};
        for (const [k, v] of Object.entries(prices || {})) norm[k] = Number(v) || 0;
        prices = norm;

        let extras = [];
        if (p && Array.isArray(p.extras)) {
            extras = p.extras.filter(e => e && str(e.name)).map(e => ({ name: str(e.name), price: Number(e.price) || 0 }));
        }
        let extraData = (p && p.extraData) || null;
        if (p && p.extra && !extraData) {
            extraData = { name: str(p.extra.name) || "إضافة", price: Number(p.extra.price) || 0 };
            hasExtras = true;
        }
        if (extraData && typeof extraData === "object" && !Array.isArray(extraData)) {
            extraData = { name: str(extraData.name) || "إضافة", price: Number(extraData.price) || 0 };
        } else if (extraData) {
            extraData = null;
        }
        if (extraData && !extras.length) extras = [extraData];
        if (extras.length) {
            extraData = extras[0];
            hasExtras = true;
        }
        if (hasExtras && !extras.length) hasExtras = false;

        const badge = (p && ['new','featured','bestseller'].includes(p.badge)) ? p.badge : null;
        products.push({
            id: (p && str(p.id)) || `prod-${i + 1}-${Date.now().toString(36)}`,
            name,
            cat: catId,
            img: str(p && p.img || p && p.image),
            desc: str(p && p.desc || p && p.description),
            hasSizes, hasExtras, prices, extraData, extras, badge,
            order: i
        });
    });

    return { tenant, categories, products, warnings };
}

// ---------- عمليات Firestore للبقيّة ----------
export async function saveTenantToDb(db, tenant, { isNew } = {}) {
    const errors = validateTenant(tenant, { requireSlug: true });
    if (errors.length) throw new Error(errors.join(" • "));
    const payload = { ...tenant };
    delete payload.slug;
    const ref = doc(db, "tenants", tenant.slug);
    const snap = await getDoc(ref);
    if (snap.exists() && isNew) throw new Error(`الرابط المختصر «${tenant.slug}» مستخدم مسبقاً لمطعم آخر`);
    await setDoc(ref, payload, { merge: true });
    return tenant.slug;
}

export async function saveMenuToDb() {
    // V3: المنيو التشغيلي يُكتب في SQLite المحلية فقط، والسحابة تستقبل
    // نسخة منشورة موقّعة عبر Cloud Function. لا كتابة مباشرة من المتصفح.
    const error = new Error('الكتابة السحابية للمنيو معطّلة في V3 — عدّل المنيو في تطبيق Lamsa Local ثم انشره');
    error.code = 'CLOUD_WRITES_DISABLED';
    throw error;
}

/**
 * V3: المصدر السحابي الوحيد للمنيو هو النسخة المنشورة.
 * لا نقرأ categories/products التشغيلية القديمة في لوحات العرض.
 */
export async function loadPublishedMenu(db, slug) {
    const snap = await getDoc(doc(db, "tenants", slug, "menu_versions", "published"));
    if (!snap.exists()) return { categories: [], products: [], version: null, publishedAt: null };
    const data = snap.data() || {};
    const catalog = data.catalog && typeof data.catalog === 'object' ? data.catalog : {};
    const categories = (Array.isArray(catalog.categories) ? catalog.categories : []).map(c => ({ ...c }));
    const products = (Array.isArray(catalog.products) ? catalog.products : []).map(p => ({ ...p }));
    categories.sort((a, b) => ((a.order ?? 999999) - (b.order ?? 999999)));
    products.sort((a, b) => ((a.order ?? 999999) - (b.order ?? 999999)));
    return {
        categories,
        products,
        version: data.version ?? data.versionNo ?? null,
        publishedAt: data.publishedAt || null,
        status: data.status || null,
        active: data.active !== false && data.unpublished !== true
    };
}

// ============================================================
//  محرر المنيو (أقسام + أصناف) — مكوّن يعمل داخل عنصر حاوية
//  يستخدمه: لوحة المطور (تبويب المطاعم) ولوحة مدير المطعم
// ============================================================

export function createMenuEditor(container, { db, tenantSlug, tenantCurrency = "₪", onDirty, readonly = false }) {
    if (container) {
        container.innerHTML = `
            <div class="lc-section-block" style="line-height:1.9;">
                <h3><i class="fa-solid fa-laptop"></i> تحرير المنيو أصبح محلياً</h3>
                <p>في V3 أصبحت SQLite المحلية هي المصدر الوحيد للمنيو التشغيلي.
                لا يمكن تعديل الأقسام أو الأصناف من لوحة سحابية.</p>
                <p>افتح تطبيق <b>Lamsa Local</b> أو واجهة التشغيل المحلية، عدّل المنيو،
                ثم اضغط <b>نشر المنيو</b> لتظهر النسخة المنشورة هنا.</p>
            </div>`;
    }
    return { reload: async () => {}, destroy() {}, isDirty: () => false };
}

export function createTenantInfoEditor(container, { db, tenantSlug, canEditStatus = false, getPublicLink, onSaved }) {
    const $ = (sel) => container.querySelector(sel);

    const fieldDefs = TENANT_FIELDS.filter(f => f.key !== 'slug');

    container.innerHTML = `
    <div class="tenant-info-editor lamsa-component">
        <div class="lc-section-block">
            <h3><i class="fa-solid fa-shop"></i> بيانات المطعم والتواصل</h3>
            <div class="lc-link-box">
                <span class="lc-public-link"></span>
                <button type="button" class="lc-copy-link"><i class="fa-solid fa-copy"></i> نسخ</button>
            </div>
            <div class="lc-grid-2">
                ${fieldDefs.map(f => `
                    <div>
                        <label>${f.label}${f.required ? ' *' : ''}</label>
                        ${f.type === 'select'
                            ? `<select class="lc-f" data-key="${f.key}">${f.options.map(o => `<option value="${o}">${o}</option>`).join('')}</select>`
                            : `<input type="${f.type === 'tel' ? 'tel' : f.type === 'url' ? 'url' : 'text'}" class="lc-f" data-key="${f.key}" placeholder="${esc(f.placeholder || '')}" ${f.required ? 'required' : ''}>`}
                        ${f.hint ? `<div class="lc-hint">${esc(f.hint)}</div>` : ''}
                    </div>`).join('')}
            </div>
            <div>
                <label>معاينة الشعار</label>
                <div class="lc-logo-wrap"></div>
            </div>
            ${canEditStatus ? `
            <div class="lc-status-row">
                <input type="checkbox" class="lc-toggle lc-f-active" id="lc-active-toggle">
                <label for="lc-active-toggle" style="margin:0;cursor:pointer;">المطعم مفعّل ومرئي للعملاء (أطفئه لإيقاف المنيو مؤقتاً دون حذفه)</label>
            </div>` : ''}
            <div class="lc-status-row" style="justify-content:flex-end;">
                <button type="button" class="lc-btn lc-btn-save" style="min-width:200px;"><i class="fa-solid fa-cloud-arrow-up"></i> حفظ بيانات المطعم</button>
            </div>
        </div>
    </div>`;

    async function load() {
        try {
            const snap = await getDoc(doc(db, "tenants", tenantSlug));
            const t = snap.exists() ? snap.data() : {};
            for (const f of fieldDefs) {
                const el = container.querySelector(`.lc-f[data-key="${f.key}"]`);
                if (el) el.value = t[f.key] != null ? t[f.key] : (f.key === 'currency' ? '₪' : '');
            }
            if (canEditStatus) $('.lc-f-active').checked = t.active !== false;
            renderLogoPreview();
            const link = getPublicLink ? getPublicLink(tenantSlug) : `/r/${tenantSlug}`;
            $('.lc-public-link').textContent = link;
        } catch (err) {
            toast('تعذر تحميل بيانات المطعم: ' + err.message, 'error');
        }
    }

    function renderLogoPreview() {
        const url = container.querySelector(`.lc-f[data-key="logo"]`).value.trim();
        const wrap = $('.lc-logo-wrap');
        wrap.innerHTML = url
            ? `<img class="lc-logo-preview" src="${esc(url)}" onerror="this.style.display='none'">`
            : `<span class="lc-hint">لا يوجد شعار — أضف رابط صورة في حقل «رابط الشعار».</span>`;
    }

    container.querySelector(`.lc-f[data-key="logo"]`).addEventListener('input', renderLogoPreview);

    $('.lc-copy-link')?.addEventListener('click', async () => {
        const ok = await copyText($('.lc-public-link').textContent);
        toast(ok ? 'تم نسخ الرابط' : 'تعذر النسخ', ok ? 'success' : 'error');
    });

    $('.lc-btn-save').addEventListener('click', async () => {
        const payload = {};
        for (const f of fieldDefs) {
            const el = container.querySelector(`.lc-f[data-key="${f.key}"]`);
            if (!el) continue;
            let v = el.value.trim();
            if (f.key === 'whatsapp' || f.key === 'phone') v = v.replace(/\D/g, '');
            payload[f.key] = v;
        }
        payload.slug = tenantSlug;
        const errors = validateTenant(payload, { requireSlug: false });
        if (canEditStatus) payload.active = $('.lc-f-active').checked;
        delete payload.slug;
        if (errors.length) { toast(errors.join(' • '), 'error'); return; }
        const btn = $('.lc-btn-save');
        btn.disabled = true;
        try {
            await setDoc(doc(db, "tenants", tenantSlug), payload, { merge: true });
            toast('تم حفظ بيانات المطعم بنجاح');
            onSaved?.(payload);
        } catch (err) {
            toast('فشل الحفظ: ' + err.message, 'error');
        } finally {
            btn.disabled = false;
        }
    });

    load();

    return { refresh: load };
}
