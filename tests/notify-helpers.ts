import { env } from 'cloudflare:test';
import { createAthlete } from '../src/athletes';
import type { Athlete, CreateAthleteInput } from '../src/athletes';
import { createTelegramClient } from '../src/bot/telegram';
import type { TelegramClient } from '../src/bot/telegram';
import type { Env } from '../src/bot/types';

/**
 * Помощники тестов рассылки TSK-005.
 * Все данные синтетические: время задаётся аргументом, Bot API подменяется,
 * база — локальная D1 тестового окружения.
 */

const TOKEN = '000000:synthetic-test-token';

/** `Europe/Moscow` — UTC+3 без перехода на летнее время, поэтому местный час = UTC+3. */
export function localTime(localIso: string): Date {
  return new Date(`${localIso}+03:00`);
}

/**
 * Окружение тика: D1 теста, пояс Москвы и фиктивный токен.
 * `NOTIFICATIONS_PAUSED` по умолчанию отсутствует.
 */
export function tickEnv(overrides: Partial<Env> = {}): Env {
  const base = {
    DB: env.DB,
    APP_TIMEZONE: 'Europe/Moscow',
    TELEGRAM_BOT_TOKEN: TOKEN,
  };
  return { ...base, ...overrides };
}

export interface StubApiCall {
  method: string;
  payload: Record<string, unknown>;
}

export interface StubApiReply {
  status?: number;
  body?: unknown;
  /** Сетевой сбой вместо ответа. */
  throwNetwork?: boolean;
  /** Ответа нет до истечения тайм-аута клиента: проверка исхода `timeout`. */
  hang?: boolean;
}

export interface StubApi {
  client: TelegramClient;
  calls: StubApiCall[];
  methods: () => string[];
}

/**
 * Клиент настоящего `createTelegramClient` с подменённым `fetchImpl`:
 * проверяется и разбор ответа Bot API, и полезная нагрузка запросов.
 */
export function stubApi(
  reply: (call: StubApiCall) => StubApiReply = () => ({ body: { ok: true } }),
): StubApi {
  const calls: StubApiCall[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const rawUrl =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const path = new URL(rawUrl).pathname;
    const method = path.slice(path.lastIndexOf('/') + 1);
    const payload: Record<string, unknown> =
      typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    const call: StubApiCall = { method, payload };
    calls.push(call);

    const result = reply(call);
    if (result.throwNetwork === true) {
      throw new TypeError('synthetic network failure');
    }
    if (result.hang === true) {
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      });
    }
    return new Response(JSON.stringify(result.body ?? { ok: true }), {
      status: result.status ?? 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;

  return {
    client: createTelegramClient({ token: TOKEN, fetchImpl, timeoutMs: 50 }),
    calls,
    methods: () => calls.map((call) => call.method),
  };
}

/** Синтетическая карточка через сервис, чтобы инварианты схемы соблюдались. */
export async function seedAthlete(input: {
  firstName?: string;
  lastName: string;
  birthDate?: string | null;
  photoFileId?: string | undefined;
  isActive?: boolean;
}): Promise<Athlete> {
  const create: CreateAthleteInput = {
    firstName: input.firstName ?? 'Александр',
    lastName: input.lastName,
    birthDate: input.birthDate ?? null,
  };
  const created = await createAthlete(env.DB, create);
  if (!created.ok) {
    throw new Error(`не удалось создать карточку: ${JSON.stringify(created.error)}`);
  }
  if (input.photoFileId !== undefined) {
    await env.DB.prepare('UPDATE athletes SET photo_file_id = ? WHERE id = ?')
      .bind(input.photoFileId, created.athlete.id)
      .run();
  }
  if (input.isActive === false) {
    await env.DB.prepare('UPDATE athletes SET is_active = 0 WHERE id = ?')
      .bind(created.athlete.id)
      .run();
  }
  return created.athlete;
}

/** Получатель с привязанным личным чатом; подписка и доступ включаются явно. */
export async function seedRecipient(input: {
  userId: string;
  chatId?: string | undefined;
  isActive?: boolean;
  isSubscribed?: boolean;
  withChat?: boolean;
}): Promise<void> {
  const now = '2026-12-10T00:00:00.000Z';
  await env.DB.prepare(
    `INSERT INTO bot_users (user_id, is_active, is_subscribed, private_chat_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      input.userId,
      input.isActive === false ? 0 : 1,
      input.isSubscribed === false ? 0 : 1,
      input.withChat === false ? null : (input.chatId ?? input.userId),
      now,
      now,
    )
    .run();
}

/** Строки журнала по получателю: проверка исходов и числа попыток. */
export async function readDeliveries(): Promise<
  Array<{
    recipient_user_id: string;
    kind: string;
    athlete_id: string;
    send_date: string;
    state: string;
    attempts: number;
    outcome: string | null;
  }>
> {
  const result = await env.DB.prepare(
    `SELECT recipient_user_id, kind, athlete_id, send_date, state, attempts, outcome
       FROM notification_deliveries
      ORDER BY recipient_user_id, kind, athlete_id`,
  ).all<{
    recipient_user_id: string;
    kind: string;
    athlete_id: string;
    send_date: string;
    state: string;
    attempts: number;
    outcome: string | null;
  }>();
  return result.results ?? [];
}

/** Очистка карточек: остальные таблицы чистит общий setup. */
export async function clearAthletes(): Promise<void> {
  await env.DB.prepare('DELETE FROM athletes').run();
}

/** Полная очистка внутри одного теста: журнал, карточки и получатели. */
export async function resetNotifyData(): Promise<void> {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM notification_deliveries'),
    env.DB.prepare('DELETE FROM athletes'),
    env.DB.prepare('DELETE FROM bot_users'),
  ]);
}

/**
 * Обёртка D1, считающая фактические обращения к базе.
 * Нужна, чтобы сверить счётчики тика с реальным числом вызовов.
 */
export function countingDb(inner: D1Database): { db: D1Database; count: () => number } {
  let count = 0;

  const wrapStatement = (statement: D1PreparedStatement): D1PreparedStatement =>
    new Proxy(statement, {
      get(target, prop, receiver) {
        if (prop === 'bind') {
          return (...args: unknown[]): D1PreparedStatement =>
            wrapStatement(
              (target.bind as (...values: unknown[]) => D1PreparedStatement).apply(target, args),
            );
        }
        if (prop === 'run' || prop === 'all' || prop === 'first' || prop === 'raw') {
          return (...args: unknown[]): unknown => {
            count += 1;
            return (target[prop] as (...values: unknown[]) => unknown).apply(target, args);
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });

  const db = new Proxy(inner, {
    get(target, prop, receiver) {
      if (prop === 'prepare') {
        return (sql: string): D1PreparedStatement => wrapStatement(target.prepare(sql));
      }
      if (prop === 'batch') {
        return (statements: D1PreparedStatement[]): Promise<unknown[]> => {
          count += 1;
          return target.batch(statements);
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  });

  return { db, count: () => count };
}

/** База, любое обращение к которой считается нарушением: для проверки паузы. */
export function forbiddenDb(): D1Database {
  return new Proxy({} as D1Database, {
    get() {
      throw new Error('D1 не должен вызываться');
    },
  });
}
