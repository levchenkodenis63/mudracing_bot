# TSK-001. Отчёт Developer

**Статус** — READY FOR FINAL REVIEW (повторный). Замечания Primary Review и регрессия Final Review закрыты в том же PR. Merge и deployment не выполнялись.
**Ветка** — `feature/tsk-001`, база `c32975a600d29e6274eec4cf30972ce0a12288e4`.
**Проверенный на Primary Review HEAD** — `350fbbfff7d85d84cb7c9ddca217489f6506d214`.
**Проверенный на Final Review HEAD** — `4bba68cf13d46cb9fcddf180b7f34302c44d5061`.
**Проверенный SHA реализации после доработки** — `840a44a7c83f5e065cdf5c05d4f93eed45e6656f`.
**Pull request** — [#1](https://github.com/levchenkodenis63/mudracing_bot/pull/1), черновик, база `main`.

> Исходная версия первой итерации — `2222a93a39fe1dedb94a1b48e0bc9389835a1354`, версия после Primary Review — `6d1142c492cf154ba68051851adda68f7ce49dcc`. Разделы «Доработка после Primary Review» и «Доработка после Final Review» в конце отчёта описывают закрытие замечаний.

## Preflight Developer

- Рабочее дерево до правок: изменён только `BACKLOG.md` (передача Lead), не отслеживались `tasks/TSK-001/TASK.md` и `tasks/TSK-001/.DS_Store`; существовали незакоммиченные `.idea/` и `.DS_Store`. `.idea/` не изменялась и не удалялась.
- Текущая ветка — `feature/tsk-001`, HEAD — `c32975a`. После `git fetch` удалённый `main`, локальный `main` и `origin/main` совпали на `c32975a600d29e6274eec4cf30972ce0a12288e4`; расхождения базы и более нового `main` нет.
- Чтение зависимостей: `AGENTS.md`, строка TSK-001 в `BACKLOG.md`, «Данные», «Webhook и конкурентные операции» и «Безопасность» в `ARCHITECTURE.md`, «Окружения» в `DEPLOYMENT.md`, A01, A02, A11, A14 в `ACCEPTANCE.md`, тексты `BOT_SPEC.md`.
- Среда: Node.js 24.22.2, npm 11.21.0, Wrangler 4.172.1, Vitest 4.1.12, TypeScript 5.9.3, `@cloudflare/vitest-plugin` 1.11.1. Минимальная версия Node.js зафиксирована как `>=22.12.0`.

## Что сделано по критериям

| ID | Реализация |
| --- | --- |
| K1 | `.gitignore`, `package.json` + `package-lock.json`, `tsconfig.json`, `wrangler.jsonc` с binding `DB`, `vitest.config.ts`, `.dev.vars.example` только с синтетическими значениями. Игнорируются `.idea/`, `.DS_Store`, `.dev.vars*` (кроме шаблона), `.wrangler/`, `node_modules/`, локальные `*.sqlite*`, `imports/`, `data/`, логи и артефакты. Команды и версии добавлены в `README.md` |
| K2 | Маршрут только `POST /telegram/webhook` (иначе 405/404). Секрет `X-Telegram-Bot-Api-Secret-Token` сверяется за постоянное время до доступа к телу. Отсутствующая или некорректная конфигурация → 503. Тело читается потоком с ограничением фактического размера (`MAX_UPDATE_BYTES` = 64 КиБ, `413`), проверяются JSON, `update_id`, типы полей, поддерживаемые события. Неверный секрет, невалидное тело и неверные типы не создают записей D1 и не вызывают Telegram |
| K3 | `/start` привязывает `private_chat_id` только активному `message.from.id` из `bot_users` в личном чате, где автор совпадает с чатом. Подписка (`is_subscribed`) не изменяется. Неизвестный, отключённый сотрудник и ввод без надёжного автора получают нейтральный отказ из `BOT_SPEC.md` или не получают ответа; группа привязку не создаёт. Telegram ID хранится как `TEXT`, значения шире 32 бит сохраняются точно |
| K4 | `evaluateCallbackContext` проверяет автора, личный чат исходного сообщения, совпадение автора с чатом, активность и привязанный чат, известность `callback_data` (1–64 байта, технический алфавит). Набор известных действий в TSK-001 пуст, поэтому выполняется только `answerCallbackQuery` без текста и URL |
| K5 | Регистрация `update_id` (`INSERT … ON CONFLICT DO NOTHING`) и условная привязка выполняются одним `DB.batch()`; изменение делает только запрос, чей `owner_token` зафиксирован, а активность сотрудника проверяется в том же `UPDATE`. Повтор не даёт второй смены состояния и второй штатной отправки. Ошибка `batch()` до фиксации → 500, после фиксации ответ Telegram выполняется отдельно и его сбой не повторяет изменение. Очистка `processed_updates` старше 7 дней ограничена 50 записями за запуск и выполняется на каждом 128-м `update_id` |
| K6 | Все SQL-запросы параметризованы. Логи содержат только `{"event":"telegram_webhook","outcome":"<код>"}`. Ответы — только `{ok}` и фиксированный код ошибки. Клиент Bot API не возвращает URL с токеном. Тесты на синтетических данных с подменой Bot API, без обращений в Telegram и удалённую D1 |

Схема: `bot_users` (`user_id` PK, `is_active`, `is_subscribed`, `private_chat_id`, `created_at`, `updated_at`) и `processed_updates` (`update_id` PK, `owner_token`, `outcome`, `created_at`) с индексом по `created_at`. Обе таблицы `STRICT`, проверки `is_active`/`is_subscribed` ограничены значениями 0 и 1.

## Изменённые пути

| Путь | Содержание |
| --- | --- |
| `.gitignore`, `.dev.vars.example`, `package.json`, `package-lock.json`, `tsconfig.json`, `wrangler.jsonc`, `vitest.config.ts` | Каркас и конфигурация |
| `migrations/0001_bot_access.sql` | Начальная миграция доступа и дедупликации |
| `src/index.ts` | Маршрутизация Worker |
| `src/bot/types.ts`, `log.ts`, `security.ts`, `update.ts`, `telegram.ts`, `callback.ts`, `webhook.ts` | Реализация webhook, валидация, авторизация, клиент Bot API |
| `src/db/users.ts`, `src/db/updates.ts` | Параметризованные операции D1 |
| `tests/setup.ts`, `env.d.ts`, `helpers.ts`, `smoke.spec.ts`, `telegram-client.spec.ts`, `security.spec.ts`, `updates-retention.spec.ts`, `webhook-start.spec.ts`, `webhook-callback.spec.ts`, `webhook-dedupe.spec.ts`, `webhook-security.spec.ts` | 72 теста K1–K6 |
| `README.md` | Только локальные команды и используемые версии |
| `BACKLOG.md`, `tasks/TSK-001/TASK.md` | Документы Lead, включены без самостоятельных правок |

## Обязательные проверки

Все команды выполнялись в `/Users/user/IdeaProjects/mudracing_bot`.

1. `npm ci` — успешно, exit 0. Затем `npm run typecheck` (`tsc --noEmit`) — успешно, exit 0. `npm test` — **8 файлов, 72 теста, все пройдены**: `smoke` 2, `telegram-client` 8, `security` 7, `webhook-callback` 16, `webhook-security` 15, `webhook-start` 10, `updates-retention` 5, `webhook-dedupe` 9.
2. Чистая локальная D1: `rm -rf .wrangler`, затем `npx wrangler d1 migrations apply DB --local` — «4 commands executed successfully», миграция `0001_bot_access.sql` в статусе применённой. Повторный запуск той же команды — «No migrations to apply!», схема не меняется. `npx wrangler d1 migrations list DB --local` — новых миграций нет.
3. `npm run dev` — Worker поднялся на `http://localhost:8787` с локальной D1 и `.dev.vars`. Фактические ответы локального маршрута: POST с неверным секретом → `401`; POST без заголовка секрета → `401`; POST с верным секретом и неподдерживаемым событием → `200 {"ok":true}`; GET на маршрут → `405`; POST на посторонний путь → `404`. В логе `wrangler dev` вхождений токена и секрета — 0. Успешный `/start` на живом маршруте не отправлялся: он проверен интеграционным тестом с подменённым Bot API и настоящей локальной D1, чтобы не обращаться к Telegram.
4. Интеграционные сценарии K2–K6 с настоящей локальной D1 и подменённым Bot API: неверный и отсутствующий секрет, отсутствующая конфигурация, невалидный JSON, неверные типы, превышение размера, неподдерживаемое событие, привязка по `/start` (успех, неизвестный, отключённый, группа, без автора, ID шире 32 бит, повтор), контекст callback (7 отказов и допуск с синтетическим набором действий), гонка одинакового `update_id`, последовательный повтор, независимые ID в обратном порядке, чужой `owner_token`, отказ D1 до commit (`500`), сбой Telegram после commit (`200`, без повторного изменения), тайм-аут и сетевая ошибка Bot API, очистка старше окна с ограничением порции, отсутствие секретов, токена, ID и текстов в логах и ответах, попытки инъекции через `chat.id` и `callback_data`.
5. Перед коммитом проверен состав staged-файлов: 32 пути, все в пределах Allowed paths; `.idea/`, `.DS_Store`, `.dev.vars`, `.wrangler/`, `node_modules/` не добавлены. После коммита `git diff --check main...HEAD` — без замечаний, exit 0; `git diff --name-only main...HEAD` — те же 32 пути, расхождений с Allowed paths нет.

Пропущенных обязательных проверок нет. Тесты по живому Telegram и удалённой D1 в задачу не входят.

## Ограничения и заметки

- Очистка `processed_updates` встроена в поток webhook без отдельного планировщика: порция не более 50 записей старше 7 дней на каждом 128-м `update_id`. Перенос на `scheduled` относится к задаче с планировщиком.
- Запись итога в `processed_updates.outcome` выполняется после фиксации основной транзакции и не влияет на ответ Telegram; при её сбое остаётся `pending`.
- Привязка не переносит существующий `private_chat_id` на другой чат: условие `private_chat_id IS NULL OR private_chat_id = ?` защищает адрес от подмены. В личном чате Telegram эти значения совпадают.
- В таблице `README.md` раздел «Состояние проекта» по-прежнему говорит, что в каталоге только документация. Правка этого утверждения не входит в разрешённый объём `README.md` (только локальные команды и версии); вопрос передаётся Lead.
- Локальный `.dev.vars` и каталог `.wrangler/` созданы для проверок и игнорируются Git. `.idea/` сохранена без изменений.
- Merge, deployment и настройка webhook у Telegram не выполнялись.

## Проверенное состояние

- Первая итерация: реализация `2222a93a39fe1dedb94a1b48e0bc9389835a1354`, отчёт `350fbbfff7d85d84cb7c9ddca217489f6506d214`. Проверена на Primary Review.
- Текущая итерация: реализация после доработки `6d1142c492cf154ba68051851adda68f7ce49dcc`, этот отчёт — отдельный коммит в том же PR [#1](https://github.com/levchenkodenis63/mudracing_bot/pull/1). Актуальный HEAD ветки указан в описании PR и в `git log`.
- Статус — READY FOR FINAL REVIEW.

## Доработка после Primary Review

Проверенный ревьюером HEAD — `350fbbfff7d85d84cb7c9ddca217489f6506d214`. До правок рабочее дерево содержало только неотслеживаемый `tasks/TSK-001/REVIEW.md` (файл ревьюеров, не изменялся и не коммитился), ветка `feature/tsk-001`, локальный HEAD совпал с HEAD PR, `main` остался на `c32975a`. Все четыре замечания закрыты в том же PR и в Allowed paths.

### Замечание 1 (P2, K2–K4). Неверные типы `message.text` и `from.is_bot`

- `src/bot/update.ts`: `parseAuthor` отклоняет присутствующее поле `is_bot` небулевого типа вместо трактовки как `false`; `parseMessage` через `parseOptionalText` отклоняет присутствующий `text` нестрокового типа. Отсутствие `text` и отсутствие `from` по-прежнему допустимы: сообщение без текста обрабатывается как `ignored_event`, сообщение без автора — как `ignored_chat` без ответа.
- `tests/webhook-security.spec.ts`: новый блок «K2-K4. Неверные типы полей обработки отклоняются до записи». Пять вариантов `message.text` (число, `null`, объект, массив, булево) и четыре варианта `from.is_bot` (строка, число, `null`, объект) через HTTP-вход Worker. В каждом случае проверяются `400`, ноль записей в `processed_updates`, отсутствие привязки `private_chat_id` и ноль вызовов Bot API. Отдельные тесты подтверждают неверный тип `callback_query.from.is_bot` (`400`), сохранение обработки сообщения без текста и без автора и нейтральный отказ неизвестному сотруднику без изменения allowlist.
- Результат: на прежней реализации `text: 42` давал `200` и запись `update_id`, а `is_bot: "false"` приводил к привязке чата.

### Замечание 2 (P2, K1, A14). `.env` мог попасть в Git

- `.gitignore`: добавлены правила `.env`, `.env.*` и исключение `!.env.example`; правила `.dev.vars` и `!.dev.vars.example` сохранены.
- Проверено командой `git check-ignore -v --no-index .env .env.local .env.production` — все три пути игнорируются (`.gitignore:16` для `.env`, `.gitignore:17` для вариантов). `git check-ignore -q --no-index .dev.vars.example` — путь не игнорируется и остаётся доступным для коммита; `.dev.vars` игнорируется.

### Замечание 3 (P2, K4–K5, A11). Сбой проверки контекста callback давал повтор без проверки

- `src/bot/webhook.ts`: в `handleCallback` проверка контекста (`evaluateCallbackContext`) перенесена до регистрации `update_id`. Временный сбой чтения allowlist больше не оставляет маркер `pending`: Worker возвращает `500`, запись отсутствует, повтор снова проходит проверку контекста. Дедупликация сохранена — при зафиксированной регистрации повтор идёт по ветке дубликата и получает только техническое `answerCallbackQuery` без текста.
- `tests/webhook-callback.spec.ts`: блок «K4-K5. Временный сбой проверки контекста callback». Синтетическая D1 (`flakyAllowlistDb`) делегирует настоящей локальной D1 и один раз бросает ошибку на чтении `FROM bot_users`. Первая попытка — `500`, ноль записей в `processed_updates`, ноль вызовов Bot API. Повтор того же update через HTTP-вход — `200`, одна запись с итогом `callback_denied`, одно техническое подтверждение без текста, данные не раскрыты. Третий одинаковый callback не создаёт новую запись и снова отвечает только техническим подтверждением.

### Замечание 4 (P3, K5, обязательная проверка № 3). Откат после ошибки второй операции реального `batch()`

- `tests/webhook-dedupe.spec.ts`: новый тест «откатывает регистрацию, если вторая операция реального batch() завершилась ошибкой» через HTTP-вход Worker и настоящую локальную D1. Перед запросом создаётся триггер `synthetic_bind_failure` на `UPDATE bot_users`, который вызывает `RAISE(ABORT)`. Тогда в реальном `DB.batch()` первая операция (регистрация `update_id`) выполняется, а вторая (привязка чата) падает на уровне SQL. Проверено: `500`, отсутствие маркера `processed_updates`, отсутствие привязки и ноль вызовов Bot API. После `DROP TRIGGER` тот же update повторяется: `200`, одна привязка, ровно один `sendMessage`, одна запись с итогом `bound`; третий повтор снова не создаёт запись и не отправляет ответ.
- Прежний тест с подменённым `batch()` сохранён как проверка обработки исключения до начала SQL.

### Проверки доработки

Выполнены в `/Users/user/IdeaProjects/mudracing_bot` на синтетических данных с локальной D1 и подменой Bot API.

| Команда | Фактический результат |
| --- | --- |
| `npm ci` | успешно, exit 0 |
| `npm run typecheck` | успешно, exit 0 |
| `npm test` | 8 файлов, **87 тестов, все пройдены** (было 72): `smoke` 2, `telegram-client` 8, `security` 7, `updates-retention` 5, `webhook-callback` 18, `webhook-start` 10, `webhook-dedupe` 10, `webhook-security` 27 |
| `rm -rf .wrangler` + `npx wrangler d1 migrations apply DB --local` | «4 commands executed successfully», миграция применена к чистой локальной D1 |
| Повторный `npx wrangler d1 migrations apply DB --local` | «No migrations to apply!», схема не меняется |
| `npm run dev` + `curl` | неверный секрет → `401`; верный секрет и `message.text: 42` → `400`; верный секрет и сообщение с фото без `text` → `200`; в логе Wrangler вхождений синтетического токена и секрета — 0 |
| `git check-ignore --no-index` | `.env`, `.env.local`, `.env.production` игнорируются; `.dev.vars.example` не игнорируется |
| `git diff --check main...HEAD` | замечаний нет, exit 0 |
| `git diff --name-only main...HEAD` | 33 пути, все в пределах Allowed paths; новых файлов доработка не добавляет |

Пропущенных обязательных проверок нет. Живой бот, удалённая D1 и deployment в задачу не входят.

## Доработка после Final Review

Проверенный ревьюером HEAD — `4bba68cf13d46cb9fcddf180b7f34302c44d5061`. До правок рабочее дерево содержало только неотслеживаемый `tasks/TSK-001/REVIEW.md` (файл ревьюеров, не изменялся и не коммитился), ветка `feature/tsk-001`, локальный HEAD совпал с HEAD PR, `main` остался на `c32975a`. Замечание P2 закрыто в том же PR и в Allowed paths. Три замечания Primary Review остаются исправленными: изменения `src/bot/update.ts`, `.gitignore` и тесты не откатывались.

### Замечание P2 (K4–K5, A11). Повтор уже обработанного callback зависел от чтения allowlist

- `src/bot/webhook.ts`: `handleCallback` выстраивает порядок так, чтобы обе ситуации были корректны.
  1. Сначала читается только техническая запись `processed_updates` новым параметризованным запросом `findProcessedUpdate`. Если запись есть и её итог не `pending`, обработка уже завершена: отправляется только техническое `answerCallbackQuery` без текста и URL и возвращается `2xx`. Список доступа не читается, защищённые операции не повторяются.
  2. Затем выполняется `evaluateCallbackContext`. Сбой чтения списка доступа по-прежнему возвращает `5xx`, запись не создаётся, вызовов Bot API нет.
  3. Регистрация update и итог (`callback_ack`/`callback_denied`) фиксируются одной транзакцией `DB.batch()`: `INSERT … ON CONFLICT DO NOTHING`, завершение собственной строки по `owner_token` при `outcome = 'pending'` и завершение записи, оставшейся `pending` после прерванной попытки. Победитель определяется по числу изменённых строк; проигравшая параллельная попытка получает только техническое подтверждение.
- `src/db/updates.ts`: добавлены параметризованные `COMPLETE_OWNED_UPDATE_SQL`, `COMPLETE_PENDING_UPDATE_SQL`, `FIND_UPDATE_SQL` и функции `findProcessedUpdate`, `completeOwnedUpdateStatement`, `completePendingUpdateStatement`. Побочный эффект: запись больше не остаётся навсегда в `pending`, если попытка прервалась после регистрации.
- `tests/webhook-callback.spec.ts`:
  - новый регрессионный HTTP-тест `повтор уже обработанного callback не читает список доступа при его недоступности`: callback успешно обрабатывается через HTTP-вход Worker и локальную D1, затем моделируется отказ только таблицы `bot_users`. Повтор того же update возвращает `2xx`, отправляет ровно одно техническое подтверждение без текста и `url`, список доступа не читается ни разу (счётчик обращений равен нулю), запись `processed_updates` не изменилась и осталась одна, привязка чата не тронута;
  - новый тест `прерванная попытка с маркером pending завершается повтором`: запись с итогом `pending` и чужим `owner_token` доводится до `callback_denied` одним техническим подтверждением;
  - сохранены тесты сбоя первого чтения: `5xx`, ноль записей, ноль вызовов Bot API, затем повтор после восстановления проходит проверку контекста, завершает обработку и сохраняет дедупликацию.

### Проверка на прежней версии обработчика

Временное возвращение `src/bot/webhook.ts` к версии из `4bba68c` (через `git stash` с последующим восстановлением) при новых тестах дало два падения:

```
FAIL tests/webhook-callback.spec.ts > повтор уже обработанного callback не читает список доступа при его недоступности
AssertionError: expected 500 to be 200
FAIL tests/webhook-callback.spec.ts > прерванная попытка с маркером pending завершается повтором
AssertionError: expected 'pending' to be 'callback_denied'
```

Это воспроизводит регрессию, указанную в Final Review. После восстановления исправления оба теста проходят. Рабочий файл сверен с резервной копией — расхождений нет.

### Проверки доработки

Выполнены в `/Users/user/IdeaProjects/mudracing_bot` на синтетических данных с локальной D1 и подменой Bot API.

| Команда | Фактический результат |
| --- | --- |
| `npm ci` | успешно, exit 0 (чистая установка после `rm -rf node_modules`) |
| `npm run typecheck` | успешно, exit 0 |
| `npm test` | 8 файлов, **89 тестов, все пройдены** (было 87): `smoke` 2, `telegram-client` 8, `security` 7, `updates-retention` 5, `webhook-callback` 20, `webhook-start` 10, `webhook-dedupe` 10, `webhook-security` 27 |
| `rm -rf .wrangler` + `npx wrangler d1 migrations apply DB --local` | «4 commands executed successfully», миграция применена к чистой локальной D1 |
| Повторный `npx wrangler d1 migrations apply DB --local` | «No migrations to apply!», схема не меняется |
| `npm run dev` + `curl` | неверный секрет → `401`; callback с верным секретом → `200`; повтор того же `update_id` → `200`; в локальной D1 осталась одна запись `update_id=21, outcome=callback_denied`; вхождений синтетического токена и секрета в логе Wrangler — 0 |
| `git check-ignore --no-index` | `.env`, `.env.local`, `.env.production` игнорируются; `.dev.vars.example` не игнорируется |
| `git diff --check main...HEAD` | замечаний нет, exit 0 |
| `git diff --name-only main...HEAD` | 33 пути, все в пределах Allowed paths; новых файлов доработка не добавляет, `REVIEW.md` не отслеживается |

Пропущенных обязательных проверок нет. Живой бот, удалённая D1 и deployment в задачу не входят.

### Проверенное состояние после Final Review

- Реализация после доработки: `840a44a7c83f5e065cdf5c05d4f93eed45e6656f`.
- Этот раздел отчёта добавлен отдельным коммитом в том же PR [#1](https://github.com/levchenkodenis63/mudracing_bot/pull/1); актуальный HEAD ветки указан в описании PR и в `git log`.
- Статус — READY FOR FINAL REVIEW (повторный).
