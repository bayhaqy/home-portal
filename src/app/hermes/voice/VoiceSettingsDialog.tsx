'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { Button, Dialog, Switch } from '@/components/ui';
import { BrowserTts, loadVoices, rankVoices } from './engines';
import { hermesEngineAvailability, type EngineAvailability } from './hermes-engines';
import { LIVE_NOT_ACTIVE_HELP, type LiveStatusInfo } from './live-protocol';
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
    t.enqueue(settings.lang.startsWith('id') ? 'Halo, ini suara Hermes. Bagaimana terdengarnya?' : 'Hello, this is the Hermes voice. How does it sound?');
  };

  return (
    <Dialog open={open} onClose={onClose} title="Pengaturan Mode Suara" description="Tersimpan di browser ini." footer={<Button variant="primary" onClick={onClose}>Selesai</Button>}>
      <div className="space-y-4 pb-2">
        <Row label="Mode percakapan" hint={settings.engine === 'live' ? 'Live: tidak mulai otomatis. Tekan "Mulai Live" di layar Mode Suara; berbayar ± $0,05 per menit selama sesi.' : 'Bertahap: dengar (STT), Hermes menjawab, lalu dibacakan (TTS). Gratis dengan mesin browser.'}>
          <select className={sel} value={settings.engine} onChange={(e) => set('engine', e.target.value as VoiceSettings['engine'])}>
            <option value="chained">Bertahap (browser / Hermes) — gratis</option>
            <option value="live" disabled={liveInfo ? !liveInfo.available : false}>
              Live (GPT-Live){liveInfo && !liveInfo.available ? ' — belum aktif' : ' — berbayar ± $0,05/menit'}
            </option>
          </select>
        </Row>
        {liveInfo && !liveInfo.available ? (
          <p role="note" className="rounded-xl border border-line-strong bg-sunken px-3 py-2 text-xs text-fg-muted">
            Live (GPT-Live) belum aktif{liveInfo.reason ? `: ${liveInfo.reason}` : '.'} {LIVE_NOT_ACTIVE_HELP}
          </p>
        ) : null}
        <Row label="Bahasa bicara">
          <select className={sel} value={settings.lang} onChange={(e) => set('lang', e.target.value)}>
            {LANGS.map((l) => (
              <option key={l.value} value={l.value}>
                {l.label}
              </option>
            ))}
          </select>
        </Row>
        <Row label="Suara Hermes" hint={ranked.length ? 'Suara bertanda Natural/Online/Google biasanya paling bagus.' : 'Tidak ada suara untuk bahasa ini di perangkat; memakai suara bawaan browser.'}>
          <div className="flex gap-2">
            <select className={sel} value={settings.voiceURI} onChange={(e) => set('voiceURI', e.target.value)}>
              <option value="">Otomatis (terbaik yang tersedia)</option>
              {ranked.map((v) => (
                <option key={v.voiceURI} value={v.voiceURI}>
                  {v.name} ({v.lang})
                </option>
              ))}
            </select>
            <Button onClick={preview}>Coba</Button>
          </div>
        </Row>
        <Row label="Kecepatan bicara">
          <Range value={settings.rate} min={0.6} max={1.6} step={0.05} onChange={(v) => set('rate', v)} fmt={(v) => `${v.toFixed(2)}x`} />
        </Row>
        <Row label="Nada suara">
          <Range value={settings.pitch} min={0.5} max={1.5} step={0.05} onChange={(v) => set('pitch', v)} fmt={(v) => v.toFixed(2)} />
        </Row>
        <Row label="Jeda diam sebelum terkirim" hint="Makin pendek makin cepat, tapi kalimat bisa terpotong saat Anda berpikir.">
          <Range value={settings.silenceMs} min={500} max={3000} step={100} onChange={(v) => set('silenceMs', v)} fmt={(v) => `${(v / 1000).toFixed(1)} dtk`} />
        </Row>
        <Row label="Memotong Hermes saat bicara" hint="Speaker: Hermes berhenti bila Anda bersuara cukup keras. Headset: cukup mulai bicara. Mati: tombol ketuk lingkaran saja.">
          <select className={sel} value={settings.bargeMode} onChange={(e) => set('bargeMode', e.target.value as VoiceSettings['bargeMode'])}>
            <option value="level">Otomatis, speaker (berdasarkan volume suara)</option>
            <option value="headphones">Otomatis, headset (berdasarkan kata)</option>
            <option value="off">Mati</option>
          </select>
        </Row>
        {settings.bargeMode === 'level' ? (
          <Row label="Kepekaan memotong">
            <Range value={settings.bargeSensitivity} min={0} max={100} step={5} onChange={(v) => set('bargeSensitivity', v)} fmt={(v) => `${v}%`} />
          </Row>
        ) : null}
        <Switch checked={settings.speakTools} onChange={(v) => set('speakTools', v)} label="Ucapkan aktivitas saat bekerja" description="Misalnya: Sebentar ya, saya sedang membuka browser. Supaya tidak hening terlalu lama." />
        <Switch checked={settings.captions} onChange={(v) => set('captions', v)} label="Tampilkan teks percakapan" />
        <Row label="Kamera: sumber">
          <select className={sel} value={settings.cameraSource} onChange={(e) => set('cameraSource', e.target.value as VoiceSettings['cameraSource'])}>
            <option value="device">Kamera perangkat ini</option>
            <option value="server">Webcam laptop di rumah</option>
          </select>
        </Row>
        <Row label="Kamera: kapan gambar dikirim" hint="Satu gambar kecil (maks. 640 px) ikut pesan. Tidak disimpan di tempat lain.">
          <select className={sel} value={settings.frameMode} onChange={(e) => set('frameMode', e.target.value as VoiceSettings['frameMode'])}>
            <option value="every">Setiap ucapan</option>
            <option value="onDemand">Hanya saat saya minta &ldquo;lihat ini&rdquo;</option>
          </select>
        </Row>
        <Row label="Mesin pengenal suara" hint={hermes && !hermes.stt ? 'Hermes tidak dapat dihubungi saat ini; memakai browser.' : 'Hermes: rekaman per ucapan dikirim ke Hermes di rumah untuk dikenali (tidak disimpan portal). Bila gagal, otomatis kembali ke browser.'}>
          <select className={sel} value={settings.sttEngine} onChange={(e) => set('sttEngine', e.target.value as VoiceSettings['sttEngine'])}>
            <option value="browser">Browser (bawaan)</option>
            <option value="hermes" disabled={hermes ? !hermes.stt : false}>
              Hermes (server rumah){hermes && !hermes.stt ? ' - tidak tersedia' : ''}
            </option>
          </select>
        </Row>
        <Row label="Mesin suara Hermes" hint={hermes && !hermes.tts ? 'Hermes tidak dapat dihubungi saat ini; memakai browser.' : 'Hermes: suara dibuat oleh penyedia suara yang diatur di Hermes (sama seperti webapp). Bila gagal, otomatis kembali ke browser.'}>
          <select className={sel} value={settings.ttsEngine} onChange={(e) => set('ttsEngine', e.target.value as VoiceSettings['ttsEngine'])}>
            <option value="browser">Browser (bawaan)</option>
            <option value="hermes" disabled={hermes ? !hermes.tts : false}>
              Hermes (server rumah){hermes && !hermes.tts ? ' - tidak tersedia' : ''}
            </option>
          </select>
        </Row>
      </div>
    </Dialog>
  );
}
