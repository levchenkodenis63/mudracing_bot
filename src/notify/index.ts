/**
 * Публичный интерфейс рассылки уведомлений TSK-005.
 * Побочных эффектов при импорте нет: тик запускает `scheduled` в `src/index.ts`.
 */
export { MAX_TICK_OPERATIONS, SEND_WINDOW_START_HOUR } from './budget';
export { localHourOf, sendDateKey } from './local';
export { classifyTelegramResult } from './outcome';
export { planBirthdays, planReminders } from './plan';
export { CALENDAR_WINDOW_DAYS, runNotificationTick } from './tick';
export type { NotifyTickInput, NotifyTickResult } from './tick';
