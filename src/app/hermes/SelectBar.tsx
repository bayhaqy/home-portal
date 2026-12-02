'use client';
import { Button, Dialog } from '@/components/ui';
import { deleteWarning } from './media-delete';
import { ht } from './i18n-helper';

/** Toolbar: "Pilih" entry, or (in selection mode) count, select-all and the bulk "Hapus (n)" button. */
export function SelectBar({ on, count, total, onEnter, onExit, onAll, onNone, onDelete, busy }: { on: boolean; count: number; total: number; onEnter: () => void; onExit: () => void; onAll: () => void; onNone: () => void; onDelete: () => void; busy?: boolean }) {
  if (!on) {
    return (
      <Button size="sm" variant="secondary" onClick={onEnter} disabled={total === 0} className="[@media(pointer:coarse)]:min-h-11">
        {ht('hermes.sb2.select')}
      </Button>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="toolbar" aria-label={ht('hermes.sb2.toolbar')}>
      <span className="tnum mr-1 text-xs font-semibold text-fg" aria-live="polite">
        {ht('hermes.sb2.n_sel', { n: count })}
      </span>
      <Button size="sm" variant="ghost" onClick={count === total ? onNone : onAll} className="[@media(pointer:coarse)]:min-h-11">
        {count === total ? ht('hermes.sb2.none') : ht('hermes.sb2.all')}
      </Button>
      <Button size="sm" variant="danger" onClick={onDelete} disabled={count === 0 || busy} loading={busy} className="[@media(pointer:coarse)]:min-h-11">
        {ht('hermes.sb2.delete_n', { n: count })}
      </Button>
      <Button size="sm" variant="ghost" onClick={onExit} className="[@media(pointer:coarse)]:min-h-11">
        {ht('hermes.sb2.done')}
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
      title={onlyHide ? ht('hermes.sb2.hide_t', { n: hideOnly }) : ht('hermes.sb2.del_t', { n: deletable })}
      description={onlyHide ? ht('hermes.sb2.hide_d') : deleteWarning()}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            {ht('hermes.sb2.cancel')}
          </Button>
          <Button variant={onlyHide ? 'primary' : 'danger'} onClick={onConfirm} loading={busy}>
            {onlyHide ? ht('hermes.sb2.hide') : ht('hermes.sb2.del_perm')}
          </Button>
        </>
      }
    >
      {!onlyHide && hideOnly > 0 ? <p className="text-sm text-fg-muted">{ht('hermes.sb2.others', { n: hideOnly })}</p> : <span className="sr-only">{ht('hermes.sb2.confirm')}</span>}
    </Dialog>
  );
}
