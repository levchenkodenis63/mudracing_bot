/** Описание окружения Worker: binding D1 и секретные настройки каналов. */
export interface Env {
  DB: D1Database;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
  APP_TIMEZONE?: string;
}

export interface BotUserRow {
  user_id: string;
  is_active: number;
  is_subscribed: number;
  private_chat_id: string | null;
}
