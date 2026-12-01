// One consistent icon set: 24px grid, 1.75px stroke, round caps/joins. Named exports are tree-shakeable.
// Decorative by default (aria-hidden); pass `title` to expose a name.
import type { ReactNode, SVGProps } from 'react';

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'children'> {
  size?: number | string;
  title?: string;
}

function make(name: string, body: ReactNode, opts: { fill?: boolean } = {}) {
  const Icon = ({ size = 18, title, className, strokeWidth = 1.75, ...rest }: IconProps) => (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill={opts.fill ? 'currentColor' : 'none'}
      stroke={opts.fill ? 'none' : 'currentColor'}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden={title ? undefined : true}
      role={title ? 'img' : undefined}
      focusable="false"
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      {body}
    </svg>
  );
  Icon.displayName = `Icon${name}`;
  return Icon;
}

export const IconPlus = make('Plus', <path d="M12 5v14M5 12h14" />);
export const IconSearch = make('Search', <><circle cx="11" cy="11" r="6.5" /><path d="M20 20l-4.2-4.2" /></>);
export const IconMenu = make('Menu', <path d="M4 7h16M4 12h16M4 17h16" />);
export const IconX = make('X', <path d="M6 6l12 12M18 6L6 18" />);
export const IconCheck = make('Check', <path d="M5 12.5l4.5 4.5L19 7.5" />);
export const IconChevronDown = make('ChevronDown', <path d="M6 9l6 6 6-6" />);
export const IconChevronUp = make('ChevronUp', <path d="M6 15l6-6 6 6" />);
export const IconChevronRight = make('ChevronRight', <path d="M9 6l6 6-6 6" />);
export const IconChevronLeft = make('ChevronLeft', <path d="M15 6l-6 6 6 6" />);
export const IconArrowUp = make('ArrowUp', <path d="M12 19V5M5.5 11.5L12 5l6.5 6.5" />);
export const IconArrowDown = make('ArrowDown', <path d="M12 5v14M5.5 12.5L12 19l6.5-6.5" />);
export const IconArrowRight = make('ArrowRight', <path d="M5 12h14M12.5 5.5L19 12l-6.5 6.5" />);
export const IconCornerDownRight = make('CornerDownRight', <path d="M5 5v6a3 3 0 003 3h11M15 10l4 4-4 4" />);
export const IconPaperclip = make('Paperclip', <path d="M20.5 11.5l-8.2 8.2a5 5 0 01-7.1-7.1l8.6-8.6a3.4 3.4 0 014.8 4.8l-8.5 8.5a1.8 1.8 0 01-2.6-2.6l7.8-7.8" />);
export const IconStop = make('Stop', <rect x="6.5" y="6.5" width="11" height="11" rx="2.5" />, { fill: true });
export const IconDownload = make('Download', <path d="M12 4v11M7 11l5 5 5-5M5 20h14" />);
export const IconCopy = make('Copy', <><rect x="8.5" y="8.5" width="11" height="11" rx="2.5" /><path d="M15.5 8.5v-1A2.5 2.5 0 0013 5H7a2.5 2.5 0 00-2.5 2.5v6A2.5 2.5 0 007 15.5h1.5" /></>);
export const IconPencil = make('Pencil', <path d="M15 5l4 4M4.5 19.5l1-4L16.8 4.2a1.9 1.9 0 012.7 0l.3.3a1.9 1.9 0 010 2.7L8.5 18.5l-4 1z" />);
export const IconTrash = make('Trash', <path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 002 2h6a2 2 0 002-2l1-12M9 7V4.5A1.5 1.5 0 0110.5 3h3A1.5 1.5 0 0115 4.5V7" />);
export const IconPin = make('Pin', <path d="M9 4h6l-1 6 3 3H7l3-3-1-6zM12 13v7" />);
export const IconArchive = make('Archive', <><rect x="3.5" y="4" width="17" height="4.5" rx="1.5" /><path d="M5 8.5V18a2 2 0 002 2h10a2 2 0 002-2V8.5M10 12.5h4" /></>);
export const IconFork = make('Fork', <><circle cx="6" cy="5.5" r="2" /><circle cx="6" cy="18.5" r="2" /><circle cx="18" cy="8.5" r="2" /><path d="M6 7.5v9M18 10.5c0 3-4 3-8 4.5" /></>);
export const IconRefresh = make('Refresh', <path d="M20 11a8 8 0 00-14.5-4M4 5v3.5h3.5M4 13a8 8 0 0014.5 4M20 19v-3.5h-3.5" />);
export const IconLock = make('Lock', <><rect x="4.5" y="10.5" width="15" height="10" rx="2.5" /><path d="M8 10.5V8a4 4 0 018 0v2.5" /></>);
export const IconKey = make('Key', <><circle cx="8" cy="15" r="3.5" /><path d="M10.5 12.5L20 3M16 7l3 3M14 9l2 2" /></>);
export const IconShield = make('Shield', <path d="M12 3l7 3v5.5c0 4.2-2.9 7.6-7 9.5-4.1-1.9-7-5.3-7-9.5V6l7-3z" />);
export const IconImage = make('Image', <><rect x="3.5" y="4.5" width="17" height="15" rx="2.5" /><circle cx="9" cy="10" r="1.6" /><path d="M20.5 16l-5-5-9 8.5" /></>);
export const IconFilm = make('Film', <><rect x="3.5" y="4.5" width="17" height="15" rx="2.5" /><path d="M8 4.5v15M16 4.5v15M3.5 9.5H8M3.5 14.5H8M16 9.5h4.5M16 14.5h4.5" /></>);
export const IconVolume = make('Volume', <path d="M11 5L6.5 9h-3v6h3L11 19V5zM15 9.5a4 4 0 010 5M17.8 6.8a8 8 0 010 10.4" />);
export const IconFileText = make('FileText', <><path d="M14 3.5H7.5a2 2 0 00-2 2v13a2 2 0 002 2h9a2 2 0 002-2V8L14 3.5z" /><path d="M14 3.5V8h4.5M9 12.5h6M9 16h6" /></>);
export const IconFile = make('File', <><path d="M14 3.5H7.5a2 2 0 00-2 2v13a2 2 0 002 2h9a2 2 0 002-2V8L14 3.5z" /><path d="M14 3.5V8h4.5" /></>);
export const IconFolder = make('Folder', <path d="M3.5 7.5a2 2 0 012-2h4l2 2.5h7a2 2 0 012 2v7.5a2 2 0 01-2 2h-13a2 2 0 01-2-2V7.5z" />);
export const IconPlay = make('Play', <path d="M8 5.5v13l11-6.5-11-6.5z" />, { fill: true });
export const IconPause = make('Pause', <path d="M8.5 5v14M15.5 5v14" />);
export const IconTarget = make('Target', <><circle cx="12" cy="12" r="8.5" /><circle cx="12" cy="12" r="4.5" /><circle cx="12" cy="12" r="1" fill="currentColor" /></>);
export const IconLightbulb = make('Lightbulb', <path d="M9 18h6M10 21h4M12 3a6 6 0 00-3.5 10.9c.6.5 1 1.2 1 2V16h5v-.1c0-.8.4-1.5 1-2A6 6 0 0012 3z" />);
export const IconMoon = make('Moon', <path d="M20 14.5A8 8 0 019.5 4 8 8 0 1020 14.5z" />);
export const IconClock = make('Clock', <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></>);
export const IconHourglass = make('Hourglass', <path d="M7 3.5h10M7 20.5h10M8 3.5c0 4 4 5 4 8.5s-4 4.5-4 8.5M16 3.5c0 4-4 5-4 8.5s4 4.5 4 8.5" />);
export const IconCamera = make('Camera', <><path d="M4 8.5a2 2 0 012-2h2l1.5-2h5L16 6.5h2a2 2 0 012 2V17a2 2 0 01-2 2H6a2 2 0 01-2-2V8.5z" /><circle cx="12" cy="12.5" r="3.5" /></>);
export const IconBrain = make('Brain', <path d="M12 4.5a3 3 0 00-5.8 1A3.5 3.5 0 004 9.5c0 1 .4 1.8 1 2.4A3.5 3.5 0 006 18a3 3 0 006 .5v-14zM12 4.5a3 3 0 015.8 1A3.5 3.5 0 0120 9.5c0 1-.4 1.8-1 2.4A3.5 3.5 0 0118 18a3 3 0 01-6 .5" />);
export const IconSparkles = make('Sparkles', <path d="M11 4l1.8 4.7 4.7 1.8-4.7 1.8L11 17l-1.8-4.7-4.7-1.8 4.7-1.8L11 4zM18.5 15l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2z" />);
export const IconGlobe = make('Globe', <><circle cx="12" cy="12" r="8.5" /><path d="M3.5 12h17M12 3.5c2.5 2.5 3.5 5.3 3.5 8.5s-1 6-3.5 8.5c-2.5-2.5-3.5-5.3-3.5-8.5s1-6 3.5-8.5z" /></>);
export const IconTerminal = make('Terminal', <><rect x="3.5" y="4.5" width="17" height="15" rx="2.5" /><path d="M7.5 9.5l3 2.5-3 2.5M13 15h4" /></>);
export const IconMonitor = make('Monitor', <><rect x="3.5" y="4.5" width="17" height="11.5" rx="2.5" /><path d="M8.5 20h7M12 16v4" /></>);
export const IconEye = make('Eye', <><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" /><circle cx="12" cy="12" r="2.8" /></>);
export const IconEyeOff = make('EyeOff', <path d="M4 4l16 16M10 6a9 9 0 012-.5c6 0 9.5 6.5 9.5 6.5a15 15 0 01-3 3.8M6.5 7.5A14 14 0 002.5 12S6 18.5 12 18.5a9 9 0 004-.9M9.8 9.8a2.8 2.8 0 003.9 3.9" />);
export const IconUsers = make('Users', <><circle cx="9" cy="8.5" r="3" /><path d="M3.5 19.5a5.5 5.5 0 0111 0M16.5 11a3 3 0 100-5.5M20.5 19.5a5.5 5.5 0 00-3.5-5.1" /></>);
export const IconCode = make('Code', <path d="M8.5 7l-5 5 5 5M15.5 7l5 5-5 5M13.5 5l-3 14" />);
export const IconListChecks = make('ListChecks', <path d="M10 6.5h10M10 12h10M10 17.5h10M3.5 6.5L5 8l2.5-3M3.5 12L5 13.5 7.5 10.5M3.5 17.5L5 19l2.5-3" />);
export const IconHelp = make('Help', <><circle cx="12" cy="12" r="8.5" /><path d="M9.5 9.5a2.5 2.5 0 014.8.8c0 1.700-2.300 2-2.300 3.500M12 17h.01" /></>);
export const IconWrench = make('Wrench', <path d="M14.5 6a4 4 0 004.8 5.2l-.2.2L9 21.5l-3-3 10-10-.3-.2A4 4 0 0014.5 6z" />);
export const IconPanelRight = make('PanelRight', <><rect x="3.5" y="4.5" width="17" height="15" rx="2.5" /><path d="M14.5 4.5v15" /></>);
export const IconPanelLeft = make('PanelLeft', <><rect x="3.5" y="4.5" width="17" height="15" rx="2.5" /><path d="M9.5 4.5v15" /></>);
export const IconCommand = make('Command', <path d="M9 9V6.5A2.5 2.5 0 106.5 9H9zm0 0h6m-6 0v6m6-6V6.5A2.5 2.5 0 1117.5 9H15zm0 0v6m0 0h2.5a2.5 2.5 0 11-2.5 2.5V15zm0 0H9m0 0v2.5A2.5 2.5 0 116.5 15H9z" />);
export const IconInfo = make('Info', <><circle cx="12" cy="12" r="8.5" /><path d="M12 11v5M12 8h.01" /></>);
export const IconAlert = make('Alert', <path d="M12 4l9 15.5H3L12 4zM12 10v4M12 17h.01" />);
export const IconSliders = make('Sliders', <path d="M4 7h9M17 7h3M4 17h3M11 17h9M15 4.5v5M9 14.5v5" />);
export const IconBell = make('Bell', <path d="M6 16.5V11a6 6 0 1112 0v5.5l1.5 2h-15l1.5-2zM10 21h4" />);
export const IconMic = make('Mic', <><rect x="9" y="3.5" width="6" height="11" rx="3" /><path d="M5.5 11.5a6.5 6.5 0 0013 0M12 18v3" /></>);
export const IconLayers = make('Layers', <path d="M12 4l8.5 4.5L12 13 3.5 8.5 12 4zM3.5 12.5L12 17l8.5-4.5M3.5 16.5L12 21l8.5-4.5" />);
export const IconMore = make('More', <><circle cx="6" cy="12" r=".9" fill="currentColor" /><circle cx="12" cy="12" r=".9" fill="currentColor" /><circle cx="18" cy="12" r=".9" fill="currentColor" /></>);
export const IconXCircle = make('XCircle', <><circle cx="12" cy="12" r="8.5" /><path d="M9 9l6 6M15 9l-6 6" /></>);
export const IconCheckCircle = make('CheckCircle', <><circle cx="12" cy="12" r="8.5" /><path d="M8.5 12.5l2.5 2.5 4.5-5" /></>);
export const IconLoader = make('Loader', <path d="M12 3.5a8.5 8.5 0 108.5 8.5" />);
export const IconHome = make('Home', <path d="M4 11l8-6.5 8 6.5M6 9.5V19a1 1 0 001 1h3.5v-5.5h3V20H17a1 1 0 001-1V9.5" />);
export const IconCalendar = make('Calendar', <><rect x="3.5" y="5" width="17" height="15" rx="2.5" /><path d="M3.5 10h17M8 3v4M16 3v4" /></>);
export const IconExternal = make('External', <path d="M14 4h6v6M20 4l-9 9M18 14v4a2 2 0 01-2 2H6a2 2 0 01-2-2V8a2 2 0 012-2h4" />);

export type IconComponent = ReturnType<typeof make>;
