// Global chat state: the currently open conversation, window focus and deep-link target.
import { create } from 'zustand';

/** The conversation currently open in the chat area (one talk = one private or group chat). */
interface ActiveChat {
  talkId: string;
  receiverId: string;
  receiverType: string;
  receiverName: string;
  receiverProfile: string;
  talkType: string;
  talkName: string;
  talkProfile: string;
  isActive: boolean;
  isGroupAdmin: boolean;
  /** The server's `isSelfChat` flag for this talk ("<me> (You)"). */
  isSelfChat: boolean;
}

interface ChatStore {
  // Config
  /** Socket server URL resolved from env for the current app stage. */
  WS_URL: string;

  // Active chat
  activeChat: ActiveChat;
  /** Merge fields into the open chat (called when the user picks a talk). */
  setActiveChat: (data: Partial<ActiveChat>) => void;
  /** Reset to "no chat open". */
  clearActiveChat: () => void;

  // Window focus
  /** Whether the browser tab is focused; kept in sync by chat-page focus/blur listeners. */
  isWindowFocused: boolean;
  setWindowFocused: (val: boolean) => void;

  // Deep-link target message (from encrypted URL `data.messageId`).
  // Set by chat-page on mount; consumed and cleared by chat-area after scroll.
  deepLinkMessageId: string | null;
  setDeepLinkMessageId: (id: string | null) => void;
}

// Empty "no chat selected" value.
const DEFAULT_CHAT: ActiveChat = {
  talkId: '', receiverId: '', receiverType: '', receiverName: '',
  receiverProfile: '', talkType: '', talkName: '', talkProfile: '',
  isActive: false, isGroupAdmin: false, isSelfChat: false,
};

// Pick the socket URL env var for the current stage, e.g. VITE_APP_DEVELOPMENT_SOCKET_URL.
const appStage = import.meta.env.VITE_APP_STAGE || 'development';
const WS_URL = import.meta.env[`VITE_APP_${appStage.toUpperCase()}_SOCKET_URL`] || '';

/** Global store for the open chat; read it with selectors, e.g. `useChatStore((s) => s.activeChat)`. */
export const useChatStore = create<ChatStore>((set) => ({
  WS_URL,
  activeChat: DEFAULT_CHAT,
  setActiveChat: (data) => set((state) => ({
    activeChat: { ...state.activeChat, ...data },
  })),
  clearActiveChat: () => set({ activeChat: DEFAULT_CHAT }),
  isWindowFocused: true,
  setWindowFocused: (val) => set({ isWindowFocused: val }),
  deepLinkMessageId: null,
  setDeepLinkMessageId: (id) => set({ deepLinkMessageId: id }),
}));

export type { ActiveChat };
