'use client';
import { SegmentedControl } from '@/components/ui';
import { useState } from 'react';
import ExplorerPanel from './ExplorerPanel';
import { ht } from './i18n-helper';

type Src = 'explorer' | 'session' | 'camera';

/** One "Berkas" tab (Berkas + Galeri merged): file manager on disk, files of this chat, camera + storage. */
export default function ExplorerTab({ session, camera }: { session: React.ReactNode; camera: React.ReactNode }) {
  const [v, setV] = useState<Src>('explorer');
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-1.5">
        <SegmentedControl size="sm" label={ht('hermes.et.source')} value={v} onChange={setV} options={[{ value: 'explorer', label: ht('hermes.et.explorer') }, { value: 'session', label: ht('hermes.et.session') }, { value: 'camera', label: ht('hermes.et.camera') }]} />
      </div>
      <div className="relative min-h-0 flex-1">{v === 'explorer' ? <ExplorerPanel /> : v === 'session' ? session : camera}</div>
    </div>
  );
}
