import type { Card } from './lib/cardProtocol';

export type FlavourTheme =
  | 'kinako'
  | 'pistachio'
  | 'chocolate'
  | 'creme-brulee'
  | 'midnight'
  | 'strawberry'
  | 'matcha'
  | 'taro'
  | 'sesame';

export interface AppSettings {
  host: string;
  imageGenEndpoint: string;
  useAgentServer: boolean;
  agentServerUrl: string;
  deviceToken: string;
  model: string;
  visionEnabled: boolean;
  localHistory: boolean;
  streamResponses: boolean;
  localFileAccess: boolean;
  flavour: FlavourTheme;
  showDebugStats: boolean;
}

export interface GeneratedImage {
  url: string;
  prompt: string;
  width: number;
  height: number;
  elapsedMs: number;
  source: 'local' | 'demo';
}

export interface HardwareStats {
  gpuName: string;
  vramUsedGb: number;
  vramTotalGb: number;
  tokensPerSec: number;
  connectionMode: string;
  ollamaVersion: string;
  connected: boolean;
  pingMs: number | null;
}

export interface OllamaModel {
  name: string;
  parameterSize?: string;
  vramGb?: number;
  sizeBytes?: number;
}

export interface QuickAction {
  id: string;
  icon: string;
  label: string;
  action: 'plan-itinerary' | 'check-folder' | 'hardware-stats' | 'prompt';
  prompt?: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: number;
  tokensPerSec?: number;
  images?: string[];
  cardType?: 'japan-album' | 'kyoto-map';
  quickActions?: QuickAction[];
  generatedImage?: GeneratedImage;
  cards?: Card[];
  chips?: string[];
}

export interface ChatThread {
  id: string;
  title: string;
  updatedAt: number;
  messages: ChatMessage[];
}

export type DockTab = 'chat' | 'notebook' | 'tasks' | 'settings' | 'insights' | 'widgets';

export interface DisplayInfo {
  index: number;
  id: number;
  label: string;
  isPrimary: boolean;
  bounds: { x: number; y: number; width: number; height: number };
  scaleFactor: number;
}

export interface DesktopWindowPrefs {
  mainDisplayIndex: number;
  liveDisplayIndex: number;
  alwaysOnTop: boolean;
  startMinimized: boolean;
  rememberBounds: boolean;
  bounds?: { x: number; y: number; width: number; height: number } | null;
}

declare global {
  interface Window {
    mochiDesktop?: {
      isDesktop: boolean;
      getDisplays: () => Promise<DisplayInfo[]>;
      getWindowPrefs: () => Promise<DesktopWindowPrefs>;
      setWindowPrefs: (patch: Partial<DesktopWindowPrefs>) => Promise<DesktopWindowPrefs>;
      moveMainToDisplay: (index: number) => Promise<{ ok: boolean; index: number }>;
      moveLiveBarToDisplay: (index: number) => Promise<{ ok: boolean; index: number }>;
      toggleLiveBar: () => Promise<{ ok: boolean }>;
      getPid?: () => Promise<number>;
      quitForUpdate?: () => Promise<{ ok: boolean }>;
    };
  }
}
