/**
 * Russian UI dictionary: the only source of user-facing strings (reels-conventions §3, §5).
 * Error messages are keyed by `ErrorCode` (prd §4); some codes have per-detail variants
 * (`E_MODEL_LOAD_FAILED` faces vs embedding, `E_STORAGE_QUOTA` per `details.reason`,
 * `E_EXPORT_FAILED` per `details.reason`) — {@link errorText} picks the variant.
 *
 * Placeholders: `{name}` is replaced by `params.name` in {@link t}.
 */
import type { AppError, Look } from '@trip-pack/core';

import { modelKindOf } from '../errorKinds';
import { FEATURES } from '../features';

export const clipText = {
  suggest: 'Найти удачный момент',
  searching: 'Сравниваем фрагменты…',
  noMoment: 'Не удалось подобрать момент. Выберите границы вручную.',
  open: 'Выбрать фрагмент',
  start: 'Начало, с',
  end: 'Конец, с',
  play: 'Смотреть фрагмент',
  save: 'Скачать MP4',
  cancel: 'Отменить',
  close: 'Закрыть',
  invalid: 'Выберите отрезок до 60 секунд в пределах видео.',
  failed: 'Не удалось сохранить фрагмент. Проверьте поддержку кодеков в браузере.',
  unreadable: 'Браузер не смог воспроизвести это видео.',
};

export const ru = {
  'app.title': 'Trip Pack',
  'app.nav.back': 'Назад',
  'app.nav.about': 'О программе',
  'app.restart': 'Начать заново',
  'app.restart.title': 'Начать заново?',
  'app.restart.text':
    'Откроется стартовый экран. Анализ и ваши правки хранятся в браузере: если снова выбрать те же файлы, поездка откроется быстро.' +
    (FEATURES.reels ? ' Несохранённые рилсы придётся собрать заново.' : ''),
  'app.restart.cancel': 'Отмена',
  'links.label': 'О приложении и документы',
  'links.privacy.short': 'Политика',
  'links.terms.short': 'Условия',

  // --- prd §4 error table ---
  'error.E_UNSUPPORTED_BROWSER':
    'Браузер не поддерживается. Используйте актуальный Chrome или Edge',
  'error.E_TOO_MANY_FILES': 'Взяли первые 3000 файлов из {n}',
  'error.E_FILE_TOO_LARGE': 'Файл слишком большой',
  'error.E_DECODE_FAILED': 'Не удалось прочитать файл',
  'error.E_NO_VALID_MEDIA': FEATURES.video ? 'Нет подходящих фото и видео' : 'Нет подходящих фото',
  'error.E_MODEL_LOAD_FAILED': 'ИИ-модель недоступна — отбор будет проще',
  'error.E_MODEL_LOAD_FAILED.faces': 'Модель лиц недоступна — лица не учитываются',
  'error.E_MODEL_LOAD_FAILED.identity':
    'Модель узнавания людей недоступна — случайные люди в кадре не распознаются',
  'error.E_STORAGE_QUOTA': 'Не хватает места для кэша — повторный анализ будет дольше',
  'error.E_STORAGE_QUOTA.quota': 'Не хватает места для кэша — повторный анализ будет дольше',
  'error.E_STORAGE_QUOTA.unavailable':
    'Кэш недоступен (приватный режим или запрет браузера) — повторный анализ будет дольше',
  'error.E_STORAGE_QUOTA.blocked':
    'Кэш занят другой вкладкой Trip Pack — закройте её, чтобы анализ сохранялся',
  'error.E_STORAGE_QUOTA.lost': 'Браузер очистил кэш — часть анализа повторится',
  'error.E_STORAGE_QUOTA.failed': 'Не удалось сохранить кэш — повторный анализ будет дольше',
  'error.E_OUT_OF_MEMORY': 'Не хватило памяти. Выберите меньше файлов или закройте вкладки',
  'error.E_EXPORT_FAILED': 'Не удалось сохранить: {reason}',
  'error.E_CANCELLED': 'Отменено',
  'error.E_INTERNAL': 'Что-то пошло не так',
  'error.id': 'Код ошибки: {id}',
  'error.dismiss': 'Скрыть',

  // --- E_EXPORT_FAILED reasons (export-web ExportFailureReason, prd 3.12.4) ---
  'export.reason.permission': 'нет доступа к папке',
  'export.reason.quota': 'не хватает места на диске',
  'export.reason.not_found': 'папка или файл не найдены',
  'export.reason.file_exists': 'файл с таким именем уже существует',
  'export.reason.name_conflict': 'конфликт имён в папке',
  'export.reason.source_unreadable': 'исходный файл недоступен',
  'export.reason.decode_failed': 'не удалось прочитать фото',
  'export.reason.webgl_context_lost': 'сбой видеокарты при отрисовке',
  'export.reason.no_directory_api': 'браузер не умеет сохранять в папку',
  'export.reason.name_exhausted': 'не удалось подобрать имя папки',
  'export.reason.share': 'не удалось поделиться', // prd 3.22.7.1
  'export.reason.write_failed': 'ошибка записи',
  'export.reason.unknown': 'неизвестная ошибка',

  // --- Unsupported (prd §4, §5) ---
  'unsupported.title': 'Браузер не поддерживается',
  'unsupported.missing': 'Не хватает возможностей браузера: {list}',

  // --- Pick (prd 3.1.1, §5) ---
  'pick.title': FEATURES.video ? 'Выберите фото и видео поездки' : 'Выберите фото поездки',
  'pick.privacy': 'Файлы не покидают ваше устройство',
  'pick.folder': 'Выбрать папку',
  'pick.files': 'Выбрать файлы',
  // prd 3.27: picks accumulate
  'pick.addFolder': 'Добавить папку',
  'pick.addFiles': 'Добавить файлы',
  'pick.sources': 'Что выбрано',
  'pick.looseFiles': 'Отдельные файлы',
  'pick.sourceCount.one': '{n} файл',
  'pick.sourceCount.few': '{n} файла',
  'pick.sourceCount.many': '{n} файлов',
  'pick.removeSource': 'Убрать из выбора: {name}, {count}',
  'pick.nothingNew': 'Эти файлы уже выбраны',
  'pick.tooMany':
    (FEATURES.video ? 'Фото и видео' : 'Фото') +
    ': {n}. Если после отсева дублей останется больше {max}, возьмём первые {max} по времени съёмки',
  'pick.drop': 'Или перетащите сюда файлы и папки',
  'pick.reading': 'Читаем список файлов…',
  'pick.selected': 'Выбрано файлов: {n}',
  'pick.unreadable': 'Не удалось прочитать файлов или папок: {n}',
  'pick.mobileHint': 'На телефоне выбирайте до 500 файлов — иначе может не хватить памяти',
  'pick.mobileTooMany': 'Выбрано больше 500 файлов — на телефоне обработка может прерваться',
  'pick.start': 'Начать',
  'pick.clearCache': 'Очистить кэш анализа',
  'pick.cacheExplain':
    'Результаты анализа всех поездок в этом браузере будут удалены. Фотографии, ручные правки, настройки и загруженные модели сохранятся. Следующий анализ займёт больше времени.',
  'pick.cacheCleared': 'Кэш очищен. Можно начинать новый замер.',
  'pick.cacheFailed':
    'Не удалось очистить кэш. Закройте другие вкладки приложения и повторите попытку.',
  'pick.cancelCache': 'Отмена',
  'pick.confirmCache': 'Очистить',
  'pick.clearing': 'Очистка…',
  'perf.title': 'Время обработки',
  'perf.copy': 'Скопировать отчёт',
  'perf.copied': 'Скопировано',
  'perf.failed': 'Выделите текст отчёта и скопируйте его вручную.',
  'perf.info':
    'Только числа и названия этапов. Фотографии, имена файлов и координаты в отчёт не входят.',
  // prd 3.25.3: main-thread long tasks during analysis and the decoder-probe interval line.
  'perf.mainThread': 'Главный поток · длинных задач {n} · сумма {total} · максимум {max} мс',
  'perf.mainThreadUnsupported': 'Главный поток · не измеряется',
  // prd 3.25.1.5: where analysis decoding ran.
  'perf.decodeWorker': 'Декодирование · отдельный поток',
  'perf.decodeThread': 'Декодирование · главный поток',
  'perf.probeInterval':
    'Интервал между файлами при пробе, мс · при {initial} — {normal} · при 1 — {limited}',
  'pick.clear': 'Очистить выбор',
  'pick.limits': FEATURES.video
    ? 'До 3000 фото и видео: jpg, heic, png, webp, mp4, mov'
    : 'До 3000 фото: jpg, heic, png, webp',

  // --- Settings (prd 2.1, 3.11.4) ---
  'settings.dateFrom': 'С даты',
  'settings.dateTo': 'По дату',
  'settings.dateHint': 'Пусто — все даты',
  'settings.advanced': 'Дополнительно', // prd 3.21
  'settings.advancedHint': 'Нужно, если выбрали всю галерею телефона', // prd 3.21
  'settings.carouselSize': 'Фото в карусели',
  'settings.carouselSizeValue': 'до {n}', // prd 3.22.6.5 (3.16.5: carouselSize is a maximum)
  'settings.carouselSizeHint':
    'Для всех каруселей поездки. У отдельной карусели фото можно добавить или убрать вручную.', // prd 3.22.6.5
  'settings.advancedDates': 'Дополнительно: даты поездки', // prd 3.22.6.5
  'settings.look': 'Цвет',
  'settings.reshuffle': 'Подобрать другие кадры', // prd 3.22.6.5 (the former «Пересобрать»)
  'settings.apply': 'Применить',
  'settings.invalid.dateRange': 'Дата начала позже даты конца',
  'settings.invalid.carouselSize': 'Размер карусели — от 3 до 20 фото',
  'settings.invalid': 'Некорректные настройки',
  'look.natural': 'Естественный',
  'look.warm': 'Тёплый',
  'look.cinematic': 'Кино',
  'look.film': 'Плёнка',

  // --- Processing (prd §5: live progress and partial results; prd 3.22.5) ---
  'processing.title': 'Разбираем поездку',
  'processing.intro.one':
    '{n} файл. Всё считается на этом устройстве — вкладку можно свернуть, но не закрывайте её.',
  'processing.intro.few':
    '{n} файла. Всё считается на этом устройстве — вкладку можно свернуть, но не закрывайте её.',
  'processing.intro.many':
    '{n} файлов. Всё считается на этом устройстве — вкладку можно свернуть, но не закрывайте её.',
  'processing.progress': 'Ход обработки',
  'processing.percent': '{n} %',
  // «Около» takes the genitive: 1 минуты, 2 минут, 5 минут, 21 минуты.
  'processing.eta.one': 'Около {n} минуты',
  'processing.eta.few': 'Около {n} минут',
  'processing.eta.many': 'Около {n} минут',
  'processing.eta.lessThanMinute': 'Меньше минуты',
  'processing.cancel': 'Отменить',
  'processing.stage.ingest': 'Чтение файлов',
  'processing.stage.hash': 'Поиск точных копий',
  'processing.stage.analysis': 'Анализ фото (качество, дубли, лица)',
  'processing.stage.plan': 'Главы и карусели',
  'processing.stage.waiting': 'Ожидание',
  'processing.stage.done': 'Готово',
  'processing.count': '{done} из {total}',
  'processing.fromCache': 'Из кэша: {n}',
  'processing.partial.chapters': 'Найдено глав: {n}', // Review counts line
  'processing.partial.title': 'Уже нашли хорошие кадры · отсеяно {k}',
  'processing.partial.cover': 'Обложка карусели {n}',

  // --- Summary counts (prd 3.1.2) ---
  'summary.skippedOther': 'Пропущено {n} файлов другого типа',

  // --- Review (T20b, prd 3.11.1–3.11.6) ---
  'review.rename': 'Название главы',
  'review.excludeFromExport': 'Не сохранять', // prd 3.22.6.8
  'review.carousel': 'Карусель: {n} фото',
  'review.slide': 'Слайд {n} из {total}',
  'review.cover': 'Обложка',
  'review.slide.left': 'Сдвинуть влево',
  'review.slide.right': 'Сдвинуть вправо',
  'review.slide.setCover': 'Сделать обложкой',
  'review.coverOptions': 'Другие варианты обложки', // prd 3.16.7
  'review.coverOption': 'Сделать обложкой: слайд {n}', // prd 3.16.7
  'review.slide.fit': 'Целиком с размытым фоном',
  'review.slide.replace': 'Заменить',
  'review.slide.remove': 'Убрать из карусели',
  // --- Auto-enhance (prd 3.20.7) ---
  'review.enhance.trip': 'Автоулучшение',
  'review.enhance.strength': 'Сила',
  'review.enhance.strengthValue': '{n} %',
  'review.enhance.carousel': 'Улучшение',
  'review.enhance.beforeAfter': 'До/после',
  'review.enhance.beforeAfterHint': 'Удерживайте, чтобы сравнить',
  'review.enhance.itemOn': 'Улучшение: вкл',
  'review.enhance.itemOff': 'Улучшение: выкл',
  'review.dragHint': 'Перетащите слайды или используйте кнопки ← →; ★ — обложка',
  'review.photo.open': 'Открыть фото {n}',
  'review.photos.more': 'Показать ещё',
  'review.alternates.title': 'Заменить слайд',
  'review.alternates.empty': 'Нет других фото для замены',
  'review.alternates.choose': 'Выбрать',
  'review.alternates.nearDuplicate': 'Похожее',
  'review.alternates.close': 'Закрыть',
  'review.suspects.hint': 'Эти фото не попадают в карусели, пока вы не решите',
  'review.suspects.exclude': 'Исключить',
  'review.suspects.confirm': 'Это документ — исключить',
  'review.suspects.keep': 'Оставить',
  'review.suspects.confirmAll': 'Исключить все',
  'review.undated': 'Без даты съёмки: {n} — дата взята из файла и может быть неточной',
  'review.debugReport': 'Отладочный отчёт (JSON)',
  // --- «Добавить фото» picker (prd 3.19.3) ---
  'review.add.open': 'Добавить фото',
  'review.add.title': 'Добавить фото',
  'review.add.counter': '{n} из {max}',
  'review.add.tabs': 'Откуда добавить',
  'review.add.tab.alternates': 'Запасные',
  'review.add.tab.all': 'Все фото поездки',
  'review.add.excluded': 'Исключённые',
  'review.add.add': 'Добавить',
  'review.add.addLabel': 'Добавить фото {n}',
  'review.add.empty': 'Нет фото для добавления',
  'review.add.close': 'Закрыть',
  'review.add.suspect': 'Возможно, документ',
  'review.add.reason.near_duplicate': 'Дубль кадра',
  'review.add.reason.blurry': 'Размытое',
  'review.add.reason.dark': 'Тёмное',
  'review.add.reason.accidental': 'Случайный кадр',
  'review.add.reason.screenshot': 'Скриншот',
  'review.add.reason.document': 'Документ',

  // --- Full-screen preview (T20b, prd 3.11.5) ---
  'viewer.title': 'Просмотр фото',
  'viewer.close': 'Закрыть',
  'viewer.prev': 'Предыдущее фото',
  'viewer.next': 'Следующее фото',
  'viewer.zoomIn': 'Увеличить',
  'viewer.zoomOut': 'Уменьшить',
  'viewer.position': '{n} из {total}',
  'viewer.loading': 'Загрузка…',

  // --- Placeholders (replaced by T20b / T20c) ---
  'excluded.title': 'Исключённые',
  'about.title': 'О программе',

  // --- Excluded bin (T20c, prd 3.11.3) ---
  'excluded.backToTrip': '← К поездке', // prd 3.22.9
  'excluded.intro': '{n} фото не попали в подборку. Ваши файлы не удаляются.', // prd 3.22.9
  'excluded.reasons': 'Причины исключения',
  'excluded.empty': 'Ничего не исключено',
  'excluded.reason.near_duplicate': 'Дубли кадров',
  'excluded.reason.blurry': 'Размытые',
  'excluded.reason.dark': 'Тёмные',
  'excluded.reason.accidental': 'Случайные кадры',
  'excluded.reason.screenshot': 'Скриншоты',
  'excluded.reason.document': 'Документы',
  'excluded.reason.exact_duplicate': 'Точные копии файлов',
  'excluded.reason.unsupported': 'Неподдерживаемые или слишком большие файлы',
  'excluded.reason.decode_failed': 'Не удалось прочитать',
  'excluded.reason.out_of_range': 'Вне выбранных дат',
  'excluded.restoreHint': 'Возвращённое фото попадёт в свою главу, но не в карусель автоматически',
  'excluded.readonlyHint': 'Эти файлы не обрабатываются, вернуть их нельзя',
  'excluded.outOfRange': 'Файлов вне выбранных дат: {n}. Чтобы их учесть, измените даты поездки',
  'excluded.restore': 'Вернуть',
  'excluded.restoreLabel': 'Вернуть {name}',
  'excluded.restored': 'Возвращено: {name}',
  'excluded.duplicateOf': 'дубль кадра',
  'excluded.winner': 'оставлен: {name}',
  'excluded.copyOf': 'копия файла {name}',
  'excluded.showMore': 'Показать ещё ({n})',
  'excluded.thumbLabel': '{name} — {reason}',
  'excluded.thumb.video': 'Видео',
  'excluded.thumb.none': 'Нет превью',
  'excluded.unknownFile': 'файл',

  // --- Save (T64, prd 3.22.7; ZIP parts flow of prd 3.17.2) ---
  'save.all.title': 'Сохранить все карусели', // prd 3.22.7.2
  'save.all.carousels.one': '{n} карусель',
  'save.all.carousels.few': '{n} карусели',
  'save.all.carousels.many': '{n} каруселей',
  'save.all.slides.one': '{n} слайд',
  'save.all.slides.few': '{n} слайда',
  'save.all.slides.many': '{n} слайдов',
  'save.all.summary': '{carousels} · {slides} · ≈ {mb} МБ', // prd 3.22.7.2
  'save.all.name': 'Название поездки', // prd 3.22.7.4
  'save.all.nameHint': 'Так будет называться папка или архив',
  'save.all.format': 'Формат слайдов', // prd 3.22.7.2
  // prd 3.24.2.3: the ZIP wording
  'save.all.note':
    'В архиве будет по папке на каждую карусель: «{first}», «{next} …». Слайды пронумерованы в порядке публикации.',
  'save.all.noteOne': 'В архиве будет папка «{first}». Слайды пронумерованы в порядке публикации.',
  'save.all.parts': 'Архив больше 1 ГБ, «Скачать архив» скачает его частями: ≈ {n}', // prd 3.22.7.5
  'save.all.skipped': 'Не сохраняются (вы исключили): {n}',
  'save.all.nothing': 'Нечего сохранять',
  'save.all.privacy':
    'Всё сохраняется только на этом устройстве. В слайдах нет метаданных и геолокации.',
  'save.all.zip': 'Скачать архив', // prd 3.24.2.3
  'save.all.folder': 'Сохранить в папку…', // prd 3.24.2.3
  'save.all.dismiss': 'Отмена',
  'save.preparing': 'Готовим…',
  'save.progressLabel': 'Ход сохранения',
  'save.downloadLabel': 'Ход скачивания', // prd 3.24.3.1
  'save.downloading': 'Скачивание…', // prd 3.24.3.1
  'save.progress': 'Сохранено {done} из {total}',
  'save.progress.zip': 'Скачивание: {done} из {total}', // prd 3.24.3.2
  'save.progress.zipPart': 'Часть {k} из {n}: скачивание {done} из {total}', // prd 3.24.3.2
  'save.cancel': 'Отменить',
  'save.done': 'Готово',
  'save.done.zip': 'Архив «{name}» скачивается, файлов: {n}',
  'save.done.directory': 'Записано в папку «{name}», файлов: {n}',
  'save.done.parts': 'Скачано частей: {n}, файлов: {m}',
  'save.part.done': 'Часть {k} скачана', // prd 3.17.2
  'save.part.of': 'Всего частей: {n}. Распакуйте все части в одно место, получится одна папка',
  'save.part.prepare': 'Подготовить часть {k}', // prd 3.17.2
  'save.part.ready': 'Часть {k} готова',
  'save.part.download': 'Скачать часть {k}', // prd 3.17.2
  'save.part.leaveHint': 'Если закрыть это окно, оставшиеся части придётся сохранять заново',
  'save.cancelled': 'Сохранение отменено',
  'save.partial': 'Уже записанные файлы остались в папке «{name}»',
  'save.again': 'Сохранить ещё раз',
  'save.retry': 'Попробовать снова',
  'save.close': 'Закрыть',
  'save.row.downloading': 'Скачивание… {i} из {k}', // prd 3.24.3.1
  'save.row.count': '{i}/{k}', // prd 3.24.3.1: phones
  'save.row.preparing': 'Готовим {i} из {k}', // prd 3.24.3.1: share path
  'save.row.share': 'Сохранить в Фото', // prd 3.22.7.1
  'save.row.again': 'Скачать снова', // prd 3.24.2.2
  'save.row.done.share': 'Готово',
  'save.row.done.zip': 'Архив «{name}» скачан — он в загрузках браузера', // prd 3.24.2.2

  // --- About (T20c, prd 3.10, licences) ---
  'about.purpose':
    'Trip Pack разбирает всю поездку: убирает дубли и неудачные кадры, делит поездку на главы и собирает ' +
    (FEATURES.reels ? 'карусели и рилсы' : 'карусели') +
    ', которые можно сохранить.',
  'about.version': 'Версия',
  'about.build': 'Сборка',
  'about.build.dev': 'режим разработки',
  'about.copyright': 'Автор и права',
  'about.privacy.title': 'Приватность',
  'about.privacy':
    'Файлы не покидают ваше устройство: всё обрабатывается в браузере, аккаунт не нужен. ' +
    (FEATURES.video ? 'Фото, видео, координаты' : 'Фото, координаты') +
    ' и метаданные никуда не отправляются.',
  'about.readonly':
    'Исходные файлы только читаются: приложение их не меняет, не перемещает и не удаляет.',
  'about.faces':
    'Приложение находит и сравнивает лица, чтобы узнавать участников поездки. Это происходит только на вашем устройстве.',
  'about.cache':
    'Результаты анализа, ручные правки и настройки хранятся в браузере на этом устройстве. Анализ можно удалить здесь, а всё сразу — очистив данные сайта в настройках браузера.',
  'about.clearData': 'Удалить данные анализа',
  'about.dataCleared': 'Данные анализа удалены.',
  'about.contact.title': 'Обратная связь',
  'about.contact': 'Сообщить о проблеме или предложить идею:',
  'legal.updated': 'Редакция от {date}',
  'about.licenses': 'Лицензии открытого ПО',
  'about.geonames': 'Данные о городах (изменены):',

  // --- Review redesign (T61, prd 3.22.6) ---
  'review.header.excluded': 'Исключено · {n}', // prd 3.22.6.1
  'review.saveAll': 'Сохранить все', // prd 3.22.6.1
  'review.undo': 'Отменить ({keys}+Z)', // prd 3.24.1.6
  'review.redo': 'Повторить ({keys}+Shift+Z)', // prd 3.24.1.6
  'review.undone': 'Действие отменено', // prd 3.24.1.6
  'review.redone': 'Действие повторено', // prd 3.24.1.6
  'review.tripSettings': 'Настройки поездки', // prd 3.22.6.2
  'review.stats.files.one': '{n} файл',
  'review.stats.files.few': '{n} файла',
  'review.stats.files.many': '{n} файлов',
  'review.stats.best.one': '{n} лучший',
  'review.stats.best.few': '{n} лучших',
  'review.stats.best.many': '{n} лучших',
  'review.stats.filesBest': '{files} → {best}', // prd 3.22.6.2
  'review.stats.groups.one': '{n} глава',
  'review.stats.groups.few': '{n} главы',
  'review.stats.groups.many': '{n} глав',
  'review.stats.carousels.one': '{n} карусель',
  'review.stats.carousels.few': '{n} карусели',
  'review.stats.carousels.many': '{n} каруселей',
  'review.stats.groupsCarousels': '{groups} · {carousels}', // prd 3.22.6.2
  'review.groups': 'Дни поездки',
  'review.group.nav': 'День {n} · {title}',
  'review.group.empty': 'Мало хороших кадров для карусели', // prd 3.22.6.3
  'review.group.photos': 'Фото за день: {n}', // prd 3.22.6.3, 6.10: photos only
  'review.format': 'Формат', // prd 3.22.3
  'review.format.4:5': '4:5',
  'review.format.3:4': '3:4',
  'review.format.1:1': '1:1',
  'review.format.original': 'Без обрезки',
  'review.format.originalHint': 'Instagram покажет все слайды в пропорциях первого', // prd 3.22.3
  'review.row.slides.one': '{n} слайд',
  'review.row.slides.few': '{n} слайда',
  'review.row.slides.many': '{n} слайдов',
  'review.row.edit': 'Изменить', // prd 3.22.6.4
  'review.row.done': 'Готово',
  'review.row.save': 'Сохранить', // prd 3.22.7.1
  'review.row.saveLabel': 'Сохранить «{title}»',
  'review.row.notSaved': 'Не сохраняется', // prd 3.22.6.8
  'review.row.number': 'Номер публикации {n}',
  'review.row.handle': 'Перетащить, чтобы изменить порядок публикации', // prd 3.22.6.6
  'review.row.handleHint': 'Alt + ↑ или ↓ — переместить внутри дня',
  'review.row.moved': '«{title}»: место {n} из {total}',
  'review.row.moveRefused': 'Карусель можно переместить только внутри своего дня',
  'review.strip.remove': 'Убрать кадр {n} из карусели', // prd 3.22.13.3
  'review.strip.removed': 'Кадр убран',
  'review.strip.undo': 'Вернуть',
  'review.strip.moved': 'Кадр {n} из {k}', // prd 3.22.13.4
  'review.strip.moveHint': 'Перетащите или нажмите Alt + ← или →, чтобы переставить кадр',
  'review.caption.label': 'Подпись к «{title}»', // prd 3.22.8.1
  'review.caption.other': 'Другой вариант',
  'review.caption.otherLabel': 'Другой вариант подписи к «{title}»',
  'review.caption.copy': 'Скопировать',
  'review.caption.copyLabel': 'Скопировать подпись к «{title}»',
  'review.caption.copied': 'Скопировано',
  'review.caption.copyFailed': 'Не удалось скопировать',
  'review.editor.label': 'Редактор карусели «{title}»',
  'review.suspects.group': 'Возможно, документы: {n}',
  'tripName.format': '{place}, {months}', // prd 3.22.7.4
  'tripName.fallback': 'Поездка',
  'month.0': 'январь',
  'month.1': 'февраль',
  'month.2': 'март',
  'month.3': 'апрель',
  'month.4': 'май',
  'month.5': 'июнь',
  'month.6': 'июль',
  'month.7': 'август',
  'month.8': 'сентябрь',
  'month.9': 'октябрь',
  'month.10': 'ноябрь',
  'month.11': 'декабрь',

  // --- Design foundation (T56, prd 3.22) ---
  'theme.toDark': 'Тёмная тема',
  'theme.toLight': 'Светлая тема',
  'stepper.dec': 'Меньше',
  'stepper.inc': 'Больше',
  'dialog.close': 'Закрыть',
} as const satisfies Record<string, string>;

/** A dictionary key. */
export type MessageKey = keyof typeof ru;

/** Values substituted for `{name}` placeholders. */
export type MessageParams = Readonly<Record<string, string | number>>;

/** Returns the Russian string for `key` with `{name}` placeholders filled from `params`. */
export function t(key: MessageKey, params?: MessageParams): string {
  const text: string = ru[key];
  if (params === undefined) return text;
  return text.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = params[name];
    return value === undefined ? match : String(value);
  });
}

/** Russian plural category of an integer count (cardinal rules: 1 / 2–4 / 5–20, by last digits). */
export type PluralForm = 'one' | 'few' | 'many';

/** Plural category of `n` (integer ≥ 0): 1, 21 → one; 2–4, 22–24 → few; 0, 5–20, 11–14 → many. */
export function pluralForm(n: number): PluralForm {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return 'one';
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'few';
  return 'many';
}

/** Key prefixes that have all three plural variants (`<prefix>.one|few|many`). */
export type PluralKey = {
  [K in MessageKey]: K extends `${infer P}.one`
    ? `${P}.few` extends MessageKey
      ? `${P}.many` extends MessageKey
        ? P
        : never
      : never
    : never;
}[MessageKey];

/** {@link t} of the plural variant of `prefix` for `n`; `{n}` is filled with `n`. */
export function tPlural(prefix: PluralKey, n: number, params?: MessageParams): string {
  return t(`${prefix}.${pluralForm(n)}`, { n, ...params });
}

/** Dictionary key of a look (prd 2.1). */
export function lookKey(look: Look): MessageKey {
  return `look.${look}`;
}

function hasKey(key: string): key is MessageKey {
  return Object.hasOwn(ru, key);
}

function detail(error: AppError, name: string): string | undefined {
  const value = error.details?.[name];
  return value === undefined || value === null ? undefined : String(value);
}

function exportReasonText(error: AppError): string {
  const key = `export.reason.${detail(error, 'reason') ?? 'unknown'}`;
  return t(hasKey(key) ? key : 'export.reason.unknown');
}

/**
 * User-facing text of an error (prd §4): the code's message, the variant chosen by the details
 * (faces model, storage reason, export reason), the analysable count N of `E_TOO_MANY_FILES`.
 * The `E_INTERNAL` error id is not included — see {@link errorIdText}.
 */
export function errorText(error: AppError): string {
  switch (error.code) {
    case 'E_TOO_MANY_FILES':
      return t('error.E_TOO_MANY_FILES', { n: detail(error, 'total') ?? '?' });
    case 'E_MODEL_LOAD_FAILED': {
      const kind = modelKindOf(error);
      if (kind === 'identity') return t('error.E_MODEL_LOAD_FAILED.identity'); // prd 3.16.3
      return kind === 'faces'
        ? t('error.E_MODEL_LOAD_FAILED.faces')
        : t('error.E_MODEL_LOAD_FAILED');
    }
    case 'E_STORAGE_QUOTA': {
      const key = `error.E_STORAGE_QUOTA.${detail(error, 'reason') ?? ''}`;
      return t(hasKey(key) ? key : 'error.E_STORAGE_QUOTA');
    }
    case 'E_EXPORT_FAILED':
      return t('error.E_EXPORT_FAILED', { reason: exportReasonText(error) });
    default:
      return t(`error.${error.code}` as const);
  }
}

/** «Код ошибки: …» for errors that carry `details.errorId` (prd §4: E_INTERNAL), else null. */
export function errorIdText(error: AppError): string | null {
  const id = detail(error, 'errorId');
  return id === undefined ? null : t('error.id', { id });
}
export const clipSelection = {
  keep: 'Запомнить фрагмент на время сессии',
  remove: 'Сбросить сохранённый фрагмент',
};
