import type { DbColor } from '@novio/shared';

/** Tag colours of select options (light / dark). */
export const OPTION_COLORS: Record<DbColor, string> = {
  gray: 'bg-stone-200/70 text-stone-800 dark:bg-stone-700/60 dark:text-stone-100',
  brown: 'bg-amber-900/15 text-amber-950 dark:bg-amber-900/50 dark:text-amber-100',
  orange: 'bg-orange-200/70 text-orange-900 dark:bg-orange-900/50 dark:text-orange-100',
  yellow: 'bg-yellow-200/80 text-yellow-900 dark:bg-yellow-800/50 dark:text-yellow-100',
  green: 'bg-emerald-200/70 text-emerald-900 dark:bg-emerald-900/50 dark:text-emerald-100',
  blue: 'bg-sky-200/70 text-sky-900 dark:bg-sky-900/50 dark:text-sky-100',
  purple: 'bg-violet-200/70 text-violet-900 dark:bg-violet-900/50 dark:text-violet-100',
  pink: 'bg-pink-200/70 text-pink-900 dark:bg-pink-900/50 dark:text-pink-100',
  red: 'bg-red-200/70 text-red-900 dark:bg-red-900/50 dark:text-red-100',
};

export const COLOR_ORDER: DbColor[] = [
  'gray',
  'brown',
  'orange',
  'yellow',
  'green',
  'blue',
  'purple',
  'pink',
  'red',
];
