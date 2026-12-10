# TSK-003. Отчёт Developer

**Статус** — `IN_REVIEW`. Реализация и обязательные проверки выполнены, ветка отправлена, создан черновой PR. Merge и deployment не выполнялись.

- Ветка: `feature/tsk-003`, база — принятый `main` `1050225aa3566a687820e7cc1518797a0eea6fc0` (локальный `main` и `origin/main` совпали до правок и после `git fetch`).
- Проверенный SHA: `7871f898d0458ddf24770654a7434e7450781d8b` (код, тесты и документы задачи). Коммит с этим отчётом и ссылкой на PR содержит только служебный документ.
- Блокеров нет. Выхода за Allowed paths, новых пакетов и изменений `package-lock.json` нет.

## Что сделано

- `src/import/` — независимая от Worker логика импорта:
  - `csv.ts` — CSV UTF-8 с BOM, запятая или точка с запятой по строке заголовков, кавычки и завершающие пустые колонки; строгая проверка заголовков `Ф.И.О.` и `Дата`;
  - `normalize.ts` — Unicode NFKC, регистр и пробелы для сравнения; «е» и «ё» различаются;
  - `rows.ts` — 2 или 3 части ФИО, дата строго `ДД.ММ` или пустая ячейка, `29.02` допустима; используются `isValidBirthDate` и `MAX_NAME_LENGTH` из правил TSK-002;
  - `classify.ts` — точное сопоставление с активными и архивными карточками по ФИО и дню/месяцу, дубли внутри файла, спорные строки без даты;
  - `plan.ts` — предварительный план без записи в базу и стабильные ID строк из SHA-256 входа и номера строки;
  - `apply.ts` — явное применение с проверкой формата плана, SHA-256 входа и выбранной базы, перепроверкой коллизий, продолжением после частичного выполнения и условной правкой по версии;
  - `report.ts` — отчёт по номерам строк со статусами, причинами и внутренними ID карточек; ФИО и даты в план, отчёт и журнал не попадают;
  - `store.ts` — интерфейс хранилища поверх D1-адаптера.
- `src/db/athlete-import.ts` — параметризованные чтение активных и архивных карточек, создание с внутренним ID (`ON CONFLICT (id) DO NOTHING`) и правка только имени, отчества и даты по ожидаемой версии. Фото, внешний ID, активность и дата создания не изменяются.
- `scripts/import/registry.ts` — локальный CLI `plan` и `apply`; используются `getPlatformProxy` с отключёнными remote bindings и `--persist-to`, совпадающий с `wrangler d1 ... --local --persist-to`. Сеть, Telegram и удалённая D1 не используются. Коды завершения: `0` успех, `2` ошибка аргументов или CSV, `3` несовпадение плана/входа/базы, `4` остались блокирующие строки.
- `scripts/import/ts-runtime.mjs`, `ts-loader.mjs` — локальный resolve-хук, чтобы Node выполнял `.ts` без новых зависимостей.
- `tests/import-csv.spec.ts`, `tests/import-plan.spec.ts`, `tests/import-apply.spec.ts`, `tests/fixtures/import/data.ts` — синтетические проверки K1–K5 на локальной D1 через тот же адаптер.
- `README.md` — команды локального импорта, коды завершения и хранение артефактов в игнорируемом `imports/`.
- В тот же PR включены подготовленные Lead `PRODUCT.md`, `ARCHITECTURE.md`, `BACKLOG.md`, `tasks/TSK-003/TASK.md` без самостоятельных правок.

## Фактические проверки

Все команды выполнены в `/Users/user/IdeaProjects/mudracing_bot` на проверенном HEAD, кроме предварительного `npm ci`. Рабочий CSV получен контролируемым экспортом листа «Спортсмены» утверждённого `imports/tsk-003-test.xlsx`; SHA-256 этого CSV — `53121283f74f2caaada6ae98eb9cdc1fa1bbc498f23c1dba6df650b40a3585de`. Файл остаётся в игнорируемом `imports/`.

1. `npm ci --prefer-offline` — код 0. npm 11 предупредил, что install scripts `esbuild`, `workerd`, `fsevents` не запускались; `typecheck`, Vitest и Wrangler после установки работают.
2. `npm run typecheck` — код 0.
3. `npm test -- 'tests/import'` — 3 файла, 38 тестов, все прошли.
4. `npm test` — 13 файлов, 162 теста, все прошли (TSK-001 и TSK-002 не регрессировали).
5. Чистая локальная D1 `imports/final/state`:
   - `npx wrangler d1 migrations apply DB --local --persist-to imports/final/state` — обе миграции применены;
   - `npm run import:registry -- plan --input imports/registry.csv --plan imports/final/plan.json --persist-to imports/final/state --report imports/final/plan-report.json` — код 0, три строки в статусе «к созданию», в базе 0 карточек;
   - `npm run import:registry -- apply --input imports/registry.csv --plan imports/final/plan.json --persist-to imports/final/state --report imports/final/apply-report.json` — код 0, создано 3 карточки; `COUNT(*) = 3`, сумма версий 3, сумма активных 3, без фото 3;
   - повторный `plan` того же файла — 0 к созданию, 3 «без изменений»; повторный `apply` исходного плана — 3 «уже выполнено планом», `COUNT(*) = 3`.
6. Частичное применение `imports/verify/state`: после удаления одной созданной карточки (`COUNT(*) = 2`) повторный `apply` исходного плана дал 2 «уже выполнено планом» и 1 «создано»; `COUNT(*) = 3`, сумма версий 3.
7. Ранее созданная архивная карточка `imports/verify4/state` с фото `synthetic-seed-photo`, версией 1 и `is_active = 0`: `plan` — 1 «без изменений» + 2 «к созданию»; `apply` создал 2 карточки. Итог `COUNT(*) = 3`, у архивной карточки сохранились ID, фото, версия 1 и `is_active = 0`.
8. Сохранение фото `imports/verify/state`: после установки `photo_file_id = synthetic-photo-manual` повторные `plan` и `apply` дали 3 «без изменений»; фото, версия 1 и `is_active = 1` не изменились.
9. Коды завершения CLI: неверные заголовки — 2; `apply` с другим `--persist-to` — 3; `apply` с другим входом при том же плане — 3; строка без даты без подтверждения — 0 при `plan` и 4 при `apply`. Подтверждение строки без даты и явная актуализация по `athleteId` и `expectedVersion`, включая конфликт версии и архивную цель, проверены автотестами на локальной D1.
10. `git check-ignore --no-index imports/registry.xlsx imports/plan.json imports/report.json` — все три пути игнорируются.
11. `git diff --check main...HEAD` — код 0. `git diff --name-only main...HEAD` содержит только документы Lead и другие Allowed paths; список сверен перед коммитом по `git diff --cached --name-status`.

## Ограничения

- Импорт только локальный: прямое чтение XLSX, удалённая D1, Telegram-загрузка и deployment вне задачи. CSV готовится экспортом листа Excel.
- Строка без даты всегда требует подтверждения оператора; подтверждение действует только на ту ситуацию, которую он видел в плане. Новая спорная ситуация при применении блокирует строку до пересмотра.
- Явная актуализация выполняется только для активной карточки: архивную сначала восстанавливают, как в TSK-002. Массовое обновление без подтверждённого плана не поддерживается.
- CLI требует Node.js 22.12+ и использует `--experimental-strip-types` с локальным resolve-хуком; новых зависимостей нет.

## PR

Черновой PR в `main`: [PR #3](https://github.com/levchenkodenis63/mudracing_bot/pull/3). Ветка `feature/tsk-003` отправлена, база — принятый `main`. Merge и deployment не выполнялись.
