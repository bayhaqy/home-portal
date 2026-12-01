'use client';

// Backward-compatible wrappers (used by ToolRenderers / Markdown) around the
// reusable <RichMedia/>. Images open in the lightbox and every item has
// Buka + Unduh. Inline-safe: only <span>-level wrappers for image/audio/video.
import { RichMedia } from './RichMedia';
import { artifactKind, fileName, mediaKind, type ArtifactKind } from './media';

export function MediaThumb({ refStr, alt, large = false }: { refStr: string; alt: string; large?: boolean }) {
  if (mediaKind(refStr) !== 'image') return null;
  return <RichMedia src={refStr} kind="image" alt={alt} compact={!large} />;
}

export function AudioPlayer({ refStr }: { refStr: string }) {
  return <RichMedia src={refStr} kind="audio" />;
}

/** Any media reference (or an explicit kind, e.g. extension-less markdown image URLs). */
export function MediaRef({ refStr, alt, kind }: { refStr: string; alt?: string; kind?: ArtifactKind }) {
  const k = kind ?? artifactKind(refStr);
  if (!k) return <span className="font-mono text-[0.85em] text-neutral-500">{fileName(refStr)}</span>;
  return <RichMedia src={refStr} kind={k} alt={alt} />;
}
