<p align="center">
  <a href="https://wukonai.com">
    <img src=".github/assets/urjarvis-logo.png" alt="URJARVIS" width="96" height="96" />
  </a>
</p>
<p align="center"><strong>URJARVIS (贾维斯)</strong> — وكيل ذكاء اصطناعي مفتوح المصدر للبرمجة وتنسيق المهام عبر عدة حواسيب.</p>
<p align="center">
  <a href="https://github.com/wukonai/urjarvis/releases"><img alt="Release" src="https://img.shields.io/github/v/release/wukonai/urjarvis?style=flat-square&include_prereleases" /></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" /></a>
  <a href="https://wukonai.com"><img alt="Website" src="https://img.shields.io/badge/website-wukonai.com-111827?style=flat-square" /></a>
  <a href="https://github.com/wukonai/urjarvis/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/wukonai/urjarvis/ci.yml?branch=main&style=flat-square" /></a>
</p>
<p align="center">
  <a href="README.md">English</a> |
  <a href="README.zh.md">简体中文</a> |
  <a href="README.zht.md">繁體中文</a> |
  <a href="README.ja.md">日本語</a> |
  <a href="README.ko.md">한국어</a> |
  <a href="README.de.md">Deutsch</a> |
  <a href="README.es.md">Español</a> |
  <a href="README.fr.md">Français</a> |
  <a href="README.ru.md">Русский</a> |
  <a href="README.br.md">Português (Brasil)</a> |
  <a href="README.ar.md">العربية</a> |
  <a href="README.it.md">Italiano</a>
</p>

---

<div dir="rtl">

**URJARVIS (贾维斯)** هو وكيل برمجة بالذكاء الاصطناعي ومنصة مفتوحة المصدر لتوزيع وتنسيق المهام عبر عدة أجهزة لكلٍّ من **سطح المكتب (macOS وWindows وLinux)** و**الويب** و**سطر الأوامر CLI / TUI**. يعتمد المشروع على بنية إضافات شاملة عبر [Cordis](https://github.com/cordiverse/cordis) فوق [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness).

يعمل URJARVIS بوضع **BYOK (استخدم مفتاحك الخاص)** الكامل، مع **صفر قياس عن بُعد (Zero Telemetry)** و**دون فرض تسجيل دخول**. يمكنك ربط Anthropic Claude أو OpenAI أو Google Gemini أو DeepSeek أو النماذج المحلية (Ollama وvLLM وLM Studio) مباشرةً من **Settings → Models**.

## البدء السريع

### المتطلبات الأساسية

- **Node.js** بالإصدار `>= 24.9.0` و**pnpm** بالإصدار `>= 11`
- **Git** بالإصدار `>= 2.38` (لعزل كل وكيل داخل Git worktree مستقل)
- اختياري: **Go** `>= 1.24` (لبناء `jarvis/winbridge`) و**Docker Compose** (لتشغيل `jarvis/bot`)

### البناء والتشغيل من المصدر

استنسخ المستودع وثبّت الحزم وابنِ ملفات المشروع:

</div>

```sh
git clone https://github.com/wukonai/urjarvis.git
cd urjarvis
pnpm install
pnpm run build
```

<div dir="rtl">

شغّل تطبيق سطح المكتب أو واجهة الويب المحلية (`http://127.0.0.1:3080`) أو مهمة سطر أوامر:

</div>

```sh
pnpm run start:desktop
pnpm dsh web
pnpm dsh --profile headless "Explain the architecture of this repo"
```

<div dir="rtl">

قبل تشغيل الأوامر الذاتية خارج بيئة العزل، يُرجى مراجعة [إرشادات الأمان](SAFETY.md).

## أبرز المزايا

- **حرية كاملة في اختيار المزوّد (BYOK)**: إعداد مفاتيح API ونقاط النهاية المخصصة لـ Claude وOpenAI وGemini وDeepSeek وOpenRouter وOllama وvLLM محلياً عبر **Settings → Models**.
- **توزيع المهام بين الحواسيب نظير-لنظير (`dispatch_to_computer`)**: إقران أجهزة macOS وWindows وLinux عبر الشبكة المحلية أو Tailscale / Headscale برموز أحادية الاستخدام مثبتة ببصمة شهادة RSA-2048 SHA-256؛ تعمل المهام البعيدة داخل Git worktrees معزولة ويمكنها استعارة نموذج الجهاز المُرسِل دون كشف مفاتيح API.
- **وكلاء فرعيون متوازون عبر Git Worktrees (`delegate_in_worktree`)**: تشغيل عدة وكلاء في الخلفية على فروع ومساحات عمل مستقلة دون تعارض في الملفات.
- **استقبال المهام وحلقة مراجعة طلبات السحب (PR)**: بدء جلسة معزولة بنقرة واحدة من قضايا GitHub أو Linear، وإرسال سجلات CI الفاشلة أو تعليقات المراجعة مباشرةً إلى محادثة الوكيل.
- **وضع التصميم المرئي والمتصفح المحلي**: النقر على أي عنصر DOM في متصفح المعاينة لاقتباس محدّد CSS وموقع مكوّن React، وأتمتة متصفح Chrome أو Edge المثبّت محلياً دون تنزيلات إضافية.
- **محرك GenOffice المدمج ومنظومة Bot متعددة الوكلاء**: إنشاء وتعديل ملفات `.docx` و`.xlsx` و`.pptx` محلياً عبر أدوات GenOffice MCP، وتشغيل مساحات عمل متعددة الوكلاء مع **URJARVIS Bot** ([`jarvis/bot/`](jarvis/bot/README.md)) وجسر محطات Windows **WinBridge** ([`jarvis/winbridge/`](jarvis/winbridge/README.md)).

## البنية المعمارية

| المسار | الوصف | الرخصة |
| --- | --- | --- |
| `apps/desktop` · `apps/web` · `apps/cli` | تطبيق سطح المكتب Electron وواجهة الويب ومُشغّل `dsh` CLI / TUI | MIT |
| [`packages/jarvis/`](packages/jarvis/README.md) | 9 حزم Cordis الخاصة بـ URJARVIS: الهوية، حزمة BYOK، المتصفح، GenOffice، عمال worktree، استقبال المهام، حلقة المراجعة، وضع التصميم، والعمل عبر الحواسيب | MIT |
| `packages/*` · `vendor/*` | حلقة الوكيل الأساسية، حفظ الجلسات، العزل، LSP، MCP، Forge ومنظومة واجهة المستخدم | MIT |
| [`jarvis/bot/`](jarvis/bot/README.md) | خادم التشاركية متعدد الوكلاء والمهام المجدولة ذاتي الاستضافة (مبني على Rakazo) | Apache-2.0 |
| [`jarvis/winbridge/`](jarvis/winbridge/README.md) | `urj-winbridge`: بوابة Go MCP خالية من الاعتماديات الخارجية لمحطات عمل Windows | MIT |
| [`jarvis/`](jarvis/README.md) | أصول الهوية البصرية وأدوات توليد الأيقونات وسكربتات CI | MIT |

## الخصوصية والأمان

- **صفر قياس عن بُعد**: تم تعطيل تصدير سجلات OTel وتحليلات الاستخدام افتراضياً.
- **بيانات اعتماد محلية**: تُحفظ مفاتيح API محلياً فقط داخل `~/.urjarvis-agent/.credentials.yaml` أو في متغيرات البيئة.
- **استماع شبكي اختياري بالكامل**: لا يفتح المنفذ `47615` إلا بعد تفعيل خيار **Accept tasks** يدوياً، مع حماية عبر تثبيت شهادات TLS وتجزئة رموز 256-بت.

## المساهمة

نرحّب بجميع المساهمات وبلاغات الأخطاء والأفكار الجديدة والترجمات! يُرجى الاطلاع على [دليل المساهمة](CONTRIBUTING.md).

## الرخصة والشكر والتقدير

- **رخصة MIT** — النواة وحزم URJARVIS ([LICENSE](LICENSE))، Copyright (c) 2026 DeepSeek & Copyright (c) 2026 WukonAI.
- **DeepSeek Harness** — مبني على منصة الإضافات مفتوحة المصدر [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (MIT).
- **Orca** — تعتمد مسارات worktree وحلقة المراجعة واستقبال المهام ووضع التصميم على أنماط وكود من مشروع [Orca](https://github.com/stablyai/orca) لشركة Lovecast Inc. ([LICENSE-ORCA](LICENSE-ORCA)، MIT).
- **Rakazo وGenOffice** — يعتمد `jarvis/bot/` على [Rakazo](https://github.com/elie222/rakazo) (Apache-2.0)، وتضم حزمة `@urjarvis/dsh-genoffice` محرك GenOffice MCP (Apache-2.0). راجع [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) لكافة إشعارات الطرف الثالث.

</div>
