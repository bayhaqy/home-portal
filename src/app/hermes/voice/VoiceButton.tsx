'use client';

import { useEffect } from 'react';
import { IconButton } from '@/components/ui';
import { IconWave } from './icons';

/** Composer / header button that opens Mode Suara. Drop it next to the attach button. */
export function VoiceButton({ onOpen, disabled }: { onOpen: () => void; disabled?: boolean }) {
  return <IconButton aria-label="Mode Suara" tooltip="Mode Suara (Ctrl+Shift+V)" icon={<IconWave />} onClick={onOpen} disabled={disabled} />;
}

/** Ctrl+Shift+V toggles Mode Suara (ignored while typing in a field only when combined with paste intent: it never is). */
export function useVoiceShortcut(toggle: () => void) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'V' || e.key === 'v')) {
        e.preventDefault();
        toggle();
      }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [toggle]);
}
