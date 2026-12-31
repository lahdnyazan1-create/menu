# التثبيت على ويندوز (Windows Installation)

> هدفان منفصلان:
> 1. **مثبّت سطح المكتب** (Electron) لمطعم واحد على جهاز واحد.
> 2. **خادم LAN** لعدة أجهزة داخل المطعم.

## 1. المتطلبات

| المكوّن | الإصدار | التكلفة |
|---|---|---|
| Windows | 10/11 x64 | — |
| Node.js | 22 LTS | 0 |
| Inno Setup | 6 | 0 |
| Git for Windows / OpenSSL | لشهادة LAN | 0 |

## 2. بناء مثبّت سطح المكتب

```powershell
npm ci
npm run desktop:installer:win
```

المخرجات:

```
dist\Lamsa Local-win32-x64\Lamsa Local.exe
dist\installer\Lamsa-Setup-3.0.0.exe
```

خطوات السكربت:

1. `npm ci` عند غياب `node_modules`.
2. `npm run desktop:pack:win` (Electron Packager).
3. `ISCC` على `tools/windows/Lamsa.iss`.
4. التحقق من وجود الناتج.

خيارات:

```powershell
powershell -ExecutionPolicy Bypass -File tools/windows/build-installer.ps1 `
  -Version 3.0.1 -SkipPackage `
  -Iscc "C:\Program Files (x86)\Inno Setup 6\ISCC.exe"
```

إذا لم يكن Inno Setup مثبتاً، يبقى مجلد التطبيق الجاهز قابلاً للتشغيل.
كما يبني CI على `windows-latest` المثبّت تلقائياً (`build-desktop.yml`،
Inno Setup 6.7.1 وArabic.isl) ويرفعه كأثر وكتحفة في release
`desktop-v1.0.0`، دون تثبيته أو تشغيله على جهاز. آخر بناء ناجح:
run `52992710218` — `Lamsa-Setup-3.0.0.exe` (117,031,157 بايت).

## 3. التثبيت

1. شغّل `Lamsa-Setup-3.0.0.exe` كمسؤول.
2. اختر المجلد (افتراضي `Program Files\Lamsa Local`).
3. اختياري: أيقونة سطح المكتب.
4. عند التشغيل الأول تُنشأ قاعدة SQLite في:
   `%LOCALAPPDATA%\Lamsa Desktop\data`
5. المثبّت ينشئ اختصار Startup باسم **Lamsa Server** يشغّل مشرف الخدمة
   (`--watchdog`) عند تسجيل الدخول؛ المشرف يشغّل الخدمة الخلفية ويعيدها
   عند التوقف غير الطبيعي. ثم يفتح نافذة Lamsa Desktop على
   `https://127.0.0.1:8787/ops/?desktop=1`.
   لا يبدأ المثبّت المرتفع الخدمة بنفسه (حتى لا تعمل بحساب Administrator
   وتكتب في مجلد بيانات مختلف)؛ افتح التطبيق أو سجّل الدخول من جديد.
6. إغلاق النافذة لا يوقف الخدمة. للإيقاف استخدم Tray ← «إيقاف خدمة المطعم…».

## 4. بيانات سطح المكتب

| المسار | المحتوى |
|---|---|
| `...\data\<tenantId>\tenant.db` | SQLite (WAL) |
| `...\data\desktop-device-key.txt` | مفتاح الجهاز (صلاحيات مقيدة) |
| `...\data\runtime.json` | منفذ وعنوان الخدمة الحالية |
| `...\data\server.lock` | قفل نسخة واحدة |
| `...\data\tls\` | شهادة الخادم والـCA المحلية |
| `...\data\desktop.log` / `server.log` | السجلات |
| `...\data\<tenantId>\backups` | النسخ |

**لا تنسخ مفتاح الجهاز إلى جهاز آخر.**

## 5. خادم LAN لعدة أجهزة

> مسار الإنتاج الموصى به هو خدمة Lamsa Desktop الخلفية أعلاه. السكربت
> `setup-windows.mjs` يبقى للتشغيل اليدوي/التشخيص. التفاصيل في
> `docs/LAN_DEPLOYMENT.md`.

```powershell
node platform-service/setup-windows.mjs --tenant bl-lbn --email owner@example.com --name "المالك"
```

يفعل:

1. يكتشف عنوان LAN (أو `--ip`).
2. ينشئ شهادة TLS تغطي العنوان + localhost.
3. يثبّت CA في trust store.
4. ينشئ مالكاً وكلمة مرور قوية ومفتاح جهاز.
5. يضيف قاعدة جدار الحماية للمنفذ.
6. يشغّل الخدمة على `0.0.0.0:8787` بـTLS.
7. يفتح `https://<ip>:8787/ops/`.

خيارات: `--no-start`, `--no-open`, `--port`, `--data`.

بيانات الدخول تُحفظ في `platform-service/data/ops-login.txt` بصلاحيات مقيدة؛
احفظها ثم احذفها.

## 6. الأجهزة الأخرى

1. ثبّت `ca-cert.pem` في `Trusted Root` على كل جهاز.
2. افتح `https://<ip>:8787/ops/`.
3. أدخل عنوان الخدمة، معرّف المطعم، البريد، كلمة المرور، مفتاح الجهاز.
4. أنشئ جهازاً منفصلاً لكل نقطة بيع عند الحاجة (`/api/devices`).

## 7. تحديث الإصدار

1. أنشئ نسخة احتياطية مشفرة.
2. أغلق التطبيق/الخدمة.
3. ثبّت الإصدار الجديد فوق القديم.
4. شغّل واختبر `/health` ثم بيعاً تجريبياً.
5. لا تحذف مجلد `data`.

## 8. إلغاء التثبيت

- استخدم Uninstaller.
- **لا** يحذف مجلد `%LOCALAPPDATA%\Lamsa Desktop\data` تلقائياً.
- أرشفة البيانات مسؤولية المالك.

## 9. استكشاف الأخطاء

| العرض | الفحص | الحل |
|---|---|---|
| التطبيق لا يفتح | `desktop.log` | صلاحيات/مضاد فيروسات |
| `ERR_CERT_AUTHORITY_INVALID` | CA غير مثبت | ثبّت `ca-cert.pem` |
| لا يمكن الوصول من جهاز آخر | firewall/عنوان | قاعدة المنفذ + `--ip` |
| `EADDRINUSE` | منفذ مستخدم | `--port` آخر |
| `CONFIG_REQUIRED` | لا إعداد موقّع | استخدم `apply-config.cmd` |
| قاعدة مقفلة | نسخة أخرى تعمل | أغلق النسخ القديمة |

## 10. الاختبارات

- `tests/desktop.test.mjs`
- `npm run desktop:pack:win` في CI Windows.
- لا يمكن اختبار التثبيت الفعلي في هذه البيئة (Linux) — يحتاج Windows.

## 9. حالة التحقق في هذه الدورة

| البند | الحالة |
|---|---|
| `Lamsa.iss` + `build-installer.ps1` | ✅ موجودان ومفحوصان ثابتاً (`windows-packaging` 5/5) |
| حزمة Electron على Windows CI | ✅ run `51638016961` |
| SMOKE داخل الحزمة | ✅ يتحقق من الجلسة والترخيص ويكتب تصنيفاً في SQLite |
| بناء `Lamsa-Setup-*.exe` بـInno | ❌ لم يُنفّذ في بيئة Linux |
| تثبيت فعلي + UAC/Defender | ❌ لم يُنفّذ |
| ترقية من إصدار سابق مع بيانات | ❌ لم تُختبر |
| إلغاء تثبيت لا يحذف البيانات | ✅ مضمون بعدم وجود `[UninstallDelete]`، ويحتاج تحققاً يدوياً |

> لا يجوز وصف المثبّت بأنه «مُختبر إنتاجياً» حتى تُنفّذ البنود الأربعة الأخيرة
> على جهاز Windows حقيقي.
