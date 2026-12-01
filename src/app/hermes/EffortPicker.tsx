'use client';

import { IconBrain, IconChevronDown, MenuItem, Popover } from '@/components/ui';

export type EffortChoice = 'auto' | 'low' | 'medium' | 'high' | 'xhigh';

export const EFFORTS: { id: EffortChoice; label: string; api?: string }[] = [
  { id: 'auto', label: 'Otomatis' },
  { id: 'low', label: 'Rendah', api: 'low' },
  { id: 'medium', label: 'Sedang', api: 'medium' },
  { id: 'high', label: 'Tinggi', api: 'high' },
  { id: 'xhigh', label: 'Sangat tinggi', api: 'xhigh' },
];

export const EFFORT_KEY = 'hermes-effort';

export function effortApi(c: EffortChoice): string | undefined {
  return EFFORTS.find((e) => e.id === c)?.api;
}

export function effortLabel(c: EffortChoice): string {
  return EFFORTS.find((e) => e.id === c)?.label ?? 'Otomatis';
}

export function readEffort(): EffortChoice {
  try {
    const v = localStorage.getItem(EFFORT_KEY);
    return EFFORTS.some((e) => e.id === v) ? (v as EffortChoice) : 'auto';
  } catch {
    return 'auto';
  }
}

export default function EffortPicker({ value, onChange }: { value: EffortChoice; onChange: (v: EffortChoice) => void }) {
  return (
    <Popover
      placement="top-start"
      label="Tingkat usaha berpikir"
      trigger={(t) => (
        <button
          {...t}
          type="button"
          className="ui-press flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2 text-xs font-medium text-fg-muted hover:bg-hover hover:text-fg [@media(pointer:coarse)]:h-11"
          title="Tingkat usaha berpikir Hermes (lebih tinggi = lebih teliti, lebih lambat)"
          aria-label={`Tingkat usaha berpikir: ${effortLabel(value)}`}
        >
          <IconBrain size={15} />
          <span className="hidden sm:inline">{effortLabel(value)}</span>
          <IconChevronDown size={12} className="opacity-60" />
        </button>
      )}
    >
      {({ close }) => (
        <>
          {EFFORTS.map((e) => (
            <MenuItem
              key={e.id}
              radio
              checked={value === e.id}
              onClick={() => {
                onChange(e.id);
                close();
              }}
            >
              {e.label}
            </MenuItem>
          ))}
        </>
      )}
    </Popover>
  );
}
