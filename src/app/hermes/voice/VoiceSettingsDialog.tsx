'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { Button, Dialog, Switch } from '@/components/ui';
import { BrowserTts, loadVoices, rankVoices } from './engines';
import { hermesEngineAvailability, type EngineAvailability } from './hermes-engines';
import { type LiveStatusInfo } from './live-protocol';
import { liveNotActiveHelp } from './voice-i18n';
import { ht } from '../i18n-helper';
import { LANGS, type VoiceSettings } from './settings';
import { fetchLiveStatus } from './useLiveVoice';

const sel = 'block min-h-10 w-full rounded-xl border border-line-strong bg-surface px-3 text-sm text-fg focus:border-brand-600 focus:outline-none focus:ring-2 focus:ring-brand-100';

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[13px] font-medium text-fg">{label}</span>
      {children}
      {hint ? <span className="mt-1 block text-xs text-fg-subtle">{hint}</span> : null}
    </label>
  );
}

function Range({ value, min, max, step, onChange, fmt }: { value: number; min: number; max: number; step: number; onChange: (v: number) => void; fmt: (v: number) => string }) {
  return (
    <div className="flex items-center gap-3">
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} className="h-2 flex-1 accent-brand-600" />
      <span className="w-14 text-right text-xs tabular-nums text-fg-muted">{fmt(value)}</span>
    </div>
  );
}

export function VoiceSettingsDialog({ open, onClose, settings, onChange }: { open: boolean; onClose: () => void; settings: VoiceSettings; onChange: (s: VoiceSettings) => void }) {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [hermes, setHermes] = useState<EngineAvailability | null>(null);
  const [liveInfo, setLiveInfo] = useState<LiveStatusInfo | null>(null);
  useEffect(() => {
    if (open) {
      loadVoices().then(setVoices);
      hermesEngineAvailability(true).then(setHermes);
      fetchLiveStatus(true).then(setLiveInfo);
    }
  }, [open]);
  const set = <K extends keyof VoiceSettings>(k: K, v: VoiceSettings[K]) => onChange({ ...settings, [k]: v });
  const ranked = rankVoices(voices, settings.lang);

  const preview = () => {
    const t = new BrowserTts({ onStart() {}, onIdle() {} });
    t.configure({ lang: settings.lang, voiceURI: settings.voiceURI, rate: settings.rate, pitch: settings.pitch });
    t.unlock();
    t.enqueue(settings.lang.startsWith('id') ? ht('hermes.vs.hello_id') : ht('hermes.vs.hello'));
  };

  return (
    <Dialog open={open} onClose={onClose} title={ht('hermes.vs.title')} description={ht('hermes.vs.desc')} footer={<Button variant="primary" onClick={onClose}>{ht('hermes.vs.done')}</Button>}>
      <div className="space-y-4 pb-2">
        <Row label={ht('hermes.vs.mode')} hint={settings.engine === 'live' ? ht('hermes.vs.mode_live_h') : ht('hermes.vs.mode_chained_h')}>
          <select className={sel} value={settings.engine} onChange={(e) => set('engine', e.target.value as VoiceSettings['engine'])}>
            <option value="chained">{ht('hermes.vs.opt_chained')}</option>
            <option value="live" disabled={liveInfo ? !liveInfo.available : false}>
              Live (GPT-Live){liveInfo && !liveInfo.available ? ht('hermes.vs.live_off') : ht('hermes.vs.live_paid')}
            </option>
          </select>
        </Row>
        {liveInfo && !liveInfo.available ? (
          <p role="note" className="rounded-xl border border-line-strong bg-sunken px-3 py-2 text-xs text-fg-muted">
            {ht('hermes.vs.live_na', { reason: liveInfo.reason ? `: ${liveInfo.reason}` : '.' })} {liveNotActiveHelp()}
          </p>
        ) : null}
        <Row label={ht('hermes.vs.lang')}>
          <select className={sel} value={settings.lang} onChange={(e) => set('lang', e.target.value)}>
            {LANGS.map((l) => (
              <option key={l.value} value={l.value}>
                {l.label}
              </option>
            ))}
          </select>
        </Row>
        <Row label={ht('hermes.vs.voice')} hint={ranked.length ? ht('hermes.vs.voice_h1') : ht('hermes.vs.voice_h2')}>
          <div className="flex gap-2">
            <select className={sel} value={settings.voiceURI} onChange={(e) => set('voiceURI', e.target.value)}>
              <option value="">{ht('hermes.vs.auto_voice')}</option>
              {ranked.map((v) => (
                <option key={v.voiceURI} value={v.voiceURI}>
                  {v.name} ({v.lang})
                </option>
              ))}
            </select>
            <Button onClick={preview}>{ht('hermes.vs.try')}</Button>
          </div>
        </Row>
        <Row label={ht('hermes.vs.rate')}>
          <Range value={settings.rate} min={0.6} max={1.6} step={0.05} onChange={(v) => set('rate', v)} fmt={(v) => `${v.toFixed(2)}x`} />
        </Row>
        <Row label={ht('hermes.vs.pitch')}>
          <Range value={settings.pitch} min={0.5} max={1.5} step={0.05} onChange={(v) => set('pitch', v)} fmt={(v) => v.toFixed(2)} />
        </Row>
        <Row label={ht('hermes.vs.silence')} hint={ht('hermes.vs.silence_h')}>
          <Range value={settings.silenceMs} min={500} max={3000} step={100} onChange={(v) => set('silenceMs', v)} fmt={(v) => `${(v / 1000).toFixed(1)} ${ht('hermes.vs.sec')}`} />
        </Row>
        <Row label={ht('hermes.vs.barge')} hint={ht('hermes.vs.barge_h')}>
          <select className={sel} value={settings.bargeMode} onChange={(e) => set('bargeMode', e.target.value as VoiceSettings['bargeMode'])}>
            <option value="level">{ht('hermes.vs.b_level')}</option>
            <option value="headphones">{ht('hermes.vs.b_head')}</option>
            <option value="off">{ht('hermes.vs.b_off')}</option>
          </select>
        </Row>
        {settings.bargeMode === 'level' ? (
          <Row label={ht('hermes.vs.sens')}>
            <Range value={settings.bargeSensitivity} min={0} max={100} step={5} onChange={(v) => set('bargeSensitivity', v)} fmt={(v) => `${v}%`} />
          </Row>
        ) : null}
        <Switch checked={settings.speakTools} onChange={(v) => set('speakTools', v)} label={ht('hermes.vs.tools_l')} description={ht('hermes.vs.tools_d')} />
        <Switch checked={settings.captions} onChange={(v) => set('captions', v)} label={ht('hermes.vs.captions')} />
        <Row label={ht('hermes.vs.cam_src')}>
          <select className={sel} value={settings.cameraSource} onChange={(e) => set('cameraSource', e.target.value as VoiceSettings['cameraSource'])}>
            <option value="device">{ht('hermes.vs.cam_dev')}</option>
            <option value="server">{ht('hermes.vs.cam_srv')}</option>
          </select>
        </Row>
        <Row label={ht('hermes.vs.cam_when')} hint={ht('hermes.vs.cam_when_h')}>
          <select className={sel} value={settings.frameMode} onChange={(e) => set('frameMode', e.target.value as VoiceSettings['frameMode'])}>
            <option value="every">{ht('hermes.vs.every')}</option>
            <option value="onDemand">{ht('hermes.vs.on_demand')}</option>
          </select>
        </Row>
        <Row label={ht('hermes.vs.stt')} hint={hermes && !hermes.stt ? ht('hermes.vs.unreach_h') : ht('hermes.vs.stt_h')}>
          <select className={sel} value={settings.sttEngine} onChange={(e) => set('sttEngine', e.target.value as VoiceSettings['sttEngine'])}>
            <option value="browser">{ht('hermes.vs.browser_def')}</option>
            <option value="hermes" disabled={hermes ? !hermes.stt : false}>
              {ht('hermes.vs.hermes_home', { na: hermes && !hermes.stt ? ht('hermes.vs.na') : '' })}
            </option>
          </select>
        </Row>
        <Row label={ht('hermes.vs.tts')} hint={hermes && !hermes.tts ? ht('hermes.vs.unreach_h') : ht('hermes.vs.tts_h')}>
          <select className={sel} value={settings.ttsEngine} onChange={(e) => set('ttsEngine', e.target.value as VoiceSettings['ttsEngine'])}>
            <option value="browser">{ht('hermes.vs.browser_def')}</option>
            <option value="hermes" disabled={hermes ? !hermes.tts : false}>
              {ht('hermes.vs.hermes_home', { na: hermes && !hermes.tts ? ht('hermes.vs.na') : '' })}
            </option>
          </select>
        </Row>
      </div>
    </Dialog>
  );
}
