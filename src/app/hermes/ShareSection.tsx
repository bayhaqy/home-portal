'use client';

// Opt-in: let Hermes' own agents (e.g. the browser Desktop at webapp.example.com) see the owner's Goals
// and Ideas. The portal keeps a read-only snapshot file; this installs one small Hermes skill that points
// agents at it. Nothing is written into Hermes' goals/kanban/memory stores.
import { useCallback, useEffect, useState } from 'react';
import { Badge, Button, toast } from '@/components/ui';
import { ws } from './workspace-api';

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
      toast.ok('Skill terpasang', 'Agen Hermes di webapp kini bisa membaca Goals dan Ide Anda.');
      await load();
    } catch (e) {
      toast.error('Gagal memasang skill', e instanceof Error ? e.message : undefined);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="border-b border-line py-4" aria-labelledby="share-h">
      <h3 id="share-h" className="text-sm font-semibold text-fg">
        Bagikan ke agen Hermes
      </h3>
      <p className="mt-1 text-xs text-fg-muted">
        Goals dan Ide disimpan di portal. Agar agen Hermes di webapp (webapp.example.com) juga melihatnya, portal menulis salinan hanya-baca dan Anda bisa memasang satu skill kecil yang memberi tahu agen cara membacanya. Hermes tidak diubah selain skill itu.
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Badge tone={st?.exists ? 'ok' : 'neutral'}>{st?.exists ? 'Salinan siap' : 'Salinan belum dibuat'}</Badge>
        <Badge tone={st?.skillInstalled ? 'ok' : st?.skillInstalled === false ? 'neutral' : 'warn'}>{st?.skillInstalled ? 'Skill terpasang' : st?.skillInstalled === false ? 'Skill belum dipasang' : 'Hermes tak terjangkau'}</Badge>
        {st && st.skillInstalled === false && (
          <Button size="sm" variant="secondary" loading={busy} onClick={() => void install()}>
            Pasang skill
          </Button>
        )}
      </div>
    </section>
  );
}
