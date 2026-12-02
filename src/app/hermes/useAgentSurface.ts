'use client';

// State for the Browser / Screen panels: what Hermes is using (inline chip), takeover
// notifications to the agent, and source selection. Panels NEVER auto-open.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { BrowserState } from './BrowserPanel';
import type { ScreenState } from './ScreenPanel';
import { isScreenTool } from './lib';
import { ht } from './i18n-helper';

export type BrowserMode = 'cdp' | 'screen';
export interface AgentUse {
  mode: BrowserMode;
  label: string;
}

export function useAgentSurface(opts: { steerActive: (text: string) => void; runActive: boolean }) {
  const [browserState, setBrowserState] = useState<BrowserState>({ available: false, controlling: false });
  const [screenState, setScreenState] = useState<ScreenState>({ status: 'idle', controlling: false });
  const [modePick, setModePick] = useState<BrowserMode | null>(null);
  const [screenWanted, setScreenWanted] = useState(false);
  const [screenAgent, setScreenAgent] = useState<string | null>(null);
  const [agentUse, setAgentUse] = useState<AgentUse | null>(null);
  const controllingRef = useRef(false);
  const screenCtlRef = useRef(false);
  const browserAvailRef = useRef(false);
  const steerRef = useRef(opts.steerActive);
  useEffect(() => {
    steerRef.current = opts.steerActive;
  });
  useEffect(() => {
    browserAvailRef.current = browserState.available;
  }, [browserState.available]);

  const onBrowserState = useCallback((s: BrowserState) => {
    setBrowserState(s);
    if (s.controlling !== controllingRef.current) {
      controllingRef.current = s.controlling;
      // Hermes has no browser-pause switch on Windows; tell the agent (steer) while a run is active.
      steerRef.current(
        s.controlling
          ? '[Portal] Pemberitahuan otomatis, bukan pertanyaan: JANGAN dibalas dan JANGAN berhenti. Pengguna sedang memegang browser. Lanjutkan tugas semula; kerjakan dulu langkah yang tidak memakai tool browser, dan pakai browser lagi hanya setelah ada pemberitahuan kontrol dikembalikan.'
          : '[Portal] Pemberitahuan otomatis, jangan dibalas: kontrol browser sudah kembali ke Anda. Periksa keadaan halaman, lalu lanjutkan tugas semula tanpa bertanya.',
      );
    }
  }, []);

  const onScreenState = useCallback((s: ScreenState) => {
    setScreenState(s);
    if (s.controlling !== screenCtlRef.current) {
      screenCtlRef.current = s.controlling;
      steerRef.current(
        s.controlling
          ? '[Portal] Pemberitahuan otomatis, bukan pertanyaan: JANGAN dibalas dan JANGAN berhenti. Pengguna sedang memegang layar PC. Lanjutkan tugas semula dengan langkah lain; jangan pakai tool computer use/desktop sampai kontrol dikembalikan.'
          : '[Portal] Pemberitahuan otomatis, jangan dibalas: kontrol layar PC sudah kembali ke Anda. Ambil screenshot baru, lalu lanjutkan tugas semula tanpa bertanya.',
      );
    }
  }, []);

  /** Hermes started a tool: remember browser/screen use only (no panel opening, no view switching of the chat). */
  const onToolStarted = useCallback((name: string) => {
    if (name.startsWith('browser')) {
      if (browserAvailRef.current) {
        setModePick('cdp');
        setAgentUse({ mode: 'cdp', label: ht('hermes.as.browser') });
      } else {
        setModePick('screen');
        setScreenAgent(ht('hermes.as.no_browser'));
        setAgentUse({ mode: 'screen', label: ht('hermes.as.browser_screen') });
      }
    } else if (isScreenTool(name)) {
      setModePick('screen');
      setScreenAgent(ht('hermes.as.using_screen'));
      setAgentUse({ mode: 'screen', label: ht('hermes.as.screen') });
    }
  }, []);

  // Release the agent-triggered screen view a while after the run ends.
  useEffect(() => {
    if (opts.runActive || !screenAgent) return;
    const t = setTimeout(() => setScreenAgent(null), 90_000);
    return () => clearTimeout(t);
  }, [opts.runActive, screenAgent]);

  const resetUse = useCallback(() => setAgentUse(null), []);

  return {
    browserState,
    screenState,
    modePick,
    setModePick,
    screenWanted,
    setScreenWanted,
    screenAgent,
    setScreenAgent,
    agentUse,
    setAgentUse,
    resetUse,
    onBrowserState,
    onScreenState,
    onToolStarted,
    browserMode: (modePick ?? (browserState.available ? 'cdp' : 'screen')) as BrowserMode,
  };
}
