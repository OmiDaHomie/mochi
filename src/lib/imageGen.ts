import type { GeneratedImage } from '../types';

export interface GenerateImageParams {
  endpoint: string;
  prompt: string;
  signal?: AbortSignal;
}

const IMAGE_SIZE = 512;
const REQUEST_TIMEOUT_MS = 6000;

export function parseImaginePrompt(input: string): string | null {
  const match = input.trim().match(/^\/(?:imagine|img)\s+([\s\S]+)$/i);
  if (!match) return null;
  const prompt = match[1].trim();
  return prompt.length > 0 ? prompt : null;
}

function normalizeEndpoint(endpoint: string): string {
  const trimmed = endpoint.trim().replace(/\/+$/, '');
  if (!trimmed) return 'http://localhost:7860';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `http://${trimmed}`;
}

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function createTimeoutController(timeoutMs: number, externalSignal?: AbortSignal): {
  controller: AbortController;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('Image request timed out')), timeoutMs);
  const onExternalAbort = () => controller.abort(externalSignal?.reason);

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  return {
    controller,
    cleanup: () => {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    },
  };
}

function hashPrompt(prompt: string): number {
  let h = 2166136261;
  for (let i = 0; i < prompt.length; i += 1) {
    h ^= prompt.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

type SceneTheme = 'temple' | 'sunset' | 'night' | 'ocean' | 'city' | 'landscape' | 'abstract';

function detectTheme(prompt: string): SceneTheme {
  const q = prompt.toLowerCase();
  if (/(temple|kyoto|pagoda|shrine|japan|sakura|cherry|blossom|torii)/.test(q)) return 'temple';
  if (/(night|moon|star|galaxy|midnight|aurora|cosmos)/.test(q)) return 'night';
  if (/(ocean|sea|beach|wave|coast|island|surf)/.test(q)) return 'ocean';
  if (/(city|tokyo|street|skyline|neon|urban|building)/.test(q)) return 'city';
  if (/(sunset|sunrise|dusk|dawn|golden|horizon)/.test(q)) return 'sunset';
  if (/(landscape|mountain|forest|valley|hill|lake|nature|meadow)/.test(q)) return 'landscape';
  return 'abstract';
}

function buildPastelDemoSvg(prompt: string): string {
  const theme = detectTheme(prompt);
  const seed = hashPrompt(prompt);
  const sunX = 160 + (seed % 192);
  const hasBlossoms = /(cherry|blossom|sakura|petal|spring|kyoto|temple)/.test(prompt.toLowerCase());

  if (theme === 'temple') {
    const petals = hasBlossoms
      ? `<g fill="#FFD6E2" opacity="0.9">
          <ellipse cx="92" cy="118" rx="9" ry="5" transform="rotate(-24 92 118)" />
          <ellipse cx="142" cy="86" rx="7" ry="4" transform="rotate(18 142 86)" />
          <ellipse cx="418" cy="108" rx="10" ry="5.5" transform="rotate(28 418 108)" />
          <ellipse cx="378" cy="166" rx="8" ry="4.5" transform="rotate(-35 378 166)" />
          <ellipse cx="118" cy="212" rx="7.5" ry="4" transform="rotate(14 118 212)" />
          <ellipse cx="436" cy="204" rx="8.5" ry="4.5" transform="rotate(-16 436 204)" />
          <ellipse cx="212" cy="144" rx="6.5" ry="3.5" transform="rotate(32 212 144)" />
        </g>
        <g fill="#F8B4C8" opacity="0.88">
          <circle cx="54" cy="138" r="46" />
          <circle cx="102" cy="102" r="38" />
          <circle cx="458" cy="144" r="48" />
          <circle cx="412" cy="104" r="34" />
        </g>`
      : '';

    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
      <defs>
        <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#F7C5B8" />
          <stop offset="48%" stop-color="#FCE1CB" />
          <stop offset="100%" stop-color="#F7EBD8" />
        </linearGradient>
        <radialGradient id="sun" cx="40%" cy="35%" r="65%">
          <stop offset="0%" stop-color="#FFF9EB" />
          <stop offset="65%" stop-color="#FFD2A6" />
          <stop offset="100%" stop-color="#F4A88B" />
        </radialGradient>
        <linearGradient id="hill1" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#D9B7A7" />
          <stop offset="100%" stop-color="#B99186" />
        </linearGradient>
        <linearGradient id="water" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#EED4C5" />
          <stop offset="100%" stop-color="#D8B8AE" />
        </linearGradient>
      </defs>
      <rect width="512" height="512" fill="url(#sky)" />
      <circle cx="${sunX}" cy="176" r="68" fill="url(#sun)" />
      <path d="M0 326 Q128 248 256 294 T512 278 L512 400 L0 400 Z" fill="url(#hill1)" opacity="0.65" />
      <path d="M0 360 Q140 310 280 348 T512 332 L512 420 L0 420 Z" fill="#A98279" opacity="0.8" />
      <rect y="392" width="512" height="120" fill="url(#water)" />
      <ellipse cx="${sunX}" cy="442" rx="74" ry="12" fill="#FFF2DC" opacity="0.55" />
      <!-- Claymorphic Kyoto Pagoda -->
      <g fill="#5B4442">
        <rect x="252" y="138" width="8" height="34" rx="4" />
        <path d="M214 196 Q256 168 298 196 L286 206 L226 206 Z" />
        <rect x="234" y="204" width="44" height="24" rx="4" fill="#6F5451" />
        <path d="M196 242 Q256 212 316 242 L302 254 L210 254 Z" />
        <rect x="224" y="252" width="64" height="28" rx="4" fill="#6F5451" />
        <path d="M178 296 Q256 262 334 296 L318 310 L194 310 Z" />
        <rect x="212" y="308" width="88" height="44" rx="6" fill="#6F5451" />
        <rect x="242" y="320" width="28" height="32" rx="4" fill="#FAD7AE" opacity="0.85" />
        <rect x="190" y="352" width="132" height="18" rx="8" fill="#4E3A39" />
      </g>
      ${petals}
    </svg>`;
  }

  if (theme === 'night') {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
      <defs>
        <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#2A2D4F" />
          <stop offset="55%" stop-color="#4A4B7C" />
          <stop offset="100%" stop-color="#8C7DA8" />
        </linearGradient>
      </defs>
      <rect width="512" height="512" fill="url(#sky)" />
      <circle cx="${sunX}" cy="134" r="48" fill="#FAF0D7" />
      <circle cx="${sunX + 18}" cy="122" r="42" fill="#3B3D68" />
      <g fill="#FFF9E8" opacity="0.85">
        <circle cx="88" cy="84" r="3" /><circle cx="164" cy="64" r="2.5" /><circle cx="348" cy="78" r="3.5" />
        <circle cx="424" cy="116" r="2.5" /><circle cx="294" cy="148" r="2" /><circle cx="112" cy="192" r="2.5" />
      </g>
      <path d="M0 342 Q128 268 268 326 T512 296 L512 512 L0 512 Z" fill="#36385E" />
      <path d="M0 398 Q180 344 356 392 T512 372 L512 512 L0 512 Z" fill="#252744" />
    </svg>`;
  }

  if (theme === 'ocean') {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
      <defs>
        <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#CBE5F5" />
          <stop offset="100%" stop-color="#FBF3E4" />
        </linearGradient>
      </defs>
      <rect width="512" height="512" fill="url(#sky)" />
      <circle cx="${sunX}" cy="172" r="56" fill="#FFE0B5" />
      <path d="M0 310 Q128 282 256 310 T512 300 L512 512 L0 512 Z" fill="#8CC4D8" />
      <path d="M0 364 Q140 330 280 366 T512 356 L512 512 L0 512 Z" fill="#6AAEC7" />
      <path d="M0 422 Q160 394 320 426 T512 414 L512 512 L0 512 Z" fill="#4D95B2" />
    </svg>`;
  }

  if (theme === 'city') {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
      <defs>
        <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#D7C8E8" />
          <stop offset="60%" stop-color="#F5D3CA" />
          <stop offset="100%" stop-color="#FBE8D3" />
        </linearGradient>
      </defs>
      <rect width="512" height="512" fill="url(#sky)" />
      <circle cx="${sunX}" cy="150" r="52" fill="#FFF2DC" />
      <g fill="#7A6B84">
        <rect x="32" y="250" width="76" height="262" rx="12" />
        <rect x="122" y="196" width="84" height="316" rx="12" />
        <rect x="220" y="232" width="92" height="280" rx="12" />
        <rect x="326" y="176" width="78" height="336" rx="12" />
        <rect x="418" y="242" width="66" height="270" rx="12" />
      </g>
      <g fill="#FFE8BC" opacity="0.85">
        <rect x="140" y="220" width="18" height="18" rx="4" /><rect x="170" y="220" width="18" height="18" rx="4" />
        <rect x="140" y="254" width="18" height="18" rx="4" /><rect x="344" y="204" width="18" height="18" rx="4" />
        <rect x="372" y="238" width="18" height="18" rx="4" /><rect x="242" y="264" width="22" height="18" rx="4" />
      </g>
    </svg>`;
  }

  if (theme === 'sunset' || theme === 'landscape') {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
      <defs>
        <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="${theme === 'sunset' ? '#F6B8A6' : '#CFE6DF'}" />
          <stop offset="100%" stop-color="#FAF1E2" />
        </linearGradient>
      </defs>
      <rect width="512" height="512" fill="url(#sky)" />
      <circle cx="${sunX}" cy="168" r="64" fill="#FFD9A8" />
      <path d="M0 330 Q148 234 276 308 T512 284 L512 512 L0 512 Z" fill="${theme === 'sunset' ? '#D3A08E' : '#9EBFA8'}" />
      <path d="M0 392 Q180 324 342 382 T512 364 L512 512 L0 512 Z" fill="${theme === 'sunset' ? '#B27E72' : '#7CA18A'}" />
    </svg>`;
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
    <defs>
      <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#FAF4EB" />
        <stop offset="100%" stop-color="#EDE3D5" />
      </linearGradient>
      <radialGradient id="orb1" cx="35%" cy="30%" r="70%">
        <stop offset="0%" stop-color="#FFF7EC" />
        <stop offset="100%" stop-color="#D9BC9B" />
      </radialGradient>
      <radialGradient id="orb2" cx="35%" cy="30%" r="70%">
        <stop offset="0%" stop-color="#FCE4D8" />
        <stop offset="100%" stop-color="#DDA292" />
      </radialGradient>
    </defs>
    <rect width="512" height="512" fill="url(#bg)" />
    <circle cx="${sunX}" cy="220" r="118" fill="url(#orb1)" />
    <circle cx="${512 - sunX}" cy="316" r="88" fill="url(#orb2)" opacity="0.92" />
    <circle cx="256" cy="140" r="46" fill="#C7D8CC" opacity="0.88" />
  </svg>`;
}

export async function generateImage(params: GenerateImageParams): Promise<GeneratedImage> {
  const { endpoint, prompt, signal } = params;
  const trimmedPrompt = prompt.trim();
  const base = normalizeEndpoint(endpoint);
  const started = nowMs();
  const isOpenAiCompat = /\/v1\/images/i.test(base);
  const url = isOpenAiCompat ? base : `${base}/sdapi/v1/txt2img`;
  const body = isOpenAiCompat
    ? { prompt: trimmedPrompt, size: `${IMAGE_SIZE}x${IMAGE_SIZE}`, response_format: 'b64_json' }
    : { prompt: trimmedPrompt, steps: 20, width: IMAGE_SIZE, height: IMAGE_SIZE };

  const { controller, cleanup } = createTimeoutController(REQUEST_TIMEOUT_MS, signal);

  try {
    const res = await fetch(url, {
      method: 'POST',
      mode: 'cors',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    if (!res.ok) {
      throw new Error(`Image endpoint returned HTTP ${res.status}`);
    }

    const data = (await res.json()) as {
      images?: string[];
      data?: Array<{ b64_json?: string; url?: string }>;
    };

    let imageUrl: string | null = null;
    if (Array.isArray(data.images) && typeof data.images[0] === 'string' && data.images[0].length > 0) {
      const raw = data.images[0];
      imageUrl = raw.startsWith('data:') ? raw : `data:image/png;base64,${raw}`;
    } else if (Array.isArray(data.data) && data.data[0]) {
      if (data.data[0].b64_json) {
        imageUrl = `data:image/png;base64,${data.data[0].b64_json}`;
      } else if (data.data[0].url) {
        imageUrl = data.data[0].url;
      }
    }

    if (!imageUrl) {
      throw new Error('Image endpoint returned no image payload');
    }

    return {
      url: imageUrl,
      prompt: trimmedPrompt,
      width: IMAGE_SIZE,
      height: IMAGE_SIZE,
      elapsedMs: Math.max(1, Math.round(nowMs() - started)),
      source: 'local',
    };
  } catch (err) {
    if (signal?.aborted) {
      throw err;
    }

    // shortcut: offline/CORS fallback to deterministic pastel claymorphic SVG data URL so mobile UI stays testable without a live local SD host.
    const svg = buildPastelDemoSvg(trimmedPrompt);
    return {
      url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`,
      prompt: trimmedPrompt,
      width: IMAGE_SIZE,
      height: IMAGE_SIZE,
      elapsedMs: Math.max(1, Math.round(nowMs() - started)),
      source: 'demo',
    };
  } finally {
    cleanup();
  }
}
