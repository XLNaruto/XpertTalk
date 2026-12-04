// Helpers to open a chat from anywhere (sidebar-like): set the active chat and navigate to /chats.
import { useCallback } from "react";
import { useNavigate } from "react-router-dom";

import { encryptUrlData } from "@/lib/encryption";
import { useBroadcastStore } from "@/stores/broadcast-store";
import { useChatStore } from "@/stores/chat-store";
import { useUserListStore } from "@/stores/user-list-store";

/** What a caller knows about the 1:1 chat to open. */
interface PrivateChatTarget {
  talkId: string;
  chatuserId: number | string;
  userType?: string;
  name?: string;
  profile?: string | null;
}

/**
 * Open a 1:1 chat the same way a sidebar row does. Prefers the row already in
 * the chat list (it carries presence and the canonical names); falls back to
 * what the caller knows when the talk hasn't been loaded into the list yet.
 */
export function useOpenPrivateChat() {
  const navigate = useNavigate();
  const setActiveChat = useChatStore((s) => s.setActiveChat);

  return useCallback(
    (target: PrivateChatTarget) => {
      const row = useUserListStore
        .getState()
        .userList.find((u: { talkId?: string }) => u.talkId === target.talkId);

      const data = {
        talkId: target.talkId,
        receiverId: String(row?.receiverId ?? target.chatuserId ?? ""),
        receiverName: row?.receiverName || target.name || "",
        receiverType: row?.receiverType || target.userType || "",
        receiverProfile: row?.receiverProfile || target.profile || "",
        talkType: row?.talkType || "PRIVATE",
        talkName: row?.talkName || target.name || "",
        talkProfile: row?.talkProfile || target.profile || "",
        isActive: !!row?.isActive,
        isGroupAdmin: false,
        isSelfChat: !!row?.isSelfChat,
      };

      useBroadcastStore.getState().closeListChat();
      setActiveChat(data);
      navigate(
        `/chats/?data=${encryptUrlData({
          talkId: data.talkId,
          receiverId: data.receiverId,
          receiverName: data.receiverName,
          receiverType: data.receiverType,
          talkType: data.talkType,
          talkName: data.talkName,
          isActive: data.isActive,
          isGroupAdmin: false,
        })}`
      );
    },
    [navigate, setActiveChat]
  );
}

/** What a caller knows about any chat to open (private, group or self). */
export interface TalkTarget {
  talkId: string;
  talkType?: string;
  /** The other person (private) — used only when the talk isn't in the list yet. */
  chatuserId?: number | string | null;
  userType?: string | null;
  name?: string;
  profile?: string | null;
  /** Scroll to and highlight this message once the chat has loaded. */
  messageId?: string | null;
}

/**
 * Open any chat — private, group or self-chat — optionally at one message.
 * Prefers the chat-list row (canonical names, presence, admin flag).
 */
export function useOpenTalk() {
  const navigate = useNavigate();
  const setActiveChat = useChatStore((s) => s.setActiveChat);
  const setDeepLinkMessageId = useChatStore((s) => s.setDeepLinkMessageId);

  return useCallback(
    (target: TalkTarget) => {
      if (!target.talkId) return;
      const row = useUserListStore
        .getState()
        .userList.find((u: { talkId?: string }) => u.talkId === target.talkId);
      const isGroup = String(row?.talkType || target.talkType || "").toUpperCase() === "GROUP";

      const data = {
        talkId: target.talkId,
        receiverId: isGroup ? "" : String(row?.receiverId ?? target.chatuserId ?? ""),
        receiverName: isGroup ? "" : row?.receiverName || target.name || "",
        receiverType: isGroup ? "" : row?.receiverType || target.userType || "",
        receiverProfile: isGroup ? "" : row?.receiverProfile || target.profile || "",
        talkType: row?.talkType || target.talkType || "PRIVATE",
        talkName: row?.talkName || target.name || "",
        talkProfile: row?.talkProfile || target.profile || "",
        isActive: !!row?.isActive,
        isGroupAdmin: !!row?.isGroupAdmin,
        isSelfChat: !!row?.isSelfChat,
      };

      useBroadcastStore.getState().closeListChat();
      setActiveChat(data);
      if (target.messageId) setDeepLinkMessageId(String(target.messageId));
      navigate(
        `/chats/?data=${encryptUrlData({
          talkId: data.talkId,
          receiverId: data.receiverId,
          receiverName: data.receiverName,
          receiverType: data.receiverType,
          talkType: data.talkType,
          talkName: data.talkName,
          isActive: data.isActive,
          isGroupAdmin: data.isGroupAdmin,
        })}`
      );
    },
    [navigate, setActiveChat, setDeepLinkMessageId]
  );
}

// ── For non-React callers (store toasts) ─────────────────────────────

// The router-aware opener registered by the chat layout (null until mounted).
let openTalkHandler: ((t: TalkTarget) => void) | null = null;

/** Registered once by the chat layout, which can use the router. */
export function registerOpenTalk(handler: ((t: TalkTarget) => void) | null) {
  openTalkHandler = handler;
}

/** Open a chat from outside React (e.g. a toast's "Open" action); no-op if no handler is registered. */
export function openTalk(target: TalkTarget) {
  openTalkHandler?.(target);
}
