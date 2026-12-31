(() => {
    'use strict';
    const form = document.getElementById('pair-form');
    const codeInput = document.getElementById('code');
    const nameInput = document.getElementById('name');
    const button = document.getElementById('submit');
    const errorBox = document.getElementById('error');
    const trustBox = document.getElementById('trust');
    const expectedEl = document.getElementById('expected');
    const actualEl = document.getElementById('actual');
    const expectedKeyEl = document.getElementById('expected-key');
    const trustMessage = document.getElementById('trust-message');

    const params = new URLSearchParams(location.search);
    if (params.get('code')) codeInput.value = String(params.get('code')).replace(/\D/g, '').slice(0, 12);
    if (params.get('name')) nameInput.value = String(params.get('name')).slice(0, 60);

    const normalize = value => String(value || '').replace(/:/g, '').replace(/\s+/g, '').toLowerCase();
    const expectedFingerprint = normalize(params.get('fp'));
    const expectedKeyFingerprint = normalize(params.get('kp'));
    let actualFingerprint = '';
    let actualKeyFingerprint = '';
    let actualPublicKey = '';
    let trusted = false;

    function showError(message) {
        errorBox.textContent = message;
    }

    function markTrusted(ok, message) {
        trusted = ok;
        trustBox.classList.toggle('ok', ok);
        trustBox.classList.toggle('bad', !ok);
        trustMessage.textContent = message;
        button.disabled = !ok;
    }

    async function sha256Hex(bytes) {
        const digest = await crypto.subtle.digest('SHA-256', bytes);
        return Array.from(new Uint8Array(digest)).map(byte => byte.toString(16).padStart(2, '0')).join('');
    }

    async function sha256Pem(pem) {
        const base64 = String(pem)
            .replace(/-----BEGIN CERTIFICATE-----/g, '')
            .replace(/-----END CERTIFICATE-----/g, '')
            .replace(/\s+/g, '');
        return sha256Hex(Uint8Array.from(atob(base64), character => character.charCodeAt(0)));
    }

    function base64Bytes(value) {
        return Uint8Array.from(atob(String(value || '')), character => character.charCodeAt(0));
    }

    async function verifyServerIdentity() {
        expectedEl.textContent = expectedFingerprint
            ? expectedFingerprint.match(/.{1,4}/g).join(' ')
            : 'غير موجود في الرابط';
        expectedKeyEl.textContent = expectedKeyFingerprint
            ? expectedKeyFingerprint.match(/.{1,4}/g).join(' ')
            : 'غير موجود في الرابط';
        if (!expectedFingerprint || !expectedKeyFingerprint) {
            actualEl.textContent = '—';
            markTrusted(false, 'رابط الإقران ناقص بصمة الشهادة أو مفتاح الهوية. افتح الصفحة من رمز QR جديد على جهاز الخادم.');
            return;
        }
        if (!window.crypto?.subtle) {
            actualEl.textContent = '—';
            markTrusted(false, 'هذا المتصفح لا يدعم التحقق من الشهادة. استخدم متصفحاً حديثاً.');
            return;
        }
        try {
            const response = await fetch('/lamsa-ca.pem', { cache: 'no-store' });
            if (!response.ok) throw new Error(`تعذّر تنزيل شهادة الخادم (${response.status})`);
            const pem = await response.text();
            actualFingerprint = await sha256Pem(pem);
            actualEl.textContent = actualFingerprint.match(/.{1,4}/g).join(' ');
            if (actualFingerprint !== expectedFingerprint) {
                markTrusted(false, 'خطر: بصمة شهادة الخادم لا تطابق البصمة الموثوقة في QR. لا تُدخل رمز الإقران ولا تثبّت هذه الشهادة.');
                return;
            }

            // إثبات ملكية مفتاح CA: خادم مزيّف ينسخ الشهادة العامة لا يستطيع
            // توقيع التحدي بالمفتاح الخاص. نتحقق من التوقيع بالمفتاح العام للـCA.
            const challengeBytes = crypto.getRandomValues(new Uint8Array(24));
            const challenge = Array.from(challengeBytes).map(byte => byte.toString(16).padStart(2, '0')).join('');
            const identityResponse = await fetch('/api/local/identity', {
                method: 'POST',
                cache: 'no-store',
                headers: { 'content-type': 'application/json', 'x-lamsa-client': 'ops' },
                body: JSON.stringify({ challenge })
            });
            const identity = await identityResponse.json().catch(() => ({}));
            if (!identityResponse.ok || !identity.signature || !identity.caPublicKey) {
                throw new Error(identity.message || 'الخادم لم يقدم إثبات هوية موقّعاً');
            }
            if (normalize(identity.caFingerprint) !== expectedFingerprint) {
                markTrusted(false, 'خطر: الخادم قدّم بصمة CA مختلفة عن البصمة الموجودة في QR.');
                return;
            }
            const keyBytes = base64Bytes(identity.caPublicKey);
            actualPublicKey = String(identity.caPublicKey || '');
            actualKeyFingerprint = await sha256Hex(keyBytes);
            if (actualKeyFingerprint !== expectedKeyFingerprint || normalize(identity.caKeyFingerprint) !== expectedKeyFingerprint) {
                markTrusted(false, 'خطر: مفتاح هوية الخادم لا يطابق المفتاح الموثوق في QR. لا تتابع.');
                return;
            }
            if (identity.algorithm !== 'RSASSA-PKCS1-v1_5-SHA256') {
                throw new Error('خوارزمية إثبات الهوية غير مدعومة');
            }
            const publicKey = await crypto.subtle.importKey(
                'spki', keyBytes,
                { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']
            );
            const signatureOk = await crypto.subtle.verify(
                'RSASSA-PKCS1-v1_5', publicKey, base64Bytes(identity.signature),
                new TextEncoder().encode(challenge)
            );
            if (!signatureOk) {
                markTrusted(false, 'خطر: توقيع هوية الخادم غير صالح. لا تتابع.');
                return;
            }
            markTrusted(true, 'الخادم موثوق: بصمة CA ومفتاح الهوية مطابقان، وتوقيع الملكية صالح. ثبّت CA على الجهاز ثم أكمل.');
        } catch (error) {
            actualEl.textContent = actualFingerprint
                ? actualFingerprint.match(/.{1,4}/g).join(' ')
                : '—';
            markTrusted(false, `تعذّر التحقق من الشهادة: ${String(error?.message || error)}. لا تتابع.`);
        }
    }

    verifyServerIdentity();

    form.addEventListener('submit', async event => {
        event.preventDefault();
        errorBox.textContent = '';
        if (!trusted || !actualFingerprint) {
            showError('لا يمكن الإقران قبل التحقق من بصمة شهادة الخادم.');
            return;
        }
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
                body: JSON.stringify({
                    code,
                    name: nameInput.value.trim() || 'جهاز شبكة',
                    caFingerprint: actualFingerprint,
                    caKeyFingerprint: actualKeyFingerprint
                })
            });
            const result = await response.json().catch(() => ({}));
            if (!response.ok || !result.deviceKey) {
                throw new Error(result.message || 'تعذّر إقران الجهاز. اطلب رمزاً جديداً من الخادم.');
            }
            try {
                localStorage.setItem('lamsa-ops-service', location.origin);
                localStorage.setItem('lamsa-ops-tenant', String(result.tenantId || ''));
                localStorage.setItem('lamsa-ops-device-key', String(result.deviceKey));
                localStorage.setItem('lamsa-ops-ca-fingerprint', String(result.caFingerprint || actualFingerprint));
                localStorage.setItem('lamsa-ops-ca-key', actualPublicKey);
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
