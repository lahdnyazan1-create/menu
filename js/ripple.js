// ============================================================
//  js/ripple.js — تأثير Ripple على كل الأزرار
//  FIX-AUDIT-M5 — مستخرج من inline scripts إلى ملف مشترك
// ============================================================
(function(){
  if (window.__rpInitV2) return; window.__rpInitV2 = true;
  var SELECTOR = 'button, .btn, .tab, .tab-btn, .logout-btn, .lc-btn, .me-btn, .action-btn';
  function lum(el) {
    var bg = getComputedStyle(el).backgroundColor;
    var m = bg.match(/[0-9.]+/g);
    if (!m) return 1;
    var r = +m[0], g = +m[1], b = +m[2];
    var a = m.length > 3 ? +m[3] : 1;
    if (a < 0.4) return 1;
    return (0.299*r + 0.587*g + 0.114*b) / 255;
  }
  function attach() {
    var els = document.querySelectorAll(SELECTOR);
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (el.dataset.rpV2) continue;
      el.dataset.rpV2 = '1';
      if (!el.classList.contains('rp-btn')) el.classList.add('rp-btn');
      el.addEventListener('click', function(e) {
        if (!e.clientX && !e.clientY) return;
        var r = el.getBoundingClientRect();
        var size = Math.max(r.width, r.height) * 1.2;
        var ink = document.createElement('span');
        ink.className = 'rp-ink';
        ink.style.width = ink.style.height = size + 'px';
        ink.style.left = (e.clientX - r.left - size/2) + 'px';
        ink.style.top = (e.clientY - r.top - size/2) + 'px';
        ink.style.background = lum(el) > 0.6 ? 'rgba(30,39,46,.15)' : 'rgba(255,255,255,.5)';
        el.appendChild(ink);
        setTimeout(function(){ ink.remove(); }, 700);
      });
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', attach);
  else attach();
  try { new MutationObserver(attach).observe(document.body, { childList: true, subtree: true }); } catch(e){}
})();
