# قواعد مسودة للطرق الجديدة (PLANNED_RULES)

> هذه قواعد **مقترحة** ولا تُنفَّذ. لا تُعدَّل `firestore.rules` في هذه المرحلة؛ يجب نشرها لاحقًا عند تنفيذ الطبقة.

## المسارات الجديدة التي تحتاج قواعد

| المسار | الكيان |
|---|---|
| `tenants/{tenantId}/branding/draft` | مسودة الهوية |
| `tenants/{tenantId}/branding/published` | الهوية المنشورة |
| `platform/templates/{id}` | تعريف القالب (design config) |
| `platform/templateVersions/{id}` | نسخة من القالب (version history) |
| `tenants/{tenantId}/auditLogs` | سجل تدخلات المطاعم |

## 1) `tenants/{tenantId}/branding/{mode}` (`mode` = `draft` أو `published`)

- **القراءة:** المالك أو مدير المطاعم لهذا التطبيق (`canManageTenant(tenantId)`).
- **الكتابة:** المالك أو مدير المطاعم للمسودة (`draft`)، أما كتابة `published` فهي **لمالك المنصة فقط** (5C — انظر §5).
- **القيود على الحقول:** حقول الهوية المعروفة
  (`name`, `tagline`, `logo`, `headerImage`, `loadingIcon`, `currency`, `whatsapp`, `phone`, `address`, `mapsUrl`, `instagram`, `facebook`, `tiktok`, `telegram`, `snapchat`, `active`)
  **أو** حقول التصميم المعروفة
  (`templateId`, `templateVersion`, `theme`, `typography`, `layout`, `visibility`, `updatedAt`, `createdAt`, `by`).
  أي حقول منتجات/أقسام يجب رفضها.
- **5A (محرر التصميم — حفظ المسودة):** يكتب فقط إلى `branding/draft` بالقيم `{ templateId, templateVersion, theme, typography, layout, visibility, updatedAt }` مع `setDoc(..., { merge: true })`.
- **5B (النشر):** ينسخ الحالة الحالية إلى `branding/published` بالقيم `{ templateId, templateVersion, theme, typography, layout, visibility, createdAt, by }` مع `setDoc(..., { merge: true })` (يُبقي حقول الهوية الأخرى إن وُجدت)؛ ثم يكتب سجلاً في `auditLogs` (أدناه).
- **ملاحظة تنفيذ:** يُفضَّل التحقق في القواعد من عدم كتابة `draft` إلى `published` إلا عبر دالة موثوقة أو السماح للحقول المذكورة فقط؛ العميل الحالي يتحقق عبر `validateBrandingConfig` قبل الكتابة.
  - `theme`: 7 مفاتيح hex (`primary`, `secondary`, `background`, `backgroundSoft`, `surface`, `text`, `muted`).
  - `typography`: `{ fontFamily, headingWeight, bodyWeight }`.
  - `layout`: enums الخمسة (`headerStyle`, `categoriesStyle`, `productsStyle`, `productCardStyle`, `cartStyle`) + `header{height,top}` + `categories{stickyTop}` + `products{maxWidth}` + `productCard{radius,shadow}` + `cart{bottom,radius}`.
  - `visibility`: `{ showOffers, showSocialLinks, showRestaurantInfo }`.

## 2) `platform/templates/{id}`

- **القراءة:** الجميع (مثل القوالب الافتراضية المسجل في السجل من جهة العميل) أو المالك.
- **الكتابة:** المالك فقط.
- **القيود:** يطابق مخطط التصميم (`templateId`, `templateVersion`, `theme`, `typography`, `layout`, `visibility`)؛ لا تسمح بأي حقول منتجات/أقسام.

## 3) `platform/templateVersions/{id}`

- **القراءة:** المالك (أو الجميع إذا كان القالب عاماً).
- **الكتابة:** المالك فقط.
- **القيود:** محتوى نسخة كاملة من design عند تحديث القالب.

## 4) `tenants/{tenantId}/auditLogs`

- **القراءة:** المالك أو مدير المطاعم.
- **الكتابة:** للمالك فقط عند سجل `action == 'publish-design'` (5C — انظر §5)؛ **إنشاء فقط** (`create`). التنفيذ الحالي في 5B/5C يستخدم `setDoc` إلى `tenants/{tenantId}/auditLogs/{auditId}` بمعرّف يُولَّد في العميل، لذا يجب أن تسمح القاعدة بـ `create` فقط عندما لا يكون المستند موجوداً (`!exists()`)، ومنع `update` و`delete` نهائياً.
- **القيود (5B):** السجل المرتبط بنشر التصميم يحمل الحقول:
  `action: 'publish-design'`, `before` (نسخة `published` السابقة أو `null`), `after` (الحمولة المنشورة), `userId` (معرّف المالك/المستخدم), `timestamp` (`serverTimestamp()`).
  سجل مرتب (append-only): لا تسمح بالتحديث أو الحذف. إن أردت توحيد السجلات مستقبلاً مع حقول `entity/entityId/data/createdAt` فيمكن إضافة تحويل في القاعدة أو تحديث الواجهة.

## 5) الضامن النهائي لأمان 5C (قواعد Firestore)

حراسات 5C في `branding-editor.js` و`admin/index.html` (`canManageBranding`، حارس `initialize`، فحص `role`/`user`/`userId` في `publishDesign` قبل أي قراءة/كتابة) هي **دفاع في العمق على مستوى العميل والواجهة**، ويمكن تجاوزها من عميل خبيث يعدّل الطلبات. **الضامن النهائي هو قواعد Firestore المنشورة** (هذه القواعد المقترحة بعد نشرها):

- `tenants/{tenantId}/branding/published`:
  - **الكتابة:** مالك المنصة النشط فقط (`users/{uid}.role == 'owner' && active != false`)؛ **يُمنع مدير المطعم من الكتابة إلى `published`** ولو كان مدرجاً في `tenantId` الخاص به.
  - **القراءة العامة:** يجب أن تسمح القاعدة بقراءة `published` من صفحة `r/index.html` العامة (شرط تفعيل المطعم/سياسة النشر العامة) حتى يعمل الوضع الطبيعي؛ `draft` يبقى غير مقروء للعامة.
- `tenants/{tenantId}/branding/draft`: الكتابة للمالك فقط في تدفق المحرر الحالي (أو وفق سياسة أدق لاحقاً)، مع قصر الحقول على حقول التصميم المعروفة.
- `tenants/{tenantId}/auditLogs/{auditId}`: الإنشاء فقط (`create`) للمالك النشط عند نشر التصميم، مع رفض `update`/`delete` نهائياً، والتحقق من الحقول (`action == 'publish-design'`, `after`, `userId` يطابق `request.auth.uid`, `timestamp == request.time`, `before` نسخة سابقة أو `null`).
- `firestore.rules` الحالي لم يُعدّل أثناء 5A/5B/5C ولا يسمح بعد بهذه المسارات؛ لذلك الرفض المحلي `permission-denied` متوقع، ونشر هذه القواعد (أو Firestore Emulator) شرط لأي نشر فعلي ناجح.

## 6) `tenants/{tenantId}/settings/permissions` (المرحلة 6)

القاعدة المقترحة (غير منفّذة في `firestore.rules` حتى نُنشرها):

```rules
match /databases/{database}/documents {
  function ownerOrManagerSameTenant() {
    let uid = request.auth.uid;
    let user = get(/databases/$(database)/documents/users/$(uid)).data;
    return user != null && user.active != false && user.tenantId == tenantId;
  }
  match /tenants/{tenantId}/settings/permissions {
    allow read: if ownerOrManagerSameTenant() && request.auth != null;
    allow write: if request.auth != null &&
      exists(/databases/$(database)/documents/users/$(request.auth.uid)) &&
      get(/databases/$(database)/documents/users/$(request.auth.uid)).data.role == 'owner' &&
      get(/databases/$(database)/documents/users/$(request.auth.uid)).data.active != false;
    // التحقق من الحقول عند الكتابة (client-side ثم server-side):
    //   - allowTemplateSelection, allowCoverUpload, allowLogoUpload, allowVisibilityToggle: boolean
    //   - allowedColorKeys: array من القائمة المعروفة (primary, secondary, background, backgroundSoft, surface, text, muted)
  }
}
```

- **القراءة:** `owner` و`manager` بنفس `tenantId`.
- **الكتابة:** `owner` فقط.
- **التحقق:** booleans + `allowedColorKeys` من القائمة المعروفة.
