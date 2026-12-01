import type { ReactElement } from 'react';

const P: Record<string, ReactElement> = {
  power: <path d="M12 3v8M7.2 6.3a7.5 7.5 0 1 0 9.6 0" />,
  shutter: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 3.5 15.5 10M20.2 9.5 13 10.5M18.3 17.5 14 12M9 20.2l3.4-6.3M3.9 14.5 11 13.4M5.7 6.5 10 12" />
    </>
  ),
  rec: <circle cx="12" cy="12" r="6" fill="currentColor" />,
  stop: <rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" />,
  shield: <path d="M12 3 5 6v5.5c0 4.4 2.9 7.6 7 9.5 4.1-1.9 7-5.1 7-9.5V6zM9.2 12l2.1 2.1 3.6-3.8" />,
  gear: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M18.7 5.3l-2.1 2.1M7.4 16.6l-2.1 2.1" />
    </>
  ),
  zone: <path d="M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4M9 9h6v6H9z" />,
  flip: <path d="M4 8h12l-3-3M20 16H8l3 3M17 12.5a5 5 0 0 0-1-3M7 11.5a5 5 0 0 0 1 3" />,
  full: <path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" />,
  mic: <path d="M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM6 11a6 6 0 0 0 12 0M12 17v4" />,
  micoff: <path d="M4 4l16 16M9 6a3 3 0 0 1 6 0v4.5M9 9v2a3 3 0 0 0 4.6 2.5M6 11a6 6 0 0 0 9.5 4.8M18 11a6 6 0 0 1-.4 2.2M12 17v4" />,
  headphones: <path d="M4 15v-3a8 8 0 0 1 16 0v3M4 15h3v5H5.5A1.5 1.5 0 0 1 4 18.5zM20 15h-3v5h1.5a1.5 1.5 0 0 0 1.5-1.5z" />,
  trash: <path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13M10 11v6M14 11v6" />,
  download: <path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19.5h14" />,
  play: <path d="M8 5.5v13l11-6.5z" fill="currentColor" />,
  close: <path d="M6 6l12 12M18 6 6 18" />,
  heat: <path d="M12 3c1 3.2 4.5 5 4.5 9a4.5 4.5 0 0 1-9 0c0-1.7.7-2.7 1.6-3.8C9.5 10.5 10.7 9 12 3z" />,
  box: <path d="M4 8V5h3M17 5h3v3M20 16v3h-3M7 19H4v-3M9 9h6v6H9z" />,
  hud: <path d="M4 7h6M14 7h6M4 12h3M17 12h3M4 17h6M14 17h6M12 4v16" />,
  phone: (
    <>
      <rect x="7" y="3" width="10" height="18" rx="2.5" />
      <path d="M11 18h2" />
    </>
  ),
  server: (
    <>
      <rect x="3.5" y="4" width="17" height="6.5" rx="2" />
      <rect x="3.5" y="13.5" width="17" height="6.5" rx="2" />
      <path d="M7.5 7.2h.01M7.5 16.8h.01" />
    </>
  ),
  image: (
    <>
      <rect x="3.5" y="5" width="17" height="14" rx="2.5" />
      <circle cx="9" cy="10" r="1.6" />
      <path d="m4 17 5-4.5 3.5 3L16 12l4 4" />
    </>
  ),
  face: (
    <>
      <path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16" />
      <path d="M9 10v1M15 10v1M12 10v3.2h-.8M9.2 15.5c1.6 1.4 4 1.4 5.6 0" />
    </>
  ),
  userplus: (
    <>
      <circle cx="10" cy="8" r="3.5" />
      <path d="M3.5 20c.6-3.6 3.2-5.5 6.5-5.5 1.2 0 2.3.2 3.2.7M18 14v6M15 17h6" />
    </>
  ),
  upload: <path d="M12 16V5M7.5 9.5 12 5l4.5 4.5M5 19.5h14" />,
  edit: <path d="M5 19l1-4 9.5-9.5a2 2 0 0 1 3 3L9 18zM14 7l3 3" />,
  check: <path d="m5 12.5 4.2 4.2L19 7" />,
  motion: <path d="M3 12h3l2-6 4 12 3-9 2 3h4" />,
};

export function Ic({ name, className = 'h-5 w-5' }: { name: string; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true" focusable="false">
      {P[name] ?? P.image}
    </svg>
  );
}
