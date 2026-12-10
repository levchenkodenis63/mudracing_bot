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
