/** Сравнение секретов и ограниченное чтение тела запроса. */

/**
 * Сравнение строк за постоянное время: длина и содержимое не раскрываются через ранний выход.
 */
export function timingSafeEqual(left: string, right: string): boolean {
  const length = Math.max(left.length, right.length);
  let diff = left.length === right.length ? 0 : 1;
  for (let index = 0; index < length; index += 1) {
    diff |= (left.charCodeAt(index) || 0) ^ (right.charCodeAt(index) || 0);
  }
  return diff === 0;
}

export type LimitedBodyResult =
  | { status: 'ok'; bytes: Uint8Array }
  | { status: 'too_large' }
  | { status: 'unreadable' };

/**
 * Читает тело потоком и прекращает чтение при превышении лимита.
 * Ограничивается фактический размер, а не только заголовок Content-Length.
 */
export async function readLimitedBody(
  request: Request,
  maxBytes: number,
): Promise<LimitedBodyResult> {
  const declared = request.headers.get('content-length');
  if (declared !== null) {
    const declaredLength = Number(declared);
    if (!Number.isFinite(declaredLength) || declaredLength < 0) {
      return { status: 'unreadable' };
    }
    if (declaredLength > maxBytes) {
      return { status: 'too_large' };
    }
  }

  if (!request.body) {
    return { status: 'ok', bytes: new Uint8Array(0) };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) {
        break;
      }
      total += chunk.value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return { status: 'too_large' };
      }
      chunks.push(chunk.value);
    }
  } catch {
    return { status: 'unreadable' };
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { status: 'ok', bytes };
}

/** Допустимый секрет Telegram: 1–256 символов из разрешённого алфавита. */
export function isWellFormedWebhookSecret(value: string | undefined): value is string {
  if (typeof value !== 'string' || value.length < 1 || value.length > 256) {
    return false;
  }
  return /^[A-Za-z0-9_-]+$/.test(value);
}

/** Токен бота вида `<bot_id>:<secret>`; значение в лог и ответы не попадает. */
export function isWellFormedBotToken(value: string | undefined): value is string {
  if (typeof value !== 'string' || value.length < 8 || value.length > 256) {
    return false;
  }
  return /^[0-9]{1,20}:[A-Za-z0-9_-]+$/.test(value);
}
