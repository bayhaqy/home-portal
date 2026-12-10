import { redirect } from 'next/navigation';

/** /trading -> /trading/posisi (default tab). */
export default function TradingIndex() {
  redirect('/trading/posisi');
}
