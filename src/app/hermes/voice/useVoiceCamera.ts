'use client';

// Camera for Mode Suara: the device camera (getUserMedia) or the home-server webcam.
// Frames are grabbed on demand as small JPEG data URLs, kept only in memory for the one chat message
// they are attached to. Nothing is stored or uploaded anywhere else.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { CameraSource } from './settings';

const MAX_SIDE = 640;
const QUALITY = 0.7;

export interface VoiceCamera {
  on: boolean;
  source: CameraSource;
  facing: 'user' | 'environment';
  error: string;
  /** More than one camera on the device (show the flip button). */
  canFlip: boolean;
  /** Attach to the self-view <video> (device source). */
  videoRef: (el: HTMLVideoElement | null) => void;
  start(source: CameraSource, facing?: 'user' | 'environment'): Promise<void>;
  stop(): void;
  flip(): Promise<void>;
  /** One downscaled JPEG frame as a data URL, or null (camera off / failed). */
  grab(): Promise<string | null>;
}

function cameraError(e: unknown): string {
  const name = e instanceof DOMException ? e.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'Izin kamera ditolak. Klik ikon gembok di address bar, izinkan Kamera untuk situs ini, lalu coba lagi.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'Perangkat ini tidak punya kamera.';
  if (name === 'NotReadableError') return 'Kamera sedang dipakai aplikasi lain.';
  return 'Kamera tidak bisa dibuka.';
}

function toDataUrl(src: CanvasImageSource, w: number, h: number): string | null {
  const scale = Math.min(1, MAX_SIDE / Math.max(w, h));
  const cw = Math.max(1, Math.round(w * scale));
  const ch = Math.max(1, Math.round(h * scale));
  const c = document.createElement('canvas');
  c.width = cw;
  c.height = ch;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(src, 0, 0, cw, ch);
  return c.toDataURL('image/jpeg', QUALITY);
}

function blobToDataUrl(b: Blob): Promise<string | null> {
  return new Promise((resolve) => {
    const r = new FileReader();
    r.onload = () => resolve(typeof r.result === 'string' ? r.result : null);
    r.onerror = () => resolve(null);
    r.readAsDataURL(b);
  });
}

export function useVoiceCamera(): VoiceCamera {
  const [on, setOn] = useState(false);
  const [source, setSource] = useState<CameraSource>('device');
  const [facing, setFacing] = useState<'user' | 'environment'>('user');
  const [error, setError] = useState('');
  const [canFlip, setCanFlip] = useState(false);
  const video = useRef<HTMLVideoElement | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const srcRef = useRef<CameraSource>('device');
  const onRef = useRef(false);

  const attach = useCallback(() => {
    const v = video.current;
    if (v && stream.current && v.srcObject !== stream.current) {
      v.srcObject = stream.current;
      v.play().catch(() => {});
    }
  }, []);

  const videoRef = useCallback(
    (el: HTMLVideoElement | null) => {
      video.current = el;
      if (el) {
        el.muted = true;
        el.playsInline = true;
        attach();
      }
    },
    [attach],
  );

  const release = useCallback(() => {
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    if (video.current) video.current.srcObject = null;
  }, []);

  const stop = useCallback(() => {
    release();
    onRef.current = false;
    setOn(false);
    setError('');
  }, [release]);

  const start = useCallback(
    async (src: CameraSource, f: 'user' | 'environment' = 'user') => {
      setError('');
      srcRef.current = src;
      setSource(src);
      setFacing(f);
      release();
      if (src === 'server') {
        onRef.current = true;
        setOn(true); // the <img> stream in the UI keeps the server webcam open
        return;
      }
      if (!navigator.mediaDevices?.getUserMedia) {
        setError('Browser ini tidak mengizinkan kamera (butuh HTTPS).');
        return;
      }
      try {
        const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: f }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
        stream.current = s;
        onRef.current = true;
        setOn(true);
        attach();
        navigator.mediaDevices.enumerateDevices().then((d) => setCanFlip(d.filter((x) => x.kind === 'videoinput').length > 1)).catch(() => {});
      } catch (e) {
        onRef.current = false;
        setOn(false);
        setError(cameraError(e));
      }
    },
    [attach, release],
  );

  const flip = useCallback(async () => {
    const nf = facing === 'user' ? 'environment' : 'user';
    if (onRef.current && srcRef.current === 'device') await start('device', nf);
    else setFacing(nf);
  }, [facing, start]);

  // the <video> may mount after the stream started
  useEffect(() => {
    if (on) attach();
  }, [on, attach]);

  useEffect(() => release, [release]);

  const grab = useCallback(async (): Promise<string | null> => {
    if (!onRef.current) return null;
    try {
      if (srcRef.current === 'server') {
        const ac = new AbortController();
        const to = setTimeout(() => ac.abort(), 8000);
        try {
          const res = await fetch('/api/hermes/voice/frame', { cache: 'no-store', signal: ac.signal });
          if (!res.ok) return null;
          return await blobToDataUrl(await res.blob());
        } finally {
          clearTimeout(to);
        }
      }
      const v = video.current;
      if (!v || !v.videoWidth) return null;
      return toDataUrl(v, v.videoWidth, v.videoHeight);
    } catch {
      return null;
    }
  }, []);

  return { on, source, facing, error, canFlip, videoRef, start, stop, flip, grab };
}
