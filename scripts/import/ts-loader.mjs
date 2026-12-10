/**
 * Resolve-хук для локального CLI: относительные импорты без расширения
 * из `.ts`-файлов разрешаются как `.ts`. Остальные запросы не меняются.
 */
export async function resolve(specifier, context, nextResolve) {
  try {
    return await nextResolve(specifier, context);
  } catch (error) {
    const relative = specifier.startsWith('./') || specifier.startsWith('../');
    if (relative && context.parentURL?.endsWith('.ts')) {
      try {
        return await nextResolve(`${specifier}.ts`, context);
      } catch {
        // Ниже возвращается исходная ошибка разрешения.
      }
    }
    throw error;
  }
}
