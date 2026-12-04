# AI workflow: скилы и агенты проекта

В проекте настроены собственные скилы и агенты Claude Code (в `.claude/`). Глобальные Java/Unity-правила здесь
не действуют — проект на TypeScript. Ниже — что есть, когда использовать и как вызывать.

## Состав

| Тип | Имя | Файл | Что делает | Когда |
|---|---|---|---|---|
| Скил | `reels-feature` | `.claude/skills/reels-feature/SKILL.md` | Оркестратор полного цикла: требования → prd/planning/tasks → реализация волнами → ревью → отчёт → коммиты | Новая фича, «реализуй», «продолжай», «следующая волна» |
| Скил | `reels-conventions` | `.claude/skills/reels-conventions/SKILL.md` | Правила кода: границы пакетов, чистота `core`, ошибки (`AppError`/`ErrorCode`), ресурсы, лицензии, тесты, коммиты | Перед любым написанием/ревью кода |
| Скил | `reels-media-pipeline` | `.claude/skills/reels-media-pipeline/SKILL.md` | Знания по медиа: большие наборы фото, EXIF/GPS, HEIC, миниатюры, экспорт ZIP/в папку, IndexedDB, эмбеддинги; WebCodecs, mediabunny, VideoFrame, поворот, VFR, HDR, WebGL/LUT, AAC, аудио, ML в воркерах, чек-лист ошибок | Код в `media-web`, `analysis-web`, `render-web`, `export-web`, `audio-web`, `spikes/` |
| Агент | `reels-developer` | `.claude/agents/reels-developer.md` | Реализует одну задачу по спеке, гоняет lint/typecheck/test, отчитывается с покрытием PRD | Задачи волны (независимые — параллельно) и правки после ревью |
| Агент | `reels-code-reviewer` | `.claude/agents/reels-code-reviewer.md` | Ревью кода (без тестов): матрица соответствия PRD, архитектура, утечки, производительность, лицензии. Только читает | После реализации, до ревью тестов |
| Агент | `reels-test-reviewer` | `.claude/agents/reels-test-reviewer.md` | Ревью тестов: покрытие правил PRD и кодов ошибок, детерминизм, ≥ 90% для `core`. Только читает | Только после APPROVED от code-reviewer |

Контекст проекта, который Claude читает в каждой сессии: `.claude/CLAUDE.md` (раздел «AI Assistant Rules» — таблица маршрутизации).

## Процесс (reels-feature)

```
Требования → prd.md → planning.md → tasks.md + report-data.js
   → подтверждение плана пользователем
   → Волна N:  статус in_progress (50%)
               reels-developer × K (параллельно, если файлы не пересекаются)
               статус in_review (90%)
               reels-code-reviewer ──(CHANGES)──► reels-developer ──► повтор (≤ 3)
                     │ APPROVED
               reels-test-reviewer ──(CHANGES)──► reels-developer ──► повтор только test-review (≤ 3)
                     │ APPROVED
               статус done (100%) → коммит на задачу
   → следующая волна (с учётом «шлюзов», напр. после Фазы 0)
   → завершение: report-data.js done, CLAUDE.md и roadmap обновлены
```

Правила: без подтверждённого плана не кодим; задача `done` только после двух APPROVED; `tasks.md` и
`report-data.js` меняются всегда вместе; мелкие задачи (≤ ~30 строк) основная сессия может делать сама, но через те же ревью.

## Как пользоваться (фразы для Claude)

| Хочу | Пишу |
|---|---|
| Продолжить реализацию с текущего места | «продолжай» / «следующая волна» |
| Начать новую фазу из roadmap | «реализуй фазу 2 из roadmap» (будет новый prd/planning/tasks и подтверждение) |
| Сделать одну задачу | «сделай T7» |
| Отревьюить текущие изменения | «прогони reels-code-reviewer по изменениям» |
| Проверить тесты | «прогони reels-test-reviewer по T12» |
| Посмотреть прогресс | открыть `.claude/tasks/report.html` в браузере |

## Где что лежит

| Что | Где |
|---|---|
| Требования Фазы 0 + MVP-1 (пакет поездки → карусели) | `.claude/tasks/prd.md` |
| Черновик требований MVP-2 (рилсы) | `.claude/tasks/prd-reels-draft.md` |
| Архитектура, библиотеки, граф задач, волны | `.claude/tasks/planning.md` |
| Задачи и статусы | `.claude/tasks/tasks.md` |
| Визуальный отчёт | `.claude/tasks/report.html` + `report-data.js` |
| Будущие фазы и идеи | `docs/roadmap.md` |
| Результаты спайков | `docs/spikes/*.md` (после T2, T3) |

## Как менять

- Правила кода → правка `reels-conventions` (агенты читают его при каждом запуске — изменения применяются сразу).
- Новый факт о браузерах/кодеках (из спайков или багов) → дописать в `reels-media-pipeline`.
- Модель агентов: поле `model:` во frontmatter (`inherit` = как в основной сессии; можно `sonnet` для экономии).
- Новые/изменённые агенты подхватываются при старте сессии Claude Code.
