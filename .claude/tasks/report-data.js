// Progress report data for report.html. Updated by the reels-feature workflow on every task transition.
// Technical fields (id, name, status, progress, notes, updatedAt) are kept for the workflow;
// the page shows the Russian fields: title, what, now, stages, userActions, tryNow, glossary.
window.REPORT_DATA = {
  project: "Trip Pack",
  tagline: "Загружаешь всю поездку — получаешь готовый контент: без дублей и брака, по главам, с готовыми каруселями. Всё в браузере, файлы никуда не уходят.",

  now: {
    stage: "Версия 1.10 (скорость обработки): готова, нужен ваш замер в своём Chrome",
    summary: "Добавлены кнопки «Отменить» / «Повторить» (и Ctrl+Z / Ctrl+Shift+Z) до 50 шагов; «Сохранить» у карусели скачивает архив через браузер (в меню загрузок есть «Открыть» и «Показать в папке»), пока он готовится — «Скачивание… i из k» и полоса прогресса.",
    appStatus: "Приложение открывается и работает целиком: выбор поездки → обработка → дни и карусели → подписи → сохранение. Подписи пока из сборника фраз; ИИ-текст отложен."
  },

  lastUpdated: "2026-12-17",
  userActions: [
    {
      title: "Повторите замер скорости в своём Chrome (5 минут)",
      details: [
        "npx -y pnpm@10.34.9 dev → http://localhost:5173/?debug=1 → папка «Астана сентябрь 2026».",
        "В отчёте о производительности проверьте строки «Декодирование · отдельный поток» и «Главный поток».",
        "Пришлите отчёт целиком — сравним со 125.9 с."
      ]
    },
    {
      title: "Проверьте отмену и скачивание (5 минут)",
      details: [
        "npx -y pnpm@10.34.9 dev → http://localhost:5173 → любая поездка.",
        "Уберите пару кадров, смените формат — затем «Отменить» (стрелка в шапке или Ctrl+Z) и «Повторить» (Ctrl+Shift+Z).",
        "«Сохранить» у карусели: видна полоса «Скачивание…», архив появляется в загрузках браузера (там «Открыть» / «Показать в папке»).",
        "«Сохранить все»: основная кнопка «Скачать архив», запасная «Сохранить в папку…». На телефоне — шапка не слишком тесная?",
        "Скажите «ок» или что поправить."
      ]
    },
    {
      title: "Проверьте ленту кадров и новый дизайн (15–20 минут)",
      details: [
        "npx -y pnpm@10.34.9 dev → http://localhost:5173 → выберите любую поездку из fixtures/private/trip.",
        "Компьютер: тёмная/светлая тема, смена формата, перетаскивание каруселей внутри дня, подписи («Другой вариант», «Скопировать»), «Сохранить все» в папку.",
        "Телефон (та же сеть, адрес покажет pnpm dev --host): «Сохранить» у карусели → «Сохранить в Фото» → системное окно «Поделиться».",
        "Лента карусели: кадры крупнее и без искажений; перетащите кадр (на телефоне — удержать 0,4 с), уберите крестиком и нажмите «Вернуть».",
        "Скажите «ок» или что поправить."
      ]
    },
    {
      title: "Попробуйте «Добавить фото» (2 минуты)",
      details: [
        "В любой карусели — кнопка «Добавить фото»: вкладка «Запасные» или «Все фото поездки» (включая исключённые). До 20 слайдов.",
        "Скажите, удобно ли, или что поправить."
      ]
    },
    {
      title: "Посмотрите Осаку (5–10 минут)",
      details: [
        "npx -y pnpm@10.34.9 dev → http://localhost:5173 → папка fixtures/private/trip/Osaka 2025.",
        "Проверьте список глав 4 ноября (три эпизода), их названия и две карусели эпизодов. Скажите «ок» или что поправить."
      ]
    },
    {
      title: "Решение: первая часть архива в два шага? (1 минута)",
      details: [
        "Первая часть собирается долго (рисуются все слайды); Safari может заблокировать её автоматическое скачивание, Chrome — спросить разрешение.",
        "Вариант: «Подготовить» → «Скачать», как у остальных частей. Рекомендую да."
      ]
    },
    {
      title: "Обновите модели (обязательно, 1–2 минуты)",
      details: [
        "Модель CLIP теперь хранится частями (лимит Cloudflare 25 МБ на файл), а MediaPipe — в папке с версией.",
        "Выполните один раз: python -I tools/ml/install_app_models.py — без этого приложение будет работать в упрощённом режиме."
      ]
    },
    {
      title: "Публикация сайта на Cloudflare Pages (≈ 15 минут, когда захотите)",
      details: [
        "Cloudflare → Workers & Pages → создать проект Pages с прямой загрузкой (Direct Upload), имя trip-pack, основная ветка main; Web Analytics не включать.",
        "Создать API-токен только с правом «Account → Cloudflare Pages → Edit», скопировать Account ID.",
        "GitHub → Settings → Secrets → Actions: добавить CLOUDFLARE_API_TOKEN и CLOUDFLARE_ACCOUNT_ID. Подробности — docs/deploy.md.",
        "Дальше каждый PR получит свою пробную ссылку, а ветка main — основной сайт."
      ]
    },
    {
      title: "Решение по памяти (не срочно)",
      details: [
        "Цель «≤ 1,5 ГБ» — это только вкладка (сейчас 1,36 ГБ, в норме) или весь браузер вместе с видеокартой (1,9 ГБ)? Рекомендую считать вкладку и отдельно снизить пик при чтении HEIC."
      ]
    },
    {
      title: "Два решения по лицензиям (не срочно, до публичного запуска)",
      details: [
        "Декодер HEIC (libheif, LGPL): отдавать его файл неизменным по постоянному адресу с версией — рекомендую да.",
        "Уведомление MediaPipe (1,3 МБ): класть в само приложение, а не только ссылаться — рекомендую да."
      ]
    }
  ],

  tryNow: [
    {
      title: "Trip Pack — приложение целиком",
      command: "npx -y pnpm@10.34.9 dev",
      url: "http://localhost:5173",
      note: "Выберите папку поездки → дождитесь обработки → правьте карусели → «Сохранить» / «Сохранить все». Нужны модели: python tools/ml/install_app_models.py (один раз). Лучше в Chrome или Edge; на телефоне — до 500 файлов."
    },
    {
      title: "Проверка скорости обработки фото",
      command: "npx -y pnpm@10.34.9 --filter @trip-pack/spike-images dev",
      url: "http://localhost:5174",
      note: "Кнопка «Run synthetic» работает без ваших файлов; «Run on selected files» — на вашей поездке."
    },
    {
      title: "Калибровка нейросети (дубли и брак)",
      command: "npx -y pnpm@10.34.9 --filter @trip-pack/spike-ml dev",
      url: "адрес покажет консоль",
      note: "Перед первым запуском нужно скачать модели (docs/spikes/ml.md)."
    }
  ],

  glossary: [
    { term: "Эталон (золотой набор)", text: "Ваши реальные посты из поездки, сопоставленные с оригиналами. По ним меряем, насколько отбор совпадает с вашим выбором." },
    { term: "Проверочная страница (спайк)", text: "Одноразовая страница, которая меряет, справится ли браузер с задачей, до того как писать продукт. В приложение не входит." },
    { term: "Калибровка", text: "Подбор порогов по вашим отметкам «верно/неверно»: например, насколько похожими должны быть два фото, чтобы считаться дублем." },
    { term: "Карусель", text: "Пост из 3–20 фото в формате 4:5 с обложкой и единым цветовым стилем." },
    { term: "Упрощённый режим", text: "Если ИИ-модель не загрузилась или сломалась, приложение продолжает работу без неё: дубли ищутся по «отпечатку» кадра, оценка красоты и лиц не учитывается. Вы увидите предупреждение." },
    { term: "Ревью", text: "Каждую задачу после написания проверяют два автоматических рецензента: код, затем тесты. Задача «готова» только после обоих." }
  ],

  features: [
    {
      id: "TP-MVP1",
      title: "Trip Pack — Phase 0 (spikes) + MVP-1 (trip culling → carousels)",
      titleRu: "Версия 1: отбор фото поездки и готовые карусели",
      status: "done",
      startDate: "2026-12-04",
      endDate: "2026-12-07",
      stages: [
        { title: "Подготовка", taskIds: [1, 4], note: "Основа проекта и модель данных." },
        { title: "Проверка рисков на ваших фото", taskIds: [2, 3], note: "Контрольная точка: дальше идём только после замеров и ваших решений.", gate: true },
        { title: "Фундамент: загрузка, места, стили", taskIds: [5, 6, 7] },
        { title: "Чтение фото и отрисовка слайдов", taskIds: [8, 9, 10, 11] },
        { title: "Анализ фото и сохранение", taskIds: [12, 13, 14, 15] },
        { title: "Отбор: брак, дубли, карусели", taskIds: [16, 17, 18] },
        { title: "Сборка приложения", taskIds: [19, 20], note: "Здесь появляется приложение, которое можно открыть и попробовать.", milestone: true },
        { title: "Проверка и запуск", taskIds: [21, 22] }
      ],
      tasks: [
        { id: 1, name: "Monorepo scaffold", title: "Каркас проекта", what: "Структура проекта, сборка и автоматические проверки кода. Пользователю не видно.", status: "done", progress: 100, notes: "Phase 0 · wave 1 · code review APPROVED (iter 1), test review APPROVED (iter 2)", updatedAt: "2026-12-04T20:00:00" },
        { id: 2, name: "Spike: images and I/O throughput", title: "Замер: скорость обработки фото", what: "Успеет ли браузер обработать 1000 фото за 5 минут, открываются ли HEIC с iPhone, как быстро собираются слайды и ZIP.", status: "done", progress: 100, notes: "Phase 0 · wave 2 · real-set fixes code review APPROVED (iter 1); spike has no tests (test review n/a); porting notes for T5/T8 recorded in tasks.md; Safari/Firefox/mobile → T21", updatedAt: "2026-12-05T10:30:00" },
        { id: 3, name: "Spike: ML quality and speed", title: "Замер: нейросеть — дубли и брак", what: "Выбираем нейросеть и подбираем пороги: что считать дублем, скриншотом, документом, размытым кадром.", now: "Готово. По вашей разметке 416 фото: дубли находятся с точностью 80 % и полнотой 73 %; сжатая CLIP — 11 фото/с. Проверку «случайный кадр» нейросетью убрали (0 верных из 46), скриншоты ловим по формату файла, документы — на подтверждение. Лицензию CLIP пересмотрим перед публичным запуском.", status: "done", progress: 100, notes: "Phase 0 · gate passed 2026-12-06 · CLIP B/32 int8 WASM; dups 60 s/0.93/≤16 (P 0.80 R 0.73); zero-shot screenshot/accidental removed; document → suspect; licence review in roadmap", updatedAt: "2026-12-06T14:00:00" },
        { id: 4, name: "core: types, TripPlan, errors, RNG", title: "Модель данных «плана поездки»", what: "Описание глав, каруселей, слайдов, причин исключения фото и ваших правок. 189 автотестов.", status: "done", progress: 100, notes: "MVP-1 · wave 2 · code review APPROVED (iter 2), test review APPROVED (iter 2); 189 tests", updatedAt: "2026-12-04T22:30:00" },
        { id: 5, name: "Ingest: picking, limits, metadata, exact duplicates", title: "Загрузка поездки", what: "Выбор папки или перетаскивание, чтение даты, места и камеры, отсев точных копий файлов, лимит 3000 файлов.", status: "done", progress: 100, notes: "MVP-1 · wave 3 · code review APPROVED (iter 3; tz bug found by test review fixed), test review APPROVED (iter 2); media-web 153 browser tests, core 388; prd 3.1.7 clarified", updatedAt: "2026-12-05T17:00:00" },
        { id: 6, name: "Offline reverse geocoding", title: "Названия мест без интернета", what: "По GPS определяем город («Стамбул») прямо на устройстве — координаты никуда не отправляются.", status: "done", progress: 100, notes: "MVP-1 · wave 3 · 31,811 cities, 520 KB gz, 1.5 µs/lookup; code review APPROVED (iter 1, brute-force verified), test review APPROVED (iter 3); prd 3.10 extended (300 km country fallback, PPLX excluded)", updatedAt: "2026-12-05T12:20:00" },
        { id: 7, name: "Looks and LUTs", title: "Цветовые стили", what: "Стили «естественный», «тёплый», «кино», «плёнка» — единый вид всех каруселей поездки.", status: "done", progress: 100, notes: "MVP-1 · wave 3 · code review APPROVED (iter 1, 2 minor fixes), test review APPROVED (iter 2); intensities 0.8/0.7/0.75 to tune visually in T11", updatedAt: "2026-12-05T11:10:00" },
        { id: 8, name: "Image decode: tier 1/2, HEIC, video poster", title: "Чтение фото и видео", what: "Быстрые уменьшенные копии для анализа, поддержка HEIC, кадр-обложка для видео.", status: "done", progress: 100, notes: "MVP-1 · wave 4 · code review APPROVED (iter 2); test review: remaining boundary tests deferred to T21 by user decision (token budget); 296 browser tests", updatedAt: "2026-12-05T21:15:00" },
        { id: 9, name: "Analysis cache (IndexedDB)", title: "Запоминание анализа", what: "Повторное открытие той же поездки — без нового анализа; ваши правки сохраняются.", status: "done", progress: 100, notes: "MVP-1 · wave 4 · code review APPROVED (iter 1 + MEDIUM follow-ups), test review APPROVED (iter 2); 38 tests", updatedAt: "2026-12-05T21:30:00" },
        { id: 10, name: "core: chapters", title: "Деление на главы", what: "Разбиваем поездку на дни и места с понятными названиями: «Стамбул, 12 мая».", status: "done", progress: 100, notes: "MVP-1 · wave 4 · code review APPROVED (iter 1 + follow-ups), test review APPROVED (iter 2); 81 tests; prd 3.6.3–3.6.4 clarified", updatedAt: "2026-12-05T16:00:00" },
        { id: 11, name: "Slide renderer (WebGL2, worker)", title: "Отрисовка слайдов", what: "Кадрирование под 4:5, размытый фон для широких фото, выравнивание цвета и стиль.", status: "done", progress: 100, notes: "MVP-1 · wave 4 · code review APPROVED (iter 3), test review APPROVED (iter 2); 111 browser tests, 10 SwiftShader goldens", updatedAt: "2026-12-05T19:00:00" },
        { id: 12, name: "Analysis: classic metrics", title: "Оценка качества снимка", what: "Резкость, экспозиция и насыщенность каждого фото.", status: "done", progress: 100, notes: "MVP-1 · wave 5 · code review APPROVED (iter 1 + LOW/MEDIUM follow-ups), test review APPROVED (iter 1); 64 tests; dHash bit-identical to the T3 spike; worker browser test + pool circuit breaker → T19", updatedAt: "2026-12-06T16:30:00" },
        { id: 13, name: "Analysis: embeddings, zero-shot, aesthetics", title: "Нейросеть: смысл и красота кадра", what: "Похожие кадры, распознавание скриншотов и документов, оценка красоты кадра.", status: "done", progress: 100, notes: "MVP-1 · wave 5 · code review APPROVED (iter 3: mid-run failure → degrade, tier-1 guard), test review APPROVED (iter 1); int8 cos vs Python 0.990–0.997, fp16 ≤1e-6; 103+29 tests", updatedAt: "2026-12-06T18:00:00" },
        { id: 14, name: "Analysis: faces", title: "Лица", what: "Находим лица, улыбки и открытые глаза — чтобы не резать людей при кадрировании и выбирать удачные кадры.", status: "done", progress: 100, notes: "MVP-1 · wave 5 · code review APPROVED (iter 2: per-item failure → null, circuit breaker), test review APPROVED (iter 2); BlazeFace full-range 11 ms/img + landmarker 18 ms/face; 259 node + 14 browser tests (real MediaPipe)", updatedAt: "2026-12-06T21:00:00" },
        { id: 15, name: "Export: ZIP, directory, sorted originals", title: "Сохранение результата", what: "ZIP с готовыми каруселями и раскладка лучших оригиналов по папкам глав. Исходные файлы не изменяются.", status: "done", progress: 100, notes: "MVP-1 · wave 5 · code review APPROVED (iter 3), test review APPROVED (iter 2); 126 browser tests; zip read-error mapping bug found by tests and fixed", updatedAt: "2026-12-05T23:00:00" },
        { id: 16, name: "core: quality score and junk rules", title: "Отсев брака", what: "Скриншоты, документы, случайные, тёмные и размытые кадры уходят в «Исключённые» с причиной — их можно вернуть.", status: "done", progress: 100, notes: "MVP-1 · wave 6 · code review APPROVED (iter 1, 1 type nit fixed) · test review APPROVED (iter 1)", updatedAt: "2026-12-06T18:30:00" },
        { id: 17, name: "core: near-duplicates and bursts", title: "Дубли и серии", what: "Из серии похожих кадров остаётся лучший, остальные — в запасных.", status: "done", progress: 100, notes: "MVP-1 · wave 7 · code review APPROVED (iter 1, LOW → JSDoc preconditions), test review APPROVED (iter 1); 26 tests, 3000 photos < 200 ms", updatedAt: "2026-12-06T20:00:00" },
        { id: 18, name: "core: carousels (chapters + trip summary), framing, color, plan, overrides", title: "Карусели", what: "Для каждой главы и для «Итогов поездки»: обложка, 3–20 разнообразных фото, порядок как история. Ваши правки сохраняются.", status: "done", progress: 100, notes: "MVP-1 · wave 8 · code review APPROVED (iter 1, MEDIUM → prd wording), test review APPROVED (iter 2: near-dup replace flow, summary edits); 554 core tests; 3000-item plan ≈130 ms", updatedAt: "2026-12-06T23:00:00" },
        { id: 19, name: "Pipeline orchestration", title: "Связка всех шагов", what: "От выбора папки до готового плана: прогресс, отмена, частичные результаты по ходу анализа.", status: "done", progress: 100, notes: "MVP-1 · wave 9 · code review APPROVED (iter 2, +1 MEDIUM fixed in main session), test review APPROVED (iter 1, gaps deferred to T21)", updatedAt: "2026-12-06T17:30:00" },
        { id: 20, name: "UI: pick → processing → review → excluded → export", title: "Экраны приложения", what: "Выбор поездки → обработка → просмотр и правка каруселей → исключённые → сохранение. Первая версия, которую можно попробовать.", status: "done", progress: 100, notes: "MVP-1 · wave 10 · split 20a shell → 20b review ∥ 20c excluded/export/about · code review APPROVED (iter 1, 6 MEDIUM fixed), test review APPROVED (iter 1, gaps → T21); CSP blocks MediaPipe metrics logger", updatedAt: "2026-12-06T22:30:00" },
        { id: 21, name: "QA: E2E, performance, degradation", title: "Проверка качества", what: "Автотесты всего сценария, замеры скорости, поведение при ошибках и без нейросети.", status: "done", progress: 100, notes: "MVP-1 · wave 11 · 5 e2e specs + opt-in perf.spec, docs/perf.md; progress throttle; lazy screens (main 1021→397 KB) + ScreenBoundary · code review APPROVED (iter 3: chunk-failure handling), test review APPROVED (iter 1); §5 met except peak memory (1.36 GB tab / 1.9 GB all processes)", updatedAt: "2026-12-07T02:00:00" },
        { id: 22, name: "CI and deploy", title: "Публикация сайта", what: "Автопроверки на каждое изменение и выкладка сайта в интернет.", status: "done", progress: 100, notes: "MVP-1 · wave 11 · CLIP split into 24 MiB parts (Pages 25 MiB limit); MediaPipe wasm path versioned; _headers generated at build; actions SHA-pinned; deploy gated on Cloudflare secrets · code review APPROVED (iter 1, 4 MEDIUM fixed), test review APPROVED (iter 1)", updatedAt: "2026-12-07T00:30:00" }
      ]
    },
    {
      id: "TP-MVP1.1",
      title: "Trip Pack — MVP-1.1 selection quality (eval first)",
      titleRu: "Версия 1.1: качество отбора фото",
      status: "done", endDate: "2026-12-07",
      startDate: "2026-12-07",
      stages: [
        { title: "Замер текущего отбора на ваших постах", taskIds: [23, 24], gate: true, milestone: true, note: "Контрольная точка: показываем цифры «сколько ваших постов нашёл отбор», затем чиним." }
      ],
      tasks: [
        { id: 23, name: "core: explain plan (per-photo score breakdown)", title: "Разбор оценки каждого фото", what: "Для каждого фото видно, почему оно попало или не попало в карусель: красота, резкость, лица, итоговый балл.", status: "done", progress: 100, notes: "Wave 12. Code review APPROVED iter 1; test review HIGH fixed inline.", updatedAt: "2026-12-07T10:00:00" },
        { id: 24, name: "web: debug mode and selection eval spec", title: "Отладочный отчёт и автозамер", what: "Режим ?debug=1 с выгрузкой отчёта и автотест, который считает, сколько ваших реальных постов нашёл отбор.", status: "done", progress: 100, notes: "Wave 13. Code review APPROVED iter 1, test review APPROVED iter 1. Baseline recorded in docs/eval.md.", updatedAt: "2026-12-07T10:00:00" }
      ]
    },
    {
      id: "TP-MVP1.2",
      title: "Trip Pack — MVP-1.2 selection rework (prd 3.15)",
      titleRu: "Версия 1.2: переделка отбора фото",
      status: "done", endDate: "2026-12-07",
      startDate: "2026-12-07",
      stages: [
        { title: "Новые признаки анализа", taskIds: [25], note: "Сюжет кадра, «сырая» красота, резкость самого резкого участка." },
        { title: "Исправления отбора, по шагу с замером", taskIds: [26, 27, 28, 29], gate: true, milestone: true, note: "Цель: в «Итогах» 5 и больше ваших кадров из 10 (сейчас 0). Финальная оценка — ваша." }
      ],
      tasks: [
        { id: 25, name: "analysis v2 — subject scores, raw aesthetic, tile sharpness", title: "Новые признаки анализа", what: "Нейросеть определяет сюжет кадра (люди, пейзаж, еда, номер, вывеска…), сохраняется настоящая оценка красоты и резкость самого резкого участка кадра.", status: "done", progress: 100, notes: "Wave 14. ANALYSIS_VERSION 2. Code review APPROVED iter 1 (MEDIUM → prd wording), test review APPROVED iter 1 (5 MEDIUM deferred). Eval t25 = baseline (0/25, 3/25, 15/25).", updatedAt: "2026-12-07T12:00:00" },
        { id: 26, name: "core: blur by sharpest region", title: "Размытие без ошибок", what: "Закаты, вечерние кадры и портреты с размытым фоном больше не выбрасываются как «размытые».", status: "done", progress: 100, notes: "Wave 15. BLUR_TILE_MAX_ABS 500, REL 0.05 (calibrated on t25 dump). Code review APPROVED iter 1, test review APPROVED iter 1. Eval: keptRecall 25/25, blurry 204→8.", updatedAt: "2026-12-07T12:00:00" },
        { id: 27, name: "core: subject kind, penalties and quotas", title: "Сюжет кадра и квоты", what: "В «Итогах» не больше одного кадра еды и одной вывески, обязательно есть люди.", status: "done", progress: 100, notes: "Wave 16. Code review APPROVED iter 1 (3 MEDIUM fixed in main session), test review APPROVED iter 1. Eval t27: summary 0/25 exact, kinds people 4 / food 1.", updatedAt: "2026-12-07T12:00:00" },
        { id: 28, name: "core: aesthetic relative to the trip", title: "Красота относительно поездки", what: "Оценка красоты сравнивает кадры внутри вашей поездки и весит меньше.", status: "done", progress: 100, notes: "Wave 17. Code review APPROVED iter 1, test review APPROVED iter 1. Eval t28: summary 1/25, carousels 3/25, kept 25/25, median 221.", updatedAt: "2026-12-07T13:40:00" },
        { id: 29, name: "core: people as a bonus", title: "Люди — плюс, а не минус", what: "Кадры с людьми поднимаются в отборе.", status: "done", progress: 100, notes: "Wave 18. Main session. Eval t29: summary 1/25, carousels 4/25, kept 25/25, median 161. Code review APPROVED iter 1, test review APPROVED iter 1.", updatedAt: "2026-12-07T13:40:00" }
      ]
    },
    {
      id: "TP-MVP1.3",
      title: "Trip Pack — MVP-1.3 selection polish (prd 3.16)",
      titleRu: "Версия 1.3: доводка отбора",
      status: "done", endDate: "2026-12-08",
      startDate: "2026-12-07",
      stages: [
        { title: "Честный замер и без одинаковых кадров", taskIds: [30, 31], note: "Замер засчитывает соседний кадр той же сцены; в одной карусели не бывает двух почти одинаковых кадров." },
        { title: "Узнавание своих и красота", taskIds: [32, 33, 34], gate: true, note: "Если лицензия или точность модели распознавания лиц не подойдут — остановимся и спросим вас." },
        { title: "Длина и порядок карусели", taskIds: [35, 36, 37], gate: true, milestone: true, note: "В конце вы смотрите «Итоги» и две карусели глав; обложку можно сменить в одно нажатие." }
      ],
      tasks: [
        { id: 30, name: "eval v2 — scene recall and carousel checks", title: "Честный замер", what: "Замер засчитывает соседний кадр той же сцены и проверяет каждую карусель: длину, одинаковые кадры, чужих людей.", status: "done", progress: 100, notes: "Wave 19. CR iter 1, TR iter 1. Eval t29v2 recorded.", updatedAt: "2026-12-07T17:30:00" },
        { id: 31, name: "core: no near-identical slides", title: "Без одинаковых кадров", what: "В одну карусель не попадают два почти одинаковых кадра, даже снятых с разницей в несколько минут.", status: "done", progress: 100, notes: "Wave 19. CR iter 1, TR iter 1. 0.88 calibrated; similar pairs 7 -> 0.", updatedAt: "2026-12-07T17:30:00" },
        { id: 32, name: "analysis v3 — face identities, jawOpen, prompt aesthetic", title: "Узнавание лиц и новые признаки", what: "Программа в браузере запоминает лица на фото этой поездки (никуда не отправляет) и оценивает, насколько кадр похож на профессиональное фото.", status: "done", progress: 100, notes: "Wave 20. CR iter 1 (+identity warning fix), TR iter 1. SFace fp32, Apache-2.0. Accuracy gate moved to T33.", updatedAt: "2026-12-07T21:00:00" },
        { id: 33, name: "core: trip members and strangers", title: "Свои и чужие", what: "Кадры, где главный человек — случайный прохожий, не попадают в карусели.", status: "done", progress: 100, notes: "Wave 21. CR iter 2, TR iter 1. Eval t33b: strangerSlides 0, scene recall unchanged; face clusters pure. Deferred T33a (clustering off main thread).", updatedAt: "2026-12-07T22:30:00" },
        { id: 34, name: "core: aesthetic v2", title: "Настоящая красота", what: "В «Итогах» не больше одного кадра с животными и не меньше 4 кадров с людьми; новая «текстовая» оценка красоты проверена и отклонена — она топила лучшие закаты.", status: "done", progress: 100, notes: "Wave 21. Probe + evals t34/t34b/t34c; owner decision: prompt aesthetic not scored; animal summary cap 1; summary people min min(4, ceil(N/3)). CR APPROVED.", updatedAt: "2026-12-08T00:40:00" },
        { id: 35, name: "core: variable length and quality floor", title: "От 3 до 10 слайдов", what: "Карусель берёт только сильные кадры: в главы идёт верхняя половина кадров поездки, в «Итоги» — лучшие 10 %; на вашей поездке две маленькие главы остались без карусели (их фото — в запасных), одна карусель короче — 7 слайдов.", status: "done", progress: 100, notes: "Wave 22. F_chapter P50 / F_summary P90 (calibrated on t34c); summary widening to 3; eval t35 scene recall unchanged, 9 carousels. CR APPROVED iter 1 (MEDIUM fixed), TR APPROVED iter 1.", updatedAt: "2026-12-08T02:00:00" },
        { id: 36, name: "core: order — strong start and strong second slide", title: "Идеальный порядок", what: "Первый кадр — обложка, второй — самый сильный кадр другого типа (Instagram показывает непролистанную карусель повторно со второго слайда), дальше чередуются люди и виды, не больше двух кадров одного типа подряд.", status: "done", progress: 100, notes: "Wave 23 rework (slot 2 rule, kind run limit + lookahead): code/test review APPROVED iter 1; eval t36c (max same-kind run 2). Owner gate passed 2026-12-08 («гораздо лучше»).", updatedAt: "2026-12-08T11:00:00" },
        { id: 37, name: "cover options", title: "Выбор обложки в одно нажатие", what: "Над каруселью — 4 других сильных кадра; нажали — он стал обложкой. Обложка — самое личное решение, автомат даёт только первую догадку.", status: "done", progress: 100, notes: "Wave 23, parallel with the T36 rework. prd 3.16.7. Code/test review APPROVED iter 1.", updatedAt: "2026-12-08T11:00:00" }
      ]
    },
    {
      id: "TP-MVP1.4",
      title: "Trip Pack — MVP-1.4 export quality (prd 3.17)",
      titleRu: "Версия 1.4: качество при сохранении",
      status: "done", endDate: "2026-12-08",
      startDate: "2026-12-08",
      stages: [
        { title: "Слайды в полном качестве", taskIds: [38], note: "Слайды до 2160×2700 вместо 1080×1350, качество JPEG 95 %." },
        { title: "Оригиналы в архиве", taskIds: [39], milestone: true, note: "Оригиналы по главам и в ZIP — в любом браузере; большой архив делится на части по 1 ГБ." }
      ],
      tasks: [
        { id: 38, name: "full-quality slides", title: "Слайды в полном качестве", what: "Слайды каруселей сохраняются до 2160×2700 с качеством 95 % — годятся для печати и любых соцсетей, Instagram сам уменьшит.", status: "done", progress: 100, notes: "Wave 24. prd 3.17.1. Code/test review APPROVED iter 1.", updatedAt: "2026-12-08T13:00:00" },
        { id: 39, name: "originals in the ZIP, parts", title: "Оригиналы в архиве", what: "Оригиналы по папкам глав можно скачать и в ZIP-архиве, в любом браузере; большой архив скачивается частями по 1 ГБ.", status: "done", progress: 100, notes: "Wave 25. prd 3.17.2. Code review APPROVED iter 1 (+5 fixes), test review APPROVED iter 1. Perf: ~20 s per 100 full-quality slides.", updatedAt: "2026-12-08T13:00:00" }
      ]
    },
    {
      id: "TP-MVP1.5",
      title: "Trip Pack — MVP-1.5 dense chapters (prd 3.18)",
      titleRu: "Версия 1.5: плотные дни",
      status: "in_progress",
      startDate: "2026-12-08",
      stages: [
        { title: "Эпизоды и порог по главе", taskIds: [41, 42, 44], note: "Плотный день делится на эпизоды по перерывам и переездам; слабая глава всё равно получает карусель из своей лучшей половины." },
        { title: "Проверка на ваших поездках", taskIds: [43], gate: true, milestone: true, note: "Замер на поездках A и Осаке; вы смотрите список глав, названия и две карусели эпизодов." }
      ],
      tasks: [
        { id: 41, name: "core: episodes in dense chapters", title: "Эпизоды плотного дня", what: "Глава больше 40 фото делится на эпизоды там, где был перерыв от 30 минут или переезд от 1,5 км; у каждого эпизода своя карусель и название вроде «Осака, 4 ноября · вечер».", status: "done", progress: 100, notes: "Wave 26. prd 3.18.1. Code/test review APPROVED iter 1.", updatedAt: "2026-12-08T17:40:00" },
        { id: 42, name: "core: per-chapter quality floor", title: "Карусель для каждой главы", what: "Порог качества считается и по самой главе: день в дороге или в аэропорту больше не теряет карусель из-за того, что соседний день был очень красивым.", status: "done", progress: 100, notes: "Wave 26. prd 3.18.2. Code review APPROVED iter 1 (MEDIUM fixed), test review APPROVED iter 1.", updatedAt: "2026-12-08T17:40:00" },
        { id: 44, name: "core: adaptive split of long episodes", title: "Деление дней без пауз", what: "Если эпизод всё ещё больше 60 фото (снимали без перерывов), он делится по самой длинной паузе от 10 минут — так плотный пляжный день даёт несколько каруселей, а не одну.", status: "done", progress: 100, notes: "Wave 27. prd 3.18.1.2a. Code/test review APPROVED iter 1.", updatedAt: "2026-12-08T20:00:00" },
        { id: 43, name: "eval: dense chapters on trips A and B", title: "Проверка на ваших поездках", what: "Замер на двух реальных поездках и ваш просмотр результата.", status: "in_review", progress: 90, notes: "Wave 28. Evals t43/t44 on trips A, B (Osaka), C (Astana) recorded in docs/eval.md. Waiting for the owner gate.", waitingForUser: true, updatedAt: "2026-12-08T20:30:00" }
      ]
    },
    {
      id: "TP-MVP1.6",
      title: "Trip Pack — MVP-1.6 adding photos to a carousel (prd 3.19)",
      titleRu: "Версия 1.6: добавление фото в карусель",
      status: "done", endDate: "2026-12-08",
      startDate: "2026-12-08",
      stages: [
        { title: "Добавление фото в карусель", taskIds: [45, 46], milestone: true, note: "Кнопка «Добавить фото»: запасные фото главы или любое фото поездки, до 20 слайдов." }
      ],
      tasks: [
        { id: 45, name: "core: added carousel override", title: "Правило «добавленные фото»", what: "Приложение запоминает фото, которые вы добавили в карусель, и сохраняет их при пересборке.", status: "done", progress: 100, notes: "Wave 29. prd 3.19.1-2. Plan schema: slides <= 20, chapter slide may come from another chapter. Code/test review APPROVED iter 1.", updatedAt: "2026-12-08T21:50:00" },
        { id: 46, name: "web: add photos picker", title: "Кнопка «Добавить фото»", what: "В карусели можно добавить фото из запасных или любое фото поездки (даже исключённое — оно вернётся), до 20 слайдов.", status: "done", progress: 100, notes: "Wave 30. prd 3.19.3-4. Code review APPROVED iter 2 (show/hide normalization), test review APPROVED iter 1.", updatedAt: "2026-12-08T23:30:00" }
      ]
    },
    {
      id: "TP-MVP1.7",
      title: "Trip Pack — MVP-1.7 auto-enhance, one style per carousel (prd 3.20-3.21)",
      titleRu: "Версия 1.7: автоулучшение фото и единый стиль",
      status: "blocked",
      startDate: "2026-12-08",
      stages: [
        { title: "Данные о свете и цвете + фильтр дат", taskIds: [47, 51], note: "Для каждого фото считается, где тени и света и какой баланс белого; фильтр дат уезжает в «Дополнительно»." },
        { title: "Автоулучшение", taskIds: [48, 49, 50], milestone: true, note: "Свет, тени, контраст, баланс белого, сочность; карусель в одном стиле; включить/выключить на поездку, карусель, фото; сила; «До/после»." },
        { title: "Проверка на ваших поездках", taskIds: [52], gate: true, note: "Листы «до/после» по каруселям; вы смотрите и говорите, где перебор или недобор." }
      ],
      tasks: [
        { id: 47, name: "analysis: tone features", title: "Данные о свете фото", what: "При анализе для каждого фото запоминается распределение яркости и цвета — по ним подбирается коррекция. Старые поездки досчитываются быстро, без полного повторного анализа.", status: "done", progress: 100, notes: "Wave 31. prd 3.20.1. Code review APPROVED iter 1 (+3 MEDIUM fixes), test review APPROVED iter 1.", updatedAt: "2026-12-09T01:00:00" },
        { id: 51, name: "web: date range under advanced", title: "Фильтр дат в «Дополнительно»", what: "Выбор «с даты по дату» спрятан в свёрнутый раздел — он нужен только если выбрали всю галерею телефона.", status: "done", progress: 100, notes: "Wave 31. prd 3.21. Code/test review APPROVED iter 1.", updatedAt: "2026-12-09T01:00:00" },
        { id: 48, name: "core: enhance + harmonize + overrides", title: "Подбор коррекции и единый стиль", what: "Для каждого слайда подбираются уровни, яркость, тени, света, контраст, баланс белого и сочность, а слайды карусели подтягиваются друг к другу.", status: "done", progress: 100, notes: "Wave 32. prd 3.20.2-5. Harmonize contrast sign fixed in prd (std* - std_i). Code/test review APPROVED iter 1.", updatedAt: "2026-12-09T03:00:00" },
        { id: 49, name: "render: enhance shader", title: "Применение коррекции к картинке", what: "Коррекция рисуется тем же движком, что и слайды: превью и сохранённые JPEG совпадают.", status: "done", progress: 100, notes: "Wave 33. prd 3.20.6. GPU cost ~2%; SwiftShader +36% (no-GPU deviation). Code/test review APPROVED iter 1.", updatedAt: "2026-12-08T23:50:00" },
        { id: 50, name: "web: enhance UI", title: "Кнопки «Автоулучшение» и «До/после»", what: "Включить/выключить улучшение для всей поездки, карусели или одного фото, регулировать силу и сравнить «до/после».", status: "done", progress: 100, notes: "Wave 33. prd 3.20.5, 3.20.7. Code review APPROVED iter 1 (+ fixes), test review APPROVED iter 1.", updatedAt: "2026-12-08T23:50:00" },
        { id: 52, name: "eval: before/after on trips A, B, C", title: "Проверка на ваших поездках", what: "Листы «до/после» и замеры: ничего не выгорает, карусели ровнее по свету и цвету; ваш просмотр.", status: "blocked", progress: 70, now: "Отложено: одно правило на все кадры часть фото улучшает, а часть портит. Автоулучшение скрыто; вернёмся к варианту, который подстраивается под сцену и проверяется по вашей разметке «лучше/хуже».", notes: "Wave 34. prd 3.20.8 fails on A/B/C: WB 2.4x weak (sRGB-vs-linear spec mismatch), clipping from gamma 1.4 + levels P0.5. Proposed: WB in sRGB terms, levels P0.1/P99.9, gamma max 1.2. Owner gate.", updatedAt: "2026-12-08T23:50:00" }
      ]
    },
    {
      id: "TP-MVP1.8",
      title: "Trip Pack — MVP-1.8 redesign: calm review, slide formats, save, captions (prd 3.22)",
      titleRu: "Версия 1.8: новый дизайн, форматы, сохранение, подписи",
      status: "in_progress",
      startDate: "2026-12-09",
      stages: [
        { title: "Основа", taskIds: [53, 55, 56], note: "Формат слайдов, сборник фраз, новый стиль и тёмная тема." },
        { title: "Данные для экранов", taskIds: [54, 57, 58, 60], note: "Дни и порядок публикации, размеры слайдов, подписи, сохранение без оригиналов." },
        { title: "Экраны", taskIds: [65, 61, 62, 63, 64], milestone: true, note: "Обработка, главный экран, настройки, подписи, «Сохранить»." },
        { title: "Ваша проверка подписей", taskIds: [59], gate: true, note: "Вы прочитали примеры: убрать время и повторы, подписи должен писать ИИ." },
        { title: "Подписи: исправления", taskIds: [67, 68], note: "Без времени и повторов. Проба ИИ-текста отложена — вернёмся позже." },
        { title: "Уборка и ваша финальная проверка", taskIds: [66, 70, 71, 69], gate: true, milestone: true, note: "Автотесты, доступность; вы смотрите на компьютере и телефоне." }
      ],
      tasks: [
        { id: 53, name: "core: slide format", title: "Формат слайдов", what: "Карусели можно делать в 4:5, 3:4, 1:1 или без обрезки — один формат на всю поездку.", status: "done", progress: 100, notes: "Wave 35. prd 3.22.3. Code/test review APPROVED iter 1.", updatedAt: "2026-12-09T16:00:00" },
        { id: 55, name: "assets: scene prompts + phrase bank", title: "Сборник фраз для подписей", what: "Написанные вручную короткие фразы для подписей к постам: по сценам (море, горы, город, еда…) и времени дня, без штампов и хэштегов.", status: "done", progress: 100, notes: "Wave 35. prd 3.22.8.2-8.4. Scenes in ml/scenes.json (cache identity kept). Code review APPROVED iter 1 (+29 templates rewritten), test review APPROVED iter 1.", updatedAt: "2026-12-09T16:00:00" },
        { id: 56, name: "web: design foundation + theme", title: "Новый внешний вид и тёмная тема", what: "Спокойный минималистичный стиль по макету, светлая и тёмная тема с переключателем в шапке.", status: "done", progress: 100, notes: "Wave 35. prd 3.22.1-3.22.2. Light muted #74736c for AA. Code review APPROVED iter 1 (+5 fixes), test review APPROVED iter 1.", updatedAt: "2026-12-09T16:00:00" },
        { id: 54, name: "core: day groups + publication order", title: "Главы по дням и порядок публикации", what: "Слева — дни поездки, внутри дня — его карусели с номерами 01, 02… в порядке публикации; порядок можно менять перетаскиванием.", status: "done", progress: 100, notes: "Wave 36. prd 3.22.6.3/6.6/6.7. publicationOrder takes a startWall resolver. Code/test review APPROVED iter 1.", updatedAt: "2026-12-09T19:00:00" },
        { id: 57, name: "render + export: format sizes", title: "Размеры слайдов под формат", what: "Сохранённые слайды получают размер под выбранный формат, превью совпадает с результатом.", status: "done", progress: 100, notes: "Wave 36. prd 3.22.3. Steps 4/12/4, original 4096 cap, preview <= 900. Code/test review APPROVED iter 1.", updatedAt: "2026-12-09T19:00:00" },
        { id: 65, name: "web: Processing + Excluded", title: "Экраны обработки и исключённых", what: "Обработка показывает, сколько осталось ждать, и первые найденные кадры; исключённые — по причинам, с кнопкой «Вернуть».", status: "done", progress: 100, notes: "Wave 36. prd 3.22.5, 3.22.9. Code review APPROVED iter 1 (+2 a11y fixes), test review APPROVED iter 1.", updatedAt: "2026-12-09T19:00:00" },
        { id: 58, name: "core: captions", title: "Черновик подписи к посту", what: "Для каждой карусели — короткая живая подпись с 1–2 эмодзи из реальных данных: место, время, сцена. Кнопка «Другой вариант».", status: "done", progress: 100, notes: "Wave 37. prd 3.22. Code review APPROVED (iter 1, tripDays perf fix), test review APPROVED (iter 1).", updatedAt: "2026-12-10T12:10:00" },
        { id: 60, name: "export-web: save layout, no originals", title: "Сохранение каруселей", what: "Сохраняются только карусели: по папке на карусель с номером публикации. Выгрузка оригиналов убрана — они у вас и так есть.", status: "done", progress: 100, notes: "Wave 37. prd 3.22. Code review APPROVED (iter 1, tripDays perf fix), test review APPROVED (iter 1).", updatedAt: "2026-12-10T12:10:00" },
        { id: 61, name: "web: Review redesign", title: "Новый главный экран", what: "Дни слева, карусели справа полосками слайдов, «Изменить» и «Сохранить» у каждой; версия для телефона.", status: "done", progress: 100, notes: "Wave 37. prd 3.22. Code review APPROVED (iter 2: focus guard, CSS-order drag, handle a11y), test review APPROVED (iter 2: groupView browser test).", updatedAt: "2026-12-10T13:00:00" },
        { id: 62, name: "web: Pick + trip settings", title: "Выбор файлов и настройки поездки", what: "Простой первый экран; размер карусели, цвет и даты — в «Настройках поездки», с кнопкой «Подобрать другие кадры».", status: "done", progress: 100, notes: "Wave 38. prd 3.22. Code review APPROVED (iter 2: popover viewport placement, stale validation), test review APPROVED (iter 1).", updatedAt: "2026-12-10T14:45:00" },
        { id: 59, name: "eval: captions on trips A, B, C", title: "Подписи на ваших поездках", what: "Примеры подписей для каждой карусели трёх поездок — вы читаете и правите сборник фраз.", status: "done", progress: 100, notes: "Wave 38. prd 3.22. Eval run A/B/C: 0 style violations, 0 fallbacks; repeats, {time} ambiguity, food over-detected 16/44. Owner gate 2026-12-10: no time, no repeats, AI-generated text wanted -> T67, T68. Code review APPROVED (iter 1), test review APPROVED (iter 2).", updatedAt: "2026-12-10T15:30:00" },
        { id: 67, name: "core: caption fixes (owner gate)", title: "Подписи: без времени и без повторов", what: "В подписях больше нет часов («в 3 дня»), в одной поездке подписи не повторяются, «еда» определяется только когда её действительно много.", status: "done", progress: 100, notes: "Wave 39. Code review APPROVED iter 1, test review APPROVED iter 1. Eval re-run: all defaults distinct on A/B/C, food 9->5 (A), 6->3 (B). prd 3.22.8.7.", updatedAt: "2026-12-10T17:10:00" },
        { id: 68, name: "spike: AI captions, on-device vs cloud", title: "Проба: подписи пишет ИИ", what: "Те же карусели трёх поездок подписывают ИИ в браузере и облачный ИИ; вы читаете вслепую и выбираете.", status: "blocked", progress: 0, now: "Отложено: пока подписи из сборника фраз, ИИ-текст вернёмся делать позже.", notes: "PARKED 2026-12-10 by owner (no AI text for now). Partial spike in git stash.", updatedAt: "2026-12-10T14:50:00" },
        { id: 63, name: "web: caption row", title: "Поле подписи", what: "Под каруселью — подпись, которую можно поправить, скопировать или заменить другим вариантом.", status: "done", progress: 100, notes: "Wave 40. Code review APPROVED iter 1 (+ clipboard/a11y/toast fixes), test review APPROVED iter 1. prd 3.22.8.1.", updatedAt: "2026-12-10T19:20:00" },
        { id: 64, name: "web: save dialog + per-carousel save", title: "«Сохранить» и «Сохранить все»", what: "Одна карусель — в папку, архивом или на телефоне сразу в «Фото»; все карусели — в выбранную папку или одним архивом.", status: "done", progress: 100, notes: "Wave 39. Code review APPROVED iter 1 (+ savable key fix), test review APPROVED iter 2. Owner phone check of the share sheet in T66. prd 3.22.7.", updatedAt: "2026-12-10T18:00:00" },
        { id: 66, name: "cleanup, E2E, axe, docs", title: "Уборка и финальная проверка", what: "Удаляется ненужный код, автотесты проходят весь путь, проверка доступности; вы смотрите всё на компьютере и телефоне.", status: "done", progress: 100, waitingForUser: true, now: "Код готов и проверен; ждёт вашей проверки глазами на компьютере и телефоне.", notes: "Wave 41. e2e 26 pass/4 skip, axe both themes. Code review APPROVED iter 1, test review APPROVED iter 1. Owner eye-check gate open.", updatedAt: "2026-12-10T21:00:00" },
        { id: 69, name: "web: MVP-1.8 polish follow-ups", title: "Мелкие доделки дизайна", what: "Панели «Добавить фото» и «Альтернативы» в новом стиле (тёмная тема), проверка доступности просмотра фото, мелочи из проверок.", status: "todo", progress: 0, notes: "Planned from T66 reviews; slot after the owner eye-check.", updatedAt: "2026-12-10T21:00:00" },
        { id: 70, name: "web: strip tiles, no distortion, 160 px", title: "Крупные и неискажённые кадры", what: "Кадры в ленте карусели показаны в правильных пропорциях и крупнее: 160 px на компьютере, 128 px на телефоне.", status: "done", progress: 100, notes: "Owner eye-check 2026-12-10; prd 3.22.13.1–2. Bug: bitmaprenderer canvas kept 300x150. Wave 42; reviews APPROVED iter 1.", updatedAt: "2026-12-10T22:00:00" },
        { id: 71, name: "web: strip reorder + remove with undo", title: "Перетаскивание и удаление кадров", what: "Порядок кадров меняется перетаскиванием прямо в ленте, крестик на кадре убирает его из карусели (с кнопкой «Вернуть»).", status: "done", progress: 100, notes: "Owner eye-check 2026-12-10; prd 3.22.13.3–5. Wave 43; code review APPROVED iter 2, test review APPROVED iter 1.", updatedAt: "2026-12-10T22:00:00" }
      ]
    },
    {
      id: "TP-MVP1.9",
      title: "Trip Pack — MVP-1.9 undo/redo, browser downloads, download progress (prd 3.24)",
      titleRu: "Версия 1.9: отмена действий и скачивание через браузер",
      status: "done", endDate: "2026-12-11",
      startDate: "2026-12-10",
      stages: [
        { title: "Отмена и повтор, скачивание", taskIds: [72, 74], note: "Приложение помнит последние 50 правок; карусели скачиваются архивом через браузер с полосой прогресса." },
        { title: "Кнопки и сочетания клавиш", taskIds: [73], milestone: true, note: "«Отменить» / «Повторить» в шапке, Ctrl+Z и Ctrl+Shift+Z." }
      ],
      tasks: [
        { id: 72, name: "web: edit history in the store", title: "Память последних правок", what: "Приложение запоминает до 50 последних правок (кадры, порядок, подписи, формат, цвет), чтобы их можно было отменить и вернуть.", status: "done", progress: 100, notes: "Wave 45. prd 3.24.1.1-1.5. Code review APPROVED iter 1 (+fixes), test review APPROVED iter 1.", updatedAt: "2026-12-10T23:00:00" },
        { id: 74, name: "web: browser downloads + progress", title: "Скачивание через браузер с прогрессом", what: "«Сохранить» у карусели скачивает один архив через браузер (в меню загрузок есть «Открыть» и «Показать в папке»); пока архив готовится, видны надпись «Скачивание…» и полоса прогресса.", status: "done", progress: 100, notes: "Wave 45. prd 3.24.2-3.24.3. Code review APPROVED iter 1 (+fixes), test review APPROVED iter 1.", updatedAt: "2026-12-10T23:00:00" },
        { id: 73, name: "web: undo/redo controls + shortcuts", title: "Кнопки «Отменить» и «Повторить»", what: "В шапке две кнопки-стрелки и сочетания Ctrl+Z / Ctrl+Shift+Z; «Вернуть» после удаления кадра работает через ту же отмену.", status: "done", progress: 100, notes: "Wave 46. prd 3.24.1.6-1.7. Code review APPROVED iter 1, test review APPROVED iter 1.", updatedAt: "2026-12-10T23:00:00" }
      ]
    },
    {
      id: "TP-MVP1.10",
      title: "Trip Pack — MVP-1.10 analysis speed: decoding off the main thread (prd 3.25)",
      titleRu: "Версия 1.10: быстрее обработка фото и видео",
      status: "done", endDate: "2026-12-17",
      startDate: "2026-12-17",
      stages: [
        { title: "Декодирование в отдельном потоке, быстрые обложки видео, замер нагрузки", taskIds: [75, 76, 77], note: "Распаковка HEIC и видео перестаёт мешать интерфейсу и наоборот." },
        { title: "Повторный замер на поездке в Астану", taskIds: [78], milestone: true, note: "Сравнить со 125.9 с до изменений." }
      ],
      tasks: [
        { id: 75, name: "analysis-web: decode worker", title: "Распаковка фото и видео в отдельном потоке", what: "HEIC, JPEG и кадры видео распаковываются в фоновом потоке, поэтому аппаратный декодер не ждёт, пока освободится вкладка.", status: "done", progress: 100, notes: "Wave 47. prd 3.25.1. Bench: decode 80–85 ms/file alone, 203 ms/file with a busy main thread. Code review APPROVED iter 1 (+follow-ups), test review APPROVED iter 2.", updatedAt: "2026-12-17T17:00:00" },
        { id: 76, name: "media-web: key-frame poster", title: "Быстрая обложка видео", what: "Обложка видео берётся с ближайшего ключевого кадра до 10 % длины — один кадр вместо десятков, без долгих задержек.", status: "done", progress: 100, notes: "Wave 47. prd 3.25.2. Bench: median 105 → 70 ms, max 1183 → 132 ms. Code review APPROVED iter 1 (+follow-ups), test review APPROVED iter 2.", updatedAt: "2026-12-17T17:00:00" },
        { id: 77, name: "web: main-thread long tasks", title: "Замер загрузки вкладки", what: "Отчёт о скорости показывает, сколько времени вкладка была занята, — видно, что ещё тормозит обработку.", status: "done", progress: 100, notes: "Wave 47. prd 3.25.3. Code review APPROVED iter 1 (+follow-ups), test review APPROVED iter 2.", updatedAt: "2026-12-17T17:00:00" },
        { id: 78, name: "perf: re-measure (Astana)", title: "Повторный замер скорости", what: "Проверка на вашей поездке: насколько быстрее стала обработка.", status: "done", progress: 100, notes: "Wave 48. Headless 61.9 -> 57.1 s, headed 66.7 -> 60.0 s like-for-like; owner run was 125.9 s in own Chrome. docs/perf.md.", updatedAt: "2026-12-17T18:00:00" },
        { id: 79, name: "hardening: hostile files, headers, CI", title: "Защита от вредоносных файлов и атак", what: "Подложенный скрипт, «бомба» или испорченный снимок исключаются и не вешают вкладку; усилены заголовки сайта и проверка зависимостей.", status: "in_review", progress: 90, notes: "Wave 49. prd 3.26, docs/security.md. Code review iter 1: findings fixed. Checked on trip C (Astana): metadata of all 416 photos identical to the old reader, no false exclusions, analysis 58.9 s. Lint and the full E2E suite green. No second review after the fixes.", updatedAt: "2026-12-17T19:00:00" }
      ]
    },
    {
      id: "TP-MVP1.12",
      title: "Trip Pack — MVP-1.12 accumulating pick (prd 3.27)",
      titleRu: "Версия 1.12: файлы из разных папок",
      status: "done", endDate: "2026-12-18",
      startDate: "2026-12-18",
      stages: [
        { title: "Выбор накапливается, источники видны списком", taskIds: [80], note: "Папки и файлы из разных мест добавляются по очереди." }
      ],
      tasks: [
        { id: 80, name: "web: accumulating pick, source list", title: "Выбор из нескольких папок", what: "Каждая новая папка или файлы добавляются к уже выбранным; список показывает, что выбрано, и любой источник можно убрать.", status: "done", progress: 100, notes: "Wave 50. prd 3.27. Code review APPROVED iter 1, findings fixed.", updatedAt: "2026-12-18T01:00:00" }
      ]
    }
  ]
};
