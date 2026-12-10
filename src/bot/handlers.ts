/**
 * Обработчики интерфейса реестра для авторизованного сотрудника.
 * Допуск (активный пользователь, личный чат) проверяет webhook до вызова этих функций.
 * Ошибки Telegram при ответе не меняют уже выполненную запись и в лог попадают только кодом исхода.
 */
import {
  createAthlete,
  foldText,
  getAthlete,
  getAthleteStats,
  listAthletes,
  listAthletesWithBirthDate,
  listAthletesWithoutPhoto,
  searchAthletes,
  setAthletePhoto,
  updateAthlete,
  isValidBirthDate,
  MAX_NAME_LENGTH,
  type Athlete,
  type AthletePage,
  type AthleteResult,
} from '../athletes';
import { isValidTimeZone, upcomingBirthdays } from '../calendar';
import {
  claimSession,
  deleteSession,
  isLive,
  putSession,
  newSessionToken,
  readSession,
  type BotSession,
  type SessionStep,
} from '../db/sessions';
import type { CallbackCommand, EditField } from './callback';
import { logOutcome } from './log';
import type { InlineKeyboard, TelegramClient } from './telegram';
import type { TelegramMessage } from './update';
import {
  ARCHIVED_TEXT,
  CANCEL_BUTTON,
  CANCELLED_TEXT,
  CONFLICT_TEXT,
  DATE_ERROR_TEXT,
  EXPIRED_TEXT,
  MENU_BUTTON,
  MENU_KEYBOARD,
  MENU_TEXT,
  NAME_ERROR_TEXT,
  NOT_FOUND_TEXT,
  PHOTO_HINT_TEXT,
  PREVIOUS_CLOSED_TEXT,
  TEMP_ERROR_TEXT,
  TIMEZONE_ERROR_TEXT,
  cardKeyboard,
  cardText,
  displayName,
  formatDayMonth,
  listKeyboard,
  listText,
  shortId,
  statsText,
  type ListView,
} from './ui';

export interface HandlerContext {
  db: D1Database;
  client: TelegramClient;
  chatId: string;
  userId: string;
  /** Текущий момент, ISO-8601 UTC. */
  now: string;
  /** Значение `APP_TIMEZONE`; проверяется при расчёте календаря. */
  timeZone: string | undefined;
}

const PAGE_SIZE = 8;
const BIRTHDAY_WINDOW_DAYS = 30;
const MAX_BIRTHDAY_LINES = 40;
const DATE_PATTERN = /^(\d{2})\.(\d{2})$/;

async function reply(
  ctx: HandlerContext,
  text: string,
  keyboard?: InlineKeyboard,
): Promise<boolean> {
  const result = await ctx.client.sendMessage(
    keyboard === undefined ? { chatId: ctx.chatId, text } : { chatId: ctx.chatId, text, keyboard },
  );
  if (!result.ok) {
    logOutcome('reply_failed');
  }
  return result.ok;
}

/** Карточка с фото уходит через sendPhoto, при ошибке та же карточка уходит текстом. */
async function sendCard(ctx: HandlerContext, athlete: Athlete, prefix?: string): Promise<void> {
  const text = prefix === undefined ? cardText(athlete) : `${prefix}\n${cardText(athlete)}`;
  const keyboard = cardKeyboard(athlete);
  if (athlete.photoFileId !== null && athlete.isActive) {
    const photo = await ctx.client.sendPhoto({
      chatId: ctx.chatId,
      photo: athlete.photoFileId,
      caption: text,
      keyboard,
    });
    if (photo.ok) {
      return;
    }
    logOutcome('reply_failed');
  }
  await reply(ctx, text, keyboard);
}

type LiveState =
  | { kind: 'none' }
  | { kind: 'expired' }
  | { kind: 'live'; session: BotSession };

async function readLive(ctx: HandlerContext): Promise<LiveState> {
  const session = await readSession(ctx.db, ctx.userId);
  if (session === null) {
    return { kind: 'none' };
  }
  if (!isLive(session, ctx.now)) {
    await deleteSession(ctx.db, ctx.userId);
    return { kind: 'expired' };
  }
  return { kind: 'live', session };
}

/** Новое действие меню закрывает прежний живой диалог и сообщает об этом. */
async function closePrevious(ctx: HandlerContext): Promise<string | undefined> {
  const state = await readLive(ctx);
  if (state.kind === 'live') {
    await deleteSession(ctx.db, ctx.userId);
    return PREVIOUS_CLOSED_TEXT;
  }
  return undefined;
}

function withPrefix(prefix: string | undefined, text: string): string {
  return prefix === undefined ? text : `${prefix}\n${text}`;
}

async function openSession(
  ctx: HandlerContext,
  step: SessionStep,
  extra: { athleteId?: string; expectedVersion?: number; draft?: Record<string, unknown>; token?: string } = {},
): Promise<string> {
  return putSession(ctx.db, {
    userId: ctx.userId,
    step,
    now: ctx.now,
    athleteId: extra.athleteId ?? null,
    expectedVersion: extra.expectedVersion ?? null,
    draft: extra.draft ?? {},
    ...(extra.token === undefined ? {} : { token: extra.token }),
  });
}

function cancelRow(): InlineKeyboard[number] {
  return [CANCEL_BUTTON];
}

function skipKeyboard(token: string): InlineKeyboard {
  return [[{ text: 'Пропустить', data: `sk:${token}` }], cancelRow()];
}

// ---------- Меню, списки, статистика, календарь ----------

export async function showMenu(ctx: HandlerContext, prefix?: string): Promise<void> {
  await reply(ctx, withPrefix(prefix, MENU_TEXT), MENU_KEYBOARD);
}

async function showList(
  ctx: HandlerContext,
  kind: 'all' | 'no_photo',
  offset: number,
  prefix?: string,
): Promise<void> {
  const read = (at: number): Promise<AthletePage> =>
    kind === 'all'
      ? listAthletes(ctx.db, { limit: PAGE_SIZE, offset: at })
      : listAthletesWithoutPhoto(ctx.db, { limit: PAGE_SIZE, offset: at });
  let page = await read(offset);
  if (page.items.length === 0 && page.total > 0 && offset > 0) {
    page = await read(Math.floor((page.total - 1) / PAGE_SIZE) * PAGE_SIZE);
  }
  const view: ListView = {
    title: kind === 'all' ? 'Спортсмены' : 'Без фотографий',
    items: page.items,
    total: page.total,
    limit: page.limit,
    offset: page.offset,
    pageData: (at) => `${kind === 'all' ? 'ls' : 'np'}:${at}`,
    emptyText: kind === 'all' ? 'Активных спортсменов пока нет' : 'Все карточки с фотографиями',
  };
  await reply(ctx, withPrefix(prefix, listText(view)), listKeyboard(view));
}

async function showStats(ctx: HandlerContext, prefix?: string): Promise<void> {
  await reply(ctx, withPrefix(prefix, statsText(await getAthleteStats(ctx.db))), [[MENU_BUTTON]]);
}

async function showBirthdays(ctx: HandlerContext, prefix?: string): Promise<void> {
  if (!isValidTimeZone(ctx.timeZone)) {
    await reply(ctx, withPrefix(prefix, TIMEZONE_ERROR_TEXT), [[MENU_BUTTON]]);
    return;
  }
  const athletes = await listAthletesWithBirthDate(ctx.db);
  const events = upcomingBirthdays({
    now: new Date(ctx.now),
    timeZone: ctx.timeZone,
    days: BIRTHDAY_WINDOW_DAYS,
    athletes,
  });
  if (events.length === 0) {
    await reply(
      ctx,
      withPrefix(prefix, `В ближайшие ${BIRTHDAY_WINDOW_DAYS} дней дней рождения нет`),
      [[MENU_BUTTON]],
    );
    return;
  }
  const lines = events
    .slice(0, MAX_BIRTHDAY_LINES)
    .map(
      (event) =>
        `${formatDayMonth(event.date.day, event.date.month)} ${displayName(event.athlete)} (${shortId(event.athlete.id)})`,
    );
  if (events.length > MAX_BIRTHDAY_LINES) {
    lines.push(`…и ещё ${events.length - MAX_BIRTHDAY_LINES}`);
  }
  await reply(
    ctx,
    withPrefix(prefix, `Ближайшие дни рождения (${BIRTHDAY_WINDOW_DAYS} дней):\n${lines.join('\n')}`),
    [[MENU_BUTTON]],
  );
}

async function showCard(ctx: HandlerContext, id: string, prefix?: string): Promise<void> {
  const athlete = await getAthlete(ctx.db, id);
  if (athlete === null) {
    await reply(ctx, withPrefix(prefix, NOT_FOUND_TEXT), [[MENU_BUTTON]]);
    return;
  }
  await sendCard(ctx, athlete, prefix);
}

// ---------- Поиск ----------

const SEARCH_PROMPT = 'Введите имя или фамилию для поиска';

async function startSearch(ctx: HandlerContext, prefix?: string): Promise<void> {
  await openSession(ctx, 'search_query');
  await reply(ctx, withPrefix(prefix, SEARCH_PROMPT), [cancelRow()]);
}

async function runSearch(
  ctx: HandlerContext,
  query: string,
  offset: number,
  token: string,
): Promise<void> {
  const page = await searchAthletes(ctx.db, { query, limit: PAGE_SIZE, offset });
  if (page.total === 0) {
    await openSession(ctx, 'search_query');
    await reply(ctx, 'Ничего не найдено. Отправьте другой запрос', [[MENU_BUTTON]]);
    return;
  }
  await openSession(ctx, 'search_results', { draft: { q: query }, token });
  const view: ListView = {
    title: 'Найдено',
    items: page.items,
    total: page.total,
    limit: page.limit,
    offset: page.offset,
    pageData: (at) => `sp:${token}:${at}`,
    emptyText: '',
    extraRow: [{ text: 'Новый поиск', data: 'sr' }],
  };
  await reply(ctx, listText(view), listKeyboard(view));
}

// ---------- Добавление ----------

function previewText(draft: Record<string, unknown>, duplicates: number): string {
  const lines = [
    'Новая карточка:',
    [draft.last, draft.first, draft.middle]
      .filter((part): part is string => typeof part === 'string' && part.length > 0)
      .join(' '),
    `День рождения: ${typeof draft.date === 'string' ? draft.date : 'Дата не указана'}`,
  ];
  if (duplicates > 0) {
    lines.push(`В реестре уже есть карточек с таким именем и фамилией: ${duplicates}`);
  }
  return lines.join('\n');
}

async function showPreview(ctx: HandlerContext, draft: Record<string, unknown>): Promise<void> {
  const first = String(draft.first ?? '');
  const last = String(draft.last ?? '');
  const matches = await searchAthletes(ctx.db, { query: `${first} ${last}`, limit: 50 });
  const duplicates = matches.items.filter(
    (item) =>
      foldText(item.firstName) === foldText(first) && foldText(item.lastName) === foldText(last),
  ).length;
  const token = await openSession(ctx, 'confirm_athlete', { draft });
  await reply(ctx, previewText(draft, duplicates), [
    [{ text: 'Сохранить', data: `sv:${token}` }],
    [CANCEL_BUTTON],
  ]);
}

function validName(value: string | null): string | null {
  if (value === null) return null;
  const trimmed = value.trim();
  return trimmed.length >= 1 && trimmed.length <= MAX_NAME_LENGTH ? trimmed : null;
}

async function askStep(ctx: HandlerContext, step: SessionStep, draft: Record<string, unknown>) {
  const token = await openSession(ctx, step, { draft });
  switch (step) {
    case 'add_first':
      await reply(ctx, 'Введите имя', [cancelRow()]);
      break;
    case 'add_middle':
      await reply(ctx, 'Введите отчество или пропустите шаг', skipKeyboard(token));
      break;
    default:
      await reply(ctx, 'Введите дату рождения в формате ДД.ММ или пропустите шаг', skipKeyboard(token));
  }
}

async function startAdd(ctx: HandlerContext, prefix?: string): Promise<void> {
  await openSession(ctx, 'add_last');
  await reply(ctx, withPrefix(prefix, 'Введите фамилию'), [cancelRow()]);
}

// ---------- Правка ----------

async function startEdit(ctx: HandlerContext, id: string, prefix?: string): Promise<void> {
  const athlete = await getAthlete(ctx.db, id);
  if (athlete === null) {
    await reply(ctx, withPrefix(prefix, NOT_FOUND_TEXT), [[MENU_BUTTON]]);
    return;
  }
  if (!athlete.isActive) {
    await reply(ctx, withPrefix(prefix, `${ARCHIVED_TEXT}. Изменение недоступно`), [[MENU_BUTTON]]);
    return;
  }
  const token = await openSession(ctx, 'edit_choose', {
    athleteId: athlete.id,
    expectedVersion: athlete.version,
  });
  await reply(
    ctx,
    withPrefix(prefix, `Что изменить: ${displayName(athlete)} (${shortId(athlete.id)})?`),
    [
      [{ text: 'Фамилия', data: `ef:${token}:l` }],
      [{ text: 'Имя', data: `ef:${token}:f` }],
      [{ text: 'Отчество', data: `ef:${token}:m` }],
      [{ text: 'Дата рождения', data: `ef:${token}:d` }],
      [{ text: 'Убрать дату', data: `ef:${token}:x` }],
      [CANCEL_BUTTON],
    ],
  );
}

const FIELD_PROMPT: Record<Exclude<EditField, 'x'>, string> = {
  l: 'Введите новую фамилию',
  f: 'Введите новое имя',
  m: 'Введите новое отчество',
  d: 'Введите новую дату рождения в формате ДД.ММ',
};

function updateFailureText(result: Extract<AthleteResult, { ok: false }>): string {
  const error = result.error;
  if (error.kind === 'version_conflict') return CONFLICT_TEXT;
  if (error.kind === 'not_found') return NOT_FOUND_TEXT;
  if (error.kind === 'archived') return `${ARCHIVED_TEXT}. Изменение недоступно`;
  if (error.kind === 'invalid_input') {
    return error.issues.some((issue) => issue.startsWith('birth_date')) ? DATE_ERROR_TEXT : NAME_ERROR_TEXT;
  }
  return TEMP_ERROR_TEXT;
}

async function finishWrite(
  ctx: HandlerContext,
  result: AthleteResult,
  successPrefix: string,
): Promise<void> {
  if (result.ok) {
    await sendCard(ctx, result.athlete, successPrefix);
    return;
  }
  await reply(ctx, updateFailureText(result), [[MENU_BUTTON]]);
}

// ---------- Фото ----------

async function startPhoto(ctx: HandlerContext, id: string, prefix?: string): Promise<void> {
  const athlete = await getAthlete(ctx.db, id);
  if (athlete === null) {
    await reply(ctx, withPrefix(prefix, NOT_FOUND_TEXT), [[MENU_BUTTON]]);
    return;
  }
  if (!athlete.isActive) {
    await reply(ctx, withPrefix(prefix, `${ARCHIVED_TEXT}. Изменение недоступно`), [[MENU_BUTTON]]);
    return;
  }
  await openSession(ctx, 'await_photo', {
    athleteId: athlete.id,
    expectedVersion: athlete.version,
  });
  await reply(
    ctx,
    withPrefix(prefix, `Пришлите фото для ${displayName(athlete)} (${shortId(athlete.id)})`),
    [cancelRow()],
  );
}

async function receivePhoto(
  ctx: HandlerContext,
  session: BotSession,
  message: TelegramMessage,
): Promise<void> {
  if (
    message.attachment !== 'photo' ||
    message.photoFileId === null ||
    message.inMediaGroup ||
    session.athleteId === null ||
    session.expectedVersion === null
  ) {
    await reply(ctx, PHOTO_HINT_TEXT, [cancelRow()]);
    return;
  }
  const athlete = await getAthlete(ctx.db, session.athleteId);
  if (athlete === null || !athlete.isActive) {
    await deleteSession(ctx.db, ctx.userId);
    await reply(ctx, athlete === null ? NOT_FOUND_TEXT : `${ARCHIVED_TEXT}. Изменение недоступно`, [
      [MENU_BUTTON],
    ]);
    return;
  }
  if (athlete.version !== session.expectedVersion) {
    await deleteSession(ctx.db, ctx.userId);
    await reply(ctx, CONFLICT_TEXT, [[MENU_BUTTON]]);
    return;
  }

  if (athlete.photoFileId === null) {
    await deleteSession(ctx.db, ctx.userId);
    const result = await setAthletePhoto(ctx.db, {
      id: athlete.id,
      expectedVersion: session.expectedVersion,
      photoFileId: message.photoFileId,
    });
    await finishWrite(ctx, result, 'Фотография сохранена.');
    return;
  }

  // Замена: показываем новое фото и ждём подтверждения.
  const token = newSessionToken();
  const preview = await ctx.client.sendPhoto({
    chatId: ctx.chatId,
    photo: message.photoFileId,
    caption: `Заменить фотографию для ${displayName(athlete)} (${shortId(athlete.id)})?`,
    keyboard: [[{ text: 'Подтвердить замену', data: `cp:${token}` }], [CANCEL_BUTTON]],
  });
  if (!preview.ok) {
    logOutcome('reply_failed');
    await reply(ctx, 'Не удалось показать фото. Отправьте фото снова', [cancelRow()]);
    return;
  }
  await openSession(ctx, 'confirm_photo', {
    athleteId: athlete.id,
    expectedVersion: session.expectedVersion,
    draft: { fileId: message.photoFileId },
    token,
  });
}

// ---------- Сообщения ----------

function commandOf(text: string | null): string | null {
  if (text === null) return null;
  const match = /^\/([a-z_]+)(?:@[A-Za-z][A-Za-z0-9_]{2,})?(?:\s.*)?$/.exec(text.trim());
  return match === null ? null : (match[1] ?? null);
}

export async function handleMessage(ctx: HandlerContext, message: TelegramMessage): Promise<void> {
  const command = commandOf(message.text);
  if (command === 'cancel') {
    await deleteSession(ctx.db, ctx.userId);
    await reply(ctx, CANCELLED_TEXT, MENU_KEYBOARD);
    return;
  }
  if (command === 'menu') {
    const prefix = await closePrevious(ctx);
    await showMenu(ctx, prefix);
    return;
  }

  const state = await readLive(ctx);
  if (state.kind === 'expired') {
    await reply(ctx, EXPIRED_TEXT, MENU_KEYBOARD);
    return;
  }
  if (state.kind === 'none' || command !== null) {
    await showMenu(ctx);
    return;
  }
  const session = state.session;
  const hasAttachment = message.attachment !== null;

  if (session.step === 'await_photo') {
    await receivePhoto(ctx, session, message);
    return;
  }
  const text = hasAttachment ? null : message.text;

  switch (session.step) {
    case 'search_query': {
      const query = text === null ? '' : text.trim();
      if (query.length === 0) {
        await openSession(ctx, 'search_query', { token: session.token });
        await reply(ctx, SEARCH_PROMPT, [cancelRow()]);
        return;
      }
      await runSearch(ctx, query, 0, newSessionToken());
      return;
    }
    case 'add_last':
    case 'add_first': {
      const name = validName(text);
      if (name === null) {
        await reply(ctx, NAME_ERROR_TEXT, [cancelRow()]);
        return;
      }
      if (session.step === 'add_last') {
        await askStep(ctx, 'add_first', { ...session.draft, last: name });
      } else {
        await askStep(ctx, 'add_middle', { ...session.draft, first: name });
      }
      return;
    }
    case 'add_middle': {
      const name = validName(text);
      if (name === null) {
        await reply(ctx, NAME_ERROR_TEXT, skipKeyboard(session.token));
        return;
      }
      await askStep(ctx, 'add_date', { ...session.draft, middle: name });
      return;
    }
    case 'add_date': {
      const match = text === null ? null : DATE_PATTERN.exec(text.trim());
      if (match === null || !isValidBirthDate(Number(match[1]), Number(match[2]))) {
        await reply(ctx, DATE_ERROR_TEXT, skipKeyboard(session.token));
        return;
      }
      await showPreview(ctx, { ...session.draft, date: `${match[1]}.${match[2]}` });
      return;
    }
    case 'edit_value': {
      const field = session.draft.field;
      if (session.athleteId === null || session.expectedVersion === null || text === null) {
        await reply(ctx, NAME_ERROR_TEXT, [cancelRow()]);
        return;
      }
      const value = text.trim();
      if (value.length === 0) {
        await reply(ctx, field === 'd' ? DATE_ERROR_TEXT : NAME_ERROR_TEXT, [cancelRow()]);
        return;
      }
      const base = { id: session.athleteId, expectedVersion: session.expectedVersion };
      const input =
        field === 'l'
          ? { ...base, lastName: value }
          : field === 'f'
            ? { ...base, firstName: value }
            : field === 'm'
              ? { ...base, middleName: value }
              : { ...base, birthDate: value };
      const result = await updateAthlete(ctx.db, input);
      if (!result.ok && result.error.kind === 'invalid_input') {
        await reply(ctx, updateFailureText(result), [cancelRow()]);
        return;
      }
      await deleteSession(ctx.db, ctx.userId);
      await finishWrite(ctx, result, 'Сохранено.');
      return;
    }
    default:
      // Шаги на кнопках не принимают текст: напоминаем о доступных действиях.
      await reply(ctx, 'Выберите действие кнопкой или откройте меню', [[MENU_BUTTON]]);
  }
}

// ---------- Callback ----------

/** Возвращает текст ответа на callback; `undefined` — ответ без текста. */
export async function handleCallback(
  ctx: HandlerContext,
  command: CallbackCommand,
): Promise<string | undefined> {
  switch (command.type) {
    case 'cancel':
      await deleteSession(ctx.db, ctx.userId);
      await reply(ctx, CANCELLED_TEXT, MENU_KEYBOARD);
      return undefined;
    case 'menu':
      await showMenu(ctx, await closePrevious(ctx));
      return undefined;
    case 'list':
      await showList(ctx, 'all', command.offset, await closePrevious(ctx));
      return undefined;
    case 'no_photo':
      await showList(ctx, 'no_photo', command.offset, await closePrevious(ctx));
      return undefined;
    case 'stats':
      await showStats(ctx, await closePrevious(ctx));
      return undefined;
    case 'birthdays':
      await showBirthdays(ctx, await closePrevious(ctx));
      return undefined;
    case 'search':
      await startSearch(ctx, await closePrevious(ctx));
      return undefined;
    case 'add':
      await startAdd(ctx, await closePrevious(ctx));
      return undefined;
    case 'card':
      await showCard(ctx, command.id, await closePrevious(ctx));
      return undefined;
    case 'edit':
      await startEdit(ctx, command.id, await closePrevious(ctx));
      return undefined;
    case 'photo':
      await startPhoto(ctx, command.id, await closePrevious(ctx));
      return undefined;
    default:
      return handleTokenCallback(ctx, command);
  }
}

async function liveWithToken(
  ctx: HandlerContext,
  token: string,
  steps: SessionStep[],
): Promise<BotSession | null> {
  const session = await readSession(ctx.db, ctx.userId);
  if (
    session === null ||
    session.token !== token ||
    !isLive(session, ctx.now) ||
    !steps.includes(session.step)
  ) {
    return null;
  }
  return session;
}

async function claimWithToken(
  ctx: HandlerContext,
  token: string,
  step: SessionStep,
): Promise<BotSession | null> {
  const session = await claimSession(ctx.db, { userId: ctx.userId, token, now: ctx.now });
  return session !== null && session.step === step ? session : null;
}

async function handleTokenCallback(
  ctx: HandlerContext,
  command: Extract<
    CallbackCommand,
    { type: 'search_page' | 'edit_field' | 'skip' | 'save' | 'confirm_photo' | 'confirm_clear_date' }
  >,
): Promise<string | undefined> {
  switch (command.type) {
    case 'search_page': {
      const session = await liveWithToken(ctx, command.token, ['search_results']);
      if (session === null) return EXPIRED_TEXT;
      await runSearch(ctx, String(session.draft.q ?? ''), command.offset, session.token);
      return undefined;
    }
    case 'skip': {
      const session = await liveWithToken(ctx, command.token, ['add_middle', 'add_date']);
      if (session === null) return EXPIRED_TEXT;
      if (session.step === 'add_middle') {
        await askStep(ctx, 'add_date', session.draft);
      } else {
        await showPreview(ctx, { ...session.draft, date: null });
      }
      return undefined;
    }
    case 'save': {
      const session = await claimWithToken(ctx, command.token, 'confirm_athlete');
      if (session === null) return EXPIRED_TEXT;
      const draft = session.draft;
      const result = await createAthlete(ctx.db, {
        lastName: String(draft.last ?? ''),
        firstName: String(draft.first ?? ''),
        middleName: typeof draft.middle === 'string' ? draft.middle : null,
        birthDate: typeof draft.date === 'string' ? draft.date : null,
      });
      await finishWrite(ctx, result, 'Карточка сохранена.');
      return undefined;
    }
    case 'edit_field': {
      const session = await liveWithToken(ctx, command.token, ['edit_choose']);
      if (session === null || session.athleteId === null || session.expectedVersion === null) {
        return EXPIRED_TEXT;
      }
      const common = { athleteId: session.athleteId, expectedVersion: session.expectedVersion };
      if (command.field === 'x') {
        const token = await openSession(ctx, 'confirm_clear_date', common);
        await reply(ctx, 'Убрать дату рождения у этой карточки?', [
          [{ text: 'Подтвердить', data: `cx:${token}` }],
          [CANCEL_BUTTON],
        ]);
        return undefined;
      }
      await openSession(ctx, 'edit_value', { ...common, draft: { field: command.field } });
      await reply(ctx, FIELD_PROMPT[command.field], [cancelRow()]);
      return undefined;
    }
    case 'confirm_clear_date': {
      const session = await claimWithToken(ctx, command.token, 'confirm_clear_date');
      if (session === null || session.athleteId === null || session.expectedVersion === null) {
        return EXPIRED_TEXT;
      }
      const result = await updateAthlete(ctx.db, {
        id: session.athleteId,
        expectedVersion: session.expectedVersion,
        birthDate: null,
      });
      await finishWrite(ctx, result, 'Дата убрана.');
      return undefined;
    }
    case 'confirm_photo': {
      const session = await claimWithToken(ctx, command.token, 'confirm_photo');
      const fileId = session?.draft.fileId;
      if (
        session === null ||
        session.athleteId === null ||
        session.expectedVersion === null ||
        typeof fileId !== 'string'
      ) {
        return EXPIRED_TEXT;
      }
      const result = await setAthletePhoto(ctx.db, {
        id: session.athleteId,
        expectedVersion: session.expectedVersion,
        photoFileId: fileId,
      });
      await finishWrite(ctx, result, 'Фотография заменена.');
      return undefined;
    }
  }
}
