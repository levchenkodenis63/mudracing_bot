import type { TelegramCallbackQuery } from './update';
import { findBotUser } from '../db/users';

/**
 * Проверка контекста callback: автор, личный чат исходного сообщения,
 * его привязка к этому автору и известность действия.
 * Бизнес-действия появятся в следующих задачах; здесь проверяется только допуск.
 */

export type CallbackDeniedReason =
  | 'author_missing'
  | 'context_missing'
  | 'not_private_chat'
  | 'author_mismatch'
  | 'unknown_action'
  | 'user_inactive'
  | 'chat_not_bound';

export type CallbackContext =
  | { allowed: true; action: string }
  | { allowed: false; reason: CallbackDeniedReason };

/**
 * Известные действия интерфейса реестра (TSK-004). Формат `callback_data`:
 * `действие[:аргумент[:аргумент]]`, строчные латинские буквы, цифры, `_`, `-` и `:`.
 * Аргументы: смещение списка, внутренний ID карточки, 8-символьный токен сессии, код поля.
 * Имена и другие персональные данные в `callback_data` не передаются.
 */
export const KNOWN_CALLBACK_ACTIONS: ReadonlySet<string> = new Set<string>([
  'menu',
  'ls',
  'np',
  'sr',
  'sp',
  'ad',
  'bd',
  'st',
  'ca',
  'ed',
  'ef',
  'ph',
  'sk',
  'sv',
  'cn',
  'cp',
  'cx',
]);

const CALLBACK_DATA_PATTERN = /^[a-z0-9_:-]{1,64}$/;

/** callback_data ограничен 1–64 байтами; используется только короткий технический идентификатор. */
export function normalizeCallbackAction(data: string | null): string | null {
  if (typeof data !== 'string' || data.length === 0) {
    return null;
  }
  if (new TextEncoder().encode(data).byteLength > 64) {
    return null;
  }
  const normalized = data.trim();
  return CALLBACK_DATA_PATTERN.test(normalized) ? normalized : null;
}

export interface CallbackContextOptions {
  /** Набор известных действий; в тестах подменяется синтетическим. */
  actions?: ReadonlySet<string>;
}

export async function evaluateCallbackContext(
  db: D1Database,
  query: TelegramCallbackQuery,
  options: CallbackContextOptions = {},
): Promise<CallbackContext> {
  const actions = options.actions ?? KNOWN_CALLBACK_ACTIONS;
  const author = query.author;
  if (author === null || author.isBot) {
    return { allowed: false, reason: 'author_missing' };
  }

  const chat = query.messageChat;
  if (chat === null) {
    return { allowed: false, reason: 'context_missing' };
  }
  if (chat.type !== 'private') {
    return { allowed: false, reason: 'not_private_chat' };
  }
  if (chat.id !== author.id) {
    return { allowed: false, reason: 'author_mismatch' };
  }

  const user = await findBotUser(db, author.id);
  if (user === null || user.is_active !== 1) {
    return { allowed: false, reason: 'user_inactive' };
  }
  if (user.private_chat_id === null || user.private_chat_id !== chat.id) {
    return { allowed: false, reason: 'chat_not_bound' };
  }

  const action = normalizeCallbackAction(query.data);
  if (action === null || !actions.has(action.split(':')[0] ?? '')) {
    return { allowed: false, reason: 'unknown_action' };
  }

  return { allowed: true, action };
}

export type CallbackCommand =
  | { type: 'menu' }
  | { type: 'list'; offset: number }
  | { type: 'no_photo'; offset: number }
  | { type: 'search' }
  | { type: 'search_page'; token: string; offset: number }
  | { type: 'add' }
  | { type: 'birthdays' }
  | { type: 'stats' }
  | { type: 'card'; id: string }
  | { type: 'edit'; id: string }
  | { type: 'edit_field'; token: string; field: EditField }
  | { type: 'photo'; id: string }
  | { type: 'skip'; token: string }
  | { type: 'save'; token: string }
  | { type: 'cancel' }
  | { type: 'confirm_photo'; token: string }
  | { type: 'confirm_clear_date'; token: string };

export type EditField = 'l' | 'f' | 'm' | 'd' | 'x';

const ID_PATTERN = /^[a-z0-9-]{1,40}$/;
const TOKEN_PATTERN = /^[a-f0-9]{8}$/;
const OFFSET_PATTERN = /^[0-9]{1,6}$/;

/** Разбор `callback_data` в команду. Искажённое значение даёт `null`. */
export function parseCallbackData(data: string | null): CallbackCommand | null {
  const normalized = normalizeCallbackAction(data);
  if (normalized === null) {
    return null;
  }
  const [head, a, b, ...rest] = normalized.split(':');
  if (rest.length > 0) {
    return null;
  }
  const none = a === undefined;
  const offset = (value: string | undefined): number | null =>
    value !== undefined && OFFSET_PATTERN.test(value) ? Number(value) : null;
  const token = (value: string | undefined): string | null =>
    value !== undefined && TOKEN_PATTERN.test(value) ? value : null;
  const id = (value: string | undefined): string | null =>
    value !== undefined && ID_PATTERN.test(value) ? value : null;

  switch (head) {
    case 'menu':
    case 'sr':
    case 'ad':
    case 'bd':
    case 'st':
    case 'cn':
      if (!none) return null;
      return {
        type: { menu: 'menu', sr: 'search', ad: 'add', bd: 'birthdays', st: 'stats', cn: 'cancel' }[
          head
        ] as 'menu',
      } as CallbackCommand;
    case 'ls':
    case 'np': {
      const value = offset(a);
      return value === null || b !== undefined
        ? null
        : { type: head === 'ls' ? 'list' : 'no_photo', offset: value };
    }
    case 'sp': {
      const t = token(a);
      const value = offset(b);
      return t === null || value === null ? null : { type: 'search_page', token: t, offset: value };
    }
    case 'ca':
    case 'ed':
    case 'ph': {
      const value = id(a);
      if (value === null || b !== undefined) return null;
      return { type: { ca: 'card', ed: 'edit', ph: 'photo' }[head] as 'card', id: value };
    }
    case 'ef': {
      const t = token(a);
      if (t === null || (b !== 'l' && b !== 'f' && b !== 'm' && b !== 'd' && b !== 'x')) {
        return null;
      }
      return { type: 'edit_field', token: t, field: b };
    }
    case 'sk':
    case 'sv':
    case 'cp':
    case 'cx': {
      const t = token(a);
      if (t === null || b !== undefined) return null;
      return {
        type: {
          sk: 'skip',
          sv: 'save',
          cp: 'confirm_photo',
          cx: 'confirm_clear_date',
        }[head] as 'skip',
        token: t,
      };
    }
    default:
      return null;
  }
}
