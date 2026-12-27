import React, { useEffect, useState } from 'react';
import { BRAND } from '../brand';

export type MascotState =
  | 'idle'
  | 'thinking'
  | 'typing'
  | 'launching'
  | 'happy'
  | 'listening'
  | 'approval'
  | 'offline'
  | 'sleeping';

/** The sheets come from scripts/mascot.py: 48 frames across, one mood per row, 36x42 art pixels each. */
const CELL_W = 36;
const CELL_H = 42;
const FRAMES = 48;
const ROWS = 8;
/** The character sits inside its cell with room above for jumps and sound waves. */
const BODY = { x: 5, y: 11, w: 26, h: 29 };

/** `still` is the frame shown when motion is off, and after a mood that plays once. */
const MOOD: Record<MascotState, { row: number; still: number; label: string }> = {
  idle: { row: 0, still: 0, label: 'ready' },
  listening: { row: 1, still: 10, label: 'listening' },
  thinking: { row: 2, still: 10, label: 'thinking' },
  typing: { row: 2, still: 10, label: 'thinking' },
  launching: { row: 3, still: 0, label: 'working' },
  approval: { row: 4, still: 0, label: 'needs your answer' },
  happy: { row: 5, still: 40, label: 'done' },
  sleeping: { row: 6, still: 10, label: 'stopped' },
  offline: { row: 7, still: 0, label: 'offline' },
};

const FLAVOURS = new Set([
  'kinako',
  'pistachio',
  'chocolate',
  'creme-brulee',
  'midnight',
  'strawberry',
  'matcha',
  'taro',
  'sesame',
]);

function readActiveFlavour(): string {
  if (typeof document === 'undefined') return 'kinako';
  return document.documentElement.dataset.flavour || 'kinako';
}

interface MuseAvatarProps {
  /** Screen pixels per art pixel. The character is 26x29 art pixels. */
  scale?: number;
  className?: string;
  state?: MascotState;
  /** Defaults to the flavour the app is using. */
  flavour?: string;
  animated?: boolean;
}

export const MuseAvatar: React.FC<MuseAvatarProps> = ({
  scale = 1,
  className = '',
  state = 'idle',
  flavour,
  animated = true,
}) => {
  const [active, setActive] = useState<string>(readActiveFlavour);

  useEffect(() => {
    if (flavour || typeof MutationObserver === 'undefined') return;
    const obs = new MutationObserver(() => setActive(readActiveFlavour()));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-flavour'] });
    return () => obs.disconnect();
  }, [flavour]);

  const wanted = flavour ?? active;
  const sheet = FLAVOURS.has(wanted) ? wanted : 'kinako';
  const mood = MOOD[state];
  const motion = !animated ? '' : state === 'happy' ? 'mochi-sprite-once' : 'mochi-sprite-loop';

  return (
    <span
      role="img"
      aria-label={`${BRAND.name}, ${mood.label}`}
      className={`pointer-events-none relative inline-block shrink-0 ${className}`}
      style={{ width: BODY.w * scale, height: BODY.h * scale }}
    >
      <span
        key={`${sheet}-${mood.row}`}
        aria-hidden="true"
        className={`mochi-sprite ${motion}`}
        style={
          {
            left: -BODY.x * scale,
            top: -BODY.y * scale,
            width: CELL_W * scale,
            height: CELL_H * scale,
            backgroundImage: `url(/mochi-${sheet}-sheet.webp)`,
            backgroundSize: `${CELL_W * FRAMES * scale}px ${CELL_H * ROWS * scale}px`,
            backgroundPositionX: -mood.still * CELL_W * scale,
            backgroundPositionY: -mood.row * CELL_H * scale,
            '--sheet-w': `${-CELL_W * FRAMES * scale}px`,
          } as React.CSSProperties
        }
      />
    </span>
  );
};
