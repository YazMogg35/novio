import { FileText, Folder, FolderOpen, Shapes, Table2 } from 'lucide-react';
import { cn } from '@/lib/utils';

export function PageIcon({
  icon,
  className,
  kind,
  open,
}: {
  icon: string | null;
  className?: string;
  kind?: string;
  /** Folder shown expanded. */
  open?: boolean;
}) {
  if (icon)
    return (
      <span
        className={cn(
          'inline-flex w-5 shrink-0 justify-center text-[15px] leading-none',
          className,
        )}
      >
        {icon}
      </span>
    );
  const Fallback =
    kind === 'database'
      ? Table2
      : kind === 'folder'
        ? open
          ? FolderOpen
          : Folder
        : kind === 'whiteboard'
          ? Shapes
          : FileText;
  return (
    <Fallback
      className={cn('size-[18px] shrink-0 text-muted-foreground', className)}
      strokeWidth={1.75}
    />
  );
}

export const EMOJI_CHOICES = [
  '📄',
  '📝',
  '📌',
  '📁',
  '📚',
  '📅',
  '✅',
  '💡',
  '🎯',
  '🚀',
  '⭐',
  '❤️',
  '🔥',
  '🧠',
  '🛠️',
  '💼',
  '🏠',
  '✈️',
  '🍳',
  '🎵',
  '📷',
  '💰',
  '🌱',
  '🐛',
];
