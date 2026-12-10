import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';

/**
 * K1–K2 на уровне D1: схема, добавочная миграция и прямые ограничения.
 * Данные синтетические, таблицы TSK-001 не изменяются.
 */

const NOW = '2026-12-10T09:00:00.000Z';

const INSERT_SQL = `
INSERT INTO athletes (
  id, external_id, first_name, last_name, middle_name, birth_day, birth_month,
  photo_file_id, is_active, version, created_at, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`;

interface RawAthlete {
  id: string;
  external_id: string | null;
  first_name: string;
  last_name: string;
  middle_name: string | null;
  birth_day: number | null;
  birth_month: number | null;
  photo_file_id: string | null;
  is_active: number;
  version: number;
  created_at: string;
  updated_at: string;
}

function rawAthlete(overrides: Partial<RawAthlete> = {}): RawAthlete {
  return {
    id: crypto.randomUUID(),
    external_id: null,
    first_name: 'Иван',
    last_name: 'Петров',
    middle_name: null,
    birth_day: null,
    birth_month: null,
    photo_file_id: null,
    is_active: 1,
    version: 1,
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
}

async function insertRaw(overrides: Partial<RawAthlete> = {}): Promise<RawAthlete> {
  const row = rawAthlete(overrides);
  await env.DB.prepare(INSERT_SQL)
    .bind(
      row.id,
      row.external_id,
      row.first_name,
      row.last_name,
      row.middle_name,
      row.birth_day,
      row.birth_month,
      row.photo_file_id,
      row.is_active,
      row.version,
      row.created_at,
      row.updated_at,
    )
    .run();
  return row;
}

async function countAppliedMigrations(): Promise<number> {
  const row = await env.DB.prepare('SELECT COUNT(*) AS total FROM d1_migrations').first<{
    total: number;
  }>();
  return row?.total ?? 0;
}

describe('K1. Добавочная миграция и схема карточки', () => {
  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM athletes'),
      env.DB.prepare('DELETE FROM processed_updates'),
      env.DB.prepare('DELETE FROM bot_users'),
    ]);
  });

  it('создаёт таблицу с утверждённым составом полей', async () => {
    const result = await env.DB.prepare(
      `SELECT name, type, "notnull" AS required
         FROM pragma_table_info('athletes')
        ORDER BY cid`,
    ).all<{ name: string; type: string; required: number }>();

    const columns = (result.results ?? []).map((column) => `${column.name}:${column.type}`);
    expect(columns).toEqual([
      'id:TEXT',
      'external_id:TEXT',
      'first_name:TEXT',
      'last_name:TEXT',
      'middle_name:TEXT',
      'birth_day:INTEGER',
      'birth_month:INTEGER',
      'photo_file_id:TEXT',
      'is_active:INTEGER',
      'version:INTEGER',
      'created_at:TEXT',
      'updated_at:TEXT',
    ]);
    // Год рождения, номер и класс исключены из первой схемы.
    for (const absent of ['birth_year', 'race_number', 'class', 'discipline']) {
      expect(columns.some((column) => column.startsWith(`${absent}:`))).toBe(false);
    }
  });

  it('применяет обе миграции и не меняет их при повторном запуске', async () => {
    const applied = await countAppliedMigrations();
    expect(applied).toBeGreaterThanOrEqual(2);

    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);

    expect(await countAppliedMigrations()).toBe(applied);
  });

  it('сохраняет синтетические записи TSK-001 при повторном применении', async () => {
    await env.DB.prepare(
      `INSERT INTO bot_users (user_id, is_active, is_subscribed, private_chat_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
      .bind('7000000099', 1, 1, '7000000099', NOW, NOW)
      .run();
    await env.DB.prepare(
      `INSERT INTO processed_updates (update_id, owner_token, outcome, created_at)
       VALUES (?, ?, ?, ?)`,
    )
      .bind('9099', 'synthetic-owner', 'bound', NOW)
      .run();
    const athlete = await insertRaw({ external_id: 'REG-0001' });

    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);

    const user = await env.DB.prepare(
      'SELECT user_id, is_active, is_subscribed, private_chat_id FROM bot_users WHERE user_id = ?',
    )
      .bind('7000000099')
      .first<{ user_id: string; is_active: number; is_subscribed: number; private_chat_id: string }>();
    expect(user).toEqual({
      user_id: '7000000099',
      is_active: 1,
      is_subscribed: 1,
      private_chat_id: '7000000099',
    });

    const update = await env.DB.prepare(
      'SELECT update_id, owner_token, outcome FROM processed_updates WHERE update_id = ?',
    )
      .bind('9099')
      .first<{ update_id: string; owner_token: string; outcome: string }>();
    expect(update).toEqual({ update_id: '9099', owner_token: 'synthetic-owner', outcome: 'bound' });

    const card = await env.DB.prepare('SELECT id, external_id FROM athletes WHERE id = ?')
      .bind(athlete.id)
      .first<{ id: string; external_id: string }>();
    expect(card).toEqual({ id: athlete.id, external_id: 'REG-0001' });
  });

  it('даёт тёзкам разные стабильные ID и не требует уникальности имени', async () => {
    const first = await insertRaw();
    const second = await insertRaw();

    expect(first.id).not.toBe(second.id);
    const total = await env.DB.prepare('SELECT COUNT(*) AS total FROM athletes').first<{
      total: number;
    }>();
    expect(total?.total).toBe(2);
    await expect(insertRaw({ id: first.id })).rejects.toThrow();
  });

  it('допускает несколько NULL во внешнем ID', async () => {
    await insertRaw();
    await insertRaw();
    const total = await env.DB.prepare(
      'SELECT COUNT(*) AS total FROM athletes WHERE external_id IS NULL',
    ).first<{ total: number }>();
    expect(total?.total).toBe(2);
  });

  it('отклоняет повтор заданного внешнего ID, в том числе у архивной карточки', async () => {
    await insertRaw({ external_id: 'REG-0007', is_active: 0 });
    await expect(insertRaw({ external_id: 'REG-0007' })).rejects.toThrow(/UNIQUE/);
  });

  it('хранит день и месяц парой и проверяет календарь', async () => {
    await insertRaw({ birth_day: 29, birth_month: 2 });

    for (const invalid of [
      { birth_day: 31, birth_month: 4 },
      { birth_day: 30, birth_month: 2 },
      { birth_day: 0, birth_month: 5 },
      { birth_day: 5, birth_month: 13 },
      { birth_day: 5, birth_month: null },
      { birth_day: null, birth_month: 5 },
    ]) {
      await expect(insertRaw(invalid), JSON.stringify(invalid)).rejects.toThrow();
    }
  });

  it('отклоняет дробные числа, пустое имя и недопустимые служебные значения', async () => {
    await expect(insertRaw({ birth_day: 1.5, birth_month: 5 })).rejects.toThrow();
    await expect(insertRaw({ birth_month: 2.5 })).rejects.toThrow();
    await expect(insertRaw({ first_name: '   ' })).rejects.toThrow();
    await expect(insertRaw({ last_name: '' })).rejects.toThrow();
    await expect(insertRaw({ is_active: 2 })).rejects.toThrow();
    await expect(insertRaw({ version: 0 })).rejects.toThrow();
  });

  it('хранит служебное время строкой и не подставляет его автоматически', async () => {
    const row = await insertRaw({ created_at: NOW, updated_at: NOW });
    const read = await env.DB.prepare('SELECT created_at, updated_at FROM athletes WHERE id = ?')
      .bind(row.id)
      .first<{ created_at: string; updated_at: string }>();
    expect(read).toEqual({ created_at: NOW, updated_at: NOW });
  });
});
