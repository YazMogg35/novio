import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useTheme } from '@/lib/theme';

/** emoji-mart picker (vanilla web component), loaded on demand with its data bundled locally. */
export function EmojiPicker({ onSelect }: { onSelect: (emoji: string) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const { i18n } = useTranslation();
  const { resolved } = useTheme();
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;

  useEffect(() => {
    let cancelled = false;
    const host = ref.current;
    void (async () => {
      const [{ Picker }, data, locale] = await Promise.all([
        import('emoji-mart'),
        import('@emoji-mart/data'),
        i18n.language === 'en'
          ? Promise.resolve(undefined)
          : import('@emoji-mart/data/i18n/fr.json').then((m) => m.default),
      ]);
      if (cancelled || !host) return;
      const picker = new Picker({
        data: data.default,
        i18n: locale,
        theme: resolved,
        previewPosition: 'none',
        skinTonePosition: 'search',
        autoFocus: true,
        onEmojiSelect: (e: { native: string }) => onSelectRef.current(e.native),
      });
      host.replaceChildren(picker as unknown as Node);
    })();
    return () => {
      cancelled = true;
      host?.replaceChildren();
    };
  }, [i18n.language, resolved]);

  return <div ref={ref} className="min-h-[435px] min-w-[352px]" data-testid="emoji-picker" />;
}
