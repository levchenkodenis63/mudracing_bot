import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

/**
 * Тесты выполняются в Workers runtime через Miniflare с локальной D1.
 * Миграции передаются в тестовое окружение и применяются в setup-файле.
 * Наружу тесты не ходят: исходящий Telegram API подменяется в тестах.
 */
export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: './wrangler.jsonc' },
      miniflare: {
        bindings: {
          TELEGRAM_BOT_TOKEN: '000000:synthetic-test-token',
          TELEGRAM_WEBHOOK_SECRET: 'synthetic_test_webhook_secret',
          TEST_MIGRATIONS: await readD1Migrations('./migrations'),
          ADMIN_USER_IDS: '8000000001',
        },
      },
    })),
  ],
  test: {
    setupFiles: ['./tests/setup.ts'],
    include: ['tests/**/*.spec.ts'],
  },
});
