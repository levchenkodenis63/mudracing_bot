import { describe, expect, it } from 'vitest';
import { isValidTimeZone, localDateOf, upcomingBirthdays } from '../src/calendar';

const person = (name: string, day: number | null, month: number | null) => ({
  name,
  birthDay: day,
  birthMonth: month,
});

function run(now: string, athletes: ReturnType<typeof person>[], days = 30) {
  return upcomingBirthdays({ now: new Date(now), timeZone: 'Europe/Moscow', days, athletes }).map(
    (event) => `${event.athlete.name}:${event.date.year}-${event.date.month}-${event.date.day}`,
  );
}

describe('K7. Календарь ближайших дней рождения', () => {
  it('переходит через границу декабря и января и сортирует по дате', () => {
    const result = run('2026-12-20T09:00:00Z', [
      person('Январь', 5, 1),
      person('Новый год', 31, 12),
      person('Поздно', 25, 1),
      person('Сегодня', 20, 12),
    ]);
    expect(result).toEqual(['Сегодня:2026-12-20', 'Новый год:2026-12-31', 'Январь:2027-1-5']);
  });

  it('29.02 отмечается 28.02 в невисокосный год и 29.02 в високосный', () => {
    const athletes = [person('Високосный', 29, 2), person('Обычный', 28, 2)];
    expect(run('2027-02-20T09:00:00Z', athletes)).toEqual([
      'Обычный:2027-2-28',
      'Високосный:2027-2-28',
    ]);
    expect(run('2028-02-20T09:00:00Z', athletes)).toEqual([
      'Обычный:2028-2-28',
      'Високосный:2028-2-29',
    ]);
  });

  it('использует местную дату Europe/Moscow, а не дату UTC', () => {
    // 22:30 UTC 10 декабря — уже 01:30 11 декабря в Москве.
    const now = new Date('2026-12-10T22:30:00Z');
    expect(localDateOf(now, 'Europe/Moscow')).toEqual({ year: 2026, month: 12, day: 11 });
    expect(localDateOf(now, 'UTC')).toEqual({ year: 2026, month: 12, day: 10 });
    const athletes = [person('Вчера по Москве', 10, 12), person('Сегодня по Москве', 11, 12)];
    expect(run('2026-12-10T22:30:00Z', athletes)).toEqual(['Сегодня по Москве:2026-12-11']);
  });

  it('окно из 30 дней включает сегодня и исключает 31-й день', () => {
    const athletes = [person('Первый', 1, 12), person('Последний', 30, 12), person('Лишний', 31, 12)];
    expect(run('2026-12-01T09:00:00Z', athletes)).toEqual(['Первый:2026-12-1', 'Последний:2026-12-30']);
  });

  it('пропускает карточки без даты', () => {
    expect(run('2026-12-01T09:00:00Z', [person('Без даты', null, null)])).toEqual([]);
  });

  it('отклоняет неверный пояс и окно', () => {
    expect(isValidTimeZone('Europe/Moscow')).toBe(true);
    expect(isValidTimeZone('Mars/Olympus')).toBe(false);
    expect(isValidTimeZone(undefined)).toBe(false);
    expect(() =>
      upcomingBirthdays({ now: new Date(), timeZone: 'Mars/Olympus', days: 30, athletes: [] }),
    ).toThrow();
    expect(() =>
      upcomingBirthdays({ now: new Date(), timeZone: 'UTC', days: 0, athletes: [] }),
    ).toThrow();
  });
});
