/**
 * Журнал отправок уведомлений о днях рождения.
 * Одна строка на получателя, вид уведомления, спортсмена и местный день.
 * Захват строки атомарный: повторный тик видит `sent`, `uncertain` или исчерпанные
 * попытки и сообщение не дублирует. Персональные данные и `file_id` не хранятся.
 */

export type DeliveryKind = 'reminder' | 'birthday';

export type DeliveryState = 'sending' | 'sent' | 'failed' | 'uncertain';

/** Предел попыток за один местный день. */
export const MAX_DELIVERY_ATTEMPTS = 3;

/** Сводка относится к получателю и дню, а не к отдельному спортсмену. */
export const SUMMARY_ATHLETE_ID = '';

/**
 * Атомарный захват строки перед отправкой.
 * Новая строка создаётся только для активного подписанного получателя с привязанным чатом:
 * право на рассылку проверяется в момент захвата, а не только при выборке.
 * Существующая строка захватывается только после явной ошибки и при остатке попыток.
 * `RETURNING attempts` возвращает номер текущей попытки; пустой ответ означает отказ.
 */
export const CLAIM_DELIVERY_SQL = `
INSERT INTO notification_deliveries
  (recipient_user_id, kind, athlete_id, send_date, state, attempts, outcome, updated_at)
SELECT ?, ?, ?, ?, 'sending', 1, NULL, ?
 WHERE EXISTS (
   SELECT 1
     FROM bot_users
    WHERE user_id = ?
      AND is_active = 1
      AND is_subscribed = 1
      AND private_chat_id IS NOT NULL
 )
ON CONFLICT (recipient_user_id, kind, athlete_id, send_date) DO UPDATE
   SET state = 'sending',
       attempts = notification_deliveries.attempts + 1,
       outcome = NULL,
       updated_at = excluded.updated_at
 WHERE notification_deliveries.state = 'failed'
   AND notification_deliveries.attempts < ${MAX_DELIVERY_ATTEMPTS}
RETURNING attempts
`;

/** Итоговое состояние записи пишется только после попытки отправки. */
export const FINALIZE_DELIVERY_SQL = `
UPDATE notification_deliveries
   SET state = ?,
       attempts = ?,
       outcome = ?,
       updated_at = ?
 WHERE recipient_user_id = ?
   AND kind = ?
   AND athlete_id = ?
   AND send_date = ?
   AND state = 'sending'
`;

export interface ClaimDeliveryInput {
  recipientUserId: string;
  kind: DeliveryKind;
  athleteId: string;
  /** Местный день отправки, `YYYY-MM-DD`. */
  sendDate: string;
  /** Служебное время UTC, ISO-8601. */
  now: string;
}

/**
 * Возвращает номер попытки, если строка захвачена этим вызовом, и `null`,
 * если она уже отправлена, неоднозначна или исчерпала попытки.
 */
export async function claimDelivery(
  db: D1Database,
  input: ClaimDeliveryInput,
): Promise<number | null> {
  const result = await db
    .prepare(CLAIM_DELIVERY_SQL)
    .bind(
      input.recipientUserId,
      input.kind,
      input.athleteId,
      input.sendDate,
      input.now,
      input.recipientUserId,
    )
    .all<{ attempts: number }>();
  const row = result.results?.[0];
  return row === undefined ? null : row.attempts;
}

export interface FinalizeDeliveryInput {
  recipientUserId: string;
  kind: DeliveryKind;
  athleteId: string;
  sendDate: string;
  state: DeliveryState;
  attempts: number;
  /** Безопасный код исхода без персональных данных. */
  outcome: string;
  now: string;
}

/** Возвращает false, если строка не найдена в состоянии `sending`. */
export async function finalizeDelivery(
  db: D1Database,
  input: FinalizeDeliveryInput,
): Promise<boolean> {
  const result = await db
    .prepare(FINALIZE_DELIVERY_SQL)
    .bind(
      input.state,
      input.attempts,
      input.outcome,
      input.now,
      input.recipientUserId,
      input.kind,
      input.athleteId,
      input.sendDate,
    )
    .run();
  return (result.meta?.changes ?? 0) === 1;
}

export interface DeliveryRow {
  recipient_user_id: string;
  kind: string;
  athlete_id: string;
  send_date: string;
  state: string;
  attempts: number;
  outcome: string | null;
  updated_at: string;
}

/** Чтение журнала для проверок и операторской диагностики. */
export async function findDelivery(
  db: D1Database,
  input: { recipientUserId: string; kind: DeliveryKind; athleteId: string; sendDate: string },
): Promise<DeliveryRow | null> {
  const row = await db
    .prepare(
      `SELECT recipient_user_id, kind, athlete_id, send_date, state, attempts, outcome, updated_at
         FROM notification_deliveries
        WHERE recipient_user_id = ? AND kind = ? AND athlete_id = ? AND send_date = ?`,
    )
    .bind(input.recipientUserId, input.kind, input.athleteId, input.sendDate)
    .first<DeliveryRow>();
  return row ?? null;
}
