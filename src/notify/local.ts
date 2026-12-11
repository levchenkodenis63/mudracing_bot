/**
 * Местные дата и час для планировщика.
 * Пояс — `APP_TIMEZONE`; дата берётся существующей функцией `localDateOf`,
 * здесь добавлены только час и ключ дня для журнала.
 */
import type { LocalDate } from '../calendar';

/**
 * Местный час в формате 0–23.
 * `hourCycle: 'h23'` отличается от `hour12: false` тем, что полночь даёт 00, а не 24,
 * иначе окно отправки открывалось бы на час раньше.
 */
export function localHourOf(now: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: 'numeric',
    hourCycle: 'h23',
  }).formatToParts(now);
  const value = parts.find((part) => part.type === 'hour')?.value;
  return Number(value);
}

/** Ключ местного дня журнала: `YYYY-MM-DD`. */
export function sendDateKey(date: LocalDate): string {
  const month = String(date.month).padStart(2, '0');
  const day = String(date.day).padStart(2, '0');
  return `${date.year}-${month}-${day}`;
}
