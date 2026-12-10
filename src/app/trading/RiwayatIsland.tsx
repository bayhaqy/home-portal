'use client';

import { useTradingState, FreshnessBadge } from './Freshness';
import TransactionsTable from './TransactionsTable';

/**
 * Client island for the Riwayat card: owns the shared freshness hook, shows the
 * "diperbarui" badge driven by trade_ledger.json's mtime, and refetches the
 * table whenever a watched state file moves (no router.refresh needed).
 */
export default function RiwayatIsland({ renderBadgeOnly = false }: { renderBadgeOnly?: boolean }) {
  const { state, rev } = useTradingState();
  // Badge reflects the newest of the ledger and exchange exports, so an
  // exchange-only sync (which doesn't touch trade_ledger.json) still advances it.
  const ledgerMtime = state?.mtimes?.['trade_ledger.json'] ?? null;
  const exchangeMtime = state?.mtimes?.['exchange_history.json'] ?? null;
  const latestMtime = Math.max(ledgerMtime ?? 0, exchangeMtime ?? 0) || null;
  if (renderBadgeOnly) return <FreshnessBadge mtimeMs={latestMtime} />;
  return (
    <>
      <div className="mb-3 flex items-center justify-end">
        <FreshnessBadge mtimeMs={latestMtime} />
      </div>
      <TransactionsTable refreshRev={rev} />
    </>
  );
}
