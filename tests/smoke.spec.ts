import { SELF, env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';

describe('каркас тестового окружения', () => {
  it('применяет начальную миграцию к локальной D1', async () => {
    const tables = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
    ).all<{ name: string }>();
    const names = tables.results.map((row) => row.name);
    expect(names).toContain('bot_users');
    expect(names).toContain('processed_updates');
  });

  it('отвечает 404 на неизвестный маршрут', async () => {
    const response = await SELF.fetch('https://bot.test/unknown', { method: 'POST' });
    expect(response.status).toBe(404);
  });
});
