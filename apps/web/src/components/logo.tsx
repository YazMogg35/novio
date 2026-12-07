import { cn } from '@/lib/utils';

export function Logo({ className }: { className?: string }) {
  return (
    <img
      src="/logo-mark.png"
      alt="Novio"
      className={cn('h-6 w-auto select-none', className)}
      draggable={false}
    />
  );
}
