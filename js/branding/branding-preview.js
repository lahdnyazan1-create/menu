// ============================================================
//  المعاينة المباشرة لتصميم المنيو (Branding Preview) — المرحلة 5B
//  ------------------------------------------------------------
//  - initialize(container, { tenantId, viewUrl, panel?, getDesign?, window? })
//      يبني إطار iframe على r/index.html?tenant={slug}&preview=1.
//  - sendDesign(design): يرسل { type: 'design-update', design } إلى iframe
//      عبر postMessage (ويحتفظ بآخر تصميم لإعادة إرساله).
//  - يستقبل { type: 'ready' } من iframe ثم يرسل التصميم الحالي فوراً.
//  - أزرار تغيير العرض: هاتف 375px / لوحي 768px / كمبيوتر 1280px.
//  - لا يستورد Firebase؛ وحدة نقية تعمل في المتصفح وNode.
// ============================================================

export const PREVIEW_READY_MESSAGE_TYPE = 'ready';
export const PREVIEW_DESIGN_UPDATE_TYPE = 'design-update';

export const PREVIEW_VIEW_PRESETS = [
    { id: 'mobile', label: 'هاتف', width: 375, icon: 'fa-solid fa-mobile-screen-button' },
    { id: 'tablet', label: 'لوحي', width: 768, icon: 'fa-solid fa-tablet-screen-button' },
    { id: 'desktop', label: 'كمبيوتر', width: 1280, icon: 'fa-solid fa-desktop' }
];
export const DEFAULT_PREVIEW_VIEW = 'desktop';
export const PREVIEW_DOCUMENT_PATH = '/r/index.html';

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function deepClone(value) {
    try { return JSON.parse(JSON.stringify(value)); } catch (_) { return value; }
}

export function getPreviewView(viewId) {
    return PREVIEW_VIEW_PRESETS.find(v => v.id === viewId) || null;
}

// يبني رابط iframe مع tenant و preview=1 مع الحفاظ على أي query موجودة
export function buildPreviewUrl({ tenantId, viewUrl = PREVIEW_DOCUMENT_PATH } = {}) {
    let base = String(viewUrl || PREVIEW_DOCUMENT_PATH).trim() || PREVIEW_DOCUMENT_PATH;
    const slug = String(tenantId || '').trim();
    const sep = base.includes('?') ? '&' : '?';
    const params = [];
    if (slug) params.push(`tenant=${encodeURIComponent(slug)}`);
    params.push('preview=1');
    return `${base}${sep}${params.join('&')}`;
}

export function buildDesignUpdateMessage(design) {
    return { type: PREVIEW_DESIGN_UPDATE_TYPE, design };
}

export function isPreviewReadyMessage(data) {
    return !!(data && typeof data === 'object' && data.type === PREVIEW_READY_MESSAGE_TYPE);
}

// أصل الهدف لـ postMessage: أصل رابط iframe إن كان مطلقاً، وإلا أصل الصفحة الحالية
export function getPreviewTargetOrigin(viewUrl = PREVIEW_DOCUMENT_PATH) {
    const raw = String(viewUrl || '').trim();
    if (/^https?:\/\//i.test(raw)) {
        try { return new URL(raw).origin; } catch (_) { /* ignore */ }
    }
    try {
        if (typeof location !== 'undefined' && location.origin && location.origin !== 'null') {
            return location.origin;
        }
    } catch (_) { /* ignore */ }
    return '*';
}

function previewShellHtml({ src, view, tenantId }) {
    const title = tenantId
        ? `معاينة منيو: ${escapeHtml(tenantId)}`
        : 'معاينة منيو المطعم';
    const ratio = view && view.width ? view.width : 1280;
    return `
        <div class="bp-shell" data-bp-shell>
            <div class="bp-head">
                <div class="bp-title">
                    <i class="fa-solid fa-eye"></i>
                    <span>معاينة مباشرة</span>
                </div>
                <div class="bp-toolbar" role="group" aria-label="حجم عرض المعاينة">
                    ${PREVIEW_VIEW_PRESETS.map(p => `
                        <button type="button" class="bp-view-btn" data-bp-view="${p.id}" title="${p.label} ${p.width}px" aria-pressed="false">
                            <i class="${p.icon}"></i> ${p.label}
                        </button>`).join('')}
                    <button type="button" class="bp-hide-btn" data-bp-action="hide" title="إخفاء المعاينة" aria-label="إخفاء المعاينة">
                        <i class="fa-solid fa-xmark"></i>
                    </button>
                </div>
            </div>
            <div class="bp-stage" data-bp-stage>
                <div class="bp-frame-wrap" data-bp-frame-wrap>
                    <iframe class="bp-frame" data-bp-frame src="${escapeHtml(src)}"
                        title="${title}" style="width:${ratio}px" loading="eager"
                        referrerpolicy="same-origin"></iframe>
                </div>
            </div>
            <div class="bp-foot" data-bp-meta>
                تتحدث تلقائياً مع كل تعديل — <span data-bp-view-label>${escapeHtml(view ? view.label : '')} ${formatWidth(view ? view.width : 1280)}</span>
            </div>
        </div>`;
}

function formatWidth(width) {
    return `${Number(width) || 0}px`;
}

/**
 * تهيئة لوحة المعاينة المباشرة داخل container.
 * options: {
 *   tenantId, viewUrl?, panel?, getDesign?, window?, targetOrigin?,
 *   initialView?, visible?
 * }
 * يعيد controller فوراً مع ready (Promise تُحل عند استقبال ready من iframe).
 */
export function initialize(container, options = {}) {
    if (!container) {
        return {
            ready: Promise.resolve(null),
            sendDesign: () => false,
            setView: () => false,
            getView: () => DEFAULT_PREVIEW_VIEW,
            getWidth: () => 1280,
            setVisible: () => false,
            show: () => false,
            hide: () => false,
            toggle: () => false,
            isVisible: () => false,
            isReady: () => false,
            destroy() {}
        };
    }

    const tenantId = String(options.tenantId || '').trim();
    const viewUrl = options.viewUrl || PREVIEW_DOCUMENT_PATH;
    const src = buildPreviewUrl({ tenantId, viewUrl });
    const win = options.window || (typeof window !== 'undefined' ? window : null);
    const panel = options.panel || container;
    const targetOrigin = options.targetOrigin || getPreviewTargetOrigin(viewUrl);

    let destroyed = false;
    let ready = false;
    let readyResolve = null;
    const readyPromise = new Promise((resolve) => { readyResolve = resolve; });
    let currentDesign = options.design !== undefined ? options.design : null;
    let visible = options.visible !== false;

    let view = getPreviewView(options.initialView) || getPreviewView(DEFAULT_PREVIEW_VIEW) || PREVIEW_VIEW_PRESETS[PREVIEW_VIEW_PRESETS.length - 1];

    container.innerHTML = previewShellHtml({ src, view, tenantId });

    const frameEl = typeof container.querySelector === 'function'
        ? container.querySelector('[data-bp-frame]')
        : null;

    function q(selector) {
        return typeof container.querySelector === 'function' ? container.querySelector(selector) : null;
    }

    function readDesign() {
        if (typeof options.getDesign === 'function') {
            try {
                const latest = options.getDesign();
                if (latest && typeof latest === 'object') return latest;
            } catch (_) { /* ignore */ }
        }
        return currentDesign;
    }

    function applyView(viewId) {
        const preset = getPreviewView(viewId);
        if (!preset) return false;
        view = preset;
        const width = formatWidth(preset.width);
        if (frameEl && frameEl.style) frameEl.style.width = width;
        const wrapEl = q('[data-bp-frame-wrap]');
        if (wrapEl && wrapEl.style) wrapEl.style.width = width;
        const labelEl = q('[data-bp-view-label]');
        if (labelEl) labelEl.textContent = `${preset.label} ${width}`;
        for (const item of PREVIEW_VIEW_PRESETS) {
            const btn = q(`[data-bp-view="${item.id}"]`);
            if (!btn) continue;
            if (btn.classList && typeof btn.classList.toggle === 'function') {
                btn.classList.toggle('active', item.id === preset.id);
            }
            if (typeof btn.setAttribute === 'function') {
                btn.setAttribute('aria-pressed', item.id === preset.id ? 'true' : 'false');
            }
        }
        return true;
    }

    function sendDesign(design) {
        if (design !== undefined) currentDesign = design;
        if (destroyed) return false;
        const designToSend = design !== undefined ? design : readDesign();
        if (!designToSend || typeof designToSend !== 'object') return false;
        const targetWindow = frameEl && frameEl.contentWindow;
        if (!targetWindow || typeof targetWindow.postMessage !== 'function') return false;
        try {
            targetWindow.postMessage(buildDesignUpdateMessage(designToSend), targetOrigin);
            return true;
        } catch (_) {
            return false;
        }
    }

    function onWindowMessage(event) {
        if (destroyed || !event) return;
        const frameWindow = frameEl && frameEl.contentWindow;
        if (event.source && frameWindow && event.source !== frameWindow) return;
        if (!isPreviewReadyMessage(event.data)) return;
        ready = true;
        if (readyResolve) {
            readyResolve(controller);
            readyResolve = null;
        }
        const design = readDesign();
        if (design) sendDesign(design);
    }

    function applyPanelVisibility(next) {
        visible = !!next;
        if (panel) {
            try { panel.hidden = !visible; } catch (_) { /* ignore */ }
            if (panel.style) panel.style.display = visible ? '' : 'none';
        }
    }

    function setVisible(next) {
        applyPanelVisibility(next);
        if (visible && !destroyed) {
            const design = readDesign();
            if (design) sendDesign(design);
        }
        return visible;
    }

    function handleClick(e) {
        if (destroyed || !e || !e.target) return;
        const target = e.target;
        const btn = typeof target.closest === 'function' ? target.closest('[data-bp-view],[data-bp-action]') : null;
        const el = btn || target;
        const dataset = (el && el.dataset) || {};
        if (dataset.bpView) {
            applyView(dataset.bpView);
            return;
        }
        const action = dataset.bpAction || (typeof el.getAttribute === 'function' ? el.getAttribute('data-bp-action') : null);
        if (action === 'hide') {
            setVisible(false);
        }
    }

    if (typeof container.addEventListener === 'function') {
        container.addEventListener('click', handleClick);
    }
    if (win && typeof win.addEventListener === 'function') {
        win.addEventListener('message', onWindowMessage);
    }

    applyView(view.id);
    applyPanelVisibility(visible);

    const controller = {
        tenantId,
        src,
        container,
        panel,
        iframe: frameEl,
        ready: readyPromise,
        sendDesign,
        setView: (viewId) => applyView(viewId),
        getView: () => view.id,
        getWidth: () => view.width,
        setVisible,
        show: () => setVisible(true),
        hide: () => setVisible(false),
        toggle: () => setVisible(!visible),
        isVisible: () => visible,
        isReady: () => ready,
        getCurrentDesign: () => deepClone(readDesign()),
        destroy() {
            if (destroyed) return;
            destroyed = true;
            if (typeof container.removeEventListener === 'function') {
                container.removeEventListener('click', handleClick);
            }
            if (win && typeof win.removeEventListener === 'function') {
                win.removeEventListener('message', onWindowMessage);
            }
            if (readyResolve) {
                readyResolve(null);
                readyResolve = null;
            }
            container.innerHTML = '';
            currentDesign = null;
        }
    };

    return controller;
}
