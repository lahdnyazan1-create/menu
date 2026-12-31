(() => {
    'use strict';
    const form = document.getElementById('pair-form');
    const codeInput = document.getElementById('code');
    const nameInput = document.getElementById('name');
    const button = document.getElementById('submit');
    const errorBox = document.getElementById('error');

    const params = new URLSearchParams(location.search);
    if (params.get('code')) codeInput.value = String(params.get('code')).replace(/\D/g, '').slice(0, 12);
    if (params.get('name')) nameInput.value = String(params.get('name')).slice(0, 60);

    function showError(message) {
        errorBox.textContent = message;
    }

    form.addEventListener('submit', async event => {
        event.preventDefault();
        errorBox.textContent = '';
        const code = codeInput.value.replace(/\D/g, '');
        if (code.length < 6) {
            showError('أدخل رمز الإقران كاملاً.');
            codeInput.focus();
            return;
        }
        button.disabled = true;
        try {
            const response = await fetch('/api/local/pair/claim', {
                method: 'POST',
                headers: { 'content-type': 'application/json', 'x-lamsa-client': 'ops' },
                body: JSON.stringify({ code, name: nameInput.value.trim() || 'جهاز شبكة' })
            });
            const result = await response.json().catch(() => ({}));
            if (!response.ok || !result.deviceKey) {
                throw new Error(result.message || 'تعذّر إقران الجهاز. اطلب رمزاً جديداً من الخادم.');
            }
            try {
                localStorage.setItem('lamsa-ops-service', location.origin);
                localStorage.setItem('lamsa-ops-tenant', String(result.tenantId || ''));
                localStorage.setItem('lamsa-ops-device-key', String(result.deviceKey));
                localStorage.removeItem('lamsa-ops-email');
            } catch {
                throw new Error('المتصفح يمنع التخزين المحلي؛ اسمح به ثم أعد المحاولة.');
            }
            try {
                sessionStorage.removeItem('lamsa-ops-token');
                sessionStorage.removeItem('lamsa-ops-email');
            } catch { /* ignore */ }
            location.replace('/ops/');
        } catch (error) {
            showError(String(error?.message || error));
            button.disabled = false;
        }
    });
})();
