/**
 * Исход одного вызова Telegram для журнала отправок TSK-005.
 *
 * Явный отказ 4xx и 429 — `failed`: повтор в тот же день допустим, но не больше трёх попыток.
 * Отказ 403 значит, что бот заблокирован: попытки сразу исчерпаны, повтора нет.
 * Тайм-аут, сеть, 5xx и неразборчивый ответ — `uncertain`: лучше потерять уведомление,
 * чем отправить дубль.
 */
import type { TelegramResult } from '../bot/telegram';
import { MAX_DELIVERY_ATTEMPTS } from '../db/deliveries';
import type { DeliveryState } from '../db/deliveries';

export interface DeliveryOutcome {
  state: DeliveryState;
  /** Безопасный код исхода: без имён, Telegram ID и `file_id`. */
  code: string;
  /** Значение попыток, если исход закрывает день досрочно. */
  attemptsOverride?: number;
}

export function classifyTelegramResult(result: TelegramResult): DeliveryOutcome {
  if (result.ok) {
    return { state: 'sent', code: 'sent' };
  }
  switch (result.code) {
    case 'http_error': {
      const { status } = result;
      if (status === 403) {
        return {
          state: 'failed',
          code: 'forbidden',
          attemptsOverride: MAX_DELIVERY_ATTEMPTS,
        };
      }
      if (status === 429) {
        return { state: 'failed', code: 'rate_limited' };
      }
      if (status >= 400 && status < 500) {
        return { state: 'failed', code: 'rejected' };
      }
      return { state: 'uncertain', code: 'server_error' };
    }
    case 'timeout':
      return { state: 'uncertain', code: 'timeout' };
    case 'network':
      return { state: 'uncertain', code: 'network' };
    default:
      return { state: 'uncertain', code: 'api_error' };
  }
}
