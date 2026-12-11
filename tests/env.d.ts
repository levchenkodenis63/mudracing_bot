/// <reference types="@cloudflare/workers-types" />

/**
 * Типы тестового окружения Workers: bindings из wrangler.jsonc,
 * миграции D1 и минимальные глобальные типы для `Cloudflare.Env`.
 */

declare namespace Cloudflare {
  interface Env {
    DB: D1Database;
    TELEGRAM_BOT_TOKEN: string;
    TELEGRAM_WEBHOOK_SECRET: string;
    APP_TIMEZONE: string;
    ADMIN_USER_IDS: string;
    NOTIFICATIONS_PAUSED?: string;
    TEST_MIGRATIONS: import('@cloudflare/vitest-plugin').D1Migration[];
  }
}

/** Содержимое файла конфигурации в тесте: проверка триггера cron из TSK-005. */
declare module '*?raw' {
  const content: string;
  export default content;
}
