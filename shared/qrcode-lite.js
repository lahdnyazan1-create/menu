/* ============================================================
   Lamsa — محوّل QR محلي (بلا شبكة)
   يعتمد على qrcode-generator (MIT) ويوفّر واجهة toCanvas
   المتوافقة مع renderQr في js/ui-utils.js.
   ============================================================ */
(function () {
    'use strict';
    if (window.__lamsaQrLite) return;
    var factory = window.qrcode;
    if (typeof factory !== 'function') return;
    window.__lamsaQrLite = true;

    function toCanvas(canvas, text, options) {
        return new Promise(function (resolve, reject) {
            try {
                var opts = options || {};
                var size = Number(opts.width) || 240;
                var margin = Number.isFinite(opts.margin) ? Number(opts.margin) : 4;
                var dark = (opts.color && opts.color.dark) || '#1e272e';
                var light = (opts.color && opts.color.light) || '#ffffff';
                var qr = factory(0, 'M');
                qr.addData(String(text));
                qr.make();
                var count = qr.getModuleCount();
                var total = count + margin * 2;
                var cell = size / total;
                canvas.width = size;
                canvas.height = size;
                var ctx = canvas.getContext('2d');
                ctx.fillStyle = light;
                ctx.fillRect(0, 0, size, size);
                ctx.fillStyle = dark;
                for (var row = 0; row < count; row++) {
                    for (var col = 0; col < count; col++) {
                        if (!qr.isDark(row, col)) continue;
                        var x = Math.floor((col + margin) * cell);
                        var y = Math.floor((row + margin) * cell);
                        var w = Math.ceil((col + margin + 1) * cell) - x;
                        var h = Math.ceil((row + margin + 1) * cell) - y;
                        ctx.fillRect(x, y, w, h);
                    }
                }
                resolve(canvas);
            } catch (err) {
                reject(err);
            }
        });
    }

    window.qrcode = { toCanvas: toCanvas };
})();
