import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  SWEEP_LIMIT,
  shouldSweep,
  UPDATE_RETENTION_MS,
} from '../src/db/updates';
import {
  countRows,
  insertProcessedUpdate,
  isoDaysAgo,
  privateStartUpdate,
  postUpdate,
  readUpdate,
  stubTelegram,
  type TelegramStub,
} from './helpers';

describe('K5. Ограниченная очистка технических записей', () => {
  let telegram: TelegramStub;

  beforeEach(() => {
    telegram = stubTelegram();
  });

  afterEach(() => {
    telegram.restore();
  });

  it('хранит записи не меньше окна повторной доставки', () => {
    expect(UPDATE_RETENTION_MS).toBeGreaterThanOrEqual(24 * 60 * 60 * 1000);
  });

  it('запускает очистку не на каждом update', () => {
    expect(shouldSweep('1280')).toBe(true);
    expect(shouldSweep('1281')).toBe(false);
    expect(shouldSweep('9007199254740991')).toBe(false);
  });

  it('удаляет только записи старше окна хранения', async () => {
    await insertProcessedUpdate({ updateId: '9001', ownerToken: 'old', createdAt: isoDaysAgo(10) });
    await insertProcessedUpdate({ updateId: '9002', ownerToken: 'fresh', createdAt: isoDaysAgo(1) });

    const response = await postUpdate(privateStartUpdate({ updateId: 1280, userId: 7000700001 }));

    expect(response.status).toBe(200);
    expect(await readUpdate('9001')).toBeNull();
    expect(await readUpdate('9002')).not.toBeNull();
    expect(await countRows('processed_updates')).toBe(2);
  });

  it('не удаляет записи без срабатывания очистки', async () => {
    await insertProcessedUpdate({ updateId: '9003', ownerToken: 'old', createdAt: isoDaysAgo(10) });

    await postUpdate(privateStartUpdate({ updateId: 1281, userId: 7000700002 }));

    expect(await readUpdate('9003')).not.toBeNull();
  });

  it('ограничивает порцию очистки за один запуск', async () => {
    const total = SWEEP_LIMIT + 10;
    for (let index = 0; index < total; index += 1) {
      await insertProcessedUpdate({
        updateId: String(5000 + index),
        ownerToken: 'old',
        createdAt: isoDaysAgo(10),
      });
    }

    await postUpdate(privateStartUpdate({ updateId: 2560, userId: 7000700003 }));

    expect(await countRows('processed_updates')).toBe(total - SWEEP_LIMIT + 1);
  });
});
