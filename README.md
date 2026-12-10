# RaceBirthday Bot

Telegram-бот для сотрудников автоспортивного комитета. Напоминает о днях рождения спортсменов, помогает пополнять базу фотографий и в день рождения присылает данные для ручной публикации поздравления.

**Состояние проекта** — TSK-001 принята и влита в `main`. Доступны локальный каркас Worker, миграция D1 для доступа и дедупликации, защищённый Telegram webhook, привязка личного чата через `/start` и тесты. Очередь разработки ведётся в [BACKLOG.md](BACKLOG.md), продуктовые решения — в [PRODUCT.md](PRODUCT.md).

## Стек

TypeScript, Cloudflare Workers, D1, Cron Triggers, Telegram Bot API через webhook, Wrangler, Vitest и GitHub. Предлагается использовать стандартные `fetch` и `scheduled` без Hono. Проект рассчитан на Workers Free и не требует VPS или постоянно включённого компьютера.

## Планируемая структура

| Путь | Назначение |
| --- | --- |
| `src/index.ts` | Входные точки Worker |
| `src/bot/` | Telegram API, авторизация, команды и диалоги |
| `src/athletes/` | Правила работы с карточками, поиск и сопоставление записей |
| `src/notifications/` | Календарь и отправка уведомлений |
| `src/db/`, `migrations/` | Запросы к D1 и версионируемые миграции |
| `scripts/` | Локальный импорт, эксплуатационные команды по мере необходимости |
| `tests/` | Синтетические фикстуры и интеграционные сценарии |
| `tasks/TSK-NNN/` | Постановка, отчёт и ревью конкретной задачи |
| `wrangler.jsonc`, `package.json`, lock-файл | Конфигурация без секретов и идентификаторов production, зависимости и команды |

Пути реестра, уведомлений и импорта добавляются по мере реализации соответствующих задач.

## Локальный запуск и проверки

Проверено в TSK-001: Node.js 24.22.2, npm 11.21.0, Wrangler 4.172.1, Vitest 4.1.12, TypeScript 5.9.3, `@cloudflare/vitest-plugin` 1.11.1. Минимальная версия Node.js — 22.12.0. Точные версии зависимостей фиксирует `package-lock.json`.

```sh
cp .dev.vars.example .dev.vars   # заменить заглушки, файл игнорируется Git
npm ci
npm run db:migrate:local
npm run dev                      # http://localhost:8787
npm run typecheck
npm test
```

Маршрут Worker — `POST /telegram/webhook`. Секрет передаётся заголовком `X-Telegram-Bot-Api-Secret-Token` и сверяется до чтения тела. Локальная проверка отклонения:

```sh
curl -i -X POST http://localhost:8787/telegram/webhook \
  -H 'content-type: application/json' \
  -H 'X-Telegram-Bot-Api-Secret-Token: wrong_secret' \
  -d '{"update_id":1}'
```

Синтетический сотрудник добавляется и отключается в локальной D1 параметризованными запросами:

```sh
npx wrangler d1 execute DB --local --command \
  "INSERT INTO bot_users (user_id, is_active, is_subscribed, created_at, updated_at)
   VALUES ('7000000001', 1, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z')
   ON CONFLICT(user_id) DO UPDATE SET is_active = 1"
npx wrangler d1 execute DB --local --command \
  "UPDATE bot_users SET is_active = 0 WHERE user_id = '7000000001'"
```

Для локального запуска используются локальная D1, синтетические записи, фиктивные значения в игнорируемом `.dev.vars` и подмена Telegram API в тестах. Проверку с настоящим Telegram выполняют отдельным тестовым ботом по [DEPLOYMENT.md](DEPLOYMENT.md).

## Локальный импорт реестра

Импорт выполняется только локально: CLI читает экспорт листа Excel в CSV UTF-8 с колонками `Ф.И.О.` и `Дата` (`ДД.ММ` или пустая ячейка) и выбранную локальную D1. Telegram и удалённая D1 не используются.

```sh
# 1. То же состояние и обе миграции, что и у локального Wrangler
npx wrangler d1 migrations apply DB --local --persist-to imports/d1-state

# 2. Предварительный план: читает базу, пишет план и отчёт, реестр не меняет
npm run import:registry -- plan \
  --input imports/registry.csv \
  --plan imports/plan.json \
  --persist-to imports/d1-state \
  --report imports/plan-report.json

# 3. Явное применение того же плана к той же базе
npm run import:registry -- apply \
  --input imports/registry.csv \
  --plan imports/plan.json \
  --persist-to imports/d1-state \
  --report imports/apply-report.json
```

- Ключ повторной загрузки — нормализованные ФИО и `ДД.ММ`. Совпадение с активной или архивной карточкой пропускает строку и сохраняет фото, версию и активность. Повтор ключа внутри файла отмечается дублем.
- Строку без даты после проверки плана подтверждает оператор: в `imports/plan.json` в `decisions` добавляется `"<номер строки>": "create"`.
- Для актуализации карточки оператор добавляет в `updates` запись `{ "line": <строка>, "athleteId": "<ID>", "expectedVersion": <версия> }`. Фото, внешний ID и активность не меняются.
- План связан с SHA-256 входа и каталогом локальной D1. Повторное применение пропускает уже созданные строки и продолжает оставшиеся.
- Коды завершения: `0` — успех, `2` — ошибка аргументов или CSV, `3` — несовпадение плана, входа или базы, `4` — остались блокирующие строки.
- Отчёт содержит только номера строк, статусы, причины и внутренние ID карточек. Рабочие CSV, планы, отчёты и состояние D1 храните в игнорируемом `imports/` или вне репозитория.

## Документы

| Документ | Содержание |
| --- | --- |
| [PRODUCT.md](PRODUCT.md) | Требования, границы MVP и решения PO |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Модель данных, импорт, доставка, безопасность и лимиты |
| [BOT_SPEC.md](BOT_SPEC.md) | Команды, диалоги и тексты |
| [AGENTS.md](AGENTS.md) | Регламент разработки и полномочия |
| [BACKLOG.md](BACKLOG.md) | Очередь задач, зависимости, дефекты и отложенные улучшения |
| [ACCEPTANCE.md](ACCEPTANCE.md) | Приёмочные сценарии и проверка релиза |
| [DEPLOYMENT.md](DEPLOYMENT.md) | Настройка окружений, выпуск и восстановление |
| [LEAD_START.md](LEAD_START.md) | Промпт для новой сессии Technical Lead |
