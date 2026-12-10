/**
 * Контрольная сумма входа и стабильные ID строк плана.
 *
 * Web Crypto доступен и в Node, и в Workers runtime, поэтому модуль
 * используется локальным CLI и тестами без дополнительных зависимостей.
 */

const encoder = new TextEncoder();

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(text));
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * ID создания устойчив при повторном запуске того же файла:
 * он выводится из контрольной суммы входа и номера строки.
 */
export async function planRowId(inputSha256: string, line: number): Promise<string> {
  const digest = await sha256Hex(`${inputSha256}:${line}`);
  return `imp_${digest.slice(0, 32)}`;
}
