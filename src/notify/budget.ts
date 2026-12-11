/**
 * Бюджет вызовов одного тика рассылки TSK-005.
 * Считаются все обращения к D1 и Telegram: один тик не должен упираться
 * в лимиты Worker и Telegram, поэтому остаток переносится на следующий час.
 */

/** Верхняя граница суммы вызовов D1 и Telegram на один тик. */
export const MAX_TICK_OPERATIONS = 40;

/** Начало окна отправки по местному времени: раньше тик молчит. */
export const SEND_WINDOW_START_HOUR = 9;

/** Предел удаляемых строк за тик для каждой служебной таблицы. */
export const CLEANUP_LIMIT = 100;

/**
 * Резерв на одну доставку: захват строки журнала, не больше двух вызовов Telegram
 * (фото и запасной текст при явном 400) и запись итога.
 */
export const ATTEMPT_OPERATIONS = 4;

export type TickOperation = 'db' | 'telegram';

/**
 * Счётчик вызовов. Перед каждым вызовом проверяется остаток,
 * поэтому фактическое число вызовов не превышает `MAX_TICK_OPERATIONS`.
 */
export class TickBudget {
  db = 0;
  telegram = 0;

  get total(): number {
    return this.db + this.telegram;
  }

  get remaining(): number {
    return MAX_TICK_OPERATIONS - this.total;
  }

  /** Проверка перед началом доставки: остаток должен покрывать всю попытку целиком. */
  canAfford(operations: number): boolean {
    return this.remaining >= operations;
  }

  /** Списывает один вызов; `false` означает исчерпанный бюджет. */
  spend(operation: TickOperation): boolean {
    if (this.total >= MAX_TICK_OPERATIONS) {
      return false;
    }
    if (operation === 'db') {
      this.db += 1;
    } else {
      this.telegram += 1;
    }
    return true;
  }
}
