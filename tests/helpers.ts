import { env, SELF } from 'cloudflare:test';

/**
 * Общие помощники интеграционных тестов.
 * Все данные синтетические: тесты не обращаются к Telegram и удалённой D1.
 */

export const WEBHOOK_URL = 'https://bot.test/telegram/webhook';
export const SECRET = 'synthetic_test_webhook_secret';
export const SECRET_HEADER = 'X-Telegram-Bot-Api-Secret-Token';

export interface TelegramCall {
  method: string;
  payload: Record<string, unknown> | null;
}

export interface TelegramStub {
  calls: TelegramCall[];
  methods: () => string[];
  restore: () => void;
}

export interface TelegramStubResponse {
  status?: number;
  body?: unknown;
  networkError?: boolean;
  delayMs?: number;
}

/**
 * Подмена исходящего fetch: Worker и тест выполняются в одном изоляте,
 * поэтому глобальная подмена перехватывает обращения к Bot API.
 */
export function stubTelegram(
  respond: (call: TelegramCall) => TelegramStubResponse = () => ({ body: { ok: true } }),
): TelegramStub {
  const calls: TelegramCall[] = [];
  const original = globalThis.fetch;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const rawUrl =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const path = new URL(rawUrl).pathname;
    const method = path.slice(path.lastIndexOf('/') + 1);
    let payload: Record<string, unknown> | null = null;
    if (typeof init?.body === 'string') {
      payload = JSON.parse(init.body) as Record<string, unknown>;
    }
    const call: TelegramCall = { method, payload };
    calls.push(call);

    const result = respond(call);
    if (result.delayMs !== undefined) {
      await new Promise((resolve) => setTimeout(resolve, result.delayMs));
    }
    if (result.networkError === true) {
      throw new TypeError('synthetic network failure');
    }
    return new Response(JSON.stringify(result.body ?? { ok: true }), {
      status: result.status ?? 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;

  return {
    calls,
    methods: () => calls.map((call) => call.method),
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

export interface PostOptions {
  secret?: string | null;
  contentType?: string;
}

/** Вход в Worker через HTTP-маршрут (SELF), а не через подменённый глобальный fetch. */
export async function postUpdate(update: unknown, options: PostOptions = {}): Promise<Response> {
  return postRaw(JSON.stringify(update), options);
}

export async function postRaw(body: string, options: PostOptions = {}): Promise<Response> {
  const headers: Record<string, string> = {
    'content-type': options.contentType ?? 'application/json',
  };
  const secret = options.secret === undefined ? SECRET : options.secret;
  if (secret !== null) {
    headers[SECRET_HEADER] = secret;
  }
  return SELF.fetch(WEBHOOK_URL, { method: 'POST', headers, body });
}

export interface SeedUserOptions {
  userId: string;
  isActive?: boolean;
  isSubscribed?: boolean;
  privateChatId?: string | null;
  createdAt?: string;
}

export async function seedUser(options: SeedUserOptions): Promise<void> {
  const now = options.createdAt ?? new Date().toISOString();
  await env.DB.prepare(
    `INSERT INTO bot_users (user_id, is_active, is_subscribed, private_chat_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      options.userId,
      options.isActive === false ? 0 : 1,
      options.isSubscribed === true ? 1 : 0,
      options.privateChatId ?? null,
      now,
      now,
    )
    .run();
}

export interface UserRow {
  user_id: string;
  is_active: number;
  is_subscribed: number;
  private_chat_id: string | null;
  updated_at: string;
}

export async function readUser(userId: string): Promise<UserRow | null> {
  return env.DB.prepare(
    'SELECT user_id, is_active, is_subscribed, private_chat_id, updated_at FROM bot_users WHERE user_id = ?',
  )
    .bind(userId)
    .first<UserRow>();
}

export async function setUserActive(userId: string, isActive: boolean): Promise<void> {
  await env.DB.prepare('UPDATE bot_users SET is_active = ? WHERE user_id = ?')
    .bind(isActive ? 1 : 0, userId)
    .run();
}

export async function insertProcessedUpdate(input: {
  updateId: string;
  ownerToken: string;
  outcome?: string;
  createdAt: string;
}): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO processed_updates (update_id, owner_token, outcome, created_at)
     VALUES (?, ?, ?, ?)`,
  )
    .bind(input.updateId, input.ownerToken, input.outcome ?? 'bound', input.createdAt)
    .run();
}

export function isoDaysAgo(days: number): string {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
}

export async function countRows(table: 'bot_users' | 'processed_updates'): Promise<number> {
  const row = await env.DB.prepare(`SELECT COUNT(*) AS total FROM ${table}`).first<{
    total: number;
  }>();
  return row?.total ?? 0;
}

export async function readUpdate(updateId: string): Promise<{
  update_id: string;
  owner_token: string;
  outcome: string;
  created_at: string;
} | null> {
  return env.DB.prepare(
    'SELECT update_id, owner_token, outcome, created_at FROM processed_updates WHERE update_id = ?',
  )
    .bind(updateId)
    .first();
}

export interface StartUpdateOptions {
  updateId: number | string;
  userId: number | string;
  chatId?: number | string;
  chatType?: string;
  text?: string;
  from?: boolean;
}

export function privateStartUpdate(options: StartUpdateOptions): Record<string, unknown> {
  const chatId = options.chatId ?? options.userId;
  return {
    update_id: Number(options.updateId),
    message: {
      message_id: 101,
      date: 1765364400,
      chat: { id: Number(chatId), type: options.chatType ?? 'private' },
      from:
        options.from === false
          ? undefined
          : { id: Number(options.userId), is_bot: false, first_name: 'Синтетик' },
      text: options.text ?? '/start',
    },
  };
}

export interface CallbackUpdateOptions {
  updateId: number | string;
  userId: number | string;
  chatId?: number | string;
  chatType?: string;
  data?: string;
  from?: boolean;
}

export function callbackUpdate(options: CallbackUpdateOptions): Record<string, unknown> {
  const chatId = options.chatId ?? options.userId;
  return {
    update_id: Number(options.updateId),
    callback_query: {
      id: `synthetic-callback-${String(options.updateId)}`,
      from:
        options.from === false
          ? undefined
          : { id: Number(options.userId), is_bot: false, first_name: 'Синтетик' },
      message: {
        message_id: 202,
        date: 1765364400,
        chat: { id: Number(chatId), type: options.chatType ?? 'private' },
      },
      data: options.data ?? 'open_card',
    },
  };
}
