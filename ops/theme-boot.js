// تطبيق الوضع الليلي قبل الرسم لمنع الوميض (ملف خارجي ليعمل مع CSP صارم)
(function () {
    try {
        var theme = localStorage.getItem('lamsa-ops-theme');
        if (theme) document.documentElement.setAttribute('data-theme', theme);
    } catch (error) { /* التخزين محظور */ }
})();
