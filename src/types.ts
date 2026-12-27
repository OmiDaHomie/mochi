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

export interface ConnectionStatus {
  connected: boolean;
  pingMs: number | null;
  ollamaVersion?: string;
}

export interface OllamaModel {
  name: string;
  parameterSize?: string;
  sizeBytes?: number;
}

export interface QuickAction {
  id: string;
  icon: string;
  label: string;
  action: 'plan-itinerary' | 'check-folder' | 'prompt';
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
  /** Never sent to the server, so it has to be kept here. */
  localOnly?: boolean;
  cards?: Card[];
  chips?: string[];
}

export interface ChatThread {
  id: string;
  title: string;
  updatedAt: number;
  messages: ChatMessage[];
  /** Known from the list on the server, but its messages have not been fetched yet. */
  unloaded?: boolean;
}

export type DockTab = 'chat' | 'notebook' | 'tasks' | 'settings';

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
