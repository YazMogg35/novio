/** Languages of the code block, as in `codeBlockOptions.supportedLanguages` (@blocknote/code-block). */
export type SupportedCodeLanguages = Record<string, { name: string; aliases?: string[] }>;

/**
 * Canonical key of a code block language: Markdown and pasted HTML keep the fence's name ("ts",
 * "py", "JS"…), but BlockNote's language selector only accepts the keys and throws on anything
 * else, which breaks the whole page. Unknown languages give `fallback`.
 */
export function canonicalCodeLanguage<T extends string | undefined>(
  language: string | undefined,
  supported: SupportedCodeLanguages,
  fallback: T,
): string | T {
  const wanted = language?.trim().toLowerCase();
  if (!wanted) return fallback;
  for (const [key, { aliases }] of Object.entries(supported)) {
    if (key.toLowerCase() === wanted || aliases?.some((alias) => alias.toLowerCase() === wanted))
      return key;
  }
  return fallback;
}
