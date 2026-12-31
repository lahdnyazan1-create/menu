(() => {
    'use strict';
    const params = new URLSearchParams(location.search);
    const code = String(params.get('code') || '').replace(/\D/g, '');
    const service = String(params.get('service') || location.origin).replace(/\/$/, '');
    const caFingerprint = String(params.get('fp') || '').replace(/:/g, '').toLowerCase();
    const caKeyFingerprint = String(params.get('kp') || '').replace(/:/g, '').toLowerCase();
    const query = new URLSearchParams();
    if (code) query.set('code', code);
    if (caFingerprint) query.set('fp', caFingerprint);
    if (caKeyFingerprint) query.set('kp', caKeyFingerprint);
    const page = `${service}/ops/pair.html${query.toString() ? `?${query.toString()}` : ''}`;
    document.getElementById('code').textContent = code || '--------';
    document.getElementById('url').textContent = page;
    document.getElementById('fingerprint').textContent = caFingerprint
        ? `SHA-256 فريد لهذا المطعم: ${caFingerprint.match(/.{1,4}/g).join(' ')}`
        : 'بصمة شهادة الخادم غير متاحة — أعد توليد رمز الإقران.';
    document.getElementById('key-fp').textContent = caKeyFingerprint
        ? `بصمة مفتاح الهوية: ${caKeyFingerprint.match(/.{1,4}/g).join(' ')}`
        : 'بصمة مفتاح الهوية غير متاحة — أعد توليد رمز الإقران.';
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
