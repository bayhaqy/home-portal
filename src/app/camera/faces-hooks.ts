'use client';

import { useEffect, useRef, useState } from 'react';
import { ct } from './lang';
import { api, randomHex, type FaceItem } from './client';

/** Server source: tells the server a viewer wants the face overlay (recognition runs only while this heartbeat lives). */
export function useServerFaceWatch(on: boolean) {
  useEffect(() => {
    if (!on) return;
    const sid = randomHex();
    const beat = () => void api.faceWatch(sid, true).catch(() => {});
    beat();
    const iv = setInterval(beat, 10_000);
    return () => {
      clearInterval(iv);
      void api.faceWatch(sid, false).catch(() => {});
    };
  }, [on]);
}

export interface DeviceFaceSeen {
  people: Set<string>;
  unknown: Set<number>;
}

/**
 * Browser source: while `enabled`, uploads a small JPEG (480 px wide, quality 0.65) every ~1.3 s to
 * /api/camera/faces/frame and returns the boxes + names. Frames are not kept anywhere; `seen`
 * accumulates who was recognised since the last reset (used as metadata of the recorded clip).
 */
export function useDeviceFaces(video: HTMLVideoElement | null, enabled: boolean, armed: boolean) {
  const [items, setItems] = useState<FaceItem[] | null>(null);
  const [error, setError] = useState('');
  const seen = useRef<DeviceFaceSeen>({ people: new Set(), unknown: new Set() });
  const armedRef = useRef(armed);
  useEffect(() => {
    armedRef.current = armed;
  }, [armed]);

  useEffect(() => {
    if (!enabled || !video) {
      const t = setTimeout(() => setItems(null), 0);
      return () => clearTimeout(t);
    }
    const sid = randomHex();
    const cv = document.createElement('canvas');
    const ctx = cv.getContext('2d');
    let busy = false;
    let dead = false;
    let fails = 0;
    const tick = () => {
      if (busy || dead || document.hidden || !ctx || video.videoWidth < 16 || video.readyState < 2) return;
      const w = Math.min(480, video.videoWidth);
      cv.width = w;
      cv.height = Math.round((w * video.videoHeight) / video.videoWidth);
      ctx.drawImage(video, 0, 0, cv.width, cv.height);
      busy = true;
      cv.toBlob(
        (blob) => {
          if (!blob || dead) {
            busy = false;
            return;
          }
          api
            .faceFrame(sid, blob, armedRef.current)
            .then((r) => {
              if (dead || r.busy) return;
              fails = 0;
              setError('');
              setItems(r.faces);
              for (const n of r.people) seen.current.people.add(n);
              if (armedRef.current) for (const f of r.faces) if (f.unknown) seen.current.unknown.add(f.id);
            })
            .catch((e: unknown) => {
              fails++;
              if (fails >= 2) setError(e instanceof Error ? e.message : ct()('camera.face.watch_failed'));
            })
            .finally(() => {
              busy = false;
            });
        },
        'image/jpeg',
        0.65,
      );
    };
    const iv = setInterval(tick, 1300);
    return () => {
      dead = true;
      clearInterval(iv);
      setItems(null);
    };
  }, [enabled, video]);

  return { items, error, seen };
}
