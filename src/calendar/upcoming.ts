/**
 * Ближайшие дни рождения: чистая функция без Telegram и D1.
 * Окно — `days` местных календарных дней, включая сегодня, в заданном поясе IANA.
 * 29.02 в невисокосный год отмечается 28.02.
 */

export interface BirthDateFields {
  birthDay: number | null;
  birthMonth: number | null;
}

export interface LocalDate {
  year: number;
  month: number;
  day: number;
}

export interface BirthdayEvent<T extends BirthDateFields> {
  athlete: T;
  /** Местная дата события. */
  date: LocalDate;
  /** Число дней от местной сегодняшней даты. */
  daysFromToday: number;
}

export interface UpcomingBirthdaysInput<T extends BirthDateFields> {
  now: Date;
  timeZone: string;
  days: number;
  athletes: readonly T[];
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/** Проверка пояса IANA; неверное значение даёт `false`, а не исключение. */
export function isValidTimeZone(timeZone: unknown): timeZone is string {
  if (typeof timeZone !== 'string' || timeZone.length === 0) {
    return false;
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

/** Местная гражданская дата момента `now` в поясе `timeZone`. */
export function localDateOf(now: Date, timeZone: string): LocalDate {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
  }).formatToParts(now);
  const read = (type: string): number => Number(parts.find((part) => part.type === type)?.value);
  return { year: read('year'), month: read('month'), day: read('day') };
}

export function upcomingBirthdays<T extends BirthDateFields>(
  input: UpcomingBirthdaysInput<T>,
): BirthdayEvent<T>[] {
  if (!Number.isInteger(input.days) || input.days < 1 || input.days > 366) {
    throw new RangeError('days_out_of_range');
  }
  if (!isValidTimeZone(input.timeZone)) {
    throw new RangeError('time_zone_invalid');
  }

  const byKey = new Map<number, T[]>();
  for (const athlete of input.athletes) {
    if (athlete.birthDay === null || athlete.birthMonth === null) {
      continue;
    }
    const key = athlete.birthMonth * 100 + athlete.birthDay;
    const list = byKey.get(key);
    if (list === undefined) {
      byKey.set(key, [athlete]);
    } else {
      list.push(athlete);
    }
  }

  const today = localDateOf(input.now, input.timeZone);
  const base = Date.UTC(today.year, today.month - 1, today.day);
  const events: BirthdayEvent<T>[] = [];

  for (let offset = 0; offset < input.days; offset += 1) {
    const current = new Date(base + offset * DAY_MS);
    const date: LocalDate = {
      year: current.getUTCFullYear(),
      month: current.getUTCMonth() + 1,
      day: current.getUTCDate(),
    };
    const matches = [...(byKey.get(date.month * 100 + date.day) ?? [])];
    if (date.month === 2 && date.day === 28 && !isLeapYear(date.year)) {
      matches.push(...(byKey.get(229) ?? []));
    }
    for (const athlete of matches) {
      events.push({ athlete, date, daysFromToday: offset });
    }
  }
  return events;
}
