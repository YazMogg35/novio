import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { api, errorMessage } from '@/lib/api';
import { keys } from '@/lib/queries';

export function NewWorkspaceDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [icon, setIcon] = useState('');
  const create = useMutation({
    mutationFn: () => api.workspaces.create({ name: name.trim(), icon: icon.trim() || null }),
    onSuccess: async (ws) => {
      await qc.invalidateQueries({ queryKey: keys.workspaces });
      onOpenChange(false);
      setName('');
      setIcon('');
      void navigate(`/w/${ws.id}`);
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate();
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('workspace.new')}>
        <form onSubmit={submit} className="space-y-4">
          <div className="flex gap-3">
            <div className="w-24">
              <Field id="ws-icon" label={t('workspace.icon')}>
                <Input
                  id="ws-icon"
                  maxLength={8}
                  placeholder="🚀"
                  value={icon}
                  onChange={(e) => setIcon(e.target.value)}
                />
              </Field>
            </div>
            <div className="flex-1">
              <Field id="ws-name" label={t('workspace.name')}>
                <Input
                  id="ws-name"
                  autoFocus
                  required
                  maxLength={100}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </Field>
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={!name.trim() || create.isPending}>
              {t('workspace.create')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
