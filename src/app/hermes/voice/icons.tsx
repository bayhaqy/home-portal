// Icons used only by Mode Suara (the shared set has IconMic / IconCamera / IconX already).
// Same grid as src/components/ui/icons.tsx: 24px, 1.75 stroke, round caps.
import type { SVGProps } from 'react';

function mk(children: React.ReactNode) {
  return function Icon({ size = 20, ...p }: { size?: number } & Omit<SVGProps<SVGSVGElement>, 'children'>) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...p}>
        {children}
      </svg>
    );
  };
}

export const IconMicOff = mk(<path d="M4 4l16 16M9 9v2a3 3 0 005.1 2.1M15 9.5V6a3 3 0 00-5.7-1.3M5.5 11a6.5 6.5 0 009.9 5.5M18.5 11a6.5 6.5 0 01-.6 2.7M12 17.5V21" />);
export const IconPhoneOff = mk(<path d="M4 4l16 16M7.2 7.2C5.700 8.700 4.500 10.400 4.500 12.200c0 1.500 1.500 2.200 3 1.800l2-.6.8-2.300c-.2-.9 0-1.800.7-2.500M12.500 9.300c1.900-.4 5 .2 7 2.200M20 15.500c0 1.500-1.500 2.200-3 1.800l-2-.6" />);
export const IconCameraOff = mk(<path d="M4 4l16 16M9.500 6.500l1-2h3l1.500 2H18a2 2 0 012 2V15M16 17.500H6a2 2 0 01-2-2V8.500a2 2 0 011.500-1.900M10 10a3.500 3.500 0 004.200 4.200" />);
export const IconFlip = mk(<path d="M4 8h12a4 4 0 014 4M4 8l3-3M4 8l3 3M20 16H8a4 4 0 01-4-4M20 16l-3-3M20 16l-3 3" />);
export const IconKeyboard = mk(<><rect x="3" y="6.500" width="18" height="11" rx="2.500" /><path d="M7 10.500h.01M11 10.500h.01M15 10.500h.01M7.500 14h9" /></>);
export const IconWave = mk(<path d="M4 12v0M8 8v8M12 4v16M16 8v8M20 12v0" />);
export const IconSettings = mk(<><circle cx="12" cy="12" r="3" /><path d="M12 3.500v2M12 18.500v2M3.500 12h2M18.500 12h2M6 6l1.400 1.400M16.600 16.600L18 18M6 18l1.400-1.400M16.600 7.400L18 6" /></>);
