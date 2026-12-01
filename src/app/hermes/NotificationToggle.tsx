'use client';

import { useEffect, useState } from 'react';
import { Switch } from '@/components/ui';
import { NOTIFY_PREF_KEY } from './useHermesFeed';
import { ws } from './workspace-api';

const b64 = (k: string) => {
  const pad = '='.repeat((4 - (k.length % 4)) % 4);
  const raw = atob((k + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};

/** Subscribe this browser to Web Push (works with the portal closed). Returns true when registered. */
async function pushOn(): Promise<boolean> {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return false;
  try {
    const info = await ws<{ publicKey: string }>('/push');
    const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(info.publicKey) as BufferSource });
    await ws('/push/subscribe', { method: 'POST', body: { subscription: sub.toJSON(), ua: navigator.userAgent.slice(0, 120) } });
    return true;
  } catch {
    return false;
  }
}

async function pushOff() {
  try {
    const reg = await navigator.serviceWorker?.getRegistration('/');
    const sub = await reg?.pushManager.getSubscription();
    if (sub) {
      await ws('/push/unsubscribe', { method: 'POST', body: { endpoint: sub.endpoint } }).catch(() => {});
      await sub.unsubscribe();
    }
  } catch {
    /* ignore */
  }
}

type View = 'unsupported' | 'blocked' | 'on' | 'off';

function read(): View {
  if (typeof Notification === 'undefined') return 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  let pref: string | null = null;
  try {
    pref = localStorage.getItem(NOTIFY_PREF_KEY);
  } catch {
    /* ignore */
  }
  return Notification.permission === 'granted' && pref !== '0' ? 'on' : 'off';
}

export default function NotificationToggle() {
  const [view, setView] = useState<View>('off');
  const [ios, setIos] = useState(false);
  const [push, setPush] = useState<boolean | null>(null);

  useEffect(() => {
    const v = read();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional: React Compiler rule; fixing would alter runtime behaviour
    setView(v);
    if (v === 'on') void pushOn().then((ok) => setPush(ok));
    setIos(/iPad|iPhone|iPod/.test(navigator.userAgent));
  }, []);

  const save = (v: '0' | '1') => {
    try {
      localStorage.setItem(NOTIFY_PREF_KEY, v);
    } catch {
      /* ignore */
    }
  };

  const click = async () => {
    if (view === 'unsupported' || view === 'blocked') return;
    if (view === 'on') {
      save('0');
      setView('off');
      setPush(null);
      void pushOff();
      return;
    }
    if (Notification.permission !== 'granted') {
      const p = await Notification.requestPermission().catch(() => 'denied' as const);
      if (p !== 'granted') {
        setView(read());
        return;
      }
    }
    save('1');
    setView('on');
    setPush(await pushOn());
  };

  const label =
    view === 'on' ? 'Aktif' : view === 'blocked' ? 'Diblokir browser' : view === 'unsupported' ? 'Tidak didukung' : 'Nonaktif';

  return (
    <div className="text-xs text-fg-muted">
      <div className="flex min-h-9 items-center justify-between gap-2 [@media(pointer:coarse)]:min-h-11">
        <Switch
          checked={view === 'on'}
          disabled={view === 'blocked' || view === 'unsupported'}
          onChange={() => void click()}
          label={<span className="text-xs text-fg-muted">Notifikasi tugas</span>}
        />
        <span className={view === 'on' ? 'font-medium text-ok' : view === 'blocked' ? 'text-brand-700' : 'text-fg-subtle'}>{label}</span>
      </div>
      {view === 'on' && push === true && <p className="pb-1 text-[11px] text-fg-subtle">Push aktif: Hermes mengabari tugas selesai, persetujuan, dan kejadian penting walau portal ditutup.</p>}
      {view === 'on' && push === false && <p className="pb-1 text-[11px] text-fg-subtle">Push ke latar belakang belum bisa dipasang di browser ini; notifikasi hanya saat portal terbuka.</p>}
      {view === 'blocked' && <p className="pb-1 text-[11px] text-fg-subtle">Izinkan notifikasi di pengaturan situs browser.</p>}
      {ios && view !== 'on' && <p className="pb-1 text-[11px] text-fg-subtle">iPhone/iPad: notifikasi hanya jalan jika situs dipasang ke Layar Utama (PWA).</p>}
    </div>
  );
}
