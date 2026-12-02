'use client';

// Opt-in: let Hermes' own agents (e.g. the browser Desktop at webapp.example.com) see the owner's Goals
// and Ideas. The portal keeps a read-only snapshot file; this installs one small Hermes skill that points
// agents at it. Nothing is written into Hermes' goals/kanban/memory stores.
import { useCallback, useEffect, useState } from 'react';
import { Badge, Button, toast } from '@/components/ui';
import { ws } from './workspace-api';
import { ht } from './i18n-helper';

interface ShareStatus {
  file: string;
  exists: boolean;
  skillName: string;
  skillInstalled: boolean | null;
}

export default function ShareSection() {
  const [st, setSt] = useState<ShareStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      setSt(await ws<ShareStatus>('/share'));
    } catch {
      setSt(null);
    }
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch
    void load();
  }, [load]);

  const install = async () => {
    setBusy(true);
    try {
      await ws('/share/skill', { method: 'POST', body: {} });
      toast.ok(ht('hermes.shs.ok'), ht('hermes.shs.ok_sub'));
      await load();
    } catch (e) {
      toast.error(ht('hermes.shs.fail'), e instanceof Error ? e.message : undefined);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="border-b border-line py-4" aria-labelledby="share-h">
      <h3 id="share-h" className="text-sm font-semibold text-fg">
        {ht('hermes.shs.title')}
      </h3>
      <p className="mt-1 text-xs text-fg-muted">
        {ht('hermes.shs.desc')}
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Badge tone={st?.exists ? 'ok' : 'neutral'}>{st?.exists ? ht('hermes.shs.copy_ok') : ht('hermes.shs.copy_no')}</Badge>
        <Badge tone={st?.skillInstalled ? 'ok' : st?.skillInstalled === false ? 'neutral' : 'warn'}>{st?.skillInstalled ? ht('hermes.shs.sk_ok') : st?.skillInstalled === false ? ht('hermes.shs.sk_no') : ht('hermes.shs.unreach')}</Badge>
        {st && st.skillInstalled === false && (
          <Button size="sm" variant="secondary" loading={busy} onClick={() => void install()}>
            {ht('hermes.shs.install')}
          </Button>
        )}
      </div>
    </section>
  );
}
