# نشر Lamsa على Firebase

> الهدف: نشر الموقع/المنيو/لوحة المنصة/PWA وFirestore Rules والفهارس وCloud Functions
> على مشروع **`lamsa-menu`** (المعرّف في `.firebaserc`).
>
> **خدمة المطعم المحلية `platform-service/` لا تُنشر على Firebase**: تعمل على جهاز/خادم
> المطعم داخل LAN لأنها تملك SQLite ومفاتيح الأجهزة. Firebase يستضيف الواجهات السحابية فقط.

---

## ما هو جاهز الآن

- `firebase.json` مضبوط: hosting من الجذر، تجاهل الاختبارات/الخدمة المحلية،
  ترويسات أمان وCSP لـ`/ops/`، `no-cache` لـ`sw.js` و`manifest.json`،
  و`Service-Worker-Allowed: /ops/`.
- `firestore.rules`, `firestore.indexes.json`, `storage.rules` موجودة.
- `functions/` يبني محرّك العمليات وطبقة المنصة قبل النشر (`npm --prefix functions run build`).
- أسرار الإنتاج مربوطة بـSecret Manager عبر `defineSecret`
  (`PLATFORM_SIGNING_KEY`, `STRIPE_WEBHOOK_SECRET`).
- PWA مُختبَرة محلياً: 61 أصلاً، وService Worker يعمل أوفلاين.
- تم اختبار حزمة الاستضافة نفسها عبر Firebase Hosting Emulator:
  `/ops/` و`/ops/manifest.json` و`/ops/sw.js` و`/platform/` و`/r/` كلها 200،
  مع الترويسات المطلوبة.

---

## الطريقة 1 — من جهازك (الأسرع)

```bash
# مرة واحدة
npm i -g firebase-tools@16
firebase login
firebase use lamsa-menu

# من جذر المستودع
node tools/build-pwa.mjs --check
npm test
npm --prefix functions run build

# أنشئ الأسرار مرة واحدة (Blaze مطلوب لـFunctions/Secret Manager)
firebase functions:secrets:set PLATFORM_SIGNING_KEY
firebase functions:secrets:set STRIPE_WEBHOOK_SECRET

# النشر الكامل
firebase deploy --only hosting,firestore:rules,firestore:indexes,functions
```

### نشر الواجهات فقط (بدون Functions)

```bash
firebase deploy --only hosting,firestore:rules,firestore:indexes
```

### التحقق بعد النشر

```bash
# الصفحة الرئيسية والمنيو ولوحة المنصة وPWA
curl -I https://lamsa-menu.web.app/
curl -I https://lamsa-menu.web.app/ops/
curl -I https://lamsa-menu.web.app/ops/sw.js
curl -I https://lamsa-menu.web.app/ops/manifest.json
```

ثم من المتصفح:
- افتح `https://lamsa-menu.web.app/platform/` وسجّل الدخول بحساب له `platformAdmin`.
- افتح `https://lamsa-menu.web.app/ops/` وتأكد من ظهور شاشة «الاتصال بخدمة المطعم» وزر التثبيت.
- ثبّت PWA، ثم اختبر فتحها بعد إعادة تحميل/إعادة تشغيل مع عدم وجود إنترنت:
  يجب أن تظهر الواجهة من الكاش، لا صفحة خطأ.

### أول حساب مالك منصة

لا توجد حسابات ثابتة. أنشئ الحساب من Firebase Authentication (أو دعوة موجودة)، ثم:

```bash
GOOGLE_APPLICATION_CREDENTIALS=./service-account.json \
node functions/scripts/set-platform-admin.mjs --email owner@example.com --role platform_owner
```

---

## الطريقة 2 — GitHub Actions (بدون مشاركة أي مفتاح في المحادثة)

الملف `.github/workflows/firebase-deploy.yml` جاهز، ويعمل يدوياً فقط (`workflow_dispatch`).

1. أنشئ Service Account في Google Cloud للمشروع `lamsa-menu`.
   للنطاق الحالي (**Hosting + Firestore Rules/Indexes فقط**) امنحه أقل صلاحيات:
   - `Firebase Hosting Admin` — `roles/firebasehosting.admin`
   - `Firebase Rules Admin` — `roles/firebaserules.admin`
   - `Cloud Datastore Index Admin` — `roles/datastore.indexAdmin`
   - (اختياري) `Service Usage Consumer` — `roles/serviceusage.serviceUsageConsumer`

   لا تمنح `Owner` أو `Editor` لهذا الغرض. إذا أضفت `functions` لاحقاً أضف
   `Cloud Functions Admin` و`Service Account User` و`Secret Manager Admin`.
2. نزّل مفتاح JSON (Keys → Add key → JSON).
3. في GitHub: **Settings → Secrets and variables → Actions → New repository secret**
   - الاسم: `FIREBASE_SERVICE_ACCOUNT`
   - القيمة: محتوى JSON كاملاً.
4. **Actions → Firebase deploy → Run workflow**:
   - `targets`: `hosting,firestore:rules,firestore:indexes` (الافتراضي — النطاق الحالي).
     أضف `functions` لاحقاً بعد إنشاء الأسرار وخطة Blaze.
   - `project`: `lamsa-menu`.
5. راقب الـrun. عند النجاح يصبح الموقع على:
   `https://lamsa-menu.web.app/` و`https://lamsa-menu.web.app/ops/`.

> لا تضع JSON حساب الخدمة في المستودع أو في ملفات المشروع. الملف يُكتب مؤقتاً في
> ذاكرة عامل GitHub ويُحذف في نهاية التشغيل.

---

## أسرار Functions

- `PLATFORM_SIGNING_KEY`: مفتاح Ed25519 الخاص (PEM) لتوقيع إعدادات المطاعم.
- `STRIPE_WEBHOOK_SECRET`: سر توقيع Webhook الدفع.

إن لم تُنشأ هذه الأسرار، سيفشل نشر `functions` (بشكل مقصود: لا نسمح بدالة إنتاج
بدون مفتاح توقيع). Hosting وRules والفهارس يمكن نشرها دونها.

## ملاحظات مهمة

- خطة **Blaze** مطلوبة لـCloud Functions وSecret Manager.
- `platform-service/` لا يُرفع إلى Firebase؛ وزّعه على جهاز المطعم مع
  `make-cert.mjs` و`--tls-cert/--tls-key` كما في `docs/SECURITY_REVIEW.md`.
- إذا أردت نطاقاً مخصصاً: Firebase Hosting → Add custom domain، ثم فعّل
  `customDomain` للمطعم من لوحة المنصة فقط بعد ربط DNS.
- بعد أي تغيير في `ops/` أو `js/ops/` شغّل `node tools/build-pwa.mjs` قبل النشر،
  وإلا سيفشل فحص `--check` في الـworkflow.


---

## استكشاف أخطاء النشر

| الرسالة | السبب | الحل |
|---|---|---|
| `Failed to authenticate` | لا يوجد `FIREBASE_SERVICE_ACCOUNT` أو JSON غير صالح | أضف السر كاملاً (بما فيه `private_key`) وأعد التشغيل |
| `The caller does not have permission` | صلاحية ناقصة في Service Account | أضف `Firebase Hosting Admin` / `Firebase Rules Admin` / `Cloud Datastore Index Admin` |
| `is not a Firebase project` | المشروع غير موجود أو غير مرتبط بـFirebase | أنشئ مشروع `lamsa-menu` في Firebase Console أو غيّر `project` |
| `Could not find a valid Firebase app` | نشر Functions بدون تهيئة | النطاق الحالي لا يشمل Functions |
| `HTTP Error: 403, The project ... has been deleted` | مشروع محذوف/موقوف | تحقق من المشروع في Google Cloud Console |

> لا تضع مفتاح حساب الخدمة في `.env` أو في ملف داخل المستودع. السر في GitHub فقط.
