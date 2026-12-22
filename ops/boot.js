// ============================================================
//  إقلاع تطبيق التشغيل + تسجيل Service Worker
//  يعمل من أي أصل (origin) لكن يُنصح بتقديمه من خدمة المطعم نفسها
//  حتى لا يمنع المتصفح الاتصال بسبب Mixed Content.
// ============================================================

import { boot } from '/js/ops/ui/app.js';

function renderFatal(error) {
    const app = document.getElementById('app');
    if (!app) return;
    const message = String((error && error.message) || error || 'خطأ غير معروف');
    const wrapper = document.createElement('div');
    wrapper.style.cssText = 'min-height:100vh;display:grid;place-items:center;padding:24px';
    const card = document.createElement('div');
    card.style.cssText = 'max-width:540px;background:#fff;border:1px solid #e4e8ee;border-radius:18px;padding:26px;text-align:center;font-family:Cairo,sans-serif';
    const title = document.createElement('h2');
    title.style.cssText = 'margin:0 0 8px;font-size:1.1rem';
    title.textContent = 'تعذر تشغيل لوحة التشغيل';
    const paragraph = document.createElement('p');
    paragraph.style.cssText = 'color:#6b7684;font-size:0.85rem;line-height:1.9;word-break:break-word';
    paragraph.textContent = message;
    const retry = document.createElement('button');
    retry.textContent = 'إعادة المحاولة';
    retry.style.cssText = 'margin-top:14px;border:none;background:#121a21;color:#fff;padding:10px 18px;border-radius:11px;font-weight:700;cursor:pointer';
    retry.addEventListener('click', () => location.reload());
    card.append(title, paragraph, retry);
    wrapper.appendChild(card);
    app.replaceChildren(wrapper);
}

// تثبيت التطبيق + مؤشرات الاتصال (تعمل حتى قبل تسجيل الدخول)
window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    window.__lamsaInstallPrompt = event;
    document.dispatchEvent(new CustomEvent('lamsa-installable'));
});
window.addEventListener('appinstalled', () => {
    window.__lamsaInstallPrompt = null;
    document.dispatchEvent(new CustomEvent('lamsa-installed'));
});
function paintConnectivity() {
    const offline = navigator.onLine === false;
    document.documentElement.classList.toggle('is-offline', offline);
    document.dispatchEvent(new CustomEvent('lamsa-connectivity', { detail: { online: !offline } }));
}
window.addEventListener('online', paintConnectivity);
window.addEventListener('offline', paintConnectivity);
paintConnectivity();

function showUpdateBanner(registration) {
    if (document.getElementById('lamsa-update-banner')) return;
    const banner = document.createElement('div');
    banner.id = 'lamsa-update-banner';
    banner.setAttribute('role', 'status');
    banner.style.cssText = 'position:fixed;inset-inline:16px;bottom:16px;z-index:9999;display:flex;align-items:center;justify-content:space-between;gap:12px;background:#121a21;color:#fff;border-radius:14px;padding:12px 16px;font-family:Cairo,sans-serif;font-size:0.82rem;box-shadow:0 18px 40px rgba(0,0,0,.28)';
    const text = document.createElement('span');
    text.textContent = 'يتوفر إصدار جديد من لوحة التشغيل — أعد التحميل لتفعيله.';
    const button = document.createElement('button');
    button.textContent = 'تحديث الآن';
    button.style.cssText = 'border:none;background:#b08d4f;color:#121a21;font-weight:800;padding:8px 14px;border-radius:9px;cursor:pointer;font-family:inherit';
    button.addEventListener('click', () => {
        button.disabled = true;
        button.textContent = 'جارٍ التحديث…';
        const target = registration.waiting || registration.active;
        if (target) target.postMessage({ type: 'SKIP_WAITING' });
        setTimeout(() => location.reload(), 150);
    });
    banner.append(text, button);
    document.body.appendChild(banner);
}

async function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return null;
    try {
        const registration = await navigator.serviceWorker.register('/ops/sw.js', { scope: '/ops/' });
        // نسخة جديدة جاهزة: فعّلها بعد إغلاق كل التبويبات القديمة
        registration.addEventListener('updatefound', () => {
            const worker = registration.installing;
            if (!worker) return;
            worker.addEventListener('statechange', () => {
                if (worker.state === 'installed' && navigator.serviceWorker.controller) {
                    showUpdateBanner(registration);
                }
            });
        });
        return registration;
    } catch (error) {
        console.warn('[ops] تعذّر تسجيل Service Worker', error && error.message);
        return null;
    }
}

boot().catch(renderFatal);

// بعد الإقلاع نُسجّل العامل — لا يعطّل الإقلاع إن فشل
registerServiceWorker().then(registration => {
    window.__lamsaServiceWorker = registration || null;
    if (registration) {
        navigator.serviceWorker.ready.then(() => {
            window.dispatchEvent(new CustomEvent('lamsa-sw-ready'));
        }).catch(() => {});
    }
});
