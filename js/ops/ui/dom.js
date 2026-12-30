// ============================================================
//  Lamsa Ops — أدوات DOM مشتركة للواجهات
// ============================================================

export function bindActs(root, handlers = {}) {
    if (!root) return;

    // أي handler يرجع Promise يُعلَّم كعنصر مشغول: يمنع النقر المزدوج ويعرض مؤشر تحميل.
    const run = (handler, el, event, ...args) => {
        if (el?.dataset?.busy === '1') return null;
        const result = handler(el, event, ...args);
        if (!result || typeof result.then !== 'function') return result;
        if (el?.dataset) el.dataset.busy = '1';
        if (el?.classList) el.classList.add('is-busy');
        el?.setAttribute?.('aria-busy', 'true');
        const wasDisabled = Boolean(el?.disabled);
        if (el && 'disabled' in el) el.disabled = true;
        Promise.resolve(result)
            .catch(error => console.error('[ops action]', error))
            .finally(() => {
                if (el?.dataset) delete el.dataset.busy;
                if (el?.classList) el.classList.remove('is-busy');
                el?.removeAttribute?.('aria-busy');
                if (el && 'disabled' in el) el.disabled = wasDisabled;
            });
        return result;
    };

    root.addEventListener('click', (event) => {
        const el = event.target.closest('[data-act]');
        if (!el || !root.contains(el)) return;
        const handler = handlers[el.dataset.act];
        if (handler) {
            event.preventDefault();
            run(handler, el, event);
        }
    });
    root.addEventListener('change', (event) => {
        const el = event.target.closest('[data-act-change]');
        if (!el || !root.contains(el)) return;
        const handler = handlers[el.dataset.actChange];
        if (handler) handler(el, event);
    });
    root.addEventListener('submit', (event) => {
        const form = event.target.closest('form[data-form]');
        if (!form || !root.contains(form)) return;
        const handler = handlers[`submit:${form.dataset.form}`];
        if (handler) {
            event.preventDefault();
            run(handler, form, event);
        }
    });
}

export function formData(form) {
    const data = {};
    const fd = new FormData(form);
    for (const [key, value] of fd.entries()) {
        if (key.endsWith('[]')) {
            const clean = key.slice(0, -2);
            if (!data[clean]) data[clean] = [];
            data[clean].push(value);
        } else {
            data[key] = value;
        }
    }
    return data;
}

export function formValues(root, names = []) {
    const out = {};
    for (const name of names) {
        const el = root.querySelector(`[name="${name}"]`);
        if (!el) continue;
        out[name] = el.type === 'checkbox' ? el.checked : el.value;
    }
    return out;
}

export function numVal(value, fallback = 0) {
    const n = Number(String(value ?? '').replace(/[^\d.\-]/g, ''));
    return Number.isFinite(n) ? n : fallback;
}

export function closeOnSuccess(app, fn) {
    try {
        const result = fn();
        if (result !== null && result !== undefined) app.closeModal();
        return result;
    } catch {
        return null;
    }
}

export function downloadBlob(filename, bytes, type = 'application/octet-stream') {
    const blob = new Blob([bytes], { type });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(a.href);
}

export function downloadCsv(filename, rows) {
    const csv = '\ufeff' + rows.map(r => r.map(cell => `"${String(cell == null ? '' : cell).replace(/"/g, '""')}"`).join(',')).join('\r\n');
    downloadBlob(filename, csv, 'text/csv;charset=utf-8');
}

export function downloadXlsx(filename, bytes) {
    downloadBlob(filename, bytes, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
}

export function printNode(app, html) {
    app.printReceipt(html);
}
