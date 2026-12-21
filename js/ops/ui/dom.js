// ============================================================
//  Lamsa Ops — أدوات DOM مشتركة للواجهات
// ============================================================

export function bindActs(root, handlers = {}) {
    if (!root) return;
    root.addEventListener('click', (event) => {
        const el = event.target.closest('[data-act]');
        if (!el || !root.contains(el)) return;
        const handler = handlers[el.dataset.act];
        if (handler) {
            event.preventDefault();
            handler(el, event);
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
            handler(form, event);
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

export function downloadCsv(filename, rows) {
    const csv = '\ufeff' + rows.map(r => r.map(cell => `"${String(cell == null ? '' : cell).replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(a.href);
}

export function printNode(app, html) {
    app.printReceipt(html);
}
