/**
 * Минимальный клиент Telegram Bot API на стандартном fetch.
 * Нужны sendMessage, sendPhoto и answerCallbackQuery: тайм-аут, проверка HTTP-статуса и поля ok.
 * URL с токеном, тело update и Telegram ID в сообщения об ошибках не попадают.
 */

export type TelegramErrorCode = 'timeout' | 'network' | 'http_error' | 'api_error';

/**
 * `http_error` сообщает HTTP-статус: по нему TSK-005 отличает явный отказ 4xx и 429
 * (повтор допустим) от 403 (бот заблокирован, повтора нет) и от 5xx (исход неизвестен).
 * Логика `timeout`, `network` и `api_error` не меняется.
 */
export type TelegramResult =
  | { ok: true }
  | { ok: false; code: 'http_error'; status: number }
  | { ok: false; code: 'timeout' | 'network' | 'api_error' };

export interface InlineButton {
  text: string;
  /** Короткий технический идентификатор действия, до 64 байт. */
  data: string;
}

/** Строки inline-кнопок. */
export type InlineKeyboard = InlineButton[][];

export interface TelegramClient {
  sendMessage(input: {
    chatId: string;
    text: string;
    keyboard?: InlineKeyboard;
  }): Promise<TelegramResult>;
  sendPhoto(input: {
    chatId: string;
    photo: string;
    caption?: string;
    keyboard?: InlineKeyboard;
  }): Promise<TelegramResult>;
  answerCallbackQuery(input: { callbackQueryId: string; text?: string }): Promise<TelegramResult>;
}

/** Базовый адрес Bot API без токена. */
export const TELEGRAM_API_BASE = 'https://api.telegram.org';
export const DEFAULT_TIMEOUT_MS = 5000;

export interface TelegramClientOptions {
  token: string;
  timeoutMs?: number;
  /** Подмена исходящего fetch в тестах; по умолчанию используется глобальный fetch. */
  fetchImpl?: typeof fetch;
}

function replyMarkup(keyboard: InlineKeyboard): Record<string, unknown> {
  return {
    inline_keyboard: keyboard.map((row) =>
      row.map((button) => ({ text: button.text, callback_data: button.data })),
    ),
  };
}

export function createTelegramClient(options: TelegramClientOptions): TelegramClient {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const fetchImpl: typeof fetch =
    options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));

  async function call(method: string, payload: Record<string, unknown>): Promise<TelegramResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(`${TELEGRAM_API_BASE}/bot${options.token}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (!response.ok) {
        return { ok: false, code: 'http_error', status: response.status };
      }
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        return { ok: false, code: 'api_error' };
      }
      if (typeof body !== 'object' || body === null) {
        return { ok: false, code: 'api_error' };
      }
      if ((body as { ok?: unknown }).ok !== true) {
        return { ok: false, code: 'api_error' };
      }
      return { ok: true };
    } catch {
      return { ok: false, code: controller.signal.aborted ? 'timeout' : 'network' };
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    sendMessage(input) {
      const payload: Record<string, unknown> = { chat_id: input.chatId, text: input.text };
      if (input.keyboard !== undefined) {
        payload.reply_markup = replyMarkup(input.keyboard);
      }
      return call('sendMessage', payload);
    },
    sendPhoto(input) {
      const payload: Record<string, unknown> = { chat_id: input.chatId, photo: input.photo };
      if (input.caption !== undefined) {
        payload.caption = input.caption;
      }
      if (input.keyboard !== undefined) {
        payload.reply_markup = replyMarkup(input.keyboard);
      }
      return call('sendPhoto', payload);
    },
    answerCallbackQuery(input) {
      const payload: Record<string, unknown> = { callback_query_id: input.callbackQueryId };
      if (typeof input.text === 'string' && input.text.length > 0) {
        payload.text = input.text;
      }
      return call('answerCallbackQuery', payload);
    },
  };
}
