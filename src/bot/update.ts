/**
 * Разбор и проверка формы Telegram update.
 * Все идентификаторы приводятся к десятичной строке без числовых преобразований,
 * чтобы значения шире 32 бит не теряли точность.
 */

const MAX_IDENTIFIER_DIGITS = 20;
const IDENTIFIER_PATTERN = /^-?[0-9]{1,20}$/;

/** Тип идентификатора определяет допустимый знак: чаты в Telegram бывают отрицательными. */
export type IdentifierKind = 'user' | 'chat' | 'update';

/**
 * Десятичный идентификатор приводится к строке без числовых преобразований.
 * Значения шире 32 бит и отрицательные ID чатов сохраняются точно.
 */
export function parseTelegramId(value: unknown, kind: IdentifierKind): string | null {
  let normalized: string;

  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) {
      return null;
    }
    normalized = String(value);
  } else if (typeof value === 'string') {
    if (!IDENTIFIER_PATTERN.test(value)) {
      return null;
    }
    const negative = value.startsWith('-');
    const digits = (negative ? value.slice(1) : value).replace(/^0+(?=\d)/, '');
    if (digits.length > MAX_IDENTIFIER_DIGITS) {
      return null;
    }
    normalized = negative ? `-${digits}` : digits;
  } else {
    return null;
  }

  const negative = normalized.startsWith('-');
  const digits = negative ? normalized.slice(1) : normalized;

  if (digits === '0') {
    return kind === 'update' && !negative ? '0' : null;
  }
  if (negative && kind !== 'chat') {
    return null;
  }
  return normalized;
}

export type ChatType = 'private' | 'group' | 'supergroup' | 'channel';

export interface TelegramChat {
  id: string;
  type: ChatType;
}

export interface TelegramAuthor {
  id: string;
  isBot: boolean;
}

const CHAT_TYPES: readonly ChatType[] = ['private', 'group', 'supergroup', 'channel'];

export function parseChat(value: unknown): TelegramChat | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const id = parseTelegramId(record.id, 'chat');
  const type = record.type;
  if (id === null || typeof type !== 'string') {
    return null;
  }
  if (!CHAT_TYPES.includes(type as ChatType)) {
    return null;
  }
  return { id, type: type as ChatType };
}

/**
 * Поле `is_bot` объявлено Telegram булевым и определяет проверку автора,
 * поэтому неверный тип отклоняется, а не трактуется как `false`.
 */
export function parseAuthor(value: unknown): TelegramAuthor | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const id = parseTelegramId(record.id, 'user');
  if (id === null) {
    return null;
  }
  if (record.is_bot !== undefined && typeof record.is_bot !== 'boolean') {
    return null;
  }
  return { id, isBot: record.is_bot === true };
}

export interface TelegramMessage {
  chat: TelegramChat;
  author: TelegramAuthor | null;
  text: string | null;
  /** `photo`: Telegram-фото, `other`: документ и прочие вложения, `null`: вложений нет. */
  attachment: 'photo' | 'other' | null;
  /** `file_id` самого крупного размера фото. */
  photoFileId: string | null;
  /** Сообщение входит в альбом. */
  inMediaGroup: boolean;
}

const OTHER_ATTACHMENT_FIELDS = [
  'document',
  'video',
  'audio',
  'voice',
  'animation',
  'sticker',
  'video_note',
] as const;

/** Самый крупный размер фото: по площади, затем по размеру файла. Неверная форма даёт null. */
function parsePhotoSizes(value: unknown): string | null {
  if (!Array.isArray(value) || value.length === 0) {
    return null;
  }
  let best: { fileId: string; area: number; size: number } | null = null;
  for (const item of value) {
    if (typeof item !== 'object' || item === null) {
      return null;
    }
    const record = item as Record<string, unknown>;
    const fileId = record.file_id;
    if (typeof fileId !== 'string' || fileId.length === 0) {
      return null;
    }
    const width = typeof record.width === 'number' ? record.width : 0;
    const height = typeof record.height === 'number' ? record.height : 0;
    const size = typeof record.file_size === 'number' ? record.file_size : 0;
    const area = width * height;
    if (best === null || area > best.area || (area === best.area && size >= best.size)) {
      best = { fileId, area, size };
    }
  }
  return best === null ? null : best.fileId;
}

export function parseMessage(value: unknown): TelegramMessage | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const chat = parseChat(record.chat);
  if (chat === null) {
    return null;
  }
  const author = record.from === undefined ? null : parseAuthor(record.from);
  if (record.from !== undefined && author === null) {
    return null;
  }
  const text = parseOptionalText(record.text);
  if (text === undefined) {
    return null;
  }
  let photoFileId: string | null = null;
  let attachment: TelegramMessage['attachment'] = null;
  if (record.photo !== undefined) {
    photoFileId = parsePhotoSizes(record.photo);
    attachment = photoFileId === null ? 'other' : 'photo';
  }
  if (attachment === null && OTHER_ATTACHMENT_FIELDS.some((field) => record[field] !== undefined)) {
    attachment = 'other';
  }
  const inMediaGroup = record.media_group_id !== undefined;
  return { chat, author, text, attachment, photoFileId, inMediaGroup };
}

/**
 * Поле `text` необязательно, но если оно присутствует, то должно быть строкой.
 * Отсутствие текста допустимо (фото, документ, служебное сообщение).
 */
function parseOptionalText(value: unknown): string | null | undefined {
  if (value === undefined) {
    return null;
  }
  return typeof value === 'string' ? value : undefined;
}

export interface TelegramCallbackQuery {
  id: string;
  author: TelegramAuthor | null;
  messageChat: TelegramChat | null;
  data: string | null;
}

export function parseCallbackQuery(value: unknown): TelegramCallbackQuery | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const id = typeof record.id === 'string' && record.id.length > 0 ? record.id : null;
  if (id === null) {
    return null;
  }
  const author = record.from === undefined ? null : parseAuthor(record.from);
  if (record.from !== undefined && author === null) {
    return null;
  }
  let messageChat: TelegramChat | null = null;
  if (record.message !== undefined) {
    if (typeof record.message !== 'object' || record.message === null) {
      return null;
    }
    const message = record.message as Record<string, unknown>;
    messageChat = message.chat === undefined ? null : parseChat(message.chat);
    if (message.chat !== undefined && messageChat === null) {
      return null;
    }
  }
  const data = record.data === undefined ? null : record.data;
  if (data !== null && typeof data !== 'string') {
    return null;
  }
  return { id, author, messageChat, data: data as string | null };
}

/** Команда /start с необязательным упоминанием бота или параметром. */
export function isStartCommand(text: string | null): boolean {
  if (typeof text !== 'string') {
    return false;
  }
  return /^\/start(?:@[A-Za-z][A-Za-z0-9_]{2,}|\s.*)?$/.test(text.trim());
}

export interface TelegramUpdate {
  updateId: string;
  message: TelegramMessage | null;
  callbackQuery: TelegramCallbackQuery | null;
}

export type UpdateParseResult =
  | { status: 'ok'; update: TelegramUpdate }
  | { status: 'unsupported_event' }
  | { status: 'invalid' };

export function parseUpdate(body: unknown): UpdateParseResult {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return { status: 'invalid' };
  }
  const record = body as Record<string, unknown>;
  const updateId = parseTelegramId(record.update_id, 'update');
  if (updateId === null) {
    return { status: 'invalid' };
  }

  const hasMessage = record.message !== undefined;
  const hasCallback = record.callback_query !== undefined;
  if (!hasMessage && !hasCallback) {
    return { status: 'unsupported_event' };
  }

  let message: TelegramMessage | null = null;
  if (hasMessage) {
    message = parseMessage(record.message);
    if (message === null) {
      return { status: 'invalid' };
    }
  }

  let callbackQuery: TelegramCallbackQuery | null = null;
  if (hasCallback) {
    callbackQuery = parseCallbackQuery(record.callback_query);
    if (callbackQuery === null) {
      return { status: 'invalid' };
    }
  }

  return { status: 'ok', update: { updateId, message, callbackQuery } };
}

/** Привязка возможна только в личном чате, где автором сообщения выступает владелец чата. */
export function resolvePrivateChatAuthor(
  message: TelegramMessage,
): { userId: string; chatId: string } | null {
  if (message.chat.type !== 'private') {
    return null;
  }
  const author = message.author;
  if (author === null || author.isBot) {
    return null;
  }
  if (author.id !== message.chat.id) {
    return null;
  }
  return { userId: author.id, chatId: message.chat.id };
}
