import { useTranslation } from 'react-i18next';

const format = (value: unknown): string => {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) return value.map(format).join(', ');
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
};

/** Read-only properties of a page (e.g. YAML frontmatter of an imported Markdown file). */
export function PageProperties({ properties }: { properties: Record<string, unknown> | null }) {
  const { t } = useTranslation();
  const entries = Object.entries(properties ?? {});
  if (entries.length === 0) return null;
  return (
    <section aria-label={t('properties.title')} className="mt-3 text-sm">
      <dl className="grid grid-cols-[minmax(6rem,10rem)_1fr] gap-x-4 gap-y-1">
        {entries.map(([key, value]) => (
          <div key={key} className="contents">
            <dt className="truncate text-muted-foreground">{key}</dt>
            <dd className="min-w-0 break-words">{format(value)}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
