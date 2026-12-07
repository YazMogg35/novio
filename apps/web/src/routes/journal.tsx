import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toDay } from '@novio/shared';
import { CalendarDays, ChevronLeft, ChevronRight, PenLine } from 'lucide-react';
import { useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { usePages } from '@/lib/queries';
import { cn } from '@/lib/utils';
import { useWorkspaceContext } from './outlet-context';
import { PageView } from './page-view';

const parseDay = (day: string) => new Date(`${day}T00:00:00`);
const addDays = (day: string, n: number) => {
  const d = parseDay(day);
  d.setDate(d.getDate() + n);
  return toDay(d);
};
/** Monday of the week containing `day`. */
const weekStart = (day: string) => addDays(day, -((parseDay(day).getDay() + 6) % 7));
const isDay = (v: string | undefined): v is string =>
  Boolean(v && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(parseDay(v).getTime()));

/** Daily journal: week strip, then the entry of the selected day (or a button to create it). */
export function JournalPage() {
  const { t, i18n } = useTranslation();
  const { workspace, sidebarCollapsed } = useWorkspaceContext();
  const params = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { user, setUser } = useAuth();
  const today = toDay(new Date());
  const date = isDay(params.date) ? params.date : today;
  const from = weekStart(date);
  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(from, i)), [from]);
  const to = days[6]!;

  const journal = useQuery({
    queryKey: ['journal', workspace.id, from, to],
    queryFn: () => api.journal.list(workspace.id, from, to),
  });
  const pages = usePages(workspace.id);
  const templates = (pages.data ?? []).filter((p) => p.isTemplate);
  const templateId = user?.preferences.journalTemplates?.[workspace.id] ?? null;
  const entry = journal.data?.entries.find((e) => e.date === date);

  const go = (day: string) => void navigate(`/w/${workspace.id}/journal/${day}`);
  const longDate = (day: string) => {
    const text = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'full' }).format(
      parseDay(day),
    );
    return text.charAt(0).toUpperCase() + text.slice(1);
  };

  useEffect(() => {
    document.title = `${t('journal.title')} · Novio`;
  }, [t]);

  const create = useMutation({
    mutationFn: () => api.journal.open(workspace.id, date, { title: longDate(date), templateId }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['journal', workspace.id] });
      void qc.invalidateQueries({ queryKey: ['pages', workspace.id] });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const chooseTemplate = async (id: string | null) => {
    const updated = await api.me.update({
      preferences: {
        journalTemplates: { ...(user?.preferences.journalTemplates ?? {}), [workspace.id]: id },
      },
    });
    setUser(updated);
  };

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <div
        className={cn(
          'flex shrink-0 items-center justify-center gap-1 border-b px-3 py-2 pl-12 print:hidden',
          !sidebarCollapsed && 'md:pl-3',
        )}
      >
        <Button
          variant="ghost"
          size="icon"
          onClick={() => go(addDays(date, -7))}
          aria-label={t('journal.previousWeek')}
        >
          <ChevronLeft />
        </Button>
        <div role="tablist" aria-label={t('journal.title')} className="flex gap-0.5 sm:gap-1">
          {days.map((day) => {
            const has = journal.data?.entries.some((e) => e.date === day);
            const d = parseDay(day);
            return (
              <button
                key={day}
                type="button"
                role="tab"
                aria-selected={day === date}
                aria-label={longDate(day)}
                onClick={() => go(day)}
                className={cn(
                  'flex w-10 flex-col items-center rounded-md py-1 text-xs sm:w-14',
                  day === date ? 'bg-primary text-primary-foreground' : 'hover:bg-muted',
                  day === today && day !== date && 'text-primary',
                )}
              >
                <span className="opacity-80">
                  {new Intl.DateTimeFormat(i18n.language, { weekday: 'short' }).format(d)}
                </span>
                <span className="text-sm font-semibold">{d.getDate()}</span>
                <span
                  className={cn(
                    'mt-0.5 size-1 rounded-full',
                    has ? 'bg-current' : 'bg-transparent',
                  )}
                  aria-hidden
                />
              </button>
            );
          })}
        </div>
        <Button
          variant="ghost"
          size="icon"
          onClick={() => go(addDays(date, 7))}
          aria-label={t('journal.nextWeek')}
        >
          <ChevronRight />
        </Button>
        <Popover>
          <PopoverTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              aria-label={t('journal.pickDate')}
              title={t('journal.pickDate')}
            >
              <CalendarDays />
            </Button>
          </PopoverTrigger>
          <PopoverContent className="p-2">
            <input
              type="date"
              aria-label={t('journal.pickDate')}
              className="rounded border bg-background px-2 py-1 text-sm"
              value={date}
              onChange={(e) => isDay(e.target.value) && go(e.target.value)}
            />
          </PopoverContent>
        </Popover>
        {date !== today && (
          <Button variant="ghost" size="sm" onClick={() => go(today)}>
            {t('journal.today')}
          </Button>
        )}
      </div>

      {entry ? (
        <PageView key={entry.pageId} pageId={entry.pageId} />
      ) : (
        <div className="flex-1 overflow-y-auto">
          <div className="mx-auto max-w-[900px] px-6 pt-16 md:px-24">
            <h1 className="text-[40px] font-bold leading-tight tracking-tight">
              {longDate(date)}
              {date === today && (
                <span className="ml-3 align-middle text-lg font-medium text-primary">
                  {t('journal.today')}
                </span>
              )}
            </h1>
            {journal.isSuccess && (
              <div className="mt-8 flex flex-col items-center gap-3 rounded-lg border border-dashed p-10 text-sm text-muted-foreground">
                <PenLine className="size-6" />
                <p>{t('journal.empty')}</p>
                <Button onClick={() => create.mutate()} disabled={create.isPending}>
                  {t('journal.create')}
                </Button>
                {templates.length > 0 && (
                  <label className="flex items-center gap-2 text-xs">
                    {t('journal.template')}
                    <select
                      className="rounded border bg-background px-1.5 py-1 text-xs"
                      value={templateId ?? ''}
                      onChange={(e) => void chooseTemplate(e.target.value || null)}
                    >
                      <option value="">{t('journal.noTemplate')}</option>
                      {templates.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.title || t('common.untitled')}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
