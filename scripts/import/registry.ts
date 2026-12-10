/**
 * Локальный CLI импорта реестра (TSK-003).
 *
 *   --input <файл.csv> --persist-to <каталог D1>          проверка без записи;
 *   --input <файл.csv> --persist-to <каталог D1> --apply  добавление новых карточек.
 *
 * Сеть не используется: Telegram и удалённая D1 не вызываются.
 */

import { basename, join, resolve } from 'node:path';
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { getPlatformProxy } from 'wrangler';
import { buildReport, formatReport, runImport } from '../../src/import/index';
import type { CsvError } from '../../src/import/index';

const EXIT_OK = 0;
const EXIT_UNEXPECTED = 1;
const EXIT_USAGE = 2;
const EXIT_STATE = 3;
const EXIT_ROW_ERRORS = 4;

const CONFIG_PATH = resolve('wrangler.jsonc');

class CliError extends Error {
  code: number;

  constructor(message: string, code: number) {
    super(message);
    this.code = code;
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function printUsage(): void {
  console.error(`Локальный импорт реестра спортсменов.

  npm run import:registry -- --input <файл.csv> --persist-to <каталог D1>
  npm run import:registry -- --input <файл.csv> --persist-to <каталог D1> --apply

Без --apply команда только проверяет CSV и показывает результат.
С --apply добавляются новые карточки; уже загруженные строки пропускаются.

Коды завершения:
  0 — успех;
  1 — непредвиденная ошибка;
  2 — ошибка аргументов или структуры CSV;
  3 — локальная D1 недоступна или не содержит таблицу athletes;
  4 — импорт выполнен, но есть строки с ошибками.`);
}

async function readInput(path: string): Promise<string> {
  try {
    return await readFile(resolve(path), 'utf8');
  } catch (error) {
    throw new CliError(`не удалось прочитать «${path}»: ${describe(error)}`, EXIT_USAGE);
  }
}

function describeCsvError(error: CsvError): string {
  switch (error) {
    case 'empty_input':
      return 'входной файл пуст';
    case 'header_invalid':
      return 'первая строка должна содержать заголовки «Ф.И.О.» и «Дата» в этом порядке';
    case 'unterminated_quote':
      return 'в CSV не закрыта кавычка';
  }
}

function isMissingTableError(error: unknown): boolean {
  const message = describe(error);
  return message.includes('no such table') || message.includes('does not exist');
}

async function withDatabase<T>(
  persistTo: string,
  action: (db: D1Database) => Promise<T>,
): Promise<T> {
  const persistPath = resolve(persistTo);
  let proxy;
  try {
    // Wrangler хранит локальное состояние в подкаталоге v3: это то же место,
    // которое использует wrangler d1 migrations apply --local --persist-to <путь>.
    proxy = await getPlatformProxy({
      configPath: CONFIG_PATH,
      persist: { path: join(persistPath, 'v3') },
      remoteBindings: false,
    });
  } catch (error) {
    throw new CliError(
      `не удалось открыть локальную D1 «${persistPath}»: ${describe(error)}`,
      EXIT_STATE,
    );
  }
  try {
    return await action(proxy.env.DB);
  } catch (error) {
    if (isMissingTableError(error)) {
      throw new CliError(
        `в локальной базе «${persistPath}» нет таблицы athletes; примените миграции: npx wrangler d1 migrations apply DB --local --persist-to ${persistPath}`,
        EXIT_STATE,
      );
    }
    throw error;
  } finally {
    await proxy.dispose();
  }
}

async function main(argv: string[]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: false,
      options: {
        input: { type: 'string' },
        'persist-to': { type: 'string' },
        apply: { type: 'boolean' },
        help: { type: 'boolean' },
      },
    });
  } catch (error) {
    console.error(`ошибка аргументов: ${describe(error)}`);
    printUsage();
    return EXIT_USAGE;
  }

  if (parsed.values.help === true) {
    printUsage();
    return EXIT_OK;
  }

  const inputPath = parsed.values.input;
  const persistTo = parsed.values['persist-to'];
  if (typeof inputPath !== 'string' || typeof persistTo !== 'string') {
    console.error('обязательны --input и --persist-to');
    printUsage();
    return EXIT_USAGE;
  }

  const apply = parsed.values.apply === true;

  try {
    const csvText = await readInput(inputPath);
    const outcome = await withDatabase(persistTo, async (db) =>
      runImport({ csvText, db, apply }),
    );
    if (!outcome.ok) {
      throw new CliError(describeCsvError(outcome.error), EXIT_USAGE);
    }

    const report = buildReport(apply, outcome.rows);
    console.log(
      formatReport(report, {
        inputName: basename(resolve(inputPath)),
        persistTo: resolve(persistTo),
      }),
    );
    return report.hasErrors ? EXIT_ROW_ERRORS : EXIT_OK;
  } catch (error) {
    if (error instanceof CliError) {
      console.error(`ошибка: ${error.message}`);
      return error.code;
    }
    console.error(`непредвиденная ошибка: ${describe(error)}`);
    return EXIT_UNEXPECTED;
  }
}

const exitCode = await main(process.argv.slice(2));
process.exitCode = exitCode;
