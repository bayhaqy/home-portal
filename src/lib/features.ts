// Optional modules. All are OFF unless their env flag is exactly "1".
//   TRADING_ENABLED  trading dashboard (reads bot state files from TRADING_DIR)
//   HERMES_ENABLED   Hermes agent integration (chat, runs, workspace)
//   CAMERA_ENABLED   camera / motion-detection page (needs ffmpeg, see README)
export type Feature = 'trading' | 'hermes' | 'camera';

export function featureOn(f: Feature): boolean {
  switch (f) {
    case 'trading':
      return process.env.TRADING_ENABLED === '1';
    case 'hermes':
      return process.env.HERMES_ENABLED === '1';
    case 'camera':
      return process.env.CAMERA_ENABLED === '1';
  }
}

const HREF_FEATURE: Record<string, Feature> = {
  '/trading': 'trading',
  '/hermes': 'hermes',
  '/camera': 'camera',
};

/** True when the nav entry is not owned by a disabled optional module. */
export function featureForHref(href: string): boolean {
  const f = HREF_FEATURE[href];
  return f ? featureOn(f) : true;
}
