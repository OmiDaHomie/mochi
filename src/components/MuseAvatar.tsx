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

interface MuseAvatarProps {
  size?: number;
  className?: string;
  state?: MascotState;
}

const STATE_IMAGE: Record<MascotState, string> = {
  idle: '/mochi-mascot.webp',
  offline: '/mochi-mascot.webp',
  sleeping: '/mochi-mascot.webp',
  thinking: '/mochi-typing.webp',
  typing: '/mochi-typing.webp',
  launching: '/mochi-launching.webp',
  happy: '/mochi-happy.webp',
  listening: '/mochi-listening.webp',
  approval: '/mochi-listening.webp',
};

const FLAVOUR_SPRITE: Record<string, string> = {
  kinako: '/mochi-kinako.webp',
  pistachio: '/mochi-pistachio.webp',
  chocolate: '/mochi-chocolate.webp',
  'creme-brulee': '/mochi-creme-brulee.webp',
  midnight: '/mochi-midnight.webp',
  strawberry: '/mochi-strawberry.webp',
  matcha: '/mochi-matcha.webp',
  taro: '/mochi-taro.webp',
  sesame: '/mochi-sesame.webp',
};

const STATE_MOTION: Record<MascotState, string> = {
  idle: '',
  thinking: '',
  typing: '',
  launching: '',
  happy: '',
  listening: '',
  approval: '',
  offline: 'opacity-65 grayscale-[35%]',
  sleeping: 'opacity-75 brightness-90',
};

function readActiveFlavour(): string {
  if (typeof document === 'undefined') return 'kinako';
  return document.documentElement.dataset.flavour || 'kinako';
}

export const MuseAvatar: React.FC<MuseAvatarProps> = ({
  size = 44,
  className = '',
  state = 'idle',
}) => {
  const [flavour, setFlavour] = useState<string>(readActiveFlavour);

  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
    const target = document.documentElement;
    const obs = new MutationObserver(() => {
      setFlavour(readActiveFlavour());
    });
    obs.observe(target, { attributes: true, attributeFilter: ['data-flavour'] });
    return () => obs.disconnect();
  }, []);

  const ringStyle =
    state === 'approval'
      ? 'ring-2 ring-[var(--accent)] ring-offset-2 ring-offset-[var(--bg-canvas)]'
      : state === 'listening'
        ? 'ring-2 ring-[var(--accent)]/75 shadow-[0_0_26px_rgba(217,131,92,0.4)]'
        : state === 'launching'
          ? 'ring-2 ring-[var(--accent)]/85 shadow-[0_0_28px_rgba(217,131,92,0.45)]'
          : state === 'happy'
            ? 'ring-2 ring-[var(--ok)]/75 shadow-[0_0_24px_rgba(163,168,107,0.35)]'
            : '';

  const imgSrc = FLAVOUR_SPRITE[flavour] ?? STATE_IMAGE[state];

  return (
    <div
      className={`relative inline-flex shrink-0 items-center justify-center rounded-full border-2 border-[var(--border-soft)] bg-[var(--bg-surface)] overflow-hidden transition-all duration-300 ${ringStyle} ${STATE_MOTION[state]} ${className}`}
      style={{
        width: size,
        height: size,
        boxShadow: '0 8px 24px rgba(0,0,0,0.45), inset 0 0 0 3px rgba(241,231,212,0.05)',
      }}
      aria-label={`${BRAND.name} (${state})`}
      role="img"
    >
      <img
        src={imgSrc}
        alt={BRAND.name}
        className="h-full w-full object-cover select-none transition-opacity duration-200"
        draggable={false}
      />
      {state === 'sleeping' && (
        <span
          className="pointer-events-none absolute right-1 top-0.5 font-display text-[11px] font-semibold text-[var(--accent)] mochi-anim-z"
          aria-hidden="true"
        >
          z
        </span>
      )}
    </div>
  );
};

export { MuseAvatar as BrandAvatar };
