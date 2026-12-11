/**
 * План отправок тика: чистые функции без D1 и Telegram.
 * Источник событий — календарная функция TSK-004, поэтому 29.02 в невисокосный год
 * приходит как 28.02, а переходы декабря и года уже учтены там.
 */
import type { Athlete } from '../athletes';
import type { BirthdayEvent } from '../calendar';

/** Сроки напоминаний об отсутствии фото. */
export const REMINDER_DAYS: readonly number[] = [1, 3];

/** Строка сводки напоминаний. */
export interface ReminderEntry {
  athlete: Athlete;
  daysFromToday: number;
}

/** Устойчивый порядок по фамилии, имени и внутреннему ID. */
export function compareAthleteName(a: Athlete, b: Athlete): number {
  return (
    a.lastName.localeCompare(b.lastName, 'ru') ||
    a.firstName.localeCompare(b.firstName, 'ru') ||
    a.id.localeCompare(b.id)
  );
}

/**
 * Сводка напоминаний: только спортсмены без фото и только сроки 1 и 3 дня.
 * Ближайший срок идёт первым, внутри срока — по имени:
 * порядок не зависит от порядка строк D1.
 */
export function planReminders(events: readonly BirthdayEvent<Athlete>[]): ReminderEntry[] {
  return events
    .filter(
      (event) =>
        REMINDER_DAYS.includes(event.daysFromToday) && event.athlete.photoFileId === null,
    )
    .map((event) => ({ athlete: event.athlete, daysFromToday: event.daysFromToday }))
    .sort((a, b) =>
      a.daysFromToday === b.daysFromToday
        ? compareAthleteName(a.athlete, b.athlete)
        : a.daysFromToday - b.daysFromToday,
    );
}

/** Уведомления в день рождения: срок 0, с фото и без него. */
export function planBirthdays(events: readonly BirthdayEvent<Athlete>[]): Athlete[] {
  return events
    .filter((event) => event.daysFromToday === 0)
    .map((event) => event.athlete)
    .sort(compareAthleteName);
}
