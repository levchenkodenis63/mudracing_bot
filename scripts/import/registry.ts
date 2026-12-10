/**
 * Локальный CLI импорта реестра (TSK-003).
 *
 * Команды:
 *   plan  — dry-run: читает CSV и локальную D1, пишет план и отчёт, не изменяя базу;
 *   apply — применяет сохранённый план к той же локальной базе после явной команды.
 *
 * Сеть не используется: Telegram и удалённая D1 не вызываются.
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { getPlatformProxy, unstable_readConfig } from 'wrangler';
import {
  applyImportPlan,
  buildApplyReport,
  buildImportPlan,
  buildPlanReport,
  createD1ImportStore,
  formatReport,
  sha256Hex,
} from '../../src/import/index';
import type {
  ApplyFailure,
  CsvError,
  ImportReport,
  ImportStore,
  ImportTarget,
} from '../../src/import/index';

const EXIT_OK = 0;
const EXIT_UNEXPECTED = 1;
const EXIT_USAGE = 2;
const EXIT_STATE = 3;
const EXIT_BLOCKED = 4;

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
  console.error(`Локальный импорт реестра спортсменов (dry-run по умолчанию).

  npm run import:registry -- plan  --input <файл.csv> --plan <план.json> --persist-to <каталог D1> [--report <отчёт.json>]
  npm run import:registry -- apply --input <файл.csv> --plan <план.json> --persist-to <каталог D1> [--report <отчёт.json>]

plan   проверяет CSV, печатает план и пишет файл плана, не изменяя базу.
apply  применяет тот же план к той же локальной D1 после явной команды.

Коды завершения:
  0 — успех;
  2 — ошибка аргументов или структуры входа;
  3 — несовпадение плана, контрольной суммы входа или выбранной базы;
  4 — применение завершено, но остались блокирующие строки.

Артефакты и состояние D1 держите в игнорируемом каталоге imports/ или вне репозитория.
Для строк без даты решение о создании вносится в план: "decisions": { "<строка>": "create" }.
Для актуализации карточки добавьте в план updates: [{ "line": <строка>, "athleteId": "...", "expectedVersion": 1 }].`);
}

async function readTextFile(path: string, role: string): Promise<string> {
  try {
    return await readFile(resolve(path), 'utf8');
  } catch (error) {
    throw new CliError(`не удалось прочитать ${role} «${path}»: ${describe(error)}`, EXIT_USAGE);
  }
}

async function writeJson(path: string, value: unknown): Promise<void> {
  const target = resolve(path);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
}

function readTarget(persistTo: string): ImportTarget {
  const persistPath = resolve(persistTo);
  let database = 'DB';
  try {
    const config = unstable_readConfig({ config: CONFIG_PATH }, { hideWarnings: true });
    const entry = config.d1_databases?.[0];
    if (entry !== undefined && typeof entry.database_name === 'string') {
      database = entry.database_name;
    }
  } catch (error) {
    throw new CliError(
      `не удалось прочитать ${CONFIG_PATH}: ${describe(error)}`,
      EXIT_STATE,
    );
  }
  return { database, persistTo: persistPath };
}

function isMissingTableError(error: unknown): boolean {
  const message = describe(error);
  return message.includes('no such table') || message.includes('does not exist');
}

/** Локальная D1 через Wrangler; удалённые привязки отключены. */
async function withStore<T>(
  target: ImportTarget,
  action: (store: ImportStore) => Promise<T>,
): Promise<T> {
  let proxy;
  try {
    // Wrangler хранит локальное состояние в подкаталоге v3: это то же место,
    // которое использует wrangler d1 migrations apply --local --persist-to <путь>.
    proxy = await getPlatformProxy({
      configPath: CONFIG_PATH,
      persist: { path: join(target.persistTo, 'v3') },
      remoteBindings: false,
    });
  } catch (error) {
    throw new CliError(
      `не удалось открыть локальную D1 «${target.persistTo}»: ${describe(error)}`,
      EXIT_STATE,
    );
  }
  try {
    const store = createD1ImportStore(proxy.env.DB);
    return await action(store);
  } catch (error) {
    if (isMissingTableError(error)) {
      throw new CliError(
        `в локальной базе «${target.persistTo}» нет таблицы athletes; примените миграции: npx wrangler d1 migrations apply DB --local --persist-to ${target.persistTo}`,
        EXIT_STATE,
      );
    }
    throw error;
  } finally {
    await proxy.dispose();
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

function describeFailure(error: ApplyFailure): string {
  switch (error) {
    case 'plan_invalid':
      return 'файл плана повреждён или имеет неподдерживаемый формат';
    case 'input_mismatch':
      return 'контрольная сумма --input не совпадает с планом; пересоберите план';
    case 'target_mismatch':
      return 'выбранная локальная база не совпадает с базой плана; укажите тот же --persist-to';
  }
}

async function writeOptionalReport(path: string | undefined, report: ImportReport): Promise<void> {
  if (path !== undefined) {
    await writeJson(path, report);
  }
}

async function runPlan(options: {
  inputPath: string;
  planPath: string;
  persistTo: string;
  reportPath: string | undefined;
}): Promise<number> {
  const csvText = await readTextFile(options.inputPath, 'входной файл');
  const inputSha256 = await sha256Hex(csvText);
  const target = readTarget(options.persistTo);

  const outcome = await withStore(target, async (store) => {
    const cards = await store.listCards();
    return buildImportPlan({
      csvText,
      cards,
      inputName: basename(resolve(options.inputPath)),
      inputSha256,
      target,
      now: new Date().toISOString(),
    });
  });
  if (!outcome.ok) {
    throw new CliError(describeCsvError(outcome.error), EXIT_USAGE);
  }

  await writeJson(options.planPath, outcome.plan);
  const report = buildPlanReport(outcome.plan);
  console.log(formatReport(report));
  await writeOptionalReport(options.reportPath, report);
  return EXIT_OK;
}

async function runApply(options: {
  inputPath: string;
  planPath: string;
  persistTo: string;
  reportPath: string | undefined;
}): Promise<number> {
  const csvText = await readTextFile(options.inputPath, 'входной файл');
  const inputSha256 = await sha256Hex(csvText);
  const target = readTarget(options.persistTo);
  const planText = await readTextFile(options.planPath, 'файл плана');

  let plan: unknown;
  try {
    plan = JSON.parse(planText);
  } catch (error) {
    throw new CliError(`файл плана не является корректным JSON: ${describe(error)}`, EXIT_STATE);
  }

  const outcome = await withStore(target, async (store) =>
    applyImportPlan(store, {
      plan,
      csvText,
      inputSha256,
      target,
      now: new Date().toISOString(),
    }),
  );
  if (!outcome.ok) {
    throw new CliError(describeFailure(outcome.error), EXIT_STATE);
  }

  const report = buildApplyReport(outcome.plan, outcome.rows);
  console.log(formatReport(report));
  await writeOptionalReport(options.reportPath, report);
  return report.blocked ? EXIT_BLOCKED : EXIT_OK;
}

async function main(argv: string[]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        input: { type: 'string' },
        plan: { type: 'string' },
        'persist-to': { type: 'string' },
        report: { type: 'string' },
        help: { type: 'boolean' },
      },
    });
  } catch (error) {
    console.error(`ошибка аргументов: ${describe(error)}`);
    printUsage();
    return EXIT_USAGE;
  }

  const command = parsed.positionals[0];
  if (parsed.values.help === true) {
    printUsage();
    return EXIT_OK;
  }
  if (command !== 'plan' && command !== 'apply') {
    console.error('укажите команду plan или apply');
    printUsage();
    return EXIT_USAGE;
  }

  const inputPath = parsed.values.input;
  const planPath = parsed.values.plan;
  const persistTo = parsed.values['persist-to'];
  if (typeof inputPath !== 'string' || typeof planPath !== 'string' || typeof persistTo !== 'string') {
    console.error('обязательны --input, --plan и --persist-to');
    printUsage();
    return EXIT_USAGE;
  }

  const options = {
    inputPath,
    planPath,
    persistTo,
    reportPath: typeof parsed.values.report === 'string' ? parsed.values.report : undefined,
  };

  try {
    return command === 'plan' ? await runPlan(options) : await runApply(options);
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
