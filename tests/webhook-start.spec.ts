import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import {
  callbackUpdate,
  countRows,
  privateStartUpdate,
  postUpdate,
  readUpdate,
  readUser,
  seedUser,
  stubTelegram,
  type TelegramStub,
} from './helpers';

describe('K3. Привязка личного чата по /start', () => {
  let telegram: TelegramStub;

  beforeEach(() => {
    telegram = stubTelegram();
  });

  afterEach(() => {
    telegram.restore();
  });

  it('привязывает личный чат активному сотруднику из allowlist и не включает подписку', async () => {
    await seedUser({ userId: '7000000001', isActive: true });

    const response = await postUpdate(privateStartUpdate({ updateId: 1001, userId: 7000000001 }));

    expect(response.status).toBe(200);
    expect(telegram.methods()).toEqual(['sendMessage']);
    expect(telegram.calls[0]?.payload?.chat_id).toBe('7000000001');

    const user = await readUser('7000000001');
    expect(user?.private_chat_id).toBe('7000000001');
    expect(user?.is_subscribed).toBe(0);
    expect(user?.is_active).toBe(1);

    const recorded = await readUpdate('1001');
    expect(recorded?.outcome).toBe('bound');
  });

  it('отказывает неизвестному сотруднику и не создаёт привязку', async () => {
    const response = await postUpdate(privateStartUpdate({ updateId: 1002, userId: 7000000002 }));

    expect(response.status).toBe(200);
    expect(telegram.methods()).toEqual(['sendMessage']);
    expect(telegram.calls[0]?.payload?.text).toContain('Доступ закрыт');

    const user = await readUser('7000000002');
    expect(user).toBeNull();
    expect((await readUpdate('1002'))?.outcome).toBe('access_denied');
  });

  it('отказывает отключённому сотруднику и не меняет его привязку', async () => {
    await seedUser({ userId: '7000000003', isActive: false });

    const response = await postUpdate(privateStartUpdate({ updateId: 1003, userId: 7000000003 }));

    expect(response.status).toBe(200);
    expect(telegram.calls[0]?.payload?.text).toContain('Доступ закрыт');

    const user = await readUser('7000000003');
    expect(user?.private_chat_id).toBeNull();
    expect(user?.is_active).toBe(0);
  });

  it('не привязывает чат из группового сообщения', async () => {
    await seedUser({ userId: '7000000004', isActive: true });

    const response = await postUpdate(
      privateStartUpdate({ updateId: 1004, userId: 7000000004, chatId: -1002000000004, chatType: 'group' }),
    );

    expect(response.status).toBe(200);
    expect(telegram.calls).toHaveLength(0);
    expect((await readUser('7000000004'))?.private_chat_id).toBeNull();
    expect((await readUpdate('1004'))?.outcome).toBe('ignored_chat');
  });

  it('не привязывает чат без надёжного автора', async () => {
    await seedUser({ userId: '7000000005', isActive: true });

    const response = await postUpdate(
      privateStartUpdate({ updateId: 1005, userId: 7000000005, from: false }),
    );

    expect(response.status).toBe(200);
    expect(telegram.calls).toHaveLength(0);
    expect((await readUser('7000000005'))?.private_chat_id).toBeNull();
  });

  it('сохраняет Telegram ID шире 32 бит без потери точности', async () => {
    const wideId = '9007199254740991';
    await seedUser({ userId: wideId, isActive: true });

    const response = await postUpdate({
      update_id: 1006,
      message: {
        message_id: 11,
        date: 1765364400,
        chat: { id: Number(wideId), type: 'private' },
        from: { id: Number(wideId), is_bot: false, first_name: 'Синтетик' },
        text: '/start',
      },
    });

    expect(response.status).toBe(200);
    const user = await readUser(wideId);
    expect(user?.private_chat_id).toBe(wideId);
    expect(telegram.calls[0]?.payload?.chat_id).toBe(wideId);
  });

  it('не привязывает чат по обычному тексту без /start', async () => {
    await seedUser({ userId: '7000000006', isActive: true });

    const response = await postUpdate(
      privateStartUpdate({ updateId: 1007, userId: 7000000006, text: 'привет' }),
    );

    expect(response.status).toBe(200);
    expect(telegram.calls).toHaveLength(0);
    expect((await readUser('7000000006'))?.private_chat_id).toBeNull();
  });

  it('на повтор /start не отправляет второе подтверждение', async () => {
    await seedUser({ userId: '7000000007', isActive: true });

    await postUpdate(privateStartUpdate({ updateId: 1008, userId: 7000000007 }));
    const repeat = await postUpdate(privateStartUpdate({ updateId: 1008, userId: 7000000007 }));

    expect(repeat.status).toBe(200);
    expect(telegram.methods()).toEqual(['sendMessage']);
    expect(await countRows('processed_updates')).toBe(1);
  });
});

describe('K4. Callback без нужного контекста', () => {
  let telegram: TelegramStub;

  beforeEach(() => {
    telegram = stubTelegram();
  });

  afterEach(() => {
    telegram.restore();
  });

  it('подтверждает чужой callback технически и не меняет данные', async () => {
    await seedUser({ userId: '7000000011', isActive: true, privateChatId: '7000000011' });

    const response = await postUpdate(
      callbackUpdate({ updateId: 2001, userId: '7000000012', data: 'open_card' }),
    );

    expect(response.status).toBe(200);
    expect(telegram.methods()).toEqual(['answerCallbackQuery']);
    expect(telegram.calls[0]?.payload?.text).toBeUndefined();
    expect((await readUser('7000000012'))).toBeNull();
    expect((await readUpdate('2001'))?.outcome).toBe('callback_denied');
  });

  it('отклоняет callback из группового чата', async () => {
    await seedUser({ userId: '7000000013', isActive: true, privateChatId: '7000000013' });

    const response = await postUpdate(
      callbackUpdate({
        updateId: 2002,
        userId: '7000000013',
        chatId: -1002000000013,
        chatType: 'group',
      }),
    );

    expect(response.status).toBe(200);
    expect(telegram.methods()).toEqual(['answerCallbackQuery']);
    expect((await readUser('7000000013'))?.private_chat_id).toBe('7000000013');
  });
});
