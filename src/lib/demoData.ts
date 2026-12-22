import type { AppSettings, ChatThread, HardwareStats, OllamaModel } from '../types';

export const DEFAULT_SETTINGS: AppSettings = {
  host: 'http://127.0.0.1:11434',
  imageGenEndpoint: 'http://127.0.0.1:7860',
  useAgentServer: true,
  agentServerUrl: 'http://127.0.0.1:8787',
  deviceToken: '',
  model: 'qwen3:14b',
  visionEnabled: false,
  localHistory: true,
  streamResponses: true,
  localFileAccess: true,
  flavour: 'kinako',
  showDebugStats: false,
};

export const DEFAULT_HARDWARE_STATS: HardwareStats = {
  gpuName: 'Local GPU',
  vramUsedGb: 5.2,
  vramTotalGb: 8,
  tokensPerSec: 42,
  connectionMode: 'Local (127.0.0.1)',
  ollamaVersion: 'v0.5.1',
  connected: true,
  pingMs: 12,
};

export const DEFAULT_MODELS: OllamaModel[] = [
  {
    name: 'qwen3:14b',
    parameterSize: '8B',
    vramGb: 5.2,
    sizeBytes: 5_583_457_484,
  },
  {
    name: 'llama3.2:3b',
    parameterSize: '3B',
    vramGb: 2.0,
    sizeBytes: 2_147_483_648,
  },
  {
    name: 'gemma2:9b',
    parameterSize: '9B',
    vramGb: 5.4,
    sizeBytes: 5_798_205_849,
  },
  {
    name: 'qwen2.5:14b',
    parameterSize: '14B',
    vramGb: 9.0,
    sizeBytes: 9_663_676_416,
  },
];

const BASE_TS = 1742031000000;

export const INITIAL_JAPAN_THREAD: ChatThread = {
  id: 'thread-japan-autumn',
  title: 'Japan Autumn Trip',
  updatedAt: BASE_TS + 120_000,
  messages: [
    {
      id: 'msg-intro',
      role: 'assistant',
      content:
        "I'm running locally on your PC. I indexed your local `Japan 2024` photo album and saved trip notes—want me to pull together a Kyoto autumn itinerary from your favorites?",
      timestamp: BASE_TS,
      tokensPerSec: 42,
      cardType: 'japan-album',
      quickActions: [
        {
          id: 'qa-plan',
          icon: 'map',
          label: 'Plan itinerary',
          action: 'plan-itinerary',
          prompt: 'Build a 3-day Kyoto autumn itinerary based on my Japan 2024 album.',
        },
        {
          id: 'qa-folder',
          icon: 'folder',
          label: 'Check local folder',
          action: 'check-folder',
          prompt: 'What photos and notes are inside my local Japan 2024 folder?',
        },
        {
          id: 'qa-stats',
          icon: 'cpu',
          label: 'Hardware stats',
          action: 'hardware-stats',
          prompt: 'Show current local GPU VRAM usage and response latency.',
        },
      ],
    },
    {
      id: 'msg-user-japan',
      role: 'user',
      content: "Yes, let's see what you can pull from Japan.",
      timestamp: BASE_TS + 45_000,
    },
    {
      id: 'msg-kyoto-draft',
      role: 'assistant',
      content:
        'Pulled 14 geotagged shots from `~/Photos/Japan 2024`—mostly around Arashiyama, Higashiyama, and Fushimi Inari. Here is a calm 3-day Kyoto route linking your pinned spots:',
      timestamp: BASE_TS + 120_000,
      tokensPerSec: 42,
      cardType: 'kyoto-map',
    },
  ],
};
