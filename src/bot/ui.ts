/**
 * Тексты и клавиатуры интерфейса реестра (BOT_SPEC.md).
 * Чистые функции: без Telegram и D1.
 * `callback_data` содержит только действие и короткие технические идентификаторы.
 */
import type { Athlete } from '../athletes';
import type { InlineKeyboard } from './telegram';

export const ACCESS_CLOSED_TEXT =
  'Доступ закрыт. Обратитесь к ответственному сотруднику комитета';
/**
 * Отказ на `/start`: показывается только ID самого автора, чтобы он мог
 * передать его администратору. Остальным отказам хватает текста без ID.
 */
export function accessClosedWithIdText(userId: string): string {
  return `${ACCESS_CLOSED_TEXT}. Ваш Telegram ID: ${userId}`;
}

export const ADMIN_HELP_TEXT = [
  'Команды администратора:',
  '/users — список сотрудников',
  '/adduser <id> — выдать доступ и включить подписку',
  '/deluser <id> — отозвать доступ и подписку',
  '/sub <id> — включить подписку',
  '/unsub <id> — выключить подписку',
].join('\n');
export const ADMIN_ID_HINT_TEXT =
  'Укажите Telegram ID цифрами, например /adduser 123456789';
export const USERS_EMPTY_TEXT = 'Сотрудников нет';
export const USERS_TITLE = 'Сотрудники:';
export const ADD_USER_TEXT =
  'Доступ выдан, подписка включена. Пользователь должен отправить боту /start';
export const DELETE_USER_TEXT = 'Доступ и подписка отозваны';
export const USER_NOT_FOUND_TEXT = 'Пользователь не найден';
export const SUBSCRIBED_TEXT = 'Подписка включена';
export const UNSUBSCRIBED_TEXT = 'Подписка выключена';
export const SUBSCRIBE_INACTIVE_TEXT =
  'Пользователь отключён: сначала выдайте доступ командой /adduser';
export const START_CONFIRMATION_TEXT =
  'Доступ подтверждён. Личный чат привязан к сотруднику. Выберите действие.';
export const MENU_TEXT = 'Главное меню. Выберите действие.';
export const EXPIRED_TEXT = 'Действие истекло. Откройте карточку снова';
export const CONFLICT_TEXT = 'Карточку уже изменили. Откройте её снова перед сохранением';
export const TEMP_ERROR_TEXT = 'Не удалось завершить действие. Откройте карточку и проверьте результат';
export const DATE_ERROR_TEXT =
  'Укажите дату в формате ДД.ММ, например 09.05, или пропустите этот шаг';
export const PHOTO_HINT_TEXT = 'Ответьте на приглашение одним изображением, отправленным как фото';
export const NAME_ERROR_TEXT = 'Введите значение длиной от 1 до 100 символов';
export const CANCELLED_TEXT = 'Диалог закрыт.';
export const PREVIOUS_CLOSED_TEXT = 'Предыдущий диалог закрыт.';
export const NOT_FOUND_TEXT = 'Карточка не найдена. Откройте список снова';
export const ARCHIVED_TEXT = 'Карточка в архиве';
export const TIMEZONE_ERROR_TEXT = 'Календарь недоступен: не настроен часовой пояс';

export const MENU_BUTTON = { text: 'Меню', data: 'menu' } as const;
export const CANCEL_BUTTON = { text: 'Отмена', data: 'cn' } as const;

export const MENU_KEYBOARD: InlineKeyboard = [
  [{ text: 'Спортсмены', data: 'ls:0' }],
  [{ text: 'Поиск', data: 'sr' }],
  [{ text: 'Добавить спортсмена', data: 'ad' }],
  [{ text: 'Ближайшие дни рождения', data: 'bd' }],
  [{ text: 'Без фотографий', data: 'np:0' }],
  [{ text: 'Статистика', data: 'st' }],
];

export function shortId(id: string): string {
  return `#${id.slice(0, 6)}`;
}

export function displayName(athlete: Athlete): string {
  return [athlete.lastName, athlete.firstName, athlete.middleName]
    .filter((part): part is string => part !== null && part.length > 0)
    .join(' ');
}

export function formatBirthDate(athlete: Athlete): string {
  if (athlete.birthDay === null || athlete.birthMonth === null) {
    return 'Дата не указана';
  }
  return `${String(athlete.birthDay).padStart(2, '0')}.${String(athlete.birthMonth).padStart(2, '0')}`;
}

export function formatDayMonth(day: number, month: number): string {
  return `${String(day).padStart(2, '0')}.${String(month).padStart(2, '0')}`;
}

function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

/** Фамилия, имя, отчество и короткий номер различают тёзок. */
export function cardLabel(athlete: Athlete): string {
  return truncate(`${displayName(athlete)} ${shortId(athlete.id)}`, 60);
}

export function cardText(athlete: Athlete): string {
  if (!athlete.isActive) {
    return `${ARCHIVED_TEXT}\n${displayName(athlete)} (${shortId(athlete.id)})`;
  }
  return [
    `${displayName(athlete)} (${shortId(athlete.id)})`,
    `День рождения: ${formatBirthDate(athlete)}`,
    `Фотография: ${athlete.photoFileId === null ? 'не добавлена' : 'есть'}`,
  ].join('\n');
}

export function cardKeyboard(athlete: Athlete): InlineKeyboard {
  if (!athlete.isActive) {
    return [[MENU_BUTTON]];
  }
  return [
    [{ text: 'Редактировать', data: `ed:${athlete.id}` }],
    [
      {
        text: athlete.photoFileId === null ? 'Добавить фотографию' : 'Заменить фотографию',
        data: `ph:${athlete.id}`,
      },
    ],
    [MENU_BUTTON],
  ];
}

export interface ListView {
  title: string;
  items: Athlete[];
  total: number;
  limit: number;
  offset: number;
  /** Строит `callback_data` страницы по смещению. */
  pageData: (offset: number) => string;
  emptyText: string;
  extraRow?: InlineKeyboard[number];
}

export function listText(view: ListView): string {
  if (view.total === 0) {
    return view.emptyText;
  }
  const pages = Math.max(1, Math.ceil(view.total / view.limit));
  const page = Math.floor(view.offset / view.limit) + 1;
  return `${view.title}. Страница ${page} из ${pages}, всего ${view.total}`;
}

export function listKeyboard(view: ListView): InlineKeyboard {
  const rows: InlineKeyboard = view.items.map((athlete) => [
    { text: cardLabel(athlete), data: `ca:${athlete.id}` },
  ]);
  const nav: InlineKeyboard[number] = [];
  if (view.offset > 0) {
    nav.push({ text: 'Назад', data: view.pageData(Math.max(0, view.offset - view.limit)) });
  }
  if (view.offset + view.limit < view.total) {
    nav.push({ text: 'Далее', data: view.pageData(view.offset + view.limit) });
  }
  if (nav.length > 0) {
    rows.push(nav);
  }
  if (view.extraRow !== undefined) {
    rows.push(view.extraRow);
  }
  rows.push([MENU_BUTTON]);
  return rows;
}

export function statsText(stats: {
  total: number;
  withPhoto: number;
  withoutPhoto: number;
  withoutBirthDate: number;
}): string {
  const share = stats.total === 0 ? '—' : `${Math.round((stats.withPhoto * 100) / stats.total)}%`;
  return [
    `Активных карточек: ${stats.total}`,
    `С фотографией: ${stats.withPhoto} (${share})`,
    `Без фотографии: ${stats.withoutPhoto}`,
    `Без даты рождения: ${stats.withoutBirthDate}`,
  ].join('\n');
}

/**
 * Тексты автоматических уведомлений TSK-005 (BOT_SPEC.md, «Уведомления и ошибки»).
 * Кнопки несут только префикс действия и внутренний ID спортсмена.
 */

/** Предел строк сводки и кнопок в одном сообщении. */
export const NOTIFY_SUMMARY_LIMIT = 30;

export const NOTIFY_SUMMARY_TITLE = 'Напоминания о днях рождения:';
export const NOTIFY_ADD_PHOTO_BUTTON_TEXT = 'Добавить фотографию';
export const NOTIFY_SUMMARY_MORE_HINT = 'Меню → Без фотографий';

/** Фамилия, имя и отчество входят в подпись; номер различает тёзок. */
export function notifyAthleteLabel(athlete: Athlete): string {
  return `${displayName(athlete)}, ${shortId(athlete.id)}`;
}

/** Относительный срок: «завтра» для одного дня, иначе «через N дн.». */
export function notifyDaysPhrase(daysFromToday: number): string {
  return daysFromToday === 1 ? 'завтра' : `через ${daysFromToday} дн.`;
}

/**
 * Строка сводки: дата, относительный срок, спортсмен и причина напоминания.
 * Формат повторяет BOT_SPEC.md для напоминаний за 3 и за 1 день.
 */
export function notifySummaryLine(athlete: Athlete, daysFromToday: number): string {
  const reason =
    daysFromToday === 1 ? 'Фотография пока не добавлена' : 'Фотография отсутствует';
  return `${formatBirthDate(athlete)} — ${notifyDaysPhrase(daysFromToday)}: ${notifyAthleteLabel(athlete)}. ${reason}`;
}

/**
 * Одна сводка на получателя в местный день.
 * Если спортсменов больше предела, остаток не перечисляется, а указывается путём в меню.
 */
export function notifySummaryText(
  entries: readonly { athlete: Athlete; daysFromToday: number }[],
  limit: number = NOTIFY_SUMMARY_LIMIT,
): string {
  const shown = entries.slice(0, limit);
  const lines = shown.map((entry) => notifySummaryLine(entry.athlete, entry.daysFromToday));
  const rest = entries.length - shown.length;
  const tail = rest > 0 ? [`Ещё ${rest}. ${NOTIFY_SUMMARY_MORE_HINT}`] : [];
  return [NOTIFY_SUMMARY_TITLE, ...lines, ...tail].join('\n');
}

/** Кнопки «Добавить фотографию» по спортсменам сводки, не больше предела. */
export function notifySummaryKeyboard(
  athletes: readonly Athlete[],
  limit: number = NOTIFY_SUMMARY_LIMIT,
): InlineKeyboard {
  return athletes
    .slice(0, limit)
    .map((athlete) => [{ text: NOTIFY_ADD_PHOTO_BUTTON_TEXT, data: `ph:${athlete.id}` }]);
}

/** Подпись к фото в день рождения. */
export function birthdayCaption(athlete: Athlete): string {
  return `Сегодня день рождения. ${notifyAthleteLabel(athlete)}`;
}

/** Текст в день рождения, когда фото нет или Telegram его не принял. */
export function birthdayText(athlete: Athlete): string {
  return `${birthdayCaption(athlete)}. Пришлите фотографию для поздравления`;
}

export function birthdayKeyboard(athlete: Athlete): InlineKeyboard {
  return [[{ text: NOTIFY_ADD_PHOTO_BUTTON_TEXT, data: `ph:${athlete.id}` }]];
}
