/** Описание окружения Worker: binding D1 и секретные настройки каналов. */
export interface Env {
  DB: D1Database;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
  APP_TIMEZONE?: string;
  /** Telegram ID администраторов через запятую; значение не хранится в Git. */
  ADMIN_USER_IDS?: string;
  /** `"true"` полностью отключает рассылку: тик выходит до обращения к D1 и Telegram. */
  NOTIFICATIONS_PAUSED?: string;
}

export interface BotUserRow {
  user_id: string;
  is_active: number;
  is_subscribed: number;
  private_chat_id: string | null;
}
