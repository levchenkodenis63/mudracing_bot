/**
 * Единая точка записи технических сообщений Worker.
 * Пишутся только тип события и код исхода из фиксированного набора.
 * Тела updates, Telegram ID, токены, URL Bot API и персональные данные не попадают в лог.
 */
export type LogOutcome =
  | 'accepted'
  | 'duplicate'
  | 'access_denied'
  | 'ignored_event'
  | 'ignored_chat'
  | 'callback_ack'
  | 'callback_denied'
  | 'admin_command'
  | 'handled'
  | 'handler_error'
  | 'session_expired'
  | 'bad_secret'
  | 'bad_request'
  | 'too_large'
  | 'unsupported_method'
  | 'not_found'
  | 'not_configured'
  | 'db_error'
  | 'reply_failed';

export function logOutcome(outcome: LogOutcome): void {
  console.log(JSON.stringify({ event: 'telegram_webhook', outcome }));
}

/**
 * Коды исхода одного тика рассылки TSK-005.
 * `notify_paused` — рассылка отключена настройкой, обращений к D1 и Telegram не было.
 * `time_zone_invalid` — не задан или неверен `APP_TIMEZONE`.
 * `notify_window_closed` — местный час раньше начала окна отправки.
 * `db_error` — ошибка D1 до первой отправки; Telegram не вызывался.
 * `notify_tick` — тик дошёл до конца, итог виден по счётчикам.
 */
export type NotifyCode =
  | 'notify_paused'
  | 'notify_window_closed'
  | 'time_zone_invalid'
  | 'db_error'
  | 'not_configured'
  | 'notify_tick';

/** Итог тика: только коды и агрегированные счётчики, без ФИО, ID и текстов. */
export interface NotifyTickLog {
  code: NotifyCode;
  sent: number;
  failed: number;
  uncertain: number;
  skipped: number;
  db: number;
  telegram: number;
}

export function logNotifyTick(input: NotifyTickLog): void {
  console.log(JSON.stringify({ event: 'notifications', ...input }));
}
