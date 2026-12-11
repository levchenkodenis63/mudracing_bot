/**
 * Один тик рассылки уведомлений о днях рождения (TSK-005).
 *
 * Порядок: пауза → проверка пояса → окно отправки → очистка и чтения D1 →
 * захват журнала и отправка. Каждый вызов D1 и Telegram списывается из бюджета
 * `MAX_TICK_OPERATIONS`; остаток переносится на следующий час того же дня.
 *
 * Повторный тик, досылка в другой час и параллельный запуск не создают второго
 * сообщения: ключ журнала и условный захват строки. В лог попадают только коды
 * и агрегированные счётчики.
 */
import type { Athlete } from '../athletes';
import { listAthletesWithBirthDate } from '../athletes';
import type { NotifyCode } from '../bot/log';
import { logNotifyTick } from '../bot/log';
import { createTelegramClient } from '../bot/telegram';
import type { TelegramClient, TelegramResult } from '../bot/telegram';
import type { Env } from '../bot/types';
import {
  birthdayCaption,
  birthdayKeyboard,
  birthdayText,
  notifySummaryKeyboard,
  notifySummaryText,
} from '../bot/ui';
import { isValidTimeZone, localDateOf, upcomingBirthdays } from '../calendar';
import type { DeliveryKind } from '../db/deliveries';
import { SUMMARY_ATHLETE_ID, claimDelivery, finalizeDelivery } from '../db/deliveries';
import { sweepExpiredSessions } from '../db/sessions';
import { sweepProcessedUpdates } from '../db/updates';
import type { NotificationRecipient } from '../db/users';
import { listNotificationRecipients } from '../db/users';
import {
  ATTEMPT_OPERATIONS,
  CLEANUP_LIMIT,
  SEND_WINDOW_START_HOUR,
  TickBudget,
} from './budget';
import { localHourOf, sendDateKey } from './local';
import { classifyTelegramResult } from './outcome';
import type { ReminderEntry } from './plan';
import { planBirthdays, planReminders } from './plan';

/** Окно календарной функции: сегодня, +1 и +3 дня, поэтому четыре местных дня. */
export const CALENDAR_WINDOW_DAYS = 4;

export interface NotifyTickResult {
  code: NotifyCode;
  sent: number;
  failed: number;
  uncertain: number;
  skipped: number;
  /** Число обращений к D1 за тик. */
  db: number;
  /** Число обращений к Telegram за тик. */
  telegram: number;
}

/** Итог одной попытки: `done` — переходим к следующей, иначе тик останавливается. */
type AttemptResult = 'done' | 'halted' | 'db_error';

export interface NotifyTickInput {
  env: Env;
  /** Момент запуска из `scheduledTime`. */
  now: Date;
  /** Подмена Bot API в тестах; в Worker клиент создаётся из `TELEGRAM_BOT_TOKEN`. */
  telegram?: TelegramClient;
}

export async function runNotificationTick(input: NotifyTickInput): Promise<NotifyTickResult> {
  const db = input.env.DB;
  const budget = new TickBudget();
  const stats = { sent: 0, failed: 0, uncertain: 0, skipped: 0 };

  const finish = (code: NotifyCode): NotifyTickResult => {
    const result: NotifyTickResult = {
      code,
      ...stats,
      db: budget.db,
      telegram: budget.telegram,
    };
    logNotifyTick(result);
    return result;
  };

  // Пауза проверяется до любого обращения к D1 и Telegram.
  if (input.env.NOTIFICATIONS_PAUSED === 'true') {
    return finish('notify_paused');
  }

  const timeZone = input.env.APP_TIMEZONE;
  if (!isValidTimeZone(timeZone)) {
    return finish('time_zone_invalid');
  }

  const hour = localHourOf(input.now, timeZone);
  if (!Number.isInteger(hour) || hour < SEND_WINDOW_START_HOUR) {
    return finish('notify_window_closed');
  }

  const token = input.env.TELEGRAM_BOT_TOKEN ?? '';
  if (input.telegram === undefined && token.length === 0) {
    return finish('not_configured');
  }
  const telegram = input.telegram ?? createTelegramClient({ token });

  const sendDate = sendDateKey(localDateOf(input.now, timeZone));
  const nowIso = input.now.toISOString();

  let recipients: NotificationRecipient[];
  let reminders: ReminderEntry[];
  let birthdays: Athlete[];
  try {
    if (!budget.spend('db')) {
      return finish('notify_tick');
    }
    await sweepProcessedUpdates(db, { now: nowIso, limit: CLEANUP_LIMIT });
    if (!budget.spend('db')) {
      return finish('notify_tick');
    }
    await sweepExpiredSessions(db, { now: nowIso, limit: CLEANUP_LIMIT });
    if (!budget.spend('db')) {
      return finish('notify_tick');
    }
    recipients = await listNotificationRecipients(db);
    if (!budget.spend('db')) {
      return finish('notify_tick');
    }
    const athletes = await listAthletesWithBirthDate(db);
    const events = upcomingBirthdays({
      now: input.now,
      timeZone,
      days: CALENDAR_WINDOW_DAYS,
      athletes,
    });
    reminders = planReminders(events);
    birthdays = planBirthdays(events);
  } catch {
    // Ошибка D1 до отправки: Telegram не вызывается, тик прекращается.
    return finish('db_error');
  }

  const attempt = async (params: {
    recipient: NotificationRecipient;
    kind: DeliveryKind;
    athleteId: string;
    send: () => Promise<TelegramResult>;
  }): Promise<AttemptResult> => {
    // Доставка начинается, только если остаток покрывает её целиком.
    if (!budget.canAfford(ATTEMPT_OPERATIONS)) {
      return 'halted';
    }

    let attempts: number;
    if (!budget.spend('db')) {
      return 'halted';
    }
    const claimed: number | null | 'error' = await claimDelivery(db, {
      recipientUserId: params.recipient.userId,
      kind: params.kind,
      athleteId: params.athleteId,
      sendDate,
      now: nowIso,
    }).catch(() => 'error' as const);
    if (claimed === 'error') {
      return 'db_error';
    }
    if (claimed === null) {
      stats.skipped += 1;
      return 'done';
    }
    attempts = claimed;

    if (!budget.spend('telegram')) {
      return 'halted';
    }
    let result: TelegramResult;
    try {
      result = await params.send();
    } catch {
      result = { ok: false, code: 'network' };
    }

    const outcome = classifyTelegramResult(result);
    if (!budget.spend('db')) {
      stats.uncertain += 1;
      return 'halted';
    }
    try {
      await finalizeDelivery(db, {
        recipientUserId: params.recipient.userId,
        kind: params.kind,
        athleteId: params.athleteId,
        sendDate,
        state: outcome.state,
        attempts: outcome.attemptsOverride ?? attempts,
        outcome: outcome.code,
        now: nowIso,
      });
      if (outcome.state === 'sent') {
        stats.sent += 1;
      } else if (outcome.state === 'failed') {
        stats.failed += 1;
      } else {
        stats.uncertain += 1;
      }
    } catch {
      // Ошибка записи после успешного вызова: исход неизвестен, повтора нет.
      stats.uncertain += 1;
    }
    return 'done';
  };

  const sendBirthday = async (
    recipient: NotificationRecipient,
    athlete: Athlete,
  ): Promise<TelegramResult> => {
    const photoFileId = athlete.photoFileId;
    if (photoFileId === null) {
      return telegram.sendMessage({
        chatId: recipient.chatId,
        text: birthdayText(athlete),
        keyboard: birthdayKeyboard(athlete),
      });
    }
    const photo = await telegram.sendPhoto({
      chatId: recipient.chatId,
      photo: photoFileId,
      caption: birthdayCaption(athlete),
    });
    if (photo.ok) {
      return photo;
    }
    // Явный 400 от sendPhoto: та же попытка отправляет текст. Карточка не меняется.
    if (photo.code === 'http_error' && photo.status === 400) {
      if (!budget.spend('telegram')) {
        return photo;
      }
      return telegram.sendMessage({
        chatId: recipient.chatId,
        text: birthdayText(athlete),
        keyboard: birthdayKeyboard(athlete),
      });
    }
    return photo;
  };

  let stopped: AttemptResult | null = null;
  for (const recipient of recipients) {
    if (stopped !== null) {
      break;
    }
    if (reminders.length > 0) {
      const result = await attempt({
        recipient,
        kind: 'reminder',
        athleteId: SUMMARY_ATHLETE_ID,
        send: () =>
          telegram.sendMessage({
            chatId: recipient.chatId,
            text: notifySummaryText(reminders),
            keyboard: notifySummaryKeyboard(reminders.map((entry) => entry.athlete)),
          }),
      });
      if (result !== 'done') {
        stopped = result;
        break;
      }
    }
    for (const athlete of birthdays) {
      const result = await attempt({
        recipient,
        kind: 'birthday',
        athleteId: athlete.id,
        send: () => sendBirthday(recipient, athlete),
      });
      if (result !== 'done') {
        stopped = result;
        break;
      }
    }
  }

  // Ошибка одного получателя или спортсмена не прерывает остальных:
  // исключение внутри попытки превращается в исход, а тик продолжает работу.
  return finish(stopped === 'db_error' ? 'db_error' : 'notify_tick');
}
