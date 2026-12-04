/**
 * The `/talk` connection broadcasts are SENT on (`sendBroadcast`).
 *
 * `/contact` is receive-only — it never acks `sendBroadcast` — and the `/talk`
 * handshake needs a `talkId`. The broadcast screen has no chat open, so it
 * joins the user's own self-chat, which every user can have exactly one of.
 *
 * This socket only sends. It deliberately listens to none of the broadcast
 * events: those already arrive on `/contact` (chat-sidebar), so listening here
 * too would deliver each one twice.
 */
import { useEffect, useRef, useState } from "react";
import { io, type Socket } from "socket.io-client";
import { apiHeader, postData } from "@/lib/api-helper";
import { getEncodedCookie } from "@/lib/encryption";
import logger from "@/lib/logger";
import { useResume } from "@/hooks/use-resume";
import { useChatStore } from "@/stores/chat-store";
import { useUserListStore } from "@/stores/user-list-store";

// Module-level handle so send code outside React can reach the socket.
let broadcastSocket: Socket | null = null;

/** The live broadcast `/talk` socket, or null while the broadcast screen is closed. */
export function getBroadcastTalkSocket(): Socket | null {
  return broadcastSocket;
}

/**
 * The self-chat's talkId: from the talk list when its row is loaded, else from
 * `start/private` with my own id (idempotent — it returns the same talk every
 * time, creating it only on the first call). Never cached across sessions.
 */
async function resolveSelfTalkId(): Promise<string | null> {
  const row = useUserListStore
    .getState()
    .userList.find((u: { isSelfChat?: boolean }) => u?.isSelfChat === true);
  if (row?.talkId) return String(row.talkId);

  const me = getEncodedCookie("chatuserId");
  if (!me) return null;
  const res = (await postData("chat/talk/start/private", { chatuserId: me }, apiHeader(false, 0))) as
    | { status?: number | string; data?: { status?: number | string; data?: { talkId?: string } } }
    | undefined;
  const talkId = res?.data?.data?.talkId;
  if (String(res?.status) === "200" && String(res?.data?.status) === "200" && talkId) {
    return String(talkId);
  }
  return null;
}

/** Keep the broadcast `/talk` socket open while the calling screen is mounted. */
export function useBroadcastTalkSocket() {
  const baseUrl = useChatStore((s) => s.WS_URL);
  const token = getEncodedCookie("token") || "";
  const [talkId, setTalkId] = useState<string | null>(null);
  const socketRef = useRef<Socket | null>(null);

  // Find (or create) the self-chat once per mount; retry slowly on failure.
  useEffect(() => {
    if (talkId) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const attempt = async () => {
      const id = await resolveSelfTalkId();
      if (cancelled) return;
      if (id) setTalkId(id);
      else timer = setTimeout(attempt, 5000);
    };
    attempt();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [talkId]);

  // Open the /talk socket once the self-chat id is known; close it on unmount.
  useEffect(() => {
    if (!baseUrl || !token || !talkId) return;
    const s = io(`${baseUrl}/talk?talkId=${talkId}&token=${token}`, {
      path: "/socket.io/",
      query: { talkId, token },
      forceNew: true,
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 30000,
      transports: ["websocket", "polling"],
    });
    s.on("connect", () => logger.debug("Broadcast talk socket connected"));
    s.on("disconnect", (reason) => logger.warn("Broadcast talk socket disconnected:", reason));
    s.on("connect_error", (error) => logger.error("Broadcast talk socket error:", error.message));
    broadcastSocket = s;
    socketRef.current = s;
    return () => {
      s.removeAllListeners();
      s.disconnect();
      if (broadcastSocket === s) broadcastSocket = null;
      if (socketRef.current === s) socketRef.current = null;
    };
  }, [baseUrl, token, talkId]);

  // Back from a long background stretch the socket may be dead while still
  // claiming `connected` — reconnect so the next send doesn't hang.
  useResume(() => {
    socketRef.current?.disconnect().connect();
  });
}
