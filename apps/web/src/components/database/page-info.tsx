import { dbPropertyType, type Page } from '@novio/shared';
import { ChevronDown, ChevronRight, Plus } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Cell } from './cell';
import { toRow, usePagesModel } from './use-pages-model';

const STORED_TYPES = dbPropertyType.options.filter(
  (t) => t !== 'created_time' && t !== 'updated_time',
);

/** Workspace properties of a page (tags, dates…), shown under its title. */
export default function PageInfo({
  page,
  editable,
  canEditSchema,
}: {
  page: Page;
  editable: boolean;
  canEditSchema: boolean;
}) {
  const { t } = useTranslation();
  const model = usePagesModel(page.workspaceId);
  const filled = Object.keys(page.values).length > 0;
  const [open, setOpen] = useState(filled);
  if (model.loading) return null;
  const row = toRow(page);
  return (
    <section className="mb-2 mt-1" data-testid="page-info">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex items-center gap-1 rounded px-1 py-0.5 text-sm text-muted-foreground hover:bg-muted"
      >
        {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
        {t('properties.title')}
      </button>
      {open && (
        <div className="mt-1 space-y-0.5 border-b pb-3">
          {model.properties.map((p) => (
            <div key={p.id} className="flex items-start gap-2">
              <div className="w-40 shrink-0 truncate px-1 py-1.5 text-sm text-muted-foreground">
                {p.name}
              </div>
              <div className="min-w-0 flex-1 rounded hover:bg-muted/50">
                <Cell
                  prop={p}
                  row={row}
                  editable={editable}
                  members={model.members}
                  onChange={(value) => model.setValue(page.id, p.id, value)}
                  onCreateOption={canEditSchema ? model.createOption : undefined}
                />
              </div>
            </div>
          ))}
          {canEditSchema && editable && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className="flex items-center gap-1 rounded px-1 py-1 text-sm text-muted-foreground hover:bg-muted"
                >
                  <Plus className="size-4" /> {t('properties.add')}
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                {STORED_TYPES.map((type) => (
                  <DropdownMenuItem key={type} onSelect={() => model.addProperty(type)}>
                    {t(`database.types.${type}`)}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      )}
    </section>
  );
}
