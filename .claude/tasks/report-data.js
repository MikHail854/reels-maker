// Progress report data for report.html. Updated by the reels-feature workflow on every task transition.
// Technical fields (id, name, status, progress, notes, updatedAt) are kept for the workflow;
// the page shows the Russian fields: title, what, now, stages, userActions, tryNow, glossary.
window.REPORT_DATA = {
  lastUpdated: "2026-12-05",
  project: "Trip Pack",
  tagline: "Загружаешь всю поездку — получаешь готовый контент: без дублей и брака, по главам, с готовыми каруселями. Всё в браузере, файлы никуда не уходят.",

  now: {
    stage: "Проверка рисков на ваших фото",
    summary: "Готовы основа проекта и модель данных. Сделаны две проверочные страницы: они меряют скорость браузера и качество нейросети. Чтобы зафиксировать решения и начать писать само приложение, нужен прогон этих страниц на вашей реальной поездке.",
    appStatus: "Самого приложения пока нет. Его можно будет открыть и попробовать после этапа «Сборка приложения» (задачи 19–20). Сейчас на localhost открывается только пустой экран и две проверочные страницы."
  },

  userActions: [
    {
      title: "Решить: калибруем сейчас или позже",
      details: [
        "Вариант А (рекомендуется): вы прогоняете две проверочные страницы на поездке (≈1,5 часа), я фиксирую модель и пороги, потом пишем приложение.",
        "Вариант Б: сразу пишем приложение с порогами «по умолчанию», калибруем позже на готовом приложении. Быстрее старт, но первая версия может хуже отбирать дубли и брак."
      ]
    },
    {
      title: "Если вариант А — положить поездку в папку",
      details: [
        "Скопируйте ≈1000 фото и видео поездки в D:\\VibeProjects\\reels-maker\\fixtures\\private\\trip\\",
        "Эта папка не попадает в git."
      ]
    },
    {
      title: "Если вариант А — прогнать замер скорости (≈15 мин)",
      details: [
        "В терминале из папки проекта: npx -y pnpm@10.34.9 --filter @trip-pack/spike-images dev",
        "Откройте http://localhost:5174 в Chrome (потом Edge, Firefox).",
        "Выберите папку поездки → «Run on selected files». Во время прогона откройте диспетчер задач браузера (Shift+Esc) и запишите пик памяти.",
        "Нажмите «Download results Markdown» и пришлите файл."
      ]
    },
    {
      title: "Если вариант А — разметить дубли и брак (≈1 час)",
      details: [
        "Один раз установить и скачать модели (≈1,7 ГБ, только для проверки): команды в docs/spikes/ml.md, раздел «How to run».",
        "Запуск: npx -y pnpm@10.34.9 --filter @trip-pack/spike-ml dev, адрес будет в консоли.",
        "Пройти вкладки 1–5: анализ → скорость → отметить группы дублей «верно/неверно» → отметить брак → скачать два JSON и прислать."
      ]
    },
    {
      title: "Ответить на два вопроса (можно позже)",
      details: [
        "Нейросеть CLIP: лицензия MIT разрешает коммерческое использование, но в описании модели OpenAI пишет, что «развёртывание вне рамок» (оговорка, не запрет). Берём CLIP или более медленный SigLIP без оценки красоты кадра?",
        "Нужны ли замеры на iPhone сейчас? Для этого нужен локальный HTTPS — небольшая настройка."
      ]
    }
  ],

  tryNow: [
    {
      title: "Приложение (пока пустой экран)",
      command: "npx -y pnpm@10.34.9 dev",
      url: "http://localhost:5173",
      note: "Показывает только, что сборка работает. Функций пока нет."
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
    { term: "Проверочная страница (спайк)", text: "Одноразовая страница, которая меряет, справится ли браузер с задачей, до того как писать продукт. В приложение не входит." },
    { term: "Калибровка", text: "Подбор порогов по вашим отметкам «верно/неверно»: например, насколько похожими должны быть два фото, чтобы считаться дублем." },
    { term: "Карусель", text: "Пост из 3–20 фото в формате 4:5 с обложкой и единым цветовым стилем." },
    { term: "Ревью", text: "Каждую задачу после написания проверяют два автоматических рецензента: код, затем тесты. Задача «готова» только после обоих." }
  ],

  features: [
    {
      id: "TP-MVP1",
      title: "Trip Pack — Phase 0 (spikes) + MVP-1 (trip culling → carousels)",
      titleRu: "Версия 1: отбор фото поездки и готовые карусели",
      status: "in_progress",
      startDate: "2026-12-04",
      endDate: null,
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
        { id: 2, name: "Spike: images and I/O throughput", title: "Замер: скорость обработки фото", what: "Успеет ли браузер обработать 1000 фото за 5 минут, открываются ли HEIC с iPhone, как быстро собираются слайды и ZIP.", now: "Страница замеров готова. На синтетике: ≈25 с на 1000 фото без нейросети, экспорт 100 слайдов ≈5 с. Ждём прогона на вашей поездке.", waitingForUser: true, status: "in_progress", progress: 70, notes: "Phase 0 · wave 2 · tool + synthetic baseline done, code review APPROVED; waiting for real-set runs (gate)", updatedAt: "2026-12-05T00:30:00" },
        { id: 3, name: "Spike: ML quality and speed", title: "Замер: нейросеть — дубли и брак", what: "Выбираем нейросеть и подбираем пороги: что считать дублем, скриншотом, документом, размытым кадром.", now: "Страница калибровки готова, лицензии проверены. Предварительно — CLIP (≈2 мин на 1000 фото). Ждём вашей разметки.", waitingForUser: true, status: "in_progress", progress: 70, notes: "Phase 0 · wave 2 · tool + model/license research + synthetic baseline done, code review APPROVED (iter 2); waiting for real-set calibration (gate)", updatedAt: "2026-12-05T00:30:00" },
        { id: 4, name: "core: types, TripPlan, errors, RNG", title: "Модель данных «плана поездки»", what: "Описание глав, каруселей, слайдов, причин исключения фото и ваших правок. 189 автотестов.", status: "done", progress: 100, notes: "MVP-1 · wave 2 · code review APPROVED (iter 2), test review APPROVED (iter 2); 189 tests", updatedAt: "2026-12-04T22:30:00" },
        { id: 5, name: "Ingest: picking, limits, metadata, exact duplicates", title: "Загрузка поездки", what: "Выбор папки или перетаскивание, чтение даты, места и камеры, отсев точных копий файлов, лимит 3000 файлов.", status: "todo", progress: 0, notes: "MVP-1 · wave 3", updatedAt: "2026-12-04T17:00:00" },
        { id: 6, name: "Offline reverse geocoding", title: "Названия мест без интернета", what: "По GPS определяем город («Стамбул») прямо на устройстве — координаты никуда не отправляются.", status: "todo", progress: 0, notes: "MVP-1 · wave 3", updatedAt: "2026-12-04T17:00:00" },
        { id: 7, name: "Looks and LUTs", title: "Цветовые стили", what: "Стили «естественный», «тёплый», «кино», «плёнка» — единый вид всех каруселей поездки.", status: "todo", progress: 0, notes: "MVP-1 · wave 3", updatedAt: "2026-12-04T17:00:00" },
        { id: 8, name: "Image decode: tier 1/2, HEIC, video poster", title: "Чтение фото и видео", what: "Быстрые уменьшенные копии для анализа, поддержка HEIC, кадр-обложка для видео.", status: "todo", progress: 0, notes: "MVP-1 · wave 4", updatedAt: "2026-12-04T17:00:00" },
        { id: 9, name: "Analysis cache (IndexedDB)", title: "Запоминание анализа", what: "Повторное открытие той же поездки — без нового анализа; ваши правки сохраняются.", status: "todo", progress: 0, notes: "MVP-1 · wave 4", updatedAt: "2026-12-04T17:00:00" },
        { id: 10, name: "core: chapters", title: "Деление на главы", what: "Разбиваем поездку на дни и места с понятными названиями: «Стамбул, 12 мая».", status: "todo", progress: 0, notes: "MVP-1 · wave 4", updatedAt: "2026-12-04T17:00:00" },
        { id: 11, name: "Slide renderer (WebGL2, worker)", title: "Отрисовка слайдов", what: "Кадрирование под 4:5, размытый фон для широких фото, выравнивание цвета и стиль.", status: "todo", progress: 0, notes: "MVP-1 · wave 4", updatedAt: "2026-12-04T17:00:00" },
        { id: 12, name: "Analysis: classic metrics", title: "Оценка качества снимка", what: "Резкость, экспозиция и насыщенность каждого фото.", status: "todo", progress: 0, notes: "MVP-1 · wave 5", updatedAt: "2026-12-04T17:00:00" },
        { id: 13, name: "Analysis: embeddings, zero-shot, aesthetics", title: "Нейросеть: смысл и красота кадра", what: "Похожие кадры, распознавание скриншотов и документов, оценка красоты кадра.", status: "todo", progress: 0, notes: "MVP-1 · wave 5", updatedAt: "2026-12-04T17:00:00" },
        { id: 14, name: "Analysis: faces", title: "Лица", what: "Находим лица, улыбки и открытые глаза — чтобы не резать людей при кадрировании и выбирать удачные кадры.", status: "todo", progress: 0, notes: "MVP-1 · wave 5", updatedAt: "2026-12-04T17:00:00" },
        { id: 15, name: "Export: ZIP, directory, sorted originals", title: "Сохранение результата", what: "ZIP с готовыми каруселями и раскладка лучших оригиналов по папкам глав. Исходные файлы не изменяются.", status: "todo", progress: 0, notes: "MVP-1 · wave 5", updatedAt: "2026-12-04T17:00:00" },
        { id: 16, name: "core: quality score and junk rules", title: "Отсев брака", what: "Скриншоты, документы, случайные, тёмные и размытые кадры уходят в «Исключённые» с причиной — их можно вернуть.", status: "todo", progress: 0, notes: "MVP-1 · wave 6", updatedAt: "2026-12-04T17:00:00" },
        { id: 17, name: "core: near-duplicates and bursts", title: "Дубли и серии", what: "Из серии похожих кадров остаётся лучший, остальные — в запасных.", status: "todo", progress: 0, notes: "MVP-1 · wave 7", updatedAt: "2026-12-04T17:00:00" },
        { id: 18, name: "core: carousels (chapters + trip summary), framing, color, plan, overrides", title: "Карусели", what: "Для каждой главы и для «Итогов поездки»: обложка, 3–20 разнообразных фото, порядок как история. Ваши правки сохраняются.", status: "todo", progress: 0, notes: "MVP-1 · wave 8", updatedAt: "2026-12-04T17:00:00" },
        { id: 19, name: "Pipeline orchestration", title: "Связка всех шагов", what: "От выбора папки до готового плана: прогресс, отмена, частичные результаты по ходу анализа.", status: "todo", progress: 0, notes: "MVP-1 · wave 9", updatedAt: "2026-12-04T17:00:00" },
        { id: 20, name: "UI: pick → processing → review → excluded → export", title: "Экраны приложения", what: "Выбор поездки → обработка → просмотр и правка каруселей → исключённые → сохранение. Первая версия, которую можно попробовать.", status: "todo", progress: 0, notes: "MVP-1 · wave 10", updatedAt: "2026-12-04T17:00:00" },
        { id: 21, name: "QA: E2E, performance, degradation", title: "Проверка качества", what: "Автотесты всего сценария, замеры скорости, поведение при ошибках и без нейросети.", status: "todo", progress: 0, notes: "MVP-1 · wave 11", updatedAt: "2026-12-04T17:00:00" },
        { id: 22, name: "CI and deploy", title: "Публикация сайта", what: "Автопроверки на каждое изменение и выкладка сайта в интернет.", status: "todo", progress: 0, notes: "MVP-1 · wave 11", updatedAt: "2026-12-04T17:00:00" }
      ]
    }
  ]
};
