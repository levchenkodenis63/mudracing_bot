import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAthlete, getAthlete, setAthletePhoto, updateAthlete } from '../src/athletes';
import { parseCallbackData } from '../src/bot/callback';
import { MENU_KEYBOARD } from '../src/bot/ui';
import { readUpdate, postUpdate, seedUser, stubTelegram, type TelegramStub } from './helpers';

const USER = '7100000001';
let seq = 5000;

function messageUpdate(fields: Record<string, unknown>, userId = USER, chat = 'private') {
  seq += 1;
  return {
    update_id: seq,
    message: {
      message_id: seq,
      date: 1765364400,
      chat: { id: Number(userId), type: chat },
      from: { id: Number(userId), is_bot: false, first_name: 'Синтетик' },
      ...fields,
    },
  };
}

function say(text: string, userId = USER) {
  return postUpdate(messageUpdate({ text }, userId));
}

function photoMessage(fileIds: string[] = ['small', 'big'], extra: Record<string, unknown> = {}) {
  const photo = fileIds.map((file_id, index) => ({
    file_id,
    width: 100 * (index + 1),
    height: 100 * (index + 1),
  }));
  return postUpdate(messageUpdate({ photo, ...extra }));
}

function press(data: string, userId = USER, chat = 'private') {
  seq += 1;
  return postUpdate({
    update_id: seq,
    callback_query: {
      id: `cb-${seq}`,
      from: { id: Number(userId), is_bot: false, first_name: 'Синтетик' },
      message: { message_id: 1, date: 1765364400, chat: { id: Number(userId), type: chat } },
      data,
    },
  });
}

type Markup = { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> };

describe('Интерфейс реестра', () => {
  let telegram: TelegramStub;

  const texts = () =>
    telegram.calls
      .filter((call) => call.method === 'sendMessage')
      .map((call) => String(call.payload?.text));
  const lastCall = (method?: string) =>
    [...telegram.calls]
      .reverse()
      .find((call) =>
        method === undefined
          ? call.method === 'sendMessage' || call.method === 'sendPhoto'
          : call.method === method,
      );
  const lastText = () =>
    String(lastCall()?.payload?.text ?? lastCall()?.payload?.caption ?? '');
  const buttons = () =>
    ((lastCall()?.payload?.reply_markup as Markup | undefined)?.inline_keyboard ?? []).flat();
  const dataOf = (label: string) => {
    const found = buttons().find((button) => button.text === label);
    if (found === undefined) throw new Error(`нет кнопки ${label}`);
    return found.callback_data;
  };
  const pressLabel = (label: string) => press(dataOf(label));

  async function addAthlete(
    firstName: string,
    lastName: string,
    extra: { middleName?: string; birthDate?: string } = {},
  ) {
    const result = await createAthlete(env.DB, { firstName, lastName, ...extra });
    if (!result.ok) throw new Error('seed');
    return result.athlete;
  }

  beforeEach(async () => {
    telegram = stubTelegram();
    await env.DB.prepare('DELETE FROM athletes').run();
    await seedUser({ userId: USER, isActive: true, privateChatId: USER });
  });

  afterEach(() => {
    telegram.restore();
  });

  describe('K1. Меню и допуск', () => {
    it('/menu и /start показывают меню активному сотруднику', async () => {
      await say('/menu');
      expect(buttons().map((button) => button.text)).toEqual(
        MENU_KEYBOARD.flat().map((button) => button.text),
      );
      telegram.calls.length = 0;
      await say('/start');
      expect(buttons()).toHaveLength(6);
    });

    it('неизвестный, отключённый, непривязанный пользователь и группа не получают меню и сессию', async () => {
      await seedUser({ userId: '7100000002', isActive: false, privateChatId: '7100000002' });
      await seedUser({ userId: '7100000003', isActive: true });
      await say('/menu', '7100000099');
      await say('/menu', '7100000002');
      await say('/menu', '7100000003');
      await postUpdate(messageUpdate({ text: '/menu' }, USER, 'group'));
      await press('ad', '7100000099');
      await press('ad', '7100000002');
      await press('ad', USER, 'group');

      const texts_ = telegram.calls
        .filter((call) => call.method === 'sendMessage')
        .map((call) => String(call.payload?.text));
      expect(texts_.every((text) => text.startsWith('Доступ закрыт'))).toBe(true);
      expect(telegram.calls.some((call) => call.payload?.reply_markup !== undefined)).toBe(false);
      const sessions = await env.DB.prepare('SELECT COUNT(*) AS n FROM bot_sessions').first<{ n: number }>();
      expect(sessions?.n).toBe(0);
      expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM athletes').first<{ n: number }>())?.n).toBe(0);
    });

    it('повтор update не повторяет ответ', async () => {
      const update = messageUpdate({ text: '/menu' });
      await postUpdate(update);
      await postUpdate(update);
      expect(telegram.methods()).toEqual(['sendMessage']);
    });
  });

  describe('K2. Списки', () => {
    it('9+ карточек: страницы по 8, Далее/Назад, тёзки различимы, архив исключён', async () => {
      for (let index = 0; index < 9; index += 1) {
        await addAthlete('Иван', 'Тёзкин', { middleName: `Отч${index}` });
      }
      const archived = await addAthlete('Архив', 'Яя');
      await env.DB.prepare('UPDATE athletes SET is_active = 0 WHERE id = ?').bind(archived.id).run();

      await press('ls:0');
      expect(lastText()).toContain('Страница 1 из 2, всего 9');
      const cards = buttons().filter((button) => button.callback_data.startsWith('ca:'));
      expect(cards).toHaveLength(8);
      expect(new Set(cards.map((button) => button.text)).size).toBe(8);
      expect(cards[0]?.text).toMatch(/#[0-9a-f]{6}$/);
      expect(buttons().some((button) => button.text === 'Назад')).toBe(false);

      await pressLabel('Далее');
      expect(lastText()).toContain('Страница 2 из 2');
      expect(buttons().filter((button) => button.callback_data.startsWith('ca:'))).toHaveLength(1);
      await pressLabel('Назад');
      expect(lastText()).toContain('Страница 1 из 2');
      expect(buttons().some((button) => button.text.includes('Архив'))).toBe(false);
    });

    it('«Без фотографий» показывает только активных без фото', async () => {
      const withPhoto = await addAthlete('С', 'Фото');
      await setAthletePhoto(env.DB, { id: withPhoto.id, expectedVersion: 1, photoFileId: 'p1' });
      await addAthlete('Без', 'Фото');
      await press('np:0');
      expect(lastText()).toContain('Без фотографий. Страница 1 из 1, всего 1');
      expect(buttons().find((button) => button.callback_data.startsWith('ca:'))?.text).toContain('Фото Без');
    });
  });

  describe('K3. Поиск', () => {
    it('находит тёзок, повторно просит пустой запрос и предлагает новый поиск', async () => {
      await addAthlete('Пётр', 'Иванов');
      await addAthlete('Пётр', 'Иванов', { middleName: 'Сергеевич' });
      await press('sr');
      expect(lastText()).toContain('Введите имя или фамилию');
      await say('   ');
      expect(lastText()).toContain('Введите имя или фамилию');
      await say('ПЁТР иванов');
      expect(lastText()).toContain('всего 2');
      expect(buttons().filter((button) => button.callback_data.startsWith('ca:'))).toHaveLength(2);

      await press('sr');
      await say('Несуществующий');
      expect(lastText()).toContain('Ничего не найдено');
      await say('петр');
      expect(lastText()).toContain('всего 2');
    });
  });

  describe('Карточка', () => {
    it('без фото — текст, с фото — sendPhoto, при ошибке sendPhoto — текст', async () => {
      const athlete = await addAthlete('Анна', 'Петрова', { birthDate: '09.05' });
      await press(`ca:${athlete.id}`);
      expect(lastText()).toContain('Петрова Анна (#' + athlete.id.slice(0, 6) + ')');
      expect(lastText()).toContain('09.05');
      expect(lastText()).toContain('не добавлена');
      expect(buttons().map((button) => button.text)).toEqual([
        'Редактировать',
        'Добавить фотографию',
        'Меню',
      ]);

      await setAthletePhoto(env.DB, { id: athlete.id, expectedVersion: 1, photoFileId: 'photo-1' });
      telegram.calls.length = 0;
      await press(`ca:${athlete.id}`);
      expect(telegram.methods()).toEqual(['sendPhoto', 'answerCallbackQuery']);
      expect(buttons().map((button) => button.text)).toContain('Заменить фотографию');

      telegram.restore();
      telegram = stubTelegram((call) => (call.method === 'sendPhoto' ? { status: 400, body: { ok: false } } : {}));
      await press(`ca:${athlete.id}`);
      expect(telegram.methods()).toEqual(['sendPhoto', 'sendMessage', 'answerCallbackQuery']);
      expect(lastText()).toContain('Петрова Анна');
    });

    it('архивная карточка показывается без действий изменения', async () => {
      const athlete = await addAthlete('Анна', 'Архивная');
      await env.DB.prepare('UPDATE athletes SET is_active = 0 WHERE id = ?').bind(athlete.id).run();
      await press(`ca:${athlete.id}`);
      expect(lastText()).toContain('Карточка в архиве');
      expect(buttons().map((button) => button.text)).toEqual(['Меню']);
      await press(`ed:${athlete.id}`);
      await press(`ph:${athlete.id}`);
      const session = await env.DB.prepare('SELECT COUNT(*) AS n FROM bot_sessions').first<{ n: number }>();
      expect(session?.n).toBe(0);
    });
  });

  describe('K4. Добавление', () => {
    async function fillAdd(date: string | null) {
      await press('ad');
      await say('Сидоров');
      await say('Олег');
      await pressLabel('Пропустить');
      if (date === null) {
        await pressLabel('Пропустить');
      } else {
        await say(date);
      }
    }

    it('создаёт карточку с датой и без даты', async () => {
      await fillAdd('09.05');
      expect(lastText()).toContain('Сидоров Олег');
      expect(lastText()).toContain('09.05');
      await pressLabel('Сохранить');
      await fillAdd(null);
      expect(lastText()).toContain('В реестре уже есть карточек с таким именем и фамилией: 1');
      await pressLabel('Сохранить');

      const rows = await env.DB.prepare(
        'SELECT birth_day, birth_month FROM athletes ORDER BY birth_day IS NULL, birth_day',
      ).all<{ birth_day: number | null; birth_month: number | null }>();
      expect(rows.results).toEqual([
        { birth_day: 9, birth_month: 5 },
        { birth_day: null, birth_month: null },
      ]);
    });

    it('отклоняет неверную дату и не создаёт карточку', async () => {
      await press('ad');
      await say('Сидоров');
      await say('Олег');
      await pressLabel('Пропустить');
      await say('31.04');
      expect(lastText()).toBe('Укажите дату в формате ДД.ММ, например 09.05, или пропустите этот шаг');
      await say('9.5');
      expect(lastText()).toContain('Укажите дату в формате ДД.ММ');
      expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM athletes').first<{ n: number }>())?.n).toBe(0);
    });

    it('повтор update сохранения и повтор кнопки не создают вторую карточку', async () => {
      await fillAdd('09.05');
      const data = dataOf('Сохранить');
      seq += 1;
      const update = {
        update_id: seq,
        callback_query: {
          id: 'cb-save',
          from: { id: Number(USER), is_bot: false },
          message: { message_id: 1, chat: { id: Number(USER), type: 'private' } },
          data,
        },
      };
      await postUpdate(update);
      await postUpdate(update);
      await press(data);
      expect(texts().filter((text) => text.startsWith('Карточка сохранена'))).toHaveLength(1);
      expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM athletes').first<{ n: number }>())?.n).toBe(1);
    });
  });

  describe('K5. Правка', () => {
    it('меняет только выбранное поле выбранной карточки', async () => {
      const target = await addAthlete('Анна', 'Петрова', { birthDate: '09.05' });
      const other = await addAthlete('Анна', 'Петрова');
      await press(`ed:${target.id}`);
      await pressLabel('Фамилия');
      await say('Сидорова');
      const changed = await getAthlete(env.DB, target.id);
      expect(changed).toMatchObject({ lastName: 'Сидорова', firstName: 'Анна', birthDay: 9, version: 2 });
      expect(await getAthlete(env.DB, other.id)).toMatchObject({ lastName: 'Петрова', version: 1 });
    });

    it('конфликт версии не перезаписывает чужое изменение', async () => {
      const athlete = await addAthlete('Анна', 'Петрова');
      await press(`ed:${athlete.id}`);
      await pressLabel('Имя');
      await updateAthlete(env.DB, { id: athlete.id, expectedVersion: 1, lastName: 'Чужая' });
      await say('Мария');
      expect(lastText()).toBe('Карточку уже изменили. Откройте её снова перед сохранением');
      expect(await getAthlete(env.DB, athlete.id)).toMatchObject({ firstName: 'Анна', lastName: 'Чужая' });
    });

    it('неверная дата оставляет шаг ввода, «Убрать дату» требует подтверждения', async () => {
      const athlete = await addAthlete('Анна', 'Петрова', { birthDate: '09.05' });
      await press(`ed:${athlete.id}`);
      await pressLabel('Дата рождения');
      await say('99.99');
      expect(lastText()).toContain('Укажите дату в формате ДД.ММ');

      await press(`ed:${athlete.id}`);
      await pressLabel('Убрать дату');
      expect(await getAthlete(env.DB, athlete.id)).toMatchObject({ birthDay: 9 });
      await pressLabel('Подтвердить');
      expect(await getAthlete(env.DB, athlete.id)).toMatchObject({ birthDay: null, birthMonth: null });
    });
  });

  describe('K6. Фото', () => {
    it('первое фото сохраняется сразу самым крупным размером, фото другой карточки не меняется', async () => {
      const athlete = await addAthlete('Анна', 'Петрова');
      const other = await addAthlete('Борис', 'Орлов');
      await press(`ph:${athlete.id}`);
      expect(lastText()).toBe(`Пришлите фото для Петрова Анна (#${athlete.id.slice(0, 6)})`);
      await photoMessage(['small', 'big']);
      expect(await getAthlete(env.DB, athlete.id)).toMatchObject({ photoFileId: 'big', version: 2 });
      expect(await getAthlete(env.DB, other.id)).toMatchObject({ photoFileId: null, version: 1 });
    });

    it('текст, документ и альбом не сохраняются', async () => {
      const athlete = await addAthlete('Анна', 'Петрова');
      await press(`ph:${athlete.id}`);
      await say('просто текст');
      expect(lastText()).toBe('Ответьте на приглашение одним изображением, отправленным как фото');
      await postUpdate(messageUpdate({ document: { file_id: 'doc', file_name: 'a.png' } }));
      expect(lastText()).toContain('Ответьте на приглашение одним изображением');
      await photoMessage(['x'], { media_group_id: 'album-1' });
      expect(lastText()).toContain('Ответьте на приглашение одним изображением');
      expect(await getAthlete(env.DB, athlete.id)).toMatchObject({ photoFileId: null, version: 1 });
    });

    it('замена сохраняется только после подтверждения', async () => {
      const athlete = await addAthlete('Анна', 'Петрова');
      await setAthletePhoto(env.DB, { id: athlete.id, expectedVersion: 1, photoFileId: 'old' });
      await press(`ph:${athlete.id}`);
      await photoMessage(['new']);
      expect(lastCall('sendPhoto')?.payload?.photo).toBe('new');
      expect(await getAthlete(env.DB, athlete.id)).toMatchObject({ photoFileId: 'old' });
      await pressLabel('Подтвердить замену');
      expect(await getAthlete(env.DB, athlete.id)).toMatchObject({ photoFileId: 'new', version: 3 });
    });

    it('отмена замены сохраняет старое фото, конфликт версии не пишет', async () => {
      const athlete = await addAthlete('Анна', 'Петрова');
      await setAthletePhoto(env.DB, { id: athlete.id, expectedVersion: 1, photoFileId: 'old' });
      await press(`ph:${athlete.id}`);
      await photoMessage(['new']);
      const confirm = (lastCall('sendPhoto')?.payload?.reply_markup as Markup).inline_keyboard
        .flat()
        .find((button) => button.text === 'Подтвердить замену')!.callback_data;
      await updateAthlete(env.DB, { id: athlete.id, expectedVersion: 2, firstName: 'Другая' });
      await press(confirm);
      expect(lastText()).toBe('Карточку уже изменили. Откройте её снова перед сохранением');
      expect(await getAthlete(env.DB, athlete.id)).toMatchObject({ photoFileId: 'old', firstName: 'Другая' });
    });
  });

  describe('K8. Статистика', () => {
    it('считает активные, фото с долей и карточки без даты', async () => {
      const first = await addAthlete('А', 'А', { birthDate: '01.01' });
      await addAthlete('Б', 'Б');
      await addAthlete('В', 'В');
      await addAthlete('Г', 'Г', { birthDate: '02.02' });
      await setAthletePhoto(env.DB, { id: first.id, expectedVersion: 1, photoFileId: 'p' });
      await press('st');
      expect(lastText()).toBe(
        'Активных карточек: 4\nС фотографией: 1 (25%)\nБез фотографии: 3\nБез даты рождения: 2',
      );
    });

    it('при нуле карточек выводит нули и «—»', async () => {
      await press('st');
      expect(lastText()).toContain('Активных карточек: 0');
      expect(lastText()).toContain('С фотографией: 0 (—)');
    });
  });

  describe('Ближайшие дни рождения', () => {
    it('показывает карточки в окне, пропускает карточки без даты', async () => {
      const today = new Intl.DateTimeFormat('ru-RU', {
        timeZone: 'Europe/Moscow',
        day: '2-digit',
        month: '2-digit',
      }).format(new Date());
      await addAthlete('Анна', 'Сегодняшняя', { birthDate: today });
      await addAthlete('Без', 'Даты');
      await press('bd');
      expect(lastText()).toContain('Сегодняшняя Анна');
      expect(lastText()).not.toContain('Даты');
    });
  });

  describe('K9. Сессии', () => {
    it('/cancel закрывает диалог, текст после него не сохраняется', async () => {
      await press('ad');
      await say('/cancel');
      await say('Сидоров');
      expect(lastText()).toContain('Главное меню');
      expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM bot_sessions').first<{ n: number }>())?.n).toBe(0);
    });

    it('просроченная сессия не исполняется и старые кнопки получают «Действие истекло»', async () => {
      const athlete = await addAthlete('Анна', 'Петрова');
      await press(`ph:${athlete.id}`);
      await env.DB.prepare("UPDATE bot_sessions SET expires_at = '2000-01-01T00:00:00.000Z'").run();
      await photoMessage(['x']);
      expect(lastText()).toBe('Действие истекло. Откройте карточку снова');
      expect(await getAthlete(env.DB, athlete.id)).toMatchObject({ photoFileId: null });

      await press(`ed:${athlete.id}`);
      const field = dataOf('Фамилия');
      await env.DB.prepare("UPDATE bot_sessions SET expires_at = '2000-01-01T00:00:00.000Z'").run();
      await press(field);
      expect(telegram.calls.at(-1)?.payload?.text).toBe('Действие истекло. Откройте карточку снова');
    });

    it('новое действие заменяет сессию, кнопки заменённой сессии не работают', async () => {
      const athlete = await addAthlete('Анна', 'Петрова');
      await press(`ed:${athlete.id}`);
      const oldField = dataOf('Имя');
      await press('ad');
      expect(lastText()).toContain('Предыдущий диалог закрыт.');
      await press(oldField);
      expect(telegram.calls.at(-1)?.payload?.text).toBe('Действие истекло. Откройте карточку снова');
      await say('Сидоров');
      expect(lastText()).toBe('Введите имя');
    });
  });

  describe('K10. callback_data', () => {
    it('укладывается в 64 байта и не содержит имён', async () => {
      await addAthlete('Анна', 'Петрова', { birthDate: '09.05' });
      for (let index = 0; index < 8; index += 1) {
        await addAthlete('Иван', 'Тёзкин', { middleName: `Отч${index}` });
      }
      await press('ls:0');
      const athlete = (await env.DB.prepare('SELECT id FROM athletes LIMIT 1').first<{ id: string }>())!;
      await press(`ed:${athlete.id}`);
      const all = [...MENU_KEYBOARD.flat().map((b) => b.data), ...buttons().map((b) => b.callback_data)];
      for (const data of all) {
        expect(new TextEncoder().encode(data).byteLength).toBeLessThanOrEqual(64);
        expect(data).toMatch(/^[a-z0-9:_-]+$/);
        expect(parseCallbackData(data)).not.toBeNull();
      }
    });

    it('искажённое значение отклоняется без побочных эффектов', async () => {
      for (const data of ['ca:', 'ca:BAD ID', 'ls:-1', 'ef:zzzz:l', 'ls:0:1', 'sv:abc', 'unknown', 'a'.repeat(65)]) {
        expect(parseCallbackData(data)).toBeNull();
      }
      await press('ca:Не-ID');
      expect((await readUpdate(String(seq)))?.outcome).toBe('callback_denied');
      expect(telegram.methods()).toEqual(['answerCallbackQuery']);
      expect(telegram.calls[0]?.payload?.text).toBeUndefined();
    });

    it('callback из другого чата и чужой callback отклоняются', async () => {
      const athlete = await addAthlete('Анна', 'Петрова');
      await seedUser({ userId: '7100000005', isActive: true, privateChatId: '7100000005' });
      seq += 1;
      await postUpdate({
        update_id: seq,
        callback_query: {
          id: 'cb-x',
          from: { id: 7100000005, is_bot: false },
          message: { message_id: 1, chat: { id: Number(USER), type: 'private' } },
          data: `ph:${athlete.id}`,
        },
      });
      await press(`ph:${athlete.id}`, USER, 'supergroup');
      expect(telegram.methods()).toEqual(['answerCallbackQuery', 'answerCallbackQuery']);
      expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM bot_sessions').first<{ n: number }>())?.n).toBe(0);
    });

    it('логи не содержат персональных данных', async () => {
      const logs: string[] = [];
      const original = console.log;
      console.log = (...args: unknown[]) => logs.push(args.map(String).join(' '));
      try {
        const athlete = await addAthlete('Секретная', 'Фамилия');
        await press(`ca:${athlete.id}`);
        await say('Фамилия');
      } finally {
        console.log = original;
      }
      expect(logs.length).toBeGreaterThan(0);
      const joined = logs.join('\n');
      expect(joined).not.toContain('Секретная');
      expect(joined).not.toContain('Фамилия');
      expect(joined).not.toContain(USER);
      expect(joined).not.toContain('synthetic-test-token');
    });
  });

  it('ошибка Telegram при ответе не отменяет выполненную запись', async () => {
    telegram.restore();
    telegram = stubTelegram(() => ({ status: 500, body: { ok: false } }));
    await press('ad');
    await say('Сидоров');
    await say('Олег');
    await pressLabel_safe();
    async function pressLabel_safe() {
      const session = await env.DB.prepare('SELECT token FROM bot_sessions').first<{ token: string }>();
      await press(`sk:${session!.token}`);
      const next = await env.DB.prepare('SELECT token FROM bot_sessions').first<{ token: string }>();
      await press(`sk:${next!.token}`);
      const confirm = await env.DB.prepare('SELECT token FROM bot_sessions').first<{ token: string }>();
      await press(`sv:${confirm!.token}`);
    }
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM athletes').first<{ n: number }>())?.n).toBe(1);
  });
});
