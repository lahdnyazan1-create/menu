// ============================================================
//  tenant-editor.js — بيانات المطعم المشتركة بين لوحة المطور ولوحة المدير
//  يشمل: نموذج بيانات المطعم، التحقق، الاستيراد/التصدير JSON
//  ومحرر الأقسام والأصناف (يُركَّب داخل حاوية في أي صفحة)
// ============================================================

import {
    collection, doc, getDocs, getDoc, setDoc, updateDoc, deleteDoc, addDoc, writeBatch, query, where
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

export async function saveMenuToDb(db, slug, categories, products, { replace = true } = {}) {
    // نجهز قائمة العمليات ثم ننفذها على دفعات (حد Firestore: 500 عملية للدفعة)
    const ops = [];
    if (replace) {
        const oldCats = await getDocs(collection(db, "tenants", slug, "categories"));
        oldCats.forEach(d => ops.push({ type: 'delete', ref: d.ref }));
        const oldProds = await getDocs(collection(db, "tenants", slug, "products"));
        oldProds.forEach(d => ops.push({ type: 'delete', ref: d.ref }));
    }
    for (let i = 0; i < categories.length; i++) {
        const c = categories[i];
        ops.push({ type: 'set', ref: doc(db, "tenants", slug, "categories", c.id), data: { name: c.name, badge: c.badge || null, order: i, createdAt: new Date() } });
    }
    for (let i = 0; i < products.length; i++) {
        const p = products[i];
        ops.push({
            type: 'set', ref: doc(db, "tenants", slug, "products", p.id),
            data: {
                name: p.name, cat: p.cat, img: p.img, desc: p.desc,
                hasSizes: p.hasSizes, hasExtras: p.hasExtras, prices: p.prices, extraData: p.extraData,
                extras: Array.isArray(p.extras) ? p.extras : (p.extraData ? [p.extraData] : []),
                badge: p.badge || null,
                order: i,
                createdAt: new Date()
            }
        });
    }
    for (const part of chunkArray(ops, 400)) {
        const batch = writeBatch(db);
        for (const op of part) op.type === 'delete' ? batch.delete(op.ref) : batch.set(op.ref, op.data);
        await batch.commit();
    }
}

export async function loadMenuFromDb(db, slug) {
    const catsSnap = await getDocs(collection(db, "tenants", slug, "categories"));
    const prodsSnap = await getDocs(collection(db, "tenants", slug, "products"));
    const categories = [];
    catsSnap.forEach(d => categories.push({ id: d.id, ...d.data() }));
    const products = [];
    prodsSnap.forEach(d => products.push({ id: d.id, ...d.data() }));
    categories.sort((a, b) => ((a.order ?? 999999) - (b.order ?? 999999)));
    products.sort((a, b) => ((a.order ?? 999999) - (b.order ?? 999999)));
    return { categories, products };
}

// ============================================================
//  محرر المنيو (أقسام + أصناف) — مكوّن يعمل داخل عنصر حاوية
//  يستخدمه: لوحة المطور (تبويب المطاعم) ولوحة مدير المطعم
// ============================================================

export function createMenuEditor(container, { db, tenantSlug, tenantCurrency = "₪", onDirty, readonly = false }) {
    const state = {
        categories: [], products: [],
        editingProdId: null,
        filter: 'all'
    };
    const $ = (sel) => container.querySelector(sel);
    function extrasFromProduct(p) {
        if (Array.isArray(p?.extras) && p.extras.length) return p.extras;
        if (p?.extraData && p.extraData.name) return [p.extraData];
        return [];
    }
    function renderExtraRows(rows) {
        const list = $('.me-extras-list');
        if (!list) return;
        const items = rows && rows.length ? rows : [{ name: '', price: '' }];
        list.innerHTML = items.map((ex) => `
            <div class="me-price-row me-extra-line" style="display:flex;align-items:center;">
                <div class="me-price-group"><input type="text" class="me-extra-name" placeholder="اسم الإضافة (مثال: جبنة)" value="${esc(ex.name || '')}"></div>
                <div class="me-price-group"><input type="number" class="me-extra-price" placeholder="سعر الإضافة" value="${ex.price ?? ''}"></div>
                <button type="button" class="me-del-extra" title="حذف" style="background:#edf2f7;border:none;border-radius:8px;width:36px;height:36px;cursor:pointer;font-size:1.1rem;">×</button>
            </div>`).join('');
    }
    function collectExtras() {
        return [...container.querySelectorAll('.me-extra-line')].map(row => ({
            name: (row.querySelector('.me-extra-name')?.value || '').trim(),
            price: +(row.querySelector('.me-extra-price')?.value) || 0
        })).filter(e => e.name).slice(0, 12);
    }

    // ---------- بناء الهيكل ----------
    container.innerHTML = `
        <div class="menu-editor lamsa-component">
        <div class="me-section-block lc-section-block">
            <h3><i class="fa-solid fa-folder-plus"></i> الأقسام (<span class="me-cat-count">0</span>) <span class="me-drag-hint"><i class="fa-solid fa-hand-pointer"></i> اسحب لإعادة الترتيب</span></h3>
            <div class="me-add-cat-row" style="flex-wrap:wrap;">
                <input type="text" class="me-new-cat" placeholder="اسم القسم الجديد (مثال: وافل وكريب)" style="flex:1;min-width:180px;">
                <select class="me-new-cat-badge" style="padding:12px;border-radius:12px;border:1px solid #e4e7eb;background:#fafafa;font-family:inherit;font-size:.9rem;">
                    <option value="">— بدون شارة —</option>
                    <option value="new">جديد</option>
                    <option value="featured">مميز</option>
                    <option value="bestseller">الأكثر طلباً</option>
                    <option value="offer">عرض خاص</option>
                </select>
                <button class="me-btn me-btn-add-cat">إضافة قسم</button>
            </div>
            <div class="me-cat-list"></div>
        </div>

        <div class="me-section-block lc-section-block">
            <h3 class="me-form-title"><i class="fa-solid fa-circle-plus"></i> إضافة صنف جديد</h3>
            <div class="lc-grid-2">
                <div><label>اسم الصنف *</label><input type="text" class="me-p-name" placeholder="مثال: كابتشينو"></div>
                <div><label>القسم *</label><select class="me-p-cat"></select></div>
            </div>
            <label>رابط صورة الصنف (URL)</label>
<div class="me-img-upload-row">
  <input type="text" class="me-p-img" placeholder="https://..." style="flex:1;min-width:180px;">
  <button type="button" class="me-upload-btn"><i class="fa-solid fa-cloud-arrow-up"></i> رفع صورة</button>
  <input type="file" class="me-p-img-file" accept="image/*" style="display:none;">
  <span class="me-upload-progress"></span>
</div>
            <div class="me-img-preview-wrap" style="display:none;">
                <img class="me-img-preview" src="" alt="">
            </div>
            <label>الوصف والمكونات (اختياري)</label>
            <textarea class="me-p-desc" rows="2" placeholder="اكتب المكونات أو تفاصيل العرض هنا..."></textarea>

            <div class="me-checkbox-group">
                <label><input type="checkbox" class="me-has-sizes"> أحجام (S/M/L)</label>
                <label><input type="checkbox" class="me-has-extras"> إضافات اختيارية</label>
            </div>

            <label style="margin-top:15px;">الشارة على الصنف (اختياري)</label>
            <select class="me-badge-select">
                <option value="">— بدون شارة —</option>
                <option value="new">جديد</option>
                <option value="featured">مميز</option>
                <option value="bestseller">الأكثر طلباً</option>
            </select>

            <div class="me-price-row me-sizes-row" style="display:none;">
                <div class="me-price-group"><input type="number" class="me-price-s" placeholder="سعر صغير S"></div>
                <div class="me-price-group"><input type="number" class="me-price-m" placeholder="سعر وسط M"></div>
                <div class="me-price-group"><input type="number" class="me-price-l" placeholder="سعر كبير L"></div>
            </div>
            <div class="me-price-row me-normal-row">
                <div class="me-price-group"><input type="number" class="me-price-n" placeholder="السعر الموحد"></div>
            </div>

            <div class="me-extras-wrap me-extras-row" style="display:none; flex-direction:column; gap:8px; margin-top:10px;">
                <div class="me-extras-list"></div>
                <button type="button" class="me-add-extra" style="align-self:flex-start;background:#edf2f7;color:#1e272e;border:none;padding:8px 14px;border-radius:10px;font-weight:700;cursor:pointer;font-family:inherit;font-size:.82rem;">+ إضافة خيار آخر</button>
            </div>

            <div class="me-btn-group">
                <button class="me-btn me-btn-save-prod"><i class="fa-solid fa-floppy-disk"></i> حفظ ونشر الصنف</button>
                <button class="me-btn me-btn-cancel-edit" style="display:none;">إلغاء التعديل</button>
            </div>
            <div style="text-align:center;margin-top:10px;"><span class="me-draft-pill"><i class="fa-solid fa-circle-check"></i> تم الحفظ كمسودة</span></div>
        </div>

        <div class="me-list-head">
            <h3><i class="fa-solid fa-list-ul"></i> الأصناف (<span class="me-prod-count">0</span>) <span class="me-drag-hint"><i class="fa-solid fa-hand-pointer"></i> اسحب لإعادة الترتيب</span></h3>
            <input type="text" class="me-search" placeholder="ابحث بالاسم...">
        </div>
        <div class="me-prod-grid"></div>

        <!-- FIX-EDIT-CAT — نافذة تعديل القسم -->
        <div class="me-cat-edit-modal" style="display:none; position:fixed; inset:0; background:rgba(15,23,32,0.55); z-index:9999; align-items:center; justify-content:center; padding:20px; direction:rtl;">
            <div style="background:#fff; border-radius:20px; padding:24px; width:100%; max-width:440px; box-shadow:0 22px 55px rgba(0,0,0,0.28);">
                <h4 style="margin:0 0 4px 0; font-size:1.05rem; color:#1e272e;">تعديل القسم</h4>
                <p style="margin:0; font-size:0.78rem; color:#8a8e9b; font-weight:600;">عدّل الاسم أو الشارة ثم احفظ.</p>
                <label style="font-weight:700; font-size:.85rem; display:block; margin-top:14px; color:#3a4550;">اسم القسم *</label>
                <input type="text" class="me-cat-edit-name" placeholder="مثال: المشروبات الساخنة" style="width:100%; padding:12px; border-radius:12px; border:1px solid #e4e7eb; background:#fafafa; font-family:inherit; font-size:.95rem; margin-top:6px; box-sizing:border-box;">
                <label style="font-weight:700; font-size:.85rem; display:block; margin-top:14px; color:#3a4550;">الشارة</label>
                <select class="me-cat-edit-badge" style="width:100%; padding:12px; border-radius:12px; border:1px solid #e4e7eb; background:#fafafa; font-family:inherit; font-size:.95rem; margin-top:6px; box-sizing:border-box;">
                    <option value="">— بدون شارة —</option>
                    <option value="new">جديد</option>
                    <option value="featured">مميز</option>
                    <option value="bestseller">الأكثر طلباً</option>
                    <option value="offer">عرض خاص</option>
                </select>
                <div style="display:flex; gap:10px; margin-top:22px;">
                    <button type="button" class="me-cat-edit-save" style="flex:2; background:#008450; color:#fff; border:none; padding:12px; border-radius:12px; font-weight:700; cursor:pointer; font-family:inherit; font-size:0.95rem;">حفظ التعديلات</button>
                    <button type="button" class="me-cat-edit-cancel" style="flex:1; background:#7f8c8d; color:#fff; border:none; padding:12px; border-radius:12px; font-weight:700; cursor:pointer; font-family:inherit; font-size:0.95rem;">إلغاء</button>
                </div>
            </div>
        </div>
    </div>`;

    // ---------- التصيير ----------
    function renderCats() {
        const list = $('.me-cat-list');
        const select = $('.me-p-cat');
        const cur = select.value;
        list.innerHTML = state.categories.length === 0
            ? `<span class="me-empty">لا توجد أقسام بعد.</span>`
            : state.categories.map((c, idx) => {
                const n = state.products.filter(p => p.cat === c.id).length;
                return `
                <span class="me-cat-badge" draggable="true" data-cat-id="${esc(c.id)}">
                    <span class="me-move-arrows">
                        <button class="me-move-btn me-cat-up" data-id="${esc(c.id)}" title="تحريك للأعلى" ${idx === 0 ? "disabled" : ""}>&#9650;</button>
                        <button class="me-move-btn me-cat-down" data-id="${esc(c.id)}" title="تحريك للأسفل" ${idx === state.categories.length - 1 ? "disabled" : ""}>&#9660;</button>
                    </span>
                    ${catBadgeHTML(c)} ${esc(c.name)} <span class="me-cat-count">${n}</span>
                    <i class="fa-solid fa-pen me-cat-edit" data-id="${esc(c.id)}" title="تعديل القسم"></i>
                    <i class="fa-solid fa-circle-xmark me-cat-del" data-id="${esc(c.id)}" title="حذف القسم"></i>
                </span>`;
            }).join('');
        select.innerHTML = state.categories.map(c =>
            `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('') ||
            `<option value="">— أنشئ قسماً أولاً —</option>`;
        if (cur && state.categories.some(c => c.id === cur)) select.value = cur;
        $('.me-cat-count').textContent = state.categories.length;
    }

    function renderProducts() {
        const grid = $('.me-prod-grid');
        const q = ($('.me-search').value || '').trim();
        const items = state.products.filter(p => !q || p.name.includes(q));
        grid.innerHTML = items.length === 0
            ? `<div class="me-empty" style="grid-column:1/-1;">${q ? 'لا نتائج مطابقة للبحث.' : 'لا توجد أصناف بعد — أضف أول صنف أعلاه.'}</div>`
            : items.map(p => {
                const cat = state.categories.find(c => c.id === p.cat);
                const badgeLabels = { new: 'جديد', featured: 'مميز', bestseller: 'الأكثر طلباً' };
                const badgeHTML = (p.badge && badgeLabels[p.badge]) ? `<span class="me-p-badge badge-${p.badge}">${badgeLabels[p.badge]}</span>` : '';
                const price = p.hasSizes
                    ? (p.prices['M'] || p.prices['S'] || p.prices['L'] || 0)
                    : (p.prices['عادي'] || 0);
                return `
                <div class="me-prod-card" draggable="true" data-prod-id="${esc(p.id)}" style="position:relative;">
                    ${prodMoveArrows(p, items.indexOf(p), items.length)}
                    <div class="me-prod-main">
                        <div class="me-prod-details">
                            <img src="${esc(p.img || 'https://images.unsplash.com/photo-1546069901-ba9599a7e63c?q=80&w=100')}" class="me-prod-img" onerror="this.src='https://images.unsplash.com/photo-1546069901-ba9599a7e63c?q=80&w=100'">
                            <div>
                                <h4>${esc(p.name)} ${badgeHTML}</h4>
                                <p class="me-prod-cat">القسم: ${cat ? esc(cat.name) : '⚠️ غير مخصص'}</p>
                                <p class="me-prod-price">${price} ${esc(tenantCurrency)} ${p.hasSizes ? '(متعدد)' : ''}</p>
                            </div>
                        </div>
                        <div class="me-actions">
                            <button class="me-action-btn me-edit" data-id="${esc(p.id)}" title="تعديل"><i class="fa-solid fa-pen"></i></button>
                            <button class="me-action-btn me-del" data-id="${esc(p.id)}" title="حذف"><i class="fa-solid fa-trash-can"></i></button>
                        </div>
                    </div>
                    <div class="me-quick-img">
                        <input type="text" class="me-quick-input" data-id="${esc(p.id)}" placeholder="تحديث سريع لرابط الصورة..." value="${esc(p.img || '')}">
                        <button class="me-quick-btn" data-id="${esc(p.id)}">حفظ الرابط</button>
                    </div>
                </div>`;
            }).join('');
        $('.me-prod-count').textContent = state.products.length;
    }

    function catBadgeHTML(c) {
        const map = { new: 'جديد', featured: 'مميز', bestseller: 'الأكثر طلباً', offer: 'عرض' };
        if (!c.badge || !map[c.badge]) return '';
        return `<span class="me-cat-badge-lbl cat-${c.badge}">${map[c.badge]}</span>`;
    }
    function prodMoveArrows(p, i, total) {
        return `<div class="me-move-arrows" style="position:absolute;top:8px;left:8px;">
            <button class="me-move-btn me-prod-up" data-id="${esc(p.id)}" title="للأعلى" ${i === 0 ? 'disabled' : ''}>&#9650;</button>
            <button class="me-move-btn me-prod-down" data-id="${esc(p.id)}" title="للأسفل" ${i === total - 1 ? 'disabled' : ''}>&#9660;</button>
        </div>`;
    }
    function render() { renderCats(); renderProducts(); }

    // ---------- أحداث ----------
    container.addEventListener('click', async (e) => {
        // Move category up/down
        if (e.target.closest('.me-cat-up') || e.target.closest('.me-cat-down')) {
            e.preventDefault();
            const btn = e.target.closest('.me-cat-up') || e.target.closest('.me-cat-down');
            const id = btn.dataset.id;
            const dir = e.target.closest('.me-cat-up') ? -1 : 1;
            const i = state.categories.findIndex(c => c.id === id);
            const j = i + dir;
            if (i < 0 || j < 0 || j >= state.categories.length) return;
            [state.categories[i], state.categories[j]] = [state.categories[j], state.categories[i]];
            try {
                const batch = writeBatch(db);
                state.categories.forEach((c, k) => batch.update(doc(db, 'tenants', tenantSlug, 'categories', c.id), { order: k }));
                await batch.commit();
                render(); toast('تم تحديث الترتيب'); onDirty?.();
            } catch (err) { toast('فشل الحفظ: ' + err.message, 'error'); }
            return;
        }
        // Move product up/down
        if (e.target.closest('.me-prod-up') || e.target.closest('.me-prod-down')) {
            e.preventDefault();
            const btn = e.target.closest('.me-prod-up') || e.target.closest('.me-prod-down');
            const id = btn.dataset.id;
            const dir = e.target.closest('.me-prod-up') ? -1 : 1;
            const i = state.products.findIndex(p => p.id === id);
            const j = i + dir;
            if (i < 0 || j < 0 || j >= state.products.length) return;
            [state.products[i], state.products[j]] = [state.products[j], state.products[i]];
            try {
                const batch = writeBatch(db);
                state.products.forEach((p, k) => batch.update(doc(db, 'tenants', tenantSlug, 'products', p.id), { order: k }));
                await batch.commit();
                render(); toast('تم تحديث الترتيب'); onDirty?.();
            } catch (err) { toast('فشل الحفظ: ' + err.message, 'error'); }
            return;
        }
        // FIX-EDIT-CAT — تعديل قسم
        if (e.target.closest('.me-cat-edit')) {
            e.preventDefault();
            const id = e.target.closest('.me-cat-edit').dataset.id;
            const cat = state.categories.find(c => c.id === id);
            if (!cat) return;
            const modal = container.querySelector('.me-cat-edit-modal');
            modal.querySelector('.me-cat-edit-name').value = cat.name || '';
            modal.querySelector('.me-cat-edit-badge').value = cat.badge || '';
            modal.dataset.editingId = id;
            modal.style.display = 'flex';
            setTimeout(() => { try { modal.querySelector('.me-cat-edit-name').focus(); } catch(_){} }, 50);
            return;
        }
        // FIX-EDIT-CAT — حفظ تعديل القسم
        if (e.target.closest('.me-cat-edit-save')) {
            e.preventDefault();
            const modal = e.target.closest('.me-cat-edit-modal');
            const id = modal.dataset.editingId;
            const name = modal.querySelector('.me-cat-edit-name').value.trim();
            const badge = modal.querySelector('.me-cat-edit-badge').value || null;
            if (!name) { toast('اكتب اسم القسم', 'error'); return; }
            try {
                await updateDoc(doc(db, "tenants", tenantSlug, "categories", id), { name, badge });
                const c = state.categories.find(x => x.id === id);
                if (c) { c.name = name; c.badge = badge; }
                modal.style.display = 'none';
                modal.dataset.editingId = '';
                render();
                toast('تم تحديث القسم');
                onDirty?.();
            } catch (err) { toast('فشل التحديث: ' + err.message, 'error'); }
            return;
        }
        // FIX-EDIT-CAT — إلغاء التعديل
        if (e.target.closest('.me-cat-edit-cancel')) {
            e.preventDefault();
            const modal = e.target.closest('.me-cat-edit-modal');
            modal.style.display = 'none';
            modal.dataset.editingId = '';
            return;
        }
        // FIX-EDIT-CAT — إغلاق عند النقر خارج الصندوق
        if (e.target.classList && e.target.classList.contains('me-cat-edit-modal')) {
            e.target.style.display = 'none';
            e.target.dataset.editingId = '';
            return;
        }
        // حذف قسم
        if (e.target.closest('.me-cat-del')) {
            const id = e.target.closest('.me-cat-del').dataset.id;
            const cat = state.categories.find(c => c.id === id);
            const linked = state.products.filter(p => p.cat === id);
            if (linked.length) { toast(`لا يمكن حذف قسم «${cat?.name}» — يحتوي ${linked.length} صنف`, 'error'); return; }
            if (!confirm(`حذف قسم «${cat?.name}» نهائياً؟`)) return;
            state.categories = state.categories.filter(c => c.id !== id);
            await deleteDoc(doc(db, "tenants", tenantSlug, "categories", id));
            render(); toast('تم حذف القسم');
        }
        // تعديل صنف
        if (e.target.closest('.me-edit')) {
            startEditProd(e.target.closest('.me-edit').dataset.id);
        }
        // حذف صنف
        if (e.target.closest('.me-del')) {
            const id = e.target.closest('.me-del').dataset.id;
            const p = state.products.find(x => x.id === id);
            if (!confirm(`حذف «${p?.name}» نهائياً؟`)) return;
            try {
                await deleteDoc(doc(db, "tenants", tenantSlug, "products", id));
                state.products = state.products.filter(x => x.id !== id);
                if (state.editingProdId === id) resetProdForm();
                render(); toast('تم حذف الصنف');
            } catch (err) { toast('فشل الحذف: ' + err.message, 'error'); }
        }
        // حفظ سريع لرابط صورة
        if (e.target.closest('.me-quick-btn')) {
            const btn = e.target.closest('.me-quick-btn');
            const id = btn.dataset.id;
            const input = container.querySelector(`.me-quick-input[data-id="${CSS.escape(id)}"]`);
            const url = (input.value || '').trim();
            if (!url) { toast('ضع الرابط أولاً', 'error'); return; }
            try {
                await updateDoc(doc(db, "tenants", tenantSlug, "products", id), { img: url });
                const p = state.products.find(x => x.id === id);
                if (p) p.img = url;
                render(); toast('تم تحديث الصورة');
            } catch (err) { toast('فشل التحديث: ' + err.message, 'error'); }
        }
        // إضافة قسم
        if (e.target.closest('.me-btn-add-cat')) {
            const input = $('.me-new-cat');
            const name = input.value.trim();
            const badgeEl = $('.me-new-cat-badge');
            const catBadge = badgeEl ? (badgeEl.value || null) : null;
            if (!name) { toast('اكتب اسم القسم أولاً', 'error'); return; }
            const id = `cat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
            try {
                await setDoc(doc(db, "tenants", tenantSlug, "categories", id), { name, badge: catBadge, order: state.categories.length, createdAt: new Date() });
                state.categories.push({ id, name, badge: catBadge, order: state.categories.length });
                input.value = '';
                if (badgeEl) badgeEl.value = '';
                render(); toast('تمت إضافة القسم');
                onDirty?.();
            } catch (err) { toast('فشل الحفظ: ' + err.message, 'error'); }
        }
        // حفظ صنف
        if (e.target.closest('.me-btn-save-prod')) {
            await saveProdForm();
        }
        // إلغاء تعديل
        if (e.target.closest('.me-btn-cancel-edit')) {
            resetProdForm();
        }
    });

    $('.me-search').addEventListener('input', renderProducts);

    // ---------- Draft autosave ----------
    const DRAFT_KEY = 'lamsa-draft-prod-' + tenantSlug;
    const draftPill = container.querySelector('.me-draft-pill');
    function collectDraft() {
        return {
            name: $('.me-p-name').value,
            cat: $('.me-p-cat').value,
            img: $('.me-p-img').value,
            desc: $('.me-p-desc').value,
            hasSizes: $('.me-has-sizes').checked,
            hasExtras: $('.me-has-extras').checked,
            s: $('.me-price-s').value, m: $('.me-price-m').value, l: $('.me-price-l').value,
            n: $('.me-price-n').value,
            extraName: $('.me-extra-name').value, extraPrice: $('.me-extra-price').value,
            badge: $('.me-badge-select') ? $('.me-badge-select').value : ''
        };
    }
    let draftTimer = null;
    function scheduleDraft() {
        clearTimeout(draftTimer);
        draftTimer = setTimeout(() => {
            if (state.editingProdId) return;
            const d = collectDraft();
            if (!d.name && !d.desc && !d.img) { try { localStorage.removeItem(DRAFT_KEY); } catch(_){} return; }
            try { localStorage.setItem(DRAFT_KEY, JSON.stringify(d)); } catch(_){}
            if (draftPill) { draftPill.classList.add('show'); setTimeout(() => draftPill.classList.remove('show'), 1800); }
        }, 700);
    }
    container.querySelectorAll('.me-p-name, .me-p-cat, .me-p-img, .me-p-desc, .me-has-sizes, .me-has-extras, .me-price-s, .me-price-m, .me-price-l, .me-price-n, .me-extra-name, .me-extra-price, .me-badge-select').forEach(el => {
        if (!el) return;
        el.addEventListener('input', scheduleDraft);
        el.addEventListener('change', scheduleDraft);
    });
    function restoreDraft() {
        try {
            const raw = localStorage.getItem(DRAFT_KEY); if (!raw) return;
            const d = JSON.parse(raw); if (!d) return;
            if (d.name) $('.me-p-name').value = d.name;
            if (d.cat && state.categories.some(c => c.id === d.cat)) $('.me-p-cat').value = d.cat;
            if (d.img) { $('.me-p-img').value = d.img; $('.me-img-preview-wrap').style.display = 'block'; $('.me-img-preview').src = d.img; }
            if (d.desc) $('.me-p-desc').value = d.desc;
            $('.me-has-sizes').checked = !!d.hasSizes;
            $('.me-has-extras').checked = !!d.hasExtras;
            if (d.s) $('.me-price-s').value = d.s; if (d.m) $('.me-price-m').value = d.m; if (d.l) $('.me-price-l').value = d.l; if (d.n) $('.me-price-n').value = d.n;
            if (d.extraName) $('.me-extra-name').value = d.extraName; if (d.extraPrice) $('.me-extra-price').value = d.extraPrice;
            if (d.badge && $('.me-badge-select')) $('.me-badge-select').value = d.badge;
            togglePriceRows();
            toast('تم استرجاع مسودتك السابقة 💾', 'info');
        } catch(_){}
    }
    function clearDraft() { try { localStorage.removeItem(DRAFT_KEY); } catch(_){} }

    const togglePriceRows = () => {
        const sizes = $('.me-has-sizes').checked;
        const extras = $('.me-has-extras').checked;
        $('.me-sizes-row').style.display = sizes ? 'flex' : 'none';
        $('.me-normal-row').style.display = sizes ? 'none' : 'flex';
        $('.me-extras-row').style.display = extras ? 'flex' : 'none';
    };
    $('.me-has-sizes').addEventListener('change', togglePriceRows);
    $('.me-has-extras').addEventListener('change', togglePriceRows);

    $('.me-p-img').addEventListener('input', () => {
        const url = $('.me-p-img').value.trim();
        const wrap = $('.me-img-preview-wrap');
        wrap.style.display = url ? 'block' : 'none';
        $('.me-img-preview').src = url;
    });


// FIX-M2-IMGCOMP — ضغط تلقائي للصور قبل الرفع (canvas API)
async function compressImageBeforeUpload(file, maxDim = 1600, quality = 0.82) {
    // الصور الصغيرة جداً تُترك كما هي
    if (file.size < 300 * 1024) return file;
    return new Promise((resolve) => {
        const img = new Image();
        const url = URL.createObjectURL(file);
        const cleanup = () => { try { URL.revokeObjectURL(url); } catch(_){} };
        img.onload = () => {
            try {
                const w = img.naturalWidth, h = img.naturalHeight;
                const ratio = Math.min(maxDim / w, maxDim / h, 1);
                // لا داعي للتغيير لو الصورة صغيرة فعلاً
                if (ratio >= 1 && file.size < 500 * 1024) { cleanup(); return resolve(file); }
                const cw = Math.round(w * ratio), ch = Math.round(h * ratio);
                const canvas = document.createElement('canvas');
                canvas.width = cw; canvas.height = ch;
                const ctx = canvas.getContext('2d');
                ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cw, ch);
                ctx.drawImage(img, 0, 0, cw, ch);
                canvas.toBlob((blob) => {
                    cleanup();
                    if (!blob) return resolve(file);
                    const baseName = file.name.replace(/\.[^.]+$/, '') || 'image';
                    const newName = baseName + '.jpg';
                    resolve(new File([blob], newName, { type: 'image/jpeg' }));
                }, 'image/jpeg', quality);
            } catch (e) { cleanup(); resolve(file); }
        };
        img.onerror = () => { cleanup(); resolve(file); };
        img.src = url;
    });
}

    // ---------- Image upload to Firebase Storage ----------
    const uploadBtn = container.querySelector('.me-upload-btn');
    const uploadFile = container.querySelector('.me-p-img-file');
    const uploadProg = container.querySelector('.me-upload-progress');
    const FS_MOD = 'https://www.gstatic.com/firebasejs/10.0.0/firebase-storage.js';
    async function loadStorage() {
        try {
            const mod = await import(FS_MOD);
            return mod;
        } catch (e) { return null; }
    }
    if (uploadBtn && uploadFile) {
        uploadBtn.addEventListener('click', () => uploadFile.click());
        uploadFile.addEventListener('change', async () => {
            let f = uploadFile.files[0];
            if (!f) return;
            if (f.size > 5 * 1024 * 1024) { toast('الحد الأقصى 5 ميجابايت', 'error'); uploadFile.value = ''; return; }
            const _origSize = f.size;
            try { f = await compressImageBeforeUpload(f); } catch(_){}
            if (f.size < _origSize) {
                toast(`تم ضغط الصورة: ${Math.round(_origSize/1024)}KB → ${Math.round(f.size/1024)}KB`, 'info');
            }
            uploadBtn.disabled = true;
            if (uploadProg) uploadProg.textContent = 'جاري الرفع...';
            try {
                const FS = await loadStorage();
                if (!FS) throw new Error('Storage SDK غير متاح');
                const { getApp } = await import('https://www.gstatic.com/firebasejs/10.0.0/firebase-app.js');
                const storage = FS.getStorage(getApp());
                const ext = (f.name.split('.').pop() || 'jpg').toLowerCase();
                const path = `tenants/${tenantSlug}/products/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
                const ref = FS.ref(storage, path);
                const task = FS.uploadBytesResumable(ref, f);
                await new Promise((resolve, reject) => {
                    task.on('state_changed', (snap) => {
                        if (uploadProg) uploadProg.textContent = 'الرفع ' + Math.round((snap.bytesTransferred / snap.totalBytes) * 100) + '%';
                    }, reject, resolve);
                });
                const url = await FS.getDownloadURL(ref);
                $('.me-p-img').value = url;
                $('.me-p-img').dispatchEvent(new Event('input'));
                toast('تم رفع الصورة بنجاح ✓');
                if (uploadProg) uploadProg.textContent = '';
            } catch (err) {
                toast('فشل الرفع: ' + (err.message || 'خطأ'), 'error');
                if (uploadProg) uploadProg.textContent = '';
            } finally {
                uploadBtn.disabled = false;
                uploadFile.value = '';
            }
        });
    }

    // ---------- منطق حفظ الصنف ----------
    async function saveProdForm() {
        const name = $('.me-p-name').value.trim();
        const cat = $('.me-p-cat').value;
        const img = $('.me-p-img').value.trim();
        const desc = $('.me-p-desc').value.trim();
        const hasSizes = $('.me-has-sizes').checked;
        const hasExtras = $('.me-has-extras').checked;

        if (!name) { toast('اكتب اسم الصنف', 'error'); return; }
        if (!cat || !state.categories.length) { toast('أنشئ قسماً وحدده للصنف', 'error'); return; }

        let prices = hasSizes
            ? { S: +$('.me-price-s').value || 0, M: +$('.me-price-m').value || 0, L: +$('.me-price-l').value || 0 }
            : { "عادي": +$('.me-price-n').value || 0 };
        const maxPrice = hasSizes ? Math.max(prices.S, prices.M, prices.L) : prices["عادي"];
        if (!(maxPrice > 0)) { toast('حدد سعراً واحداً على الأقل أكبر من صفر', 'error'); return; }

        let extraData = null;
        if (hasExtras) {
            extraData = {
                name: $('.me-extra-name').value.trim() || "إضافة مميزة",
                price: +$('.me-extra-price').value || 0
            };
        }

        const badge = ($('.me-badge-select') ? $('.me-badge-select').value : '') || null;
        const payload = { name, cat, img, desc, hasSizes, hasExtras, prices, extraData, badge };
        try {
            if (state.editingProdId) {
                await updateDoc(doc(db, "tenants", tenantSlug, "products", state.editingProdId), payload);
                const i = state.products.findIndex(p => p.id === state.editingProdId);
                if (i > -1) state.products[i] = { id: state.editingProdId, ...payload };
                toast('تم تحديث الصنف');
            } else {
                const id = `prod-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
                await setDoc(doc(db, "tenants", tenantSlug, "products", id), { ...payload, order: state.products.length, createdAt: new Date() });
                state.products.push({ id, ...payload, order: state.products.length, createdAt: new Date() });
                toast('تمت إضافة الصنف');
            }
            resetProdForm();
            clearDraft();
            render();
            onDirty?.();
        } catch (err) { toast('فشل الحفظ: ' + err.message, 'error'); }
    }

    function startEditProd(id) {
        const p = state.products.find(x => x.id === id);
        if (!p) return;
        state.editingProdId = id;
        $('.me-form-title').innerHTML = `<i class="fa-solid fa-pen-to-square" style="color:#3498db;"></i> تعديل: ${esc(p.name)}`;
        $('.me-p-name').value = p.name;
        $('.me-p-cat').value = p.cat || '';
        $('.me-p-img').value = p.img || '';
        $('.me-p-desc').value = p.desc || '';
        $('.me-img-preview-wrap').style.display = p.img ? 'block' : 'none';
        $('.me-img-preview').src = p.img || '';
        $('.me-has-sizes').checked = !!p.hasSizes;
        $('.me-has-extras').checked = !!p.hasExtras;
        togglePriceRows();
        if (p.hasSizes) {
            $('.me-price-s').value = p.prices?.S ?? '';
            $('.me-price-m').value = p.prices?.M ?? '';
            $('.me-price-l').value = p.prices?.L ?? '';
        } else {
            $('.me-price-n').value = p.prices?.['عادي'] ?? '';
        }
        if (p.hasExtras && p.extraData) {
            $('.me-extra-name').value = p.extraData.name || '';
            $('.me-extra-price').value = p.extraData.price ?? '';
        }
        if ($('.me-badge-select')) $('.me-badge-select').value = p.badge || '';
        $('.me-btn-save-prod').innerHTML = '<i class="fa-solid fa-rotate"></i> حفظ التعديل';
        $('.me-btn-save-prod').style.background = '#3498db';
        $('.me-btn-cancel-edit').style.display = 'block';
        container.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    function resetProdForm() {
        state.editingProdId = null;
        $('.me-form-title').innerHTML = '<i class="fa-solid fa-circle-plus"></i> إضافة صنف جديد';
        $('.me-p-name').value = '';
        $('.me-p-img').value = '';
        $('.me-p-desc').value = '';
        $('.me-price-s').value = $('.me-price-m').value = $('.me-price-l').value = $('.me-price-n').value = '';
        $('.me-extra-name').value = $('.me-extra-price').value = '';
        if ($('.me-badge-select')) $('.me-badge-select').value = '';
        $('.me-has-sizes').checked = false;
        $('.me-has-extras').checked = false;
        $('.me-img-preview-wrap').style.display = 'none';
        togglePriceRows();
        $('.me-btn-save-prod').innerHTML = '<i class="fa-solid fa-floppy-disk"></i> حفظ ونشر الصنف';
        $('.me-btn-save-prod').style.background = '';
        $('.me-btn-cancel-edit').style.display = 'none';
    }

    // ---------- Drag & Drop reorder (Reorder v6) ----------
    let dragCatId = null, dragProdId = null;
    const isInteractive = (el) => !!el.closest('button, .me-cat-del, .me-edit, .me-del, .me-quick-btn, input, select, textarea, a');
    container.addEventListener('dragstart', (e) => {
        if (isInteractive(e.target)) { e.preventDefault(); return; }
        const catEl = e.target.closest('.me-cat-badge[draggable="true"]');
        if (catEl) {
            dragCatId = catEl.dataset.catId; dragProdId = null;
            catEl.classList.add('dragging');
            try { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', dragCatId); } catch(_){}
            return;
        }
        const prodEl = e.target.closest('.me-prod-card[draggable="true"]');
        if (prodEl) {
            dragProdId = prodEl.dataset.prodId; dragCatId = null;
            prodEl.classList.add('dragging');
            try { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', dragProdId); } catch(_){}
        }
    });
    container.addEventListener('dragover', (e) => {
        if (dragCatId) {
            const t = e.target.closest('.me-cat-badge[draggable="true"]');
            if (t && t.dataset.catId !== dragCatId) {
                e.preventDefault();
                container.querySelectorAll('.me-cat-badge.drag-over').forEach(el => el.classList.remove('drag-over'));
                t.classList.add('drag-over');
            }
        } else if (dragProdId) {
            const t = e.target.closest('.me-prod-card[draggable="true"]');
            if (t && t.dataset.prodId !== dragProdId) {
                e.preventDefault();
                container.querySelectorAll('.me-prod-card.drag-over').forEach(el => el.classList.remove('drag-over'));
                t.classList.add('drag-over');
            }
        }
    });
    container.addEventListener('dragleave', (e) => {
        const t = e.target.closest('.drag-over');
        if (t && !t.contains(e.relatedTarget)) t.classList.remove('drag-over');
    });
    container.addEventListener('drop', async (e) => {
        e.preventDefault();
        try {
            if (dragCatId) {
                const t = e.target.closest('.me-cat-badge[draggable="true"]');
                if (t && t.dataset.catId !== dragCatId) {
                    const from = state.categories.findIndex(c => c.id === dragCatId);
                    const to = state.categories.findIndex(c => c.id === t.dataset.catId);
                    if (from > -1 && to > -1) {
                        const [m] = state.categories.splice(from, 1);
                        state.categories.splice(to, 0, m);
                        const batch = writeBatch(db);
                        state.categories.forEach((c, i) => batch.update(doc(db, 'tenants', tenantSlug, 'categories', c.id), { order: i }));
                        await batch.commit();
                        render(); toast('تم إعادة ترتيب الأقسام'); onDirty?.();
                    }
                }
            } else if (dragProdId) {
                const t = e.target.closest('.me-prod-card[draggable="true"]');
                if (t && t.dataset.prodId !== dragProdId) {
                    const from = state.products.findIndex(p => p.id === dragProdId);
                    const to = state.products.findIndex(p => p.id === t.dataset.prodId);
                    if (from > -1 && to > -1) {
                        const [m] = state.products.splice(from, 1);
                        state.products.splice(to, 0, m);
                        const batch = writeBatch(db);
                        state.products.forEach((p, i) => batch.update(doc(db, 'tenants', tenantSlug, 'products', p.id), { order: i }));
                        await batch.commit();
                        render(); toast('تم إعادة ترتيب الأصناف'); onDirty?.();
                    }
                }
            }
        } catch (err) { toast('فشل إعادة الترتيب: ' + err.message, 'error'); }
        dragCatId = null; dragProdId = null;
        container.querySelectorAll('.dragging, .drag-over').forEach(el => el.classList.remove('dragging', 'drag-over'));
    });
    container.addEventListener('dragend', () => {
        dragCatId = null; dragProdId = null;
        container.querySelectorAll('.dragging, .drag-over').forEach(el => el.classList.remove('dragging', 'drag-over'));
    });

    // ---------- تحميل أولي ----------
    async function load() {
        try {
            const { categories, products } = await loadMenuFromDb(db, tenantSlug);
            state.categories = categories;
            state.products = products;
            render();
            setTimeout(restoreDraft, 400);
        } catch (err) {
            container.innerHTML = `<div class="me-empty">تعذر تحميل المنيو: ${esc(err.message)}</div>`;
        }
    }
    load();

    return {
        refresh: load,
        getState: () => state,
        setCurrency: (c) => { tenantCurrency = c; }
    };
}

// ============================================================
//  محرر بيانات المطعم (الاسم، الشعار، التواصل، السوشيال...)
//  canEditStatus=true → يظهر مفتاح تفعيل/إيقاف المطعم (للمالك فقط)
//  getPublicLink(slug) → دالة تُرجع الرابط العام الكامل للمنيو
// ============================================================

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
