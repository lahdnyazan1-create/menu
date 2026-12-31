# تقرير مرحلة: خدمة المطعم الخلفية + شبكة LAN

> الفرع: `arena/99270195-menu` · التاريخ: 2026-12-21
> الحالات: **Implemented / Verified / Prepared / Blocked** — لا يُعدّ أي بند
> Verified بدون اختبار فعلي.

## ما تغيّر

| الملف | التغيير | الحالة |
|---|---|---|
| `desktop/server-host.mjs` (جديد) | خدمة مستقلة: قفل، هوية، مفتاح جهاز، TLS (node-forge)، `runtime.json`، إقلاع بترخيص محفوظ، إيقاف لطيف | Implemented + Verified (Node) |
| `desktop/main.js` | نافذة + Tray؛ تكتشف/تبدأ الخدمة، مشرف `--watchdog` يعيد التشغيل، `powerMonitor` للنوم، إقران QR، إيقاف صريح | Implemented؛ Electron GUI/المشرف غير مختبَرَين على Windows |
| `platform-service/server.mjs` | `POST /api/local/shutdown`، `GET/POST /api/local/identity`، `POST /api/local/pair`، `POST /api/local/pair/claim`، `GET /lamsa-ca.pem`، `reloadTls()`، `startupConfig`، خدمة `/shared/` | Implemented + Verified (identity signature) |
| `tools/windows/Lamsa.iss` | Startup shortcut `--server`، قاعدة جدار حماية 8787، تشغيل الخلفية، إبقاء البيانات | Prepared؛ لم يُبنَ مثبّت |
| `ops/pair.html`, `ops/pair-code.html`, `js/ops/pair*.js` | إقران جهاز LAN + QR + بصمة CA + توقيع تحٍّ + حفظ مفتاح الجهاز | Implemented + Verified (HTTP) |
| `tests/desktop-*.test.mjs`, `tests/local-*.test.mjs` | قفل/ runtime /TLS/إقلاع مرخّص/إيقاف/إقران | Verified |
| `docs/DESKTOP_APP.md`, `docs/LAN_DEPLOYMENT.md` | التشغيل والبنية والشبكة | مكتوب |

## ما لم يتغيّر

- مخطط SQLite: لا migration جديدة.
- بيانات المطعم: تبقى في `%LOCALAPPDATA%\Lamsa Desktop\data\<tenant>\tenant.db`.
- لا Firebase، لا نسخ سحابي إطلاقاً (حتى بدون متغير بيئة)، لا رفع بيانات تشغيلية.
- الترخيص Ed25519 كما هو؛ المفتاح الخاص لا يدخل التطبيق.

## التحقق المنفّذ

```text
npm test         536 إجمالاً / 527 ناجح / 0 فاشل / 9 متخطى
npm run check    15/15
npm run smoke    29/29
npm run pwa:build 89 أصلاً • 0968537b39c2
```

اختبارات الخدمة الخلفية تشمل:

- بدء HTTPS على منفذ عشوائي، `runtime.json`، ومنع نسخة ثانية بنفس القفل.
- تحقق سلسلة الشهادة بـCA المحلية (TLS handshake صارم).
- تطبيق `tenant-config.json` الموقّع عند الإقلاع قبل أي واجهة، ثم جلسة سطح مكتب.
- إغلاق SQLite عبر رمز الإيقاف ثم خروج العملية بالرمز 0.
- إقران جهاز: رمز 8 أرقام لمرة واحدة، حد محاولات، جهاز مستقل، ورفض الإعادة.
- تثبيت الهوية: تحقق بصمة CA وبصمة مفتاح الهوية (`kp`) من QR، وتوقيع
  تحدٍّ RSA-SHA256 يمكن التحقق منه بالمفتاح العام (اختبار
  `desktop-background-server`)، وتحقّق المتصفح من المفتاح المثبّت والتوقيع
  قبل كلمة المرور (اختبار `server-identity`).
- بدء Windows: اختصار Startup يشغّل `--watchdog` الذي يطلق
  `server-host.mjs` عبر `ELECTRON_RUN_AS_NODE` ويعيده عند الخروج غير
  الطبيعي. هذا **لا** يعني Windows Service قبل تسجيل الدخول.
- تغيير IP/تجديد الشهادة: مراقب عناوين كل 30 ثانية، `reloadTls` دون
  إعادة تشغيل، وتدوير CA عند بقاء أقل من 14 يوماً مع تحديث الهوية حياً
  (`updateIdentity`) وإلزام الأجهزة بإعادة الإقران.

## غير مختبَر / محجوب

- **Electron GUI**: تعذّر تنزيل Electron binary في بيئة البناء (`fetch failed`)، لذا لم يُشغّل `electron .` أو `--smoke` داخل Electron.
- **مثبّت Windows/Inno**: لم يُبنَ (لا Windows/ISCC في البيئة). الملف جاهز لكن لم يُتحقق منه ميدانياً.
- **تثبيت CA على أجهزة LAN**: إجراء يدوي موثّق، لم يُجرّب على جهاز حقيقي.
- **تحذير شهادة في متصفح حقيقي**: لم يُختبر على Android/iOS/Windows فعلياً.
- **تدوير CA الفعلي**: منطق التدوير وتحديث الهوية مختبَران حسابياً، لكنه
  لم يُنفّذ على تركيب عمره أكثر من سنة؛ إعادة الإقران بعد التدوير إجراء ميداني.
- **طابعات/أجهزة طرفية**: اختبارات المحاكي فقط، لا جهاز فعلي.
- **خدمة Windows SCM**: لا توجد خدمة نظام؛ التشغيل عبر Startup shortcut
  بعد تسجيل الدخول، مع مشرف `--watchdog`. لا يبدأ الخادم قبل دخول المستخدم.
- **المشرف `--watchdog`**: لم يُشغّل في Electron/Windows؛ اختبر فقط
  تركيب النص والاستدعاء البرمجي، لا دورة إعادة التشغيل الفعلية.
- **Windows Firewall/Startup**: لم يُختبرا بعد التثبيت الفعلي.

## الخطوة التالية

بناء `dist\installer\Lamsa-Setup-3.0.0.exe` على Windows، تثبيته كمسؤول، ثم:
1. التحقق من Startup وخدمة 8787.
2. استيراد ترخيص موقّع وإعادة تشغيل Windows.
3. إقران جهاز LAN وتثبيت CA.
4. إغلاق النافذة والتأكد أن الخدمة تعمل.
5. إيقاف الخدمة من Tray والتأكد من إغلاق SQLite.
