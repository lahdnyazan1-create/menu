(() => {
    'use strict';
    const params = new URLSearchParams(location.search);
    const code = String(params.get('code') || '').replace(/\D/g, '');
    const service = String(params.get('service') || location.origin).replace(/\/$/, '');
    const page = `${service}/ops/pair.html${code ? `?code=${encodeURIComponent(code)}` : ''}`;
    document.getElementById('code').textContent = code || '--------';
    document.getElementById('url').textContent = page;
    const canvas = document.getElementById('qr');
    if (window.qrcode && typeof window.qrcode.toCanvas === 'function') {
        window.qrcode.toCanvas(canvas, page, { width: 260, margin: 3 }).catch(() => {
            canvas.style.display = 'none';
        });
    } else {
        canvas.style.display = 'none';
    }
    document.getElementById('copy').addEventListener('click', async () => {
        try {
            await navigator.clipboard.writeText(`${page}\n${code}`);
            document.getElementById('copy').textContent = 'تم النسخ';
        } catch {
            document.getElementById('copy').textContent = 'انسخ الرابط من الأعلى';
        }
    });
})();
