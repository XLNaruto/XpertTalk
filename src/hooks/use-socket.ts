// Socket.IO hooks: `/talk` (one open chat's live events) and `/contact` (user-wide events).
import { useEffect, useRef, useState, useCallback } from "react";
import { io, type Socket } from "socket.io-client";
import logger from "@/lib/logger";
import { useResume } from "@/hooks/use-resume";

// ── Talk socket hook ────────────────────────────────────────

interface UseTalkSocketOptions {
  // Connection identity — changing any of baseUrl/talkId/token opens a new socket.
  baseUrl: string;
  talkId: string | null;
  /** Only used to decide whether to poll presence (PRIVATE chats). */
  talkType?: string | null;
  token: string | null;
  // Server → client event callbacks (one per socket event of the same name).
  onNewMessage?: (data: any) => void;
  onMessageEdited?: (data: any) => void;
  onMessageDeleted?: (data: any) => void;
  onReadStatusUpdated?: (data: any) => void;
  onPresenceChanged?: (data: any) => void;
  onReactionToggled?: (data: any) => void;
  onPinToggled?: (data: any) => void;
  // The ONE poll broadcast — `{ talkId, messageId, poll }`. There is no
  // `pollVoted` and no `pollClosed`; every change comes through here, and the
  // payload is always the complete tally.
  onPollUpdated?: (data: any) => void;
  // `{ pendingCount }` — the user's FULL count of unanswered mandatory polls.
  // Sent on `/contact` too; the count is absolute, so a double is harmless.
  onMandatoryPollsChanged?: (data: any) => void;
  onUserTyping?: (data: any) => void;
  onUserStopTyping?: (data: any) => void;
  // Fired when the backend finishes converting an upload (e.g. HEIC → PNG)
  // and the message's media path changes.
  onMediaConverted?: (data: any) => void;
  /** Called on every connect; `isReconnect` is true after a drop (time to catch up). */
  onConnect?: (isReconnect: boolean) => void;
}

/**
 * Connect to the `/talk` socket for the open chat and route its events to callbacks.
 * Returns `{ emit, isConnected }`; used by the chat area.
 */
export function useTalkSocket({
  baseUrl,
  talkId,
  talkType,
  token,
  onNewMessage,
  onMessageEdited,
  onMessageDeleted,
  onReadStatusUpdated,
  onPresenceChanged,
  onReactionToggled,
  onPinToggled,
  onPollUpdated,
  onMandatoryPollsChanged,
  onUserTyping,
  onUserStopTyping,
  onMediaConverted,
  onConnect,
}: UseTalkSocketOptions) {
  const socketRef = useRef<Socket | null>(null);
  const [isConnected, setIsConnected] = useState(false);
  // Set after the first connect so later connects are reported as reconnects.
  const hadConnectedRef = useRef(false);

  // Keep latest callbacks in refs to avoid stale closures
  const onNewMessageRef = useRef(onNewMessage);
  onNewMessageRef.current = onNewMessage;
  const onMessageEditedRef = useRef(onMessageEdited);
  onMessageEditedRef.current = onMessageEdited;
  const onMessageDeletedRef = useRef(onMessageDeleted);
  onMessageDeletedRef.current = onMessageDeleted;
  const onReadStatusUpdatedRef = useRef(onReadStatusUpdated);
  onReadStatusUpdatedRef.current = onReadStatusUpdated;
  const onPresenceChangedRef = useRef(onPresenceChanged);
  onPresenceChangedRef.current = onPresenceChanged;
  const onReactionToggledRef = useRef(onReactionToggled);
  onReactionToggledRef.current = onReactionToggled;
  const onPinToggledRef = useRef(onPinToggled);
  onPinToggledRef.current = onPinToggled;
  const onPollUpdatedRef = useRef(onPollUpdated);
  onPollUpdatedRef.current = onPollUpdated;
  const onMandatoryPollsChangedRef = useRef(onMandatoryPollsChanged);
  onMandatoryPollsChangedRef.current = onMandatoryPollsChanged;
  const onUserTypingRef = useRef(onUserTyping);
  onUserTypingRef.current = onUserTyping;
  const onUserStopTypingRef = useRef(onUserStopTyping);
  onUserStopTypingRef.current = onUserStopTyping;
  const onMediaConvertedRef = useRef(onMediaConverted);
  onMediaConvertedRef.current = onMediaConverted;
  const onConnectRef = useRef(onConnect);
  onConnectRef.current = onConnect;
  // talkType is NOT part of socket identity (not in query params),
  // so keep it in a ref to avoid tearing down the socket when it changes.
  const talkTypeRef = useRef(talkType);
  talkTypeRef.current = talkType;

  // Socket lifecycle — depends only on connection identity (baseUrl, talkId, token).
  useEffect(() => {
    if (!baseUrl || !talkId || !token) return;

    hadConnectedRef.current = false;

    const socket = io(`${baseUrl}/talk?talkId=${talkId}&token=${token}`, {
      path: "/socket.io/",
      query: { talkId, token },
      forceNew: true,
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 30000,
      transports: ["websocket", "polling"],
    });

    socketRef.current = socket;

    socket.on("connect", () => {
      const isReconnect = hadConnectedRef.current;
      hadConnectedRef.current = true;
      logger.debug(`Talk socket ${isReconnect ? "re" : ""}connected`);
      setIsConnected(true);
      if (talkTypeRef.current?.toUpperCase() === "PRIVATE") socket.emit("requestPresence", {});
      onConnectRef.current?.(isReconnect);
    });

    socket.on("disconnect", (reason) => {
      logger.warn("Talk socket disconnected:", reason);
      setIsConnected(false);
    });

    socket.on("connect_error", (error) => {
      logger.error("Talk socket error:", error.message);
    });

    // Listen events
    socket.on("newMessage", (data) => onNewMessageRef.current?.(data));
    socket.on("messageEdited", (data) => onMessageEditedRef.current?.(data));
    socket.on("messageDeleted", (data) => onMessageDeletedRef.current?.(data));
    socket.on("readStatusUpdated", (data) => onReadStatusUpdatedRef.current?.(data));
    socket.on("presenceChanged", (data) => onPresenceChangedRef.current?.(data));
    socket.on("reactionToggled", (data) => onReactionToggledRef.current?.(data));
    socket.on("pinToggled", (data) => onPinToggledRef.current?.(data));
    socket.on("pollUpdated", (data) => onPollUpdatedRef.current?.(data));
    socket.on("mandatoryPollsChanged", (data) =>
      onMandatoryPollsChangedRef.current?.(data)
    );
    socket.on("userTyping", (data) => onUserTypingRef.current?.(data));
    socket.on("userStopTyping", (data) => onUserStopTypingRef.current?.(data));
    socket.on("mediaConverted", (data) => onMediaConvertedRef.current?.(data));

    // Request presence every 30s for private chats (reads latest talkType from ref)
    const presenceInterval = setInterval(() => {
      if (socket.connected && talkTypeRef.current?.toUpperCase() === "PRIVATE") {
        socket.emit("requestPresence", {});
      }
    }, 30000);

    return () => {
      clearInterval(presenceInterval);
      socket.removeAllListeners();
      socket.disconnect();
      socketRef.current = null;
      setIsConnected(false);
    };
  }, [baseUrl, talkId, token]);

  // Back from a long background stretch: the socket may be dead while still
  // reporting `connected`, so drop it and connect fresh. The new `connect`
  // fires `onConnect(true)`, which runs the catch-up.
  useResume(() => {
    const socket = socketRef.current;
    if (!socket) return;
    logger.debug("Talk socket: resumed after background, reconnecting");
    socket.disconnect().connect();
  });

  // Returns whether the event actually went out. Callers must use this rather
  // than the `isConnected` state to decide "am I online?": handlers get frozen
  // inside memoised children (MessageBubble compares only message fields), so a
  // captured `isConnected` can be stale forever, while this reads the live socket.
  const emit = useCallback(
    (event: string, data?: any, ack?: (response: any) => void): boolean => {
      const socket = socketRef.current;
      if (!socket?.connected) return false;
      if (ack) {
        socket.emit(event, data, ack);
      } else {
        socket.emit(event, data);
      }
      return true;
    },
    []
  );

  return { emit, isConnected };
}

// ── Contact socket hook ─────────────────────────────────────

interface UseContactSocketOptions {
  baseUrl: string;
  token: string | null;
  /** A talk's last message / unread count changed — update the sidebar row. */
  onTalkUpdated?: (data: any) => void;
  /** Someone went online/offline. */
  onPresenceChanged?: (data: any) => void;
  // Multi-device sync for "mark as unread" — emitted only to this user's own
  // room, never to other participants. A `talkUpdated` follows it.
  onMessageMarkedUnread?: (data: any) => void;
  // Broadcast send progress, addressed to the sender only and only for a send
  // that answered PENDING. Advisory — the final state comes from REST.
  onBroadcastProgress?: (data: any) => void;
  onBroadcastComplete?: (data: any) => void;
  // Broadcast-list sync, addressed to this user's own tabs/devices (including
  // the one that made the change): broadcastListUpdated, broadcastListDeleted,
  // broadcastSent, broadcastRead. Advisory — screens still re-fetch on open.
  onBroadcastSync?: (event: BroadcastSyncEventName, data: unknown) => void;
  // Reminder + scheduled-message sync, to this user only. They also arrive on
  // `/talk`; we listen here only, so each lands once.
  onUserEvent?: (event: UserEventName, data: unknown) => void;
  // Fired after a long background stretch, once the socket has been told to
  // reconnect — `talkUpdated` events sent meanwhile are gone, so re-read.
  onResume?: () => void;
  /** `{ pendingCount }` — full count of the user's unanswered mandatory polls. */
  onMandatoryPollsChanged?: (data: any) => void;
  /** Every connect; `isReconnect` is true after a drop (events were missed). */
  onConnect?: (isReconnect: boolean) => void;
}

/** Broadcast-list sync events forwarded to `onBroadcastSync`. */
export const BROADCAST_SYNC_EVENTS = [
  "broadcastListUpdated",
  "broadcastListDeleted",
  "broadcastSent",
  "broadcastRead",
] as const;
export type BroadcastSyncEventName = (typeof BROADCAST_SYNC_EVENTS)[number];

/** Reminder and scheduled-message events forwarded to `onUserEvent`. */
export const USER_EVENTS = [
  "messageReminderUpdated",
  "messageReminderDue",
  "scheduledMessageUpdated",
] as const;
export type UserEventName = (typeof USER_EVENTS)[number];

/**
 * The live `/contact` socket, for features that emit on it from outside the
 * sidebar. Receive-only for broadcasts — it never acks `sendBroadcast`.
 * `null` until connected / after logout.
 */
let contactSocket: Socket | null = null;
/** Read the live `/contact` socket (see above). */
export function getContactSocket(): Socket | null {
  return contactSocket;
}

/**
 * Keep the user-wide `/contact` socket open (sidebar list, presence, broadcasts,
 * reminders, scheduled messages). Mount once, in the chat sidebar.
 */
export function useContactSocket({
  baseUrl,
  token,
  onTalkUpdated,
  onPresenceChanged,
  onMessageMarkedUnread,
  onBroadcastProgress,
  onBroadcastComplete,
  onBroadcastSync,
  onUserEvent,
  onResume,
  onMandatoryPollsChanged,
  onConnect,
}: UseContactSocketOptions) {
  const socketRef = useRef<Socket | null>(null);

  // Keep latest callbacks in refs so the socket effect never re-runs for them.
  const onTalkUpdatedRef = useRef(onTalkUpdated);
  onTalkUpdatedRef.current = onTalkUpdated;
  const onPresenceChangedRef = useRef(onPresenceChanged);
  onPresenceChangedRef.current = onPresenceChanged;
  const onMessageMarkedUnreadRef = useRef(onMessageMarkedUnread);
  onMessageMarkedUnreadRef.current = onMessageMarkedUnread;
  const onBroadcastProgressRef = useRef(onBroadcastProgress);
  onBroadcastProgressRef.current = onBroadcastProgress;
  const onBroadcastCompleteRef = useRef(onBroadcastComplete);
  onBroadcastCompleteRef.current = onBroadcastComplete;
  const onBroadcastSyncRef = useRef(onBroadcastSync);
  onBroadcastSyncRef.current = onBroadcastSync;
  const onUserEventRef = useRef(onUserEvent);
  onUserEventRef.current = onUserEvent;
  const onResumeRef = useRef(onResume);
  onResumeRef.current = onResume;
  const onMandatoryPollsChangedRef = useRef(onMandatoryPollsChanged);
  onMandatoryPollsChangedRef.current = onMandatoryPollsChanged;
  const onConnectRef = useRef(onConnect);
  onConnectRef.current = onConnect;

  // Back from a long background stretch: force a fresh connection, then let the caller re-read.
  useResume(() => {
    const socket = socketRef.current;
    if (!socket) return;
    logger.debug("Contact socket: resumed after background, reconnecting");
    socket.disconnect().connect();
    onResumeRef.current?.();
  });

  // Socket lifecycle — reconnects only when baseUrl or token changes.
  useEffect(() => {
    if (!baseUrl || !token) return;

    const socket = io(`${baseUrl}/contact`, {
      path: "/socket.io/",
      query: { token },
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 30000,
      transports: ["websocket", "polling"],
    });

    socketRef.current = socket;
    contactSocket = socket;

    let hadConnected = false;
    socket.on("connect", () => {
      logger.debug("Contact socket connected");
      const isReconnect = hadConnected;
      hadConnected = true;
      onConnectRef.current?.(isReconnect);
    });

    socket.on("disconnect", (reason) => {
      logger.warn("Contact socket disconnected:", reason);
    });

    socket.on("connect_error", (error) => {
      logger.error("Contact socket error:", error.message);
    });

    // Listen events
    socket.on("talkUpdated", (data) => onTalkUpdatedRef.current?.(data));
    socket.on("presenceChanged", (data) => onPresenceChangedRef.current?.(data));
    socket.on("messageMarkedUnread", (data) =>
      onMessageMarkedUnreadRef.current?.(data)
    );
    socket.on("broadcastProgress", (data) => onBroadcastProgressRef.current?.(data));
    socket.on("broadcastComplete", (data) => onBroadcastCompleteRef.current?.(data));
    for (const event of BROADCAST_SYNC_EVENTS) {
      socket.on(event, (data) => onBroadcastSyncRef.current?.(event, data));
    }
    for (const event of USER_EVENTS) {
      socket.on(event, (data) => onUserEventRef.current?.(event, data));
    }
    socket.on("mandatoryPollsChanged", (data) =>
      onMandatoryPollsChangedRef.current?.(data)
    );

    // Keep-alive ping every 20s.
    const pingInterval = setInterval(() => {
      if (socket.connected) socket.emit("ping", {});
    }, 20000);

    return () => {
      clearInterval(pingInterval);
      socket.removeAllListeners();
      socket.disconnect();
      socketRef.current = null;
      if (contactSocket === socket) contactSocket = null;
    };
  }, [baseUrl, token]);
}
