'use client';
import { SegmentedControl } from '@/components/ui';
import { useState } from 'react';
import ExplorerPanel from './ExplorerPanel';

type Src = 'explorer' | 'session' | 'camera';

/** One "Berkas" tab (Berkas + Galeri merged): file manager on disk, files of this chat, camera + storage. */
export default function ExplorerTab({ session, camera }: { session: React.ReactNode; camera: React.ReactNode }) {
  const [v, setV] = useState<Src>('explorer');
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-1.5">
        <SegmentedControl size="sm" label="Sumber" value={v} onChange={setV} options={[{ value: 'explorer', label: 'Penjelajah' }, { value: 'session', label: 'Chat ini' }, { value: 'camera', label: 'Kamera & penyimpanan' }]} />
      </div>
      <div className="relative min-h-0 flex-1">{v === 'explorer' ? <ExplorerPanel /> : v === 'session' ? session : camera}</div>
    </div>
  );
}
