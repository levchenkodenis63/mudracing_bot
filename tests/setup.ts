import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, beforeEach } from 'vitest';

/**
 * Перед тестами применяются миграции из каталога `migrations`.
 * Перед каждым тестом очищаются только таблицы этой задачи: данные синтетические.
 */
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM processed_updates'),
    env.DB.prepare('DELETE FROM bot_sessions'),
    env.DB.prepare('DELETE FROM notification_deliveries'),
    env.DB.prepare('DELETE FROM bot_users'),
  ]);
});
