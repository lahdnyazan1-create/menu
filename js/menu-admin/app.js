// ============================================================
//  Lamsa E-Menu — لوحة إدارة مستقلة (سحابة فقط)
//  ------------------------------------------------------------
//  * لا تلمس SQLite ولا Lamsa Desktop ولا بيانات التشغيل.
//  * تسجيل الدخول: Firebase Auth + عضوية المطعم (يفرضها السيرفر).
//  * الحفظ والنشر عبر callables: menuAdminSave / menuAdminPublish.
// ============================================================
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.0.0/firebase-app.js';
import {
    getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut
} from 'https://www.gstatic.com/firebasejs/10.0.0/firebase-auth.js';
import { getFunctions, httpsCallable } from 'https://www.gstatic.com/firebasejs/10.0.0/firebase-functions.js';
import {
    getStorage, ref as storageRef, uploadBytes, getDownloadURL
} from 'https://www.gstatic.com/firebasejs/10.0.0/firebase-storage.js';
import { firebaseConfig } from '../firebase-config.js';

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const functions = getFunctions(app, 'europe-west1');
const storage = getStorage(app);

const call = name => httpsCallable(functions, name);
const menuAdminGet = call('menuAdminGet');
const menuAdminSave = call('menuAdminSave');
const menuAdminPublish = call('menuAdminPublish');

const state = {
    slug: new URLSearchParams(location.search).get('tenant') || localStorage.getItem('lamsa-menu-slug') || '',
    user: null,
    draft: null,
    published: null,
    tab: 'overview',
    busy: false,
    dirty: false
};

const $ = selector => document.querySelector(selector);
const main = $('#main');
const statusBox = $('#status');

const TEMPLATES = [
    ['legacy', 'كلاسيكي'], ['coffee-house', 'مقهى'], ['luxury', 'فاخر'], ['dessert', 'حلويات']
];
const LABELS = {
    overview: 'نظرة عامة', categories: 'الأقسام', items: 'الأصناف', branding: 'الهوية والقالب',
    hours: 'الساعات واللغات', seo: 'SEO والنطاق', publish: 'النشر و QR'
};

function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, char => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[char]);
}

function newId(prefix) {
    return `${prefix}_${(crypto.randomUUID ? crypto.randomUUID() : String(Date.now())).replace(/[^a-zA-Z0-9]/g, '').slice(0, 12)}`;
}

function toast(message, tone = 'ok') {
    statusBox.textContent = message;
    statusBox.className = `status ${tone}`;
    statusBox.hidden = false;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => { statusBox.hidden = true; }, 4200);
}

function setBusy(value) {
    state.busy = value;
    for (const button of document.querySelectorAll('#save-draft, #publish')) button.disabled = value;
}

function plainError(error) {
    return error?.message || 'تعذّر تنفيذ العملية';
}

function markDirty() {
    state.dirty = true;
    $('#save-draft').classList.add('primary');
}

function splitLines(value) {
    return String(value ?? '').split('\n').map(line => line.trim()).filter(Boolean);
}

function money(value, currency = 'ILS') {
    const number = Number(value);
    if (!Number.isFinite(number)) return `0 ${currency}`;
    return `${number.toFixed(2)} ${currency}`;
}

function renderShell() {
    $('#boot').hidden = true;
    $('#login-view').hidden = true;
    $('#app-view').hidden = false;
    $('#tenant-chip').textContent = state.slug;
    $('#who').textContent = state.user?.email || '';
    for (const button of document.querySelectorAll('#nav [data-tab]')) {
        button.classList.toggle('active', button.dataset.tab === state.tab);
    }
    $('#page-title').textContent = LABELS[state.tab] || 'المنيو';
    $('#page-sub').textContent = state.published?.version
        ? `النسخة المنشورة v${state.published.version} • ${state.published.productCount || 0} صنف`
        : 'لا نسخة منشورة بعد';
}

function field(label, value, { name, type = 'text', placeholder = '', dir = 'auto', textarea = false, hint = '' } = {}) {
    const control = textarea
        ? `<textarea name="${esc(name)}" rows="3" placeholder="${esc(placeholder)}">${esc(value || '')}</textarea>`
        : `<input name="${esc(name)}" type="${esc(type)}" value="${esc(value || '')}" placeholder="${esc(placeholder)}" dir="${esc(dir)}">`;
    return `<div class="field"><label>${esc(label)}</label>${control}${hint ? `<div class="hint">${esc(hint)}</div>` : ''}</div>`;
}

function readMainForm() {
    const data = {};
    for (const input of main.querySelectorAll('[name]')) {
        data[input.name] = input.type === 'checkbox' ? input.checked : input.value;
    }
    return data;
}

function renderOverview() {
    const restaurant = state.draft.restaurant || {};
    main.innerHTML = `
        <div class="cards">
            <div class="card"><span class="muted">الأقسام</span><strong>${state.draft.categories?.length || 0}</strong></div>
            <div class="card"><span class="muted">الأصناف</span><strong>${state.draft.items?.length || 0}</strong></div>
            <div class="card"><span class="muted">النسخة المنشورة</span><strong>${state.published?.version ? `v${state.published.version}` : '—'}</strong></div>
            <div class="card"><span class="muted">الحالة</span><strong>${state.published ? 'منشور' : 'مسودة'}</strong></div>
        </div>
        <section class="panel">
            <h3>بيانات المطعم</h3>
            <p class="hint">هذه البيانات تظهر في المنيو العام و SEO. لا تحتوي أي بيانات مبيعات أو مخزون.</p>
            <div class="grid">
                ${field('اسم المطعم', restaurant.name, { name: 'restaurant.name', placeholder: 'مطعم السلام' })}
                ${field('العملة', restaurant.currency || 'ILS', { name: 'restaurant.currency', dir: 'ltr' })}
                ${field('الهاتف', restaurant.phone, { name: 'restaurant.phone', dir: 'ltr' })}
                ${field('واتساب', restaurant.whatsapp, { name: 'restaurant.whatsapp', dir: 'ltr' })}
                ${field('العنوان', restaurant.address, { name: 'restaurant.address' })}
                ${field('رابط الخريطة', restaurant.mapUrl, { name: 'restaurant.mapUrl', dir: 'ltr' })}
                ${field('شعار (URL)', restaurant.logoUrl, { name: 'restaurant.logoUrl', dir: 'ltr' })}
                ${field('غلاف (URL)', restaurant.coverUrl, { name: 'restaurant.coverUrl', dir: 'ltr' })}
            </div>
            ${field('الوصف', restaurant.description, { name: 'restaurant.description', textarea: true, placeholder: 'مطبخ شرقي أصيل…' })}
            <div class="toolbar" style="margin-top:12px">
                <a class="btn ghost" href="${esc(`/r/${state.slug}`)}" target="_blank" rel="noopener"><i class="fa-solid fa-arrow-up-right-from-square"></i> فتح المنيو العام</a>
            </div>
        </section>`;
    bindOverview();
}

function bindOverview() {
    const setPath = (path, value) => {
        const parts = path.split('.');
        let target = state.draft;
        for (const part of parts.slice(0, -1)) target = target[part] = target[part] || {};
        target[parts.at(-1)] = value;
    };
    for (const input of main.querySelectorAll('[name^="restaurant."]')) {
        input.addEventListener('input', () => {
            const value = input.type === 'checkbox' ? input.checked : input.value;
            setPath(input.name, value);
            markDirty();
        });
    }
}

function renderCategories() {
    const categories = state.draft.categories || [];
    main.innerHTML = `
        <section class="panel">
            <div class="row" style="justify-content:space-between">
                <div><h3>الأقسام</h3><p class="hint">أضف أقسام المنيو بالترتيب. يمكن تعطيل قسم مؤقتاً.</p></div>
                <button class="btn primary" id="add-category"><i class="fa-solid fa-plus"></i> قسم جديد</button>
            </div>
            <div class="list" style="margin-top:12px">
                ${categories.length ? categories.map((category, index) => `
                    <div class="list-item">
                        <div><strong>${esc(category.name)}</strong><div class="muted">${esc(category.nameEn || '')} ${category.active === false ? '• معطّل' : ''}</div></div>
                        <div class="actions">
                            <button class="btn small ghost" data-edit-cat="${index}">تعديل</button>
                            <button class="btn small danger" data-del-cat="${index}">حذف</button>
                        </div>
                    </div>`).join('') : '<div class="muted">لا أقسام بعد.</div>'}
            </div>
        </section>`;
    $('#add-category').addEventListener('click', () => editCategory(-1));
    for (const button of main.querySelectorAll('[data-edit-cat]')) {
        button.addEventListener('click', () => editCategory(Number(button.dataset.editCat)));
    }
    for (const button of main.querySelectorAll('[data-del-cat]')) {
        button.addEventListener('click', () => {
            const index = Number(button.dataset.delCat);
            const category = state.draft.categories[index];
            if (!category) return;
            if (!window.confirm(`حذف قسم «${category.name}»؟ سيُبقي الأصناف بلا قسم حتى تعيد تعيينها.`)) return;
            state.draft.categories.splice(index, 1);
            for (const item of state.draft.items || []) if (item.categoryId === category.id) item.categoryId = '';
            markDirty();
            renderCategories();
        });
    }
}

function editCategory(index) {
    const existing = index >= 0 ? state.draft.categories[index] : null;
    const value = existing || { id: newId('cat'), name: '', nameEn: '', description: '', imageUrl: '', order: state.draft.categories.length, active: true };
    const dialog = document.createElement('dialog');
    dialog.className = 'panel';
    dialog.innerHTML = `
        <h3>${existing ? 'تعديل قسم' : 'قسم جديد'}</h3>
        <div class="grid">
            ${field('الاسم', value.name, { name: 'name' })}
            ${field('الاسم بالإنجليزية', value.nameEn, { name: 'nameEn', dir: 'ltr' })}
            ${field('الترتيب', value.order, { name: 'order', type: 'number' })}
            ${field('صورة (URL)', value.imageUrl, { name: 'imageUrl', dir: 'ltr' })}
        </div>
        ${field('الوصف', value.description, { name: 'description', textarea: true })}
        <div class="toolbar" style="margin-top:14px"><button class="btn ghost" data-close>إلغاء</button><button class="btn primary" data-save>حفظ</button></div>`;
    document.body.appendChild(dialog);
    dialog.showModal();
    dialog.querySelector('[data-close]').addEventListener('click', () => dialog.close());
    dialog.querySelector('[data-save]').addEventListener('click', () => {
        const name = dialog.querySelector('[name=name]').value.trim();
        if (!name) return toast('اسم القسم مطلوب', 'err');
        const next = {
            ...value,
            name,
            nameEn: dialog.querySelector('[name=nameEn]').value.trim(),
            description: dialog.querySelector('[name=description]').value.trim(),
            imageUrl: dialog.querySelector('[name=imageUrl]').value.trim(),
            order: Number(dialog.querySelector('[name=order]').value) || 0
        };
        if (existing) state.draft.categories[index] = next;
        else state.draft.categories.push(next);
        dialog.close();
        dialog.remove();
        markDirty();
        renderCategories();
    });
    dialog.addEventListener('close', () => dialog.remove());
}

function parseSizes(text) {
    return splitLines(text).map((line, index) => {
        const [name, price] = line.split('=').map(part => part.trim());
        return { id: `size_${index + 1}`, name, price: Number(price) || 0 };
    }).filter(size => size.name);
}

function sizesText(sizes) {
    return (sizes || []).map(size => `${size.name}=${size.price}`).join('\n');
}

function parseOptions(text) {
    return splitLines(text).map((line, index) => {
        const [groupName, choicesText] = line.split(':').map(part => part.trim());
        const choices = String(choicesText || '').split(',').map((choice, choiceIndex) => {
            const [name, price] = choice.split('=').map(part => part.trim());
            return { id: `ch_${index + 1}_${choiceIndex + 1}`, name, price: Number(price) || 0, active: true };
        }).filter(choice => choice.name);
        return { id: `opt_${index + 1}`, name: groupName, required: false, multiple: true, choices };
    }).filter(group => group.name && group.choices.length);
}

function optionsText(options) {
    return (options || []).map(group => `${group.name}: ${(group.choices || []).map(choice => `${choice.name}=${choice.price}`).join(', ')}`).join('\n');
}

function renderItems() {
    const items = state.draft.items || [];
    const categories = state.draft.categories || [];
    main.innerHTML = `
        <section class="panel">
            <div class="row" style="justify-content:space-between">
                <div><h3>الأصناف</h3><p class="hint">السعر بوحدات العملة الرئيسية (مثال 12.50). الأحجام والإضافات اختيارية.</p></div>
                <button class="btn primary" id="add-item"><i class="fa-solid fa-plus"></i> صنف جديد</button>
            </div>
            <div class="list" style="margin-top:12px">
                ${items.length ? items.map((item, index) => {
                    const category = categories.find(entry => entry.id === item.categoryId);
                    return `<div class="list-item">
                        <div>
                            <strong>${esc(item.name)}</strong>
                            <div class="muted">${esc(category?.name || 'بلا قسم')} • ${money(item.price, state.draft.restaurant?.currency)} ${item.available === false || item.soldOut ? '• غير متاح' : ''}</div>
                        </div>
                        <div class="actions">
                            <button class="btn small ghost" data-edit-item="${index}">تعديل</button>
                            <button class="btn small danger" data-del-item="${index}">حذف</button>
                        </div>
                    </div>`;
                }).join('') : '<div class="muted">لا أصناف بعد.</div>'}
            </div>
        </section>`;
    $('#add-item').addEventListener('click', () => editItem(-1));
    for (const button of main.querySelectorAll('[data-edit-item]')) {
        button.addEventListener('click', () => editItem(Number(button.dataset.editItem)));
    }
    for (const button of main.querySelectorAll('[data-del-item]')) {
        button.addEventListener('click', () => {
            const index = Number(button.dataset.delItem);
            const item = state.draft.items[index];
            if (!item || !window.confirm(`حذف «${item.name}»؟`)) return;
            state.draft.items.splice(index, 1);
            markDirty();
            renderItems();
        });
    }
}

function editItem(index) {
    const categories = state.draft.categories || [];
    if (!categories.length) return toast('أضف قسماً أولاً', 'err');
    const existing = index >= 0 ? state.draft.items[index] : null;
    const value = existing || {
        id: newId('item'), categoryId: categories[0].id, name: '', nameEn: '', description: '',
        price: '', prices: {}, sizes: [], options: [], imageUrl: '', active: true, available: true,
        soldOut: false, tags: [], calories: null, order: state.draft.items.length
    };
    const dialog = document.createElement('dialog');
    dialog.className = 'panel';
    dialog.innerHTML = `
        <h3>${existing ? 'تعديل صنف' : 'صنف جديد'}</h3>
        <div class="grid">
            <div class="field"><label>القسم</label><select name="categoryId">${categories.map(category => `<option value="${esc(category.id)}" ${category.id === value.categoryId ? 'selected' : ''}>${esc(category.name)}</option>`).join('')}</select></div>
            ${field('الاسم', value.name, { name: 'name' })}
            ${field('الاسم بالإنجليزية', value.nameEn, { name: 'nameEn', dir: 'ltr' })}
            ${field('السعر الأساسي', value.price, { name: 'price', type: 'number', dir: 'ltr', hint: 'وحدات رئيسية' })}
            ${field('صورة (URL)', value.imageUrl, { name: 'imageUrl', dir: 'ltr' })}
            ${field('السعرات', value.calories || '', { name: 'calories', type: 'number', dir: 'ltr' })}
            ${field('الترتيب', value.order, { name: 'order', type: 'number' })}
        </div>
        ${field('الوصف', value.description, { name: 'description', textarea: true })}
        <div class="grid">
            ${field('الأحجام (سطر لكل حجم: اسم=سعر)', sizesText(value.sizes), { name: 'sizes', textarea: true, placeholder: 'صغير=10\nوسط=14' })}
            ${field('الإضافات (مجموعة: خيار=سعر, خيار=سعر)', optionsText(value.options), { name: 'options', textarea: true, placeholder: 'الإضافات: جبن=2, بصل=1' })}
        </div>
        <div class="row" style="margin-top:10px">
            <label class="row"><input type="checkbox" name="active" ${value.active !== false ? 'checked' : ''}> فعّال</label>
            <label class="row"><input type="checkbox" name="available" ${value.available !== false ? 'checked' : ''}> متاح</label>
            <label class="row"><input type="checkbox" name="soldOut" ${value.soldOut ? 'checked' : ''}> نفد</label>
        </div>
        <div class="field" style="margin-top:10px"><label>رفع صورة (اختياري)</label><input type="file" name="image-upload" accept="image/*"></div>
        <div class="toolbar" style="margin-top:14px"><button class="btn ghost" data-close>إلغاء</button><button class="btn primary" data-save>حفظ</button></div>`;
    document.body.appendChild(dialog);
    dialog.showModal();
    dialog.querySelector('[data-close]').addEventListener('click', () => dialog.close());
    dialog.querySelector('[data-save]').addEventListener('click', async () => {
        const name = dialog.querySelector('[name=name]').value.trim();
        if (!name) return toast('اسم الصنف مطلوب', 'err');
        const price = Number(dialog.querySelector('[name=price]').value) || 0;
        const sizes = parseSizes(dialog.querySelector('[name=sizes]').value);
        const options = parseOptions(dialog.querySelector('[name=options]').value);
        let imageUrl = dialog.querySelector('[name=imageUrl]').value.trim();
        const file = dialog.querySelector('[name=image-upload]').files?.[0];
        if (file) {
            try {
                setBusy(true);
                const ext = (file.name.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '');
                const path = `tenants/${state.slug}/products/${value.id}-${Date.now()}.${ext}`;
                const objectRef = storageRef(storage, path);
                await uploadBytes(objectRef, file, { contentType: file.type || 'image/jpeg' });
                imageUrl = await getDownloadURL(objectRef);
            } catch (error) {
                setBusy(false);
                return toast(`تعذّر رفع الصورة: ${plainError(error)}`, 'err');
            } finally {
                setBusy(false);
            }
        }
        const next = {
            ...value,
            categoryId: dialog.querySelector('[name=categoryId]').value,
            name,
            nameEn: dialog.querySelector('[name=nameEn]').value.trim(),
            description: dialog.querySelector('[name=description]').value.trim(),
            price,
            prices: Object.fromEntries(sizes.length ? sizes.map(size => [size.name, size.price]) : [['عادي', price]]),
            sizes,
            options,
            imageUrl,
            calories: Number(dialog.querySelector('[name=calories]').value) || null,
            order: Number(dialog.querySelector('[name=order]').value) || 0,
            active: dialog.querySelector('[name=active]').checked,
            available: dialog.querySelector('[name=available]').checked,
            soldOut: dialog.querySelector('[name=soldOut]').checked
        };
        if (existing) state.draft.items[index] = next;
        else state.draft.items.push(next);
        dialog.close();
        dialog.remove();
        markDirty();
        renderItems();
    });
    dialog.addEventListener('close', () => dialog.remove());
}

function renderBranding() {
    const theme = state.draft.theme || {};
    main.innerHTML = `
        <section class="panel">
            <h3>القالب والهوية</h3>
            <p class="hint">تُنشر مع المنيو العام. القوالب المتاحة: كلاسيكي، مقهى، فاخر، حلويات.</p>
            <div class="grid">
                <div class="field"><label>القالب</label><select name="templateId">${TEMPLATES.map(([id, label]) => `<option value="${id}" ${state.draft.templateId === id ? 'selected' : ''}>${label}</option>`).join('')}</select></div>
                ${field('اللون الأساسي', theme.primary || '#c9a45c', { name: 'theme.primary', type: 'color', dir: 'ltr' })}
                ${field('اللون الثانوي', theme.accent || '#8a6a2f', { name: 'theme.accent', type: 'color', dir: 'ltr' })}
                ${field('الخلفية', theme.background || '#ffffff', { name: 'theme.background', type: 'color', dir: 'ltr' })}
                ${field('لون البطاقات', theme.surface || '#f7f3ea', { name: 'theme.surface', type: 'color', dir: 'ltr' })}
                ${field('لون النص', theme.text || '#1e272e', { name: 'theme.text', type: 'color', dir: 'ltr' })}
            </div>
        </section>`;
    for (const input of main.querySelectorAll('[name]')) {
        input.addEventListener('input', () => {
            if (input.name === 'templateId') state.draft.templateId = input.value;
            else {
                const key = input.name.split('.')[1];
                state.draft.theme = { ...(state.draft.theme || {}), [key]: input.value };
            }
            markDirty();
        });
    }
}

function renderHours() {
    const hours = state.draft.hours || {};
    const restaurant = state.draft.restaurant || {};
    main.innerHTML = `
        <section class="panel">
            <h3>الساعات واللغات</h3>
            <div class="grid">
                ${field('فتح', hours.open || '10:00', { name: 'hours.open', type: 'time', dir: 'ltr' })}
                ${field('إغلاق', hours.close || '23:00', { name: 'hours.close', type: 'time', dir: 'ltr' })}
                ${field('المنطقة الزمنية', hours.timezone || 'Asia/Jerusalem', { name: 'hours.timezone', dir: 'ltr' })}
                ${field('اللغات (ar,en,he)', (state.draft.languages || ['ar']).join(','), { name: 'languages', dir: 'ltr' })}
                <div class="field"><label>اللغة الافتراضية</label><select name="defaultLanguage">${(state.draft.languages || ['ar']).map(code => `<option value="${code}" ${state.draft.defaultLanguage === code ? 'selected' : ''}>${code}</option>`).join('')}</select></div>
            </div>
            <p class="hint">المنيو العام يقرأ الساعات واللغات من النسخة المنشورة. تغيير الحالة التشغيلية لا يغيّر بيانات POS.</p>
        </section>
        <section class="panel">
            <h3>روابط التواصل</h3>
            <div class="grid">
                ${field('Instagram', restaurant.social?.instagram || '', { name: 'social.instagram', dir: 'ltr' })}
                ${field('Facebook', restaurant.social?.facebook || '', { name: 'social.facebook', dir: 'ltr' })}
                ${field('TikTok', restaurant.social?.tiktok || '', { name: 'social.tiktok', dir: 'ltr' })}
            </div>
        </section>`;
    for (const input of main.querySelectorAll('[name="hours.open"], [name="hours.close"], [name="hours.timezone"]')) {
        input.addEventListener('input', () => {
            state.draft.hours = { ...(state.draft.hours || {}), [input.name.split('.')[1]]: input.value };
            markDirty();
        });
    }
    const languageInput = main.querySelector('[name=languages]');
    languageInput.addEventListener('change', () => {
        const languages = languageInput.value.split(',').map(code => code.trim().toLowerCase()).filter(code => ['ar', 'en', 'he'].includes(code));
        state.draft.languages = languages.length ? [...new Set(languages)] : ['ar'];
        if (!state.draft.languages.includes(state.draft.defaultLanguage)) state.draft.defaultLanguage = state.draft.languages[0];
        markDirty();
        renderHours();
    });
    main.querySelector('[name=defaultLanguage]').addEventListener('change', event => {
        state.draft.defaultLanguage = event.target.value;
        markDirty();
    });
    for (const input of main.querySelectorAll('[name^="social."]')) {
        input.addEventListener('input', () => {
            state.draft.restaurant = state.draft.restaurant || {};
            state.draft.restaurant.social = { ...(state.draft.restaurant.social || {}), [input.name.split('.')[1]]: input.value };
            markDirty();
        });
    }
}

function renderSeo() {
    const seo = state.draft.seo || {};
    main.innerHTML = `
        <section class="panel">
            <h3>SEO والنطاق</h3>
            <div class="grid">
                ${field('عنوان الصفحة', seo.title || '', { name: 'seo.title', hint: 'حتى 70 حرفاً' })}
                ${field('النطاق المخصص', state.draft.domain || '', { name: 'domain', dir: 'ltr', placeholder: 'menu.example.com' })}
                ${field('صورة المشاركة', seo.ogImage || '', { name: 'seo.ogImage', dir: 'ltr' })}
            </div>
            ${field('وصف الصفحة', seo.description || '', { name: 'seo.description', textarea: true })}
            ${field('كلمات مفتاحية (فاصلة)', (seo.keywords || []).join(', '), { name: 'seo.keywords' })}
            <p class="hint">النطاق المخصص يُسجّل هنا ويُربط من لوحة المنصة/الاستضافة. لا يُنشر أي بيانات تشغيلية.</p>
        </section>`;
    for (const input of main.querySelectorAll('[name]')) {
        input.addEventListener('input', () => {
            if (input.name === 'domain') state.draft.domain = input.value.trim().toLowerCase();
            else if (input.name === 'seo.keywords') state.draft.seo.keywords = input.value.split(',').map(word => word.trim()).filter(Boolean);
            else {
                const key = input.name.split('.')[1];
                state.draft.seo = { ...(state.draft.seo || {}), [key]: input.value };
            }
            markDirty();
        });
    }
}

function renderPublish() {
    const url = `${location.origin}/r/${state.slug}`;
    main.innerHTML = `
        <section class="panel">
            <h3>النشر</h3>
            <p class="hint">النشر يكتب نسخة عامة جديدة في السحابة. لا يمسّ Desktop أو قاعدة POS أو المخزون.</p>
            <div class="cards">
                <div class="card"><span class="muted">النسخة الحالية</span><strong>${state.published?.version ? `v${state.published.version}` : 'لا شيء'}</strong><div class="muted">${esc(state.published?.publishedAt || '')}</div></div>
                <div class="card"><span class="muted">عدد الأصناف المنشورة</span><strong>${state.published?.productCount || 0}</strong></div>
                <div class="card"><span class="muted">البصمة</span><strong class="mono">${esc(state.published?.hash?.slice(0, 12) || '—')}</strong></div>
            </div>
            <div class="toolbar" style="margin-top:14px">
                <button class="btn primary" id="publish-now"><i class="fa-solid fa-cloud-arrow-up"></i> نشر الآن</button>
                <a class="btn ghost" href="${esc(url)}" target="_blank" rel="noopener">فتح المنيو</a>
            </div>
        </section>
        <section class="panel qr">
            <h3>رمز QR للمنيو</h3>
            <canvas id="qr-canvas" width="240" height="240"></canvas>
            <div class="muted" dir="ltr">${esc(url)}</div>
            <button class="btn ghost" id="download-qr"><i class="fa-solid fa-download"></i> تنزيل PNG</button>
        </section>`;
    const canvas = $('#qr-canvas');
    try {
        if (window.qrcode?.toCanvas) window.qrcode.toCanvas(canvas, url, { width: 240, margin: 2 });
    } catch { /* QR optional */ }
    $('#publish-now').addEventListener('click', doPublish);
    $('#download-qr').addEventListener('click', () => {
        const link = document.createElement('a');
        link.download = `menu-${state.slug}.png`;
        link.href = canvas.toDataURL('image/png');
        link.click();
    });
}

const RENDERERS = {
    overview: renderOverview,
    categories: renderCategories,
    items: renderItems,
    branding: renderBranding,
    hours: renderHours,
    seo: renderSeo,
    publish: renderPublish
};

function render() {
    renderShell();
    RENDERERS[state.tab]?.();
}

async function saveDraft({ quiet = false } = {}) {
    if (!state.draft) return false;
    setBusy(true);
    try {
        const response = await menuAdminSave({ slug: state.slug, draft: state.draft });
        state.draft = response.data.draft;
        state.dirty = false;
        $('#save-draft').classList.remove('primary');
        if (!quiet) toast('حُفظت المسودة');
        return true;
    } catch (error) {
        toast(`تعذّر الحفظ: ${plainError(error)}`, 'err');
        return false;
    } finally {
        setBusy(false);
    }
}

async function doPublish() {
    if (state.dirty && !(await saveDraft({ quiet: true }))) return;
    setBusy(true);
    try {
        const response = await menuAdminPublish({ slug: state.slug });
        await loadMenu();
        toast(response.data.duplicate ? 'لا تغييرات جديدة — النسخة الحالية محدثة' : `نُشرت النسخة v${response.data.version}`);
        state.tab = 'publish';
        render();
    } catch (error) {
        toast(`تعذّر النشر: ${plainError(error)}`, 'err');
    } finally {
        setBusy(false);
    }
}

async function loadMenu() {
    const response = await menuAdminGet({ slug: state.slug });
    state.draft = response.data.draft;
    state.published = response.data.published;
    state.dirty = false;
    render();
}

async function boot() {
    state.slug = (localStorage.getItem('lamsa-menu-slug') || '').trim();
    if (!state.slug) {
        $('#boot').hidden = true;
        $('#login-view').hidden = false;
        return;
    }
    onAuthStateChanged(auth, async user => {
        state.user = user;
        if (!user) {
            $('#boot').hidden = true;
            $('#login-view').hidden = false;
            return;
        }
        try {
            await loadMenu();
        } catch (error) {
            $('#boot').hidden = true;
            $('#login-view').hidden = false;
            $('#login-err').hidden = false;
            $('#login-err').textContent = plainError(error);
        }
    });
}

$('#login-form').addEventListener('submit', async event => {
    event.preventDefault();
    const slug = $('#slug').value.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{1,58}$/.test(slug)) {
        $('#login-err').hidden = false;
        $('#login-err').textContent = 'معرّف المطعم غير صالح';
        return;
    }
    state.slug = slug;
    localStorage.setItem('lamsa-menu-slug', slug);
    $('#login-btn').disabled = true;
    try {
        await signInWithEmailAndPassword(auth, $('#email').value.trim(), $('#password').value);
    } catch (error) {
        $('#login-err').hidden = false;
        $('#login-err').textContent = 'بيانات الدخول غير صحيحة أو الحساب غير مفعّل';
    } finally {
        $('#login-btn').disabled = false;
    }
});

for (const button of document.querySelectorAll('#nav [data-tab]')) {
    button.addEventListener('click', () => { state.tab = button.dataset.tab; render(); });
}
$('#save-draft').addEventListener('click', () => saveDraft());
$('#publish').addEventListener('click', doPublish);
$('#logout').addEventListener('click', async () => {
    await signOut(auth);
    state.draft = null;
    state.published = null;
    $('#app-view').hidden = true;
    $('#login-view').hidden = false;
});
window.addEventListener('beforeunload', event => {
    if (!state.dirty) return;
    event.preventDefault();
    event.returnValue = '';
});

boot();
