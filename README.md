# reels-maker

**Trip Pack** — загрузи всю поездку целиком, получи готовый контент: без дублей и брака, разложено по главам (дни/места),
готовые карусели (MVP-1) и рилсы (MVP-2). Всё обрабатывается прямо в браузере, файлы никуда не уходят.

## Документация

| Что | Где |
|---|---|
| Roadmap, решения, идеи | [docs/roadmap.md](docs/roadmap.md) |
| Скилы и агенты Claude Code, процесс разработки | [docs/ai-workflow.md](docs/ai-workflow.md) |
| Требования Фазы 0 + MVP-1 | [.claude/tasks/prd.md](.claude/tasks/prd.md) |
| Черновик MVP-2 (рилсы) | [.claude/tasks/prd-reels-draft.md](.claude/tasks/prd-reels-draft.md) |
| Архитектура и план | [.claude/tasks/planning.md](.claude/tasks/planning.md) |
| Задачи и статусы | [.claude/tasks/tasks.md](.claude/tasks/tasks.md), отчёт: `.claude/tasks/report.html` |

## Запуск

Требования: Node.js ≥ 22.12 (проверено на 24.x) и pnpm 10 (версия зафиксирована в `packageManager` в `package.json`).

pnpm проще всего получить через Corepack (идёт вместе с Node.js):

```bash
corepack enable pnpm        # может потребовать прав администратора
# или без установки: npx pnpm@10.34.9 <команда>
```

Команды (из корня репозитория):

```bash
pnpm i                      # установить зависимости
pnpm dev                    # dev-сервер веб-приложения (http://localhost:5173, заголовки COOP/COEP включены)
pnpm build                  # production-сборка (apps/web/dist)
pnpm lint                   # ESLint, ноль предупреждений, включая правила границ пакетов
pnpm typecheck              # tsc по всем пакетам
pnpm test                   # unit-тесты (Vitest) по всем пакетам
pnpm --filter @trip-pack/core test   # тесты одного пакета
pnpm e2e                    # Playwright (нужно один раз: pnpm exec playwright install chromium)
pnpm format                 # Prettier
```

Структура: `apps/web` — UI; `packages/core` — чистая логика на TS (без DOM); `packages/*-web` — браузерные
модули (медиа, анализ, рендер, экспорт); `packages/assets` — данные. Подробнее — в `.claude/CLAUDE.md`.
