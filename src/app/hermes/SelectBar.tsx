'use client';
import { Button, Dialog } from '@/components/ui';
import { DELETE_WARNING } from './media-delete';

/** Toolbar: "Pilih" entry, or (in selection mode) count, select-all and the bulk "Hapus (n)" button. */
export function SelectBar({ on, count, total, onEnter, onExit, onAll, onNone, onDelete, busy }: { on: boolean; count: number; total: number; onEnter: () => void; onExit: () => void; onAll: () => void; onNone: () => void; onDelete: () => void; busy?: boolean }) {
  if (!on) {
    return (
      <Button size="sm" variant="secondary" onClick={onEnter} disabled={total === 0} className="[@media(pointer:coarse)]:min-h-11">
        Pilih
      </Button>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="toolbar" aria-label="Pilih berkas">
      <span className="tnum mr-1 text-xs font-semibold text-fg" aria-live="polite">
        {count} dipilih
      </span>
      <Button size="sm" variant="ghost" onClick={count === total ? onNone : onAll} className="[@media(pointer:coarse)]:min-h-11">
        {count === total ? 'Kosongkan' : 'Pilih semua'}
      </Button>
      <Button size="sm" variant="danger" onClick={onDelete} disabled={count === 0 || busy} loading={busy} className="[@media(pointer:coarse)]:min-h-11">
        Hapus ({count})
      </Button>
      <Button size="sm" variant="ghost" onClick={onExit} className="[@media(pointer:coarse)]:min-h-11">
        Selesai
      </Button>
    </div>
  );
}

/** Confirmation: permanent for server files; "hide only" items are mentioned separately. */
export function DeleteDialog({ open, deletable, hideOnly, busy, onConfirm, onClose }: { open: boolean; deletable: number; hideOnly: number; busy: boolean; onConfirm: () => void; onClose: () => void }) {
  const onlyHide = deletable === 0;
  return (
    <Dialog
      open={open}
      onClose={onClose}
      dismissable={!busy}
      title={onlyHide ? `Sembunyikan ${hideOnly} item?` : `Hapus ${deletable} berkas?`}
      description={onlyHide ? 'Item ini tidak tersimpan di laptop server, jadi hanya disembunyikan dari tampilan ini sampai halaman dimuat ulang.' : DELETE_WARNING}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Batal
          </Button>
          <Button variant={onlyHide ? 'primary' : 'danger'} onClick={onConfirm} loading={busy}>
            {onlyHide ? 'Sembunyikan' : 'Hapus permanen'}
          </Button>
        </>
      }
    >
      {!onlyHide && hideOnly > 0 ? <p className="text-sm text-fg-muted">{hideOnly} item lain tidak ada di laptop server (gambar tertanam atau tautan luar), jadi hanya disembunyikan.</p> : <span className="sr-only">Konfirmasi</span>}
    </Dialog>
  );
}
