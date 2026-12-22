import React, { useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Maximize2, X, MapPin, Clock, Sparkles, Download } from 'lucide-react';
import type { GeneratedImage } from '../types';
import { BRAND } from '../brand';

export const JapanAlbumCard: React.FC = () => {
  return (
    <div className="w-full overflow-hidden rounded-[20px] bg-[#EBECEF] shadow-[0_2px_10px_rgba(0,0,0,0.03)] border border-black/[0.03]">
      {/* Pastel sunrise sky + Mount Fuji + horizontal timeline */}
      <div className="relative h-[116px] w-full overflow-hidden">
        <svg
          viewBox="0 0 360 116"
          className="h-full w-full block"
          preserveAspectRatio="xMidYMid slice"
          aria-label="Japan trip timeline: Tokyo, Hakone, Kyoto"
        >
          <defs>
            <linearGradient id="japanSky" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#DDE6F6" />
              <stop offset="52%" stopColor="#EBE9F4" />
              <stop offset="82%" stopColor="#FCEEE2" />
              <stop offset="100%" stopColor="#FDF0E4" />
            </linearGradient>
            <radialGradient id="sunriseGlow" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#FCD3B6" stopOpacity="0.95" />
              <stop offset="55%" stopColor="#FCDCC4" stopOpacity="0.45" />
              <stop offset="100%" stopColor="#FCEEE2" stopOpacity="0" />
            </radialGradient>
            <linearGradient id="fujiBody" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#7A9AC1" />
              <stop offset="100%" stopColor="#92AFD2" />
            </linearGradient>
          </defs>

          {/* Sky backdrop */}
          <rect width="360" height="116" fill="url(#japanSky)" />

          {/* Soft sunrise behind Fuji */}
          <circle cx="268" cy="40" r="32" fill="url(#sunriseGlow)" />
          <circle cx="268" cy="40" r="14" fill="#FCD7BC" opacity="0.7" />

          {/* Stylized Mount Fuji */}
          <path
            d="M214 84 C232 76, 246 58, 259 35 C261 32, 265 32, 267 35 C280 58, 294 76, 312 84 Z"
            fill="url(#fujiBody)"
          />
          {/* Snow cap */}
          <path
            d="M259 35 C261 32, 265 32, 267 35 L276 52 L270 49 L266 54 L261 49 L256 53 L250 51 Z"
            fill="#FFFFFF"
            opacity="0.96"
          />

          {/* Horizontal timeline */}
          <line x1="28" y1="84" x2="332" y2="84" stroke="#B7B4BC" strokeWidth="1.2" />

          {/* Dots */}
          <circle cx="28" cy="84" r="3.4" fill="#637B9B" />
          <circle cx="176" cy="84" r="3.4" fill="#637B9B" />
          <circle cx="332" cy="84" r="3.4" fill="#637B9B" />

          {/* City labels */}
          <text
            x="28"
            y="102"
            textAnchor="start"
            fill="#666874"
            fontSize="8.5"
            fontWeight="600"
            letterSpacing="0.08em"
            fontFamily="-apple-system, BlinkMacSystemFont, Inter, sans-serif"
          >
            TOKYO
          </text>
          <text
            x="176"
            y="102"
            textAnchor="middle"
            fill="#666874"
            fontSize="8.5"
            fontWeight="600"
            letterSpacing="0.08em"
            fontFamily="-apple-system, BlinkMacSystemFont, Inter, sans-serif"
          >
            HAKONE
          </text>
          <text
            x="332"
            y="102"
            textAnchor="end"
            fill="#666874"
            fontSize="8.5"
            fontWeight="600"
            letterSpacing="0.08em"
            fontFamily="-apple-system, BlinkMacSystemFont, Inter, sans-serif"
          >
            KYOTO
          </text>
        </svg>
      </div>

      {/* Bottom info block */}
      <div className="px-4 py-3 bg-[#EBECEF]">
        <p className="text-[13.5px] font-semibold text-[#1E1E24] leading-snug">
          Local Photo Album Scan • December Trip
        </p>
        <p className="mt-1 text-[12.5px] text-[#666672] leading-[1.4]">
          Found 12 photos in /storage/photos/ matching Japan. Want me to generate an itinerary?
        </p>
      </div>
    </div>
  );
};

interface ItineraryStop {
  time: string;
  title: string;
  area: string;
  note: string;
}

const KYOTO_ITINERARY: ItineraryStop[] = [
  {
    time: '08:30',
    title: 'Kiyomizu-dera Temple',
    area: 'Higashiyama Ward',
    note: 'Matched 4 morning photos with wooden stage views.',
  },
  {
    time: '11:00',
    title: 'Sannenzaka & Ninenzaka Lanes',
    area: 'Historic District',
    note: '15-minute scenic downhill walk past tea houses.',
  },
  {
    time: '12:45',
    title: 'Nishiki Market',
    area: 'Nakagyo Ward',
    note: 'Matched 3 food stall photos — yuba, matcha & grilled skewers.',
  },
  {
    time: '15:30',
    title: 'Fushimi Inari Taisha',
    area: 'Fushimi Ward',
    note: 'Golden hour torii gates trail from your December timestamps.',
  },
];

const KyotoMapSvg: React.FC<{ large?: boolean }> = ({ large = false }) => (
  <svg
    viewBox="0 0 360 160"
    className="h-full w-full block"
    preserveAspectRatio="xMidYMid slice"
    aria-label="Stylized Kyoto map"
  >
    {/* Base land */}
    <rect width="360" height="160" fill="#F4F6F8" />

    {/* Green park areas (Maruyama / Gosho / Arashiyama hills) */}
    <path d="M250 0 L360 0 L360 160 L292 160 C282 126, 266 90, 272 56 C276 32, 262 14, 250 0 Z" fill="#DAF1DD" />
    <path d="M294 74 C318 66, 342 84, 360 112 L360 160 L298 160 C292 130, 286 102, 294 74 Z" fill="#C9E9CE" />
    <rect x="148" y="8" width="44" height="34" rx="6" fill="#E0F3E2" />
    <circle cx="88" cy="134" r="24" fill="#E4F4E6" />

    {/* Kamo River winding vertically */}
    <path
      d="M214 -4 C212 36, 218 68, 212 104 C208 128, 200 144, 194 164"
      stroke="#B7E0FA"
      strokeWidth="12"
      strokeLinecap="round"
      fill="none"
    />
    <path
      d="M0 132 C22 126, 36 138, 56 146"
      stroke="#B7E0FA"
      strokeWidth="7"
      strokeLinecap="round"
      fill="none"
    />

    {/* Kyoto grid streets */}
    <g stroke="#FFFFFF" strokeWidth="3.5" opacity="0.95">
      <line x1="0" y1="32" x2="310" y2="32" />
      <line x1="0" y1="68" x2="320" y2="68" />
      <line x1="0" y1="104" x2="310" y2="104" />
      <line x1="0" y1="138" x2="290" y2="138" />
      <line x1="48" y1="0" x2="48" y2="160" />
      <line x1="106" y1="0" x2="106" y2="160" />
      <line x1="158" y1="0" x2="158" y2="160" />
      <line x1="252" y1="0" x2="252" y2="160" />
    </g>

    {/* Major arterial roads */}
    <g stroke="#B8C3D4" strokeWidth="1.6" fill="none">
      <path d="M0 20 C68 24, 134 36, 216 42 C258 46, 294 64, 344 96" />
      <path d="M56 0 C54 58, 52 108, 48 160" />
      <path d="M108 0 C116 48, 126 102, 136 160" />
      <path d="M178 160 C176 112, 178 62, 184 0" />
      <path d="M226 160 C238 118, 256 96, 286 160" />
      <path d="M24 0 C40 38, 62 72, 108 98 C154 124, 218 114, 274 120" />
    </g>

    {/* Map pins */}
    {[
      { x: 142, y: 112 },
      { x: 248, y: 50 },
      ...(large ? [{ x: 96, y: 56 }, { x: 274, y: 118 }] : []),
    ].map((pin, idx) => (
      <g key={idx} transform={`translate(${pin.x}, ${pin.y})`}>
        <ellipse cx="0" cy="4" rx="4" ry="1.8" fill="#000000" opacity="0.16" />
        <path
          d="M0 3 C-3.5 -1.5, -6.5 -4.8, -6.5 -8.5 C-6.5 -12.1, -3.6 -15, 0 -15 C3.6 -15, 6.5 -12.1, 6.5 -8.5 C6.5 -4.8, 3.5 -1.5, 0 3 Z"
          fill="#6C7382"
        />
        <circle cx="0" cy="-8.5" r="2.2" fill="#FFFFFF" />
      </g>
    ))}
  </svg>
);

const TempleThumbSvg: React.FC = () => (
  <svg viewBox="0 0 64 64" className="h-full w-full rounded-[10px]" aria-hidden="true">
    <defs>
      <linearGradient id="templeSky" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="#D7E6F5" />
        <stop offset="65%" stopColor="#F6E5D4" />
        <stop offset="100%" stopColor="#E6CBB3" />
      </linearGradient>
    </defs>
    <rect width="64" height="64" fill="url(#templeSky)" />
    {/* Autumn trees */}
    <circle cx="10" cy="46" r="11" fill="#C96A42" />
    <circle cx="54" cy="44" r="12" fill="#B85636" />
    <circle cx="16" cy="52" r="9" fill="#5D7D4E" />
    <circle cx="48" cy="52" r="9" fill="#4E6D43" />
    {/* Temple steps & base */}
    <rect x="14" y="49" width="36" height="15" fill="#7D736B" />
    <rect x="20" y="53" width="24" height="11" fill="#9E9389" />
    {/* Vermilion pillars */}
    <rect x="19" y="34" width="4" height="16" fill="#C4412D" />
    <rect x="27" y="34" width="3.5" height="16" fill="#C4412D" />
    <rect x="33.5" y="34" width="3.5" height="16" fill="#C4412D" />
    <rect x="41" y="34" width="4" height="16" fill="#C4412D" />
    <rect x="17" y="33" width="30" height="4" fill="#A73322" />
    {/* Lower pagoda roof */}
    <path d="M9 35 Q32 27 55 35 L50 28 L14 28 Z" fill="#464A54" />
    {/* Upper tier */}
    <rect x="22" y="21" width="20" height="7" fill="#C4412D" />
    {/* Upper curved roof */}
    <path d="M13 23 Q32 14 51 23 L45 15 L19 15 Z" fill="#3B3F49" />
    <rect x="30.5" y="10" width="3" height="6" rx="1" fill="#D4A352" />
  </svg>
);

export const KyotoMapCard: React.FC = () => {
  const [expanded, setExpanded] = useState(false);

  return (
    <>
      <div className="relative w-full h-[148px] overflow-hidden rounded-[20px] bg-[#F4F6F8] border border-black/[0.05] shadow-[0_2px_10px_rgba(0,0,0,0.04)]">
        <KyotoMapSvg />

        {/* Centered Kyoto temple thumbnail pin */}
        <button
          type="button"
          onClick={() => setExpanded(true)}
          className="group absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-[58%] flex flex-col items-center focus:outline-none"
          aria-label="Open Kyoto itinerary map"
        >
          <div className="h-[52px] w-[52px] rounded-[13px] bg-white p-[3px] shadow-[0_6px_16px_rgba(0,0,0,0.16)] transition-transform duration-150 group-hover:scale-105 group-active:scale-95">
            <TempleThumbSvg />
          </div>
          <div className="mt-1.5 h-3 w-3 rounded-full bg-white shadow-[0_2px_6px_rgba(0,0,0,0.22)] flex items-center justify-center">
            <div className="h-1.5 w-1.5 rounded-full bg-[#4E5664]" />
          </div>
        </button>

        {/* Top-right expand button */}
        <button
          type="button"
          onClick={() => setExpanded(true)}
          className="absolute right-3 top-3 flex h-9 w-9 items-center justify-center rounded-full bg-white/95 text-[#22222A] shadow-[0_2px_10px_rgba(0,0,0,0.1)] backdrop-blur-sm transition hover:bg-white active:scale-95"
          aria-label="Expand Kyoto map"
        >
          <Maximize2 className="h-4 w-4" strokeWidth={2.1} />
        </button>
      </div>

      {/* Expanded Itinerary + Larger Map Modal */}
      <AnimatePresence>
        {expanded && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/35 backdrop-blur-[3px] p-3"
            onClick={() => setExpanded(false)}
          >
            <motion.div
              initial={{ opacity: 0, y: 28, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 20, scale: 0.96 }}
              transition={{ type: 'spring', stiffness: 360, damping: 30 }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-[400px] overflow-hidden rounded-[26px] bg-[#F9F9FB] shadow-2xl border border-white/80"
            >
              {/* Modal Map Header */}
              <div className="relative h-[184px] w-full overflow-hidden border-b border-black/[0.06]">
                <KyotoMapSvg large />
                <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 h-[58px] w-[58px] rounded-[14px] bg-white p-[3px] shadow-lg">
                  <TempleThumbSvg />
                </div>
                <button
                  type="button"
                  onClick={() => setExpanded(false)}
                  className="absolute right-3 top-3 flex h-9 w-9 items-center justify-center rounded-full bg-white/95 text-[#1E1E24] shadow-md hover:bg-white"
                  aria-label="Close map modal"
                >
                  <X className="h-4 w-4" />
                </button>
                <div className="absolute left-3 bottom-3 inline-flex items-center gap-1.5 rounded-full bg-white/92 px-3 py-1 text-[11.5px] font-semibold text-[#23232A] shadow-sm backdrop-blur-sm">
                  <MapPin className="h-3.5 w-3.5 text-[#C4412D]" />
                  Kyoto Day 1 • 4 Local Photo Matches
                </div>
              </div>

              {/* Itinerary Details */}
              <div className="max-h-[52vh] overflow-y-auto p-4 space-y-2.5">
                <div className="flex items-center justify-between px-1">
                  <h3 className="text-[15px] font-semibold text-[#1D1D22]">
                    Kyoto Temples &amp; Nishiki Market
                  </h3>
                  <span className="inline-flex items-center gap-1 rounded-full bg-[#EFEFF3] px-2.5 py-0.5 text-[11px] font-medium text-[#666673]">
                    <Sparkles className="h-3 w-3" /> Local Draft
                  </span>
                </div>

                {KYOTO_ITINERARY.map((stop) => (
                  <div
                    key={stop.title}
                    className="rounded-2xl bg-white p-3 shadow-[0_1px_6px_rgba(0,0,0,0.04)] border border-black/[0.03]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[13.5px] font-semibold text-[#1E1E24]">
                        {stop.title}
                      </span>
                      <span className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[#70707C]">
                        <Clock className="h-3 w-3" />
                        {stop.time}
                      </span>
                    </div>
                    <p className="text-[11.5px] font-medium text-[#848492]">{stop.area}</p>
                    <p className="mt-1 text-[12.5px] text-[#555562] leading-snug">{stop.note}</p>
                  </div>
                ))}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
};

export const GeneratedImageCard: React.FC<{ image: GeneratedImage }> = ({ image }) => {
  const [expanded, setExpanded] = useState(false);

  const statusLabel =
    image.source === 'local'
      ? `Local GPU • ${(Math.max(100, image.elapsedMs) / 1000).toFixed(1)}s`
      : 'Local Preview';

  const handleDownload = (e: React.MouseEvent) => {
    e.stopPropagation();
    const link = document.createElement('a');
    link.href = image.url;
    const slug = image.prompt
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '')
      .slice(0, 32);
    const ext = image.url.startsWith('data:image/svg') ? 'svg' : 'png';
    link.download = `${BRAND.name.toLowerCase()}-${slug || 'image'}.${ext}`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <>
      <div className="w-full overflow-hidden rounded-[20px] bg-[#EBECEF] shadow-[0_2px_10px_rgba(0,0,0,0.04)] border border-black/[0.04]">
        <div
          role="button"
          tabIndex={0}
          onClick={() => setExpanded(true)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setExpanded(true);
            }
          }}
          aria-label={`Expand generated image: ${image.prompt}`}
          className="group relative aspect-square w-full cursor-pointer overflow-hidden bg-[#E5E6EC]"
        >
          <img
            src={image.url}
            alt={image.prompt}
            className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
          />

          {/* Top-left subtle status pill */}
          <span className="absolute left-3 top-3 inline-flex items-center gap-1 rounded-full bg-white/90 px-2.5 py-1 text-[11px] font-medium text-[#2A2A34] shadow-sm backdrop-blur-md">
            <Sparkles className="h-3 w-3 text-[#7A6A96]" />
            {statusLabel}
          </span>

          {/* Top-right action buttons */}
          <div className="absolute right-3 top-3 flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleDownload}
              aria-label="Download generated image"
              className="flex h-8 w-8 items-center justify-center rounded-full bg-white/92 text-[#22222A] shadow-sm backdrop-blur-md transition hover:bg-white active:scale-95"
            >
              <Download className="h-3.5 w-3.5" strokeWidth={2.1} />
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setExpanded(true);
              }}
              aria-label="Expand image"
              className="flex h-8 w-8 items-center justify-center rounded-full bg-white/92 text-[#22222A] shadow-sm backdrop-blur-md transition hover:bg-white active:scale-95"
            >
              <Maximize2 className="h-3.5 w-3.5" strokeWidth={2.1} />
            </button>
          </div>
        </div>

        <div className="px-4 py-2.5 bg-[#EBECEF]">
          <p className="text-[12.5px] leading-[1.4] text-[#4C4C58] line-clamp-2">
            “{image.prompt}”
          </p>
        </div>
      </div>

      {/* Lightbox Modal */}
      <AnimatePresence>
        {expanded && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[4px] p-4"
            onClick={() => setExpanded(false)}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.94, y: 12 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 10 }}
              transition={{ type: 'spring', stiffness: 360, damping: 30 }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-[390px] overflow-hidden rounded-[26px] bg-[#F9F9FB] shadow-2xl border border-white/80"
            >
              <div className="relative bg-[#ECECF2]">
                <img
                  src={image.url}
                  alt={image.prompt}
                  className="max-h-[65vh] w-full object-contain block"
                />
                <button
                  type="button"
                  onClick={() => setExpanded(false)}
                  aria-label="Close image preview"
                  className="absolute right-3 top-3 flex h-9 w-9 items-center justify-center rounded-full bg-white/95 text-[#1E1E24] shadow-md hover:bg-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="p-4 flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <span className="inline-flex items-center gap-1 rounded-full bg-[#EFEFF4] px-2.5 py-0.5 text-[11px] font-medium text-[#5A5A68]">
                    <Sparkles className="h-3 w-3 text-[#7A6A96]" />
                    {statusLabel} • {image.width}×{image.height}
                  </span>
                  <p className="mt-2 text-[13px] leading-snug text-[#2A2A32]">{image.prompt}</p>
                </div>
                <button
                  type="button"
                  onClick={handleDownload}
                  aria-label="Download image"
                  className="shrink-0 inline-flex items-center gap-1.5 rounded-full bg-[#1E1E24] px-3.5 py-2 text-[12px] font-medium text-white shadow-sm hover:bg-[#32323C] active:scale-95"
                >
                  <Download className="h-3.5 w-3.5" />
                  Save
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
};
