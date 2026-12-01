'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type CameraStatus } from './client';

/** Camera status over SSE (/api/camera/state). Does NOT start the camera; it only reports state. */
export function useCameraStatus() {
  const [status, setStatus] = useState<CameraStatus | null>(null);
  useEffect(() => {
    let alive = true;
    api.status().then((s) => alive && setStatus(s)).catch(() => {});
    const es = new EventSource('/api/camera/state');
    es.addEventListener('status', (e) => {
      try {
        if (alive) setStatus(JSON.parse((e as MessageEvent<string>).data) as CameraStatus);
      } catch {
        /* ignore a malformed frame */
      }
    });
    return () => {
      alive = false;
      es.close();
    };
  }, []);
  return [status, setStatus] as const;
}

export type Facing = 'user' | 'environment';

/** The camera of the device that opened the portal (getUserMedia), front/back flip on phones. */
export function useDeviceCamera() {
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  const [active, setActive] = useState(false);
  const [facing, setFacing] = useState<Facing>('user');
  const [error, setError] = useState('');
  const [multi, setMulti] = useState(false);
  const stream = useRef<MediaStream | null>(null);

  // eslint-disable-next-line react-hooks/immutability -- intentional: React Compiler rule; fixing would alter runtime behaviour
  const stop = useCallback(() => {
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    // eslint-disable-next-line react-hooks/immutability -- intentional: React Compiler rule; fixing would alter runtime behaviour
    if (video) video.srcObject = null;
    setActive(false);
  }, [video]);

  const start = useCallback(
    // eslint-disable-next-line react-hooks/immutability -- intentional: React Compiler rule; fixing would alter runtime behaviour
    async (f: Facing) => {
      setError('');
      if (!video) return;
      if (!navigator.mediaDevices?.getUserMedia) {
        setError('Browser ini tidak mengizinkan kamera (butuh HTTPS).');
        return;
      }
      try {
        stream.current?.getTracks().forEach((t) => t.stop());
        const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: f }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
        stream.current = s;
        // eslint-disable-next-line react-hooks/immutability -- intentional: React Compiler rule; fixing would alter runtime behaviour
        video.srcObject = s;
        await video.play().catch(() => {});
        setActive(true);
        navigator.mediaDevices.enumerateDevices().then((d) => setMulti(d.filter((x) => x.kind === 'videoinput').length > 1)).catch(() => {});
      } catch (e) {
        const name = e instanceof DOMException ? e.name : '';
        setActive(false);
        setError(
          name === 'NotAllowedError'
            ? 'Izin kamera ditolak. Izinkan kamera untuk situs ini di pengaturan browser.'
            : name === 'NotFoundError'
              ? 'Perangkat ini tidak punya kamera.'
              : name === 'NotReadableError'
                ? 'Kamera sedang dipakai aplikasi lain.'
                : 'Kamera perangkat tidak bisa dibuka.',
        );
      }
    },
    [video],
  );

  const flip = useCallback(async () => {
    const nf: Facing = facing === 'user' ? 'environment' : 'user';
    setFacing(nf);
    if (active) await start(nf);
  }, [facing, active, start]);

  useEffect(
    () => () => {
      stream.current?.getTracks().forEach((t) => t.stop());
    },
    [],
  );

  return { video, setVideo, active, facing, error, multi, start: () => start(facing), stop, flip };
}

/** Keeps the screen awake while `on` (armed browser source). Best effort. */
export function useWakeLock(on: boolean) {
  useEffect(() => {
    if (!on || !('wakeLock' in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let dead = false;
    const take = () =>
      navigator.wakeLock
        .request('screen')
        .then((l) => {
          if (dead) void l.release();
          else lock = l;
        })
        .catch(() => {});
    take();
    const vis = () => !document.hidden && take();
    document.addEventListener('visibilitychange', vis);
    return () => {
      dead = true;
      document.removeEventListener('visibilitychange', vis);
      lock?.release().catch(() => {});
    };
  }, [on]);
}
