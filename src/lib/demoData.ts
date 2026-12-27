import type { AppSettings, ChatThread } from '../types';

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
  flavour: 'kinako',
  showDebugStats: false,
};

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
