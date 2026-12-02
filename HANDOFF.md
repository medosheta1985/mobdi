# تسليم المشروع للوكيل التالي — Mobdi (مبدع)

> اقرأ هذا الملف كاملًا قبل أي تعديل. المشروع يعمل وحالته الحالية مستقرة، لكن هناك قواعد صريحة من المستخدم لا يجب مخالفتها.

---

## 1) هوية المشروع

- المجلد: `D:\mobdi_مبدع`
- Electron + React + TypeScript + Vite + esbuild + Vitest
- مدير تحميل مجزّأ (HTTP/HTTPS)، دعم HLS/DASH، تورنت عبر aria2، بلايليست يوتيوب، إضافة متصفح + Native Messaging host.
- المستودع: `https://github.com/medosheta1985/mobdi` (عام)
- حساب GitHub: `medosheta1985`
- أدوات محمولة: `D:\tools\git-portable\cmd\git.exe` و`D:\tools\gh\bin\gh.exe`

## 2) الحالة الحالية بدقة

- النسخة المثبّتة: **1.0.9** في `%LOCALAPPDATA%\Programs\mobdi`
- آخر إصدار على GitHub: **v1.0.9**
- Git: `main...origin/main **ahead 8**` — أي أن 8 كوميتات محلية **لم تُرفع** بعد.
- شجرة العمل نظيفة.
- `release/` موجود لكنه ناتج بناء ومُستثنى من Git.
- التطبيق يعمل الآن على الثيم الداكن.

**مهم:** لا ترفع إلى GitHub ولا تنشئ Release. المستخدم هو من يشغّل أداة النشر بنفسه.

## 3) قواعد صريحة من المستخدم — لا تخالفها

### أ) النشر
- **ممنوع** تشغيل `npm run publish:update` أو أداة `Mobdi-Publish.exe` تلقائيًا أو دون طلب صريح.
- المستخدم يريد أن يكون الرفع **يدويًا** عبر الأداة الموجودة في:
  - `D:\mobdi_مبدع\Mobdi-Publish.exe` و`D:\mobdi_مبدع\أداة رفع مبدع.exe`
  - `D:\mobdi_مبدع\publish-tool.ps1`
  - `D:\mobdi_مبدع\publish-update.cmd`
  - نسخ واختصارات على سطح المكتب.
- الأداة تدفع الكوميتات المحلية + bump + tag + Release عند تشغيلها. أول تشغيل سيُنشئ **1.0.10**.
- لا تعدّل الأداة بحيث ترفع تلقائيًا.

### ب) حجم المثبّت
- جُرّب ضغط أقصى + لغات مختصرة ثم **أُلغي** بأمر المستخدم. الإعداد الحالي طبيعي:
  - لا `compression: maximum`
  - لا `electronLanguages`
- لا تعِد تجربة تصغير المثبّت دون موافقة.

### ج) تحديث البرنامج (Updater)
السلوك المطلوب والمُنفّذ:
- فحص صامت عند كل تشغيل.
- عند وجود تحديث: نافذة سؤال «يوجد تحديث جديد — تنزيل / لاحقًا».
- عند التنزيل: **نافذة تقدم ظاهرة** (نسبة/حجم/سرعة).
- بعد اكتمال التنزيل: **يفتح المثبّت ظاهرًا بدون `/S`**، يُغلق مبدع، ثم يعمل مبدع تلقائيًا بعد التثبيت (`runAfterFinish: true`).
- ممنوع إعادة التحميل الخفي/التثبيت الصامت.

### د) القوائم (Queues)
- إضافة/حذف القوائم **فقط في نافذة الجدولة (QueueManager)**.
- لا تُعِد زر «+» أو زر الحذف إلى الشريط الجانبي في النافذة الرئيسية.
- زر «مشاريع الالتقاط» أُزيل من الشريط الجانبي (الأداة متاحة من قائمة المهام).

### هـ) الثيم
- نافذتا **الترونت** و**البلايليست** يجب أن تكونا بنفس ثيم البرنامج الرئيسي:
  - نفس لوحة الألوان (`tokens.css` / `light.css`).
  - نفس الزجاج (التدرجات + الشبكة + `--glass-veil` + `blur`).
  - نفس شكل الأزرار/الحقول/التبويبات/الجداول من نظام تصميم البرنامج (`.btn`, `.input`, `.dl-head`, `.pw-tab`).
- الملف المسؤول: `src/renderer/styles/aux-theme.css` (مستورد في `main.tsx` بعد `light.css`).
- **تحقق بصري مطلوب:** الوكيل الحالي لا يرى الصور؛ استخدم موديلًا يقبل الصور أو اطلب من المستخدم لقطة/رأيًا. تحقق من:
  - شريط عنوان 34px وأزرار النوافذ.
  - أزرار 32px/radius 11px.
  - حقول pill 999px.
  - رأس جدول 28px بتدرج سماوي.
  - ألوان فاتحة/داكنة متطابقة.
- لا ترجع إلى الثيم القديم (تركواز الترونت / أحمر البلايليست).

### و) مجلدات التنزيل
- الجذر الافتراضي: `C:\Users\Medo\Downloads`.
- مجلد لكل فئة: `Programs`, `Video`, `Music`, `Documents`, `Compressed`, `Other`.
- تُنشأ المجلدات تلقائيًا **إذا كان الجذر موجودًا فقط**؛ لا يُنشأ الجذر.
- تُنشأ بعد تغيير المسار. زر «تغيير المسار لكل الفئات» في الخيارات ← حفظ في.
- المجلد المؤقت: `%LOCALAPPDATA%\mobdi` (تم ترحيل القيمة القديمة `%TEMP%\mobdi`).
- ملاحظات التنفيذ في: `src/core/options.ts` (`defaultCategoryDirs`, `defaultTempDir`, الترحيل) و`src/core/engine.ts` (`ensureCategoryDirs`) و`src/electron/main.ts` و`src/server/bridge.ts`.

### ز) نافذة التحميل
- جدول الاتصالات يعرض دائمًا **العدد المحدد في الإعدادات** (مثلاً 32) حتى لو يعمل اتصال واحد؛ الخانات الحرة «خامل».
- الجدول يتمدد مع النافذة طولًا وعرضًا.
- عند **فشل** التحميل والنافذة مفتوحة: يظهر تلقائيًا ديالوج «تحديث عنوان التحميل».
- بعد استقبال الرابط: `start: true` — **يستكمل التحميل تلقائيًا**، ثم يُغلق الديالوج.
- «إلغاء الأمر» يغلقه ولا يعيد فتحه لنفس الخطأ.
- الملفات: `ProgressWindow.tsx` و`RefreshAddressDialog.tsx` (خاصية `autoStart`).

## 4) خريطة أهم الملفات المعدّلة

| الملف | الوظيفة |
|---|---|
| `src/electron/main.ts` | updater المرئي، `runAfterFinish`، `ensureCategoryDirs` عند الإقلاع |
| `src/core/options.ts` | مجلدات الفئات، tempDir الجديد، الترحيل من الإعداد القديم |
| `src/core/engine.ts` | `ensureCategoryDirs`, `removeQueue`, `unqueue` |
| `src/renderer/App.tsx` | مزامنة القوائم مع المحرك، منيوبار الثيم/اللغة، Version حي |
| `src/renderer/components/MenuBar.tsx` | قائمة الثيمات + اللغة |
| `src/renderer/components/ContextMenu.tsx` | submenus جانبية، قوائم الانتظار، fتح بواسطة، نقل/تسمية |
| `src/renderer/dialogs/QueueManager.tsx` | إنشاء/حذف القوائم |
| `src/renderer/dialogs/ProgressWindow.tsx` | خانات الاتصالات، الجدول المرن، ديالوج التحديث التلقائي |
| `src/renderer/dialogs/RefreshAddressDialog.tsx` | `autoStart` واستكمال التحميل |
| `src/renderer/TorrentApp.tsx` | ثيم التطبيق + appTheme |
| `src/renderer/PlaylistApp.tsx` | ثيم التطبيق + appTheme |
| `src/renderer/styles/torrent.css`, `playlist.css` | الزجاج/اللوحة |
| `src/renderer/styles/aux-theme.css` | مطابقة الأزرار/الحقول/الجداول/التبويبات للبرنامج |
| `scripts/publish-update.mjs` | نشر يدوي + تقدم رفع + تجاهل untracked |
| `publish-tool.ps1`, `publish-update.cmd`, `Mobdi-Publish.exe` | أداة المستخدم |

## 5) أوامر العمل والاختبار

```powershell
cd "D:\mobdi_مبدع"
npm run typecheck
npm test                      # 175 اختبارًا
npm run build
npx electron-builder --win nsis
```

- إذا ظهر `ENOSPC` أو `mmap` من NSIS:
  - أغلق `Mobdi`،
  - احذف `release\` و`%TEMP%\t-*`،
  - أعد المحاولة. مساحة C: محدودة (~6GB).
- التثبيت المحلي:
  - أغلق التطبيق، شغّل `release\Mobdi-Setup-1.0.9.exe /S`، ثم شغّل `Mobdi.exe`.
- تطبيق مثبت في `%LOCALAPPDATA%\Programs\mobdi`.
- البريدج: `%APPDATA%\Mobdi\engine\bridge.json` (port/token).
- للاختبار عبر CDP: شغّل `Mobdi.exe --remote-debugging-port=9222`، والنوافذ:
  - `?view=progress&job=<id>`
  - `?view=torrent`
  - `?view=playlist`
  - `?view=queues`
- افتح نوافذ الترونت/البلايليست من صفحة main عبر:
  ```js
  window.mobdi.openTorrent();
  window.mobdi.openPlaylist();
  ```

## 6) حالة الاختبارات

- `npm run typecheck` نظيف.
- `npm test` يمر غالبًا (175). قد يتذبذب اختبار `queue-stop`/`refresh` عند تشغيل اختبارات وبناء في نفس اللحظة؛ أعد التشغيل منفردًا.
- الاختبارات لا تختبر الواجهة بصريًا؛ تحتاج مراجعة صور.

## 7) أشياء ممنوع حذفها/تغييرها

- لا تحذف: `node_modules`، `build`، `publish-tool.ps1`، `Mobdi-Publish.exe`، `أداة رفع مبدع.exe`.
- `release/` و`dist/` و`dist-electron/` نواتج بناء (يمكن حذفها).
- `.gitignore` يتجاهل: `node_modules`, `build`, `release`, `dist*`, `extension/dist`, `*.exe` للأداة.
- لا تدفع ولا تنشر. فقط كوميتات محلية إن لزم.
- لا تضف أسرارًا أو Tokens إلى الملفات.

## 8) ما بقي للتحقق

1. **مراجعة بصرية** لنافذتي الترونت والبلايليست بعد توحيد الثيم (المستخدم اشتكى سابقًا أن الثيم «سيئ جدًا»). تأكد أن الأزرار/الجداول/الزجاج مطابقة فعلًا وليست مجرد ألوان.
2. اختبار دورة «تحديث العنوان» برابط منتهي حقيقي (فتح المتصفح + التقاط الرابط + الاستكمال التلقائي)، وليس فقط ظهور الديالوج.
3. بعد إرضاء المستخدم: هو من يشغّل `Mobdi-Publish.exe` لنشر **1.0.10** (سيضغط الكوميتات الثمانية).

## 9) أول خطوات مقترحة للوكيل التالي

1. `git status` وتأكيد `ahead 8` ونظافة الشجرة.
2. قراءة هذا الملف + `README.md`.
3. `npm run typecheck` و`npm test`.
4. فتح التطبيق والتقاط صور لنافذتي الترونت/البلايليست في الوضعين الفاتح والداكن ومقارنتها بالبرنامج الرئيسي.
5. لا تنشر أي شيء. اطلب موافقة المستخدم قبل أي رفع.
