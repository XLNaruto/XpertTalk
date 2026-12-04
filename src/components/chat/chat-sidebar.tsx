// Left sidebar: navigation rail, search, the chat list (Pinned/Recent) and
// app-level dialogs (logout, color theme, create group). Owns the contact socket.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTheme } from "next-themes";
import {
  Check,
  CheckCheck,
  ChevronDown,
  MessageSquare,
  Palette,
  Search,
  Sparkles,
  Users,
  X,
} from "lucide-react";
import { Collapsible } from "radix-ui";
import { toast } from "sonner";

import { useAuth } from "@/providers/auth-provider";
import { useChatStore } from "@/stores/chat-store";
import { useUserListStore } from "@/stores/user-list-store";
import { useUIStore } from "@/stores/ui-store";
import { useEventsStore } from "@/stores/events-store";
import { useBroadcastStore } from "@/stores/broadcast-store";
import { useRemindersStore } from "@/stores/reminders-store";
import { useScheduledStore } from "@/stores/scheduled-store";
import type { ReminderFrame } from "@/lib/reminders-api";
import type { ScheduledFrame } from "@/lib/scheduled-api";
import type {
  BroadcastListDeletedFrame,
  BroadcastListUpdatedFrame,
  BroadcastReadFrame,
  BroadcastSentFrame,
} from "@/lib/broadcast-api";
import { BroadcastSidebarList } from "@/components/broadcast/broadcast-sidebar-list";
import { useMessageCacheStore } from "@/stores/message-cache-store";
import { useContactSocket } from "@/hooks/use-socket";
import { useMandatoryPollsStore } from "@/stores/mandatory-polls-store";
import { MandatoryPollsBanner } from "@/components/chat/mandatory-polls-banner";
import useIsMobile from "@/hooks/use-is-mobile";
import { apiHeader, getData, postData } from "@/lib/api-helper";
import { decrypt, encryptUrlData, getEncodedCookie } from "@/lib/encryption";
import { clearCookies } from "@/lib/cookie";
import logger from "@/lib/logger";
import { getAllDraftsFromDB } from "@/db/indexed-db";
import { canMuteTalks, muteStatusLabel } from "@/lib/mute";

import { UserAvatar } from "@/components/shared/user-avatar";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ChatListItem } from "@/components/chat/chat-list-item";
import { CreateGroupDialog } from "@/components/group/create-group-dialog";
import { SidebarSkeleton } from "@/components/chat/sidebar-skeleton";
import { SidebarRail } from "@/components/chat/sidebar-rail";
import { UserProfileDialog } from "@/components/modals/user-profile-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

const userStage = import.meta.env.VITE_APP_USER || "employee"; // kept for admin check in canDelete
// ── Collapsible chat section ────────────────────────────────────────
/** One collapsible group of chat rows; when collapsed it shows avatar previews and total unread. */
function ChatSection({
  title,
  items,
  defaultOpen = true,
  talkIdState,
  chatuserId,
  userDrafts,
  onSelect,
  onPin,
  onDelete,
  onMarkUnread,
  onMute,
}: {
  title: string;
  items: any[];
  defaultOpen?: boolean;
  talkIdState: string;
  chatuserId: string;
  userDrafts: { talkId: string; message: string; attachments?: any[] }[];
  onSelect: (data: any) => void;
  onPin: (talkId: string, isPinned: boolean) => void;
  onDelete: (talkId: string) => void;
  onMarkUnread: (talkId: string, messageId: string) => void;
  onMute?: (talkId: string, isMuted: boolean, muteUntil: string | null) => void;
}) {
  const [open, setOpen] = useState(defaultOpen);

  const totalUnread = useMemo(
    () => items.reduce((sum, i) => sum + (i.unreadCount || 0), 0),
    [items],
  );

  const previewItems = useMemo(() => items.slice(0, 4), [items]);
  const remainingCount = items.length - previewItems.length;

  if (items.length === 0) return null;

  return (
    <Collapsible.Root open={open} onOpenChange={setOpen}>
      <div className="px-3">
        <Collapsible.Trigger asChild>
          <button className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-[10.5px] font-bold uppercase tracking-widest text-muted-foreground/60 transition-colors hover:bg-primary/5 hover:text-muted-foreground">
            <ChevronDown
              className={cn(
                "h-3 w-3 shrink-0 transition-transform duration-200",
                !open && "-rotate-90",
              )}
            />
            <span className="shrink-0">{title}</span>
            <span className="text-[10px] font-medium text-muted-foreground/40">
              {items.length}
            </span>

            <span className="flex-1" />

            {!open && totalUnread > 0 && (
              <Badge className="glow-badge h-[18px] min-w-[18px] rounded-full bg-primary px-1.5 text-[10px] font-bold leading-none text-primary-foreground">
                {totalUnread > 99 ? "99+" : totalUnread}
              </Badge>
            )}
          </button>
        </Collapsible.Trigger>

        {/* Collapsed: show avatar previews */}
        {!open && (
          <div className="flex items-center gap-1 px-2 pb-2 pt-0.5">
            <div className="flex -space-x-2">
              {previewItems.map((item: any) => {
                const isPrivate = item.talkType === "PRIVATE";
                const name = isPrivate ? item.receiverName : item.talkName;
                const profile = isPrivate
                  ? item.receiverProfile
                  : item.talkProfile;
                return (
                  <div
                    key={item.talkId}
                    className="rounded-full ring-2 ring-background"
                  >
                    <UserAvatar src={profile} name={name} size="sm" />
                  </div>
                );
              })}
            </div>
            {remainingCount > 0 && (
              <span className="ml-1 text-[11px] text-muted-foreground/50">
                +{remainingCount}
              </span>
            )}
          </div>
        )}
      </div>

      <Collapsible.Content>
        <div className="space-y-0.5 px-2 py-1">
          {items.map((data: any) => {
            const draft = userDrafts.find((d) => d.talkId === data.talkId);
            const canDelete =
              data.talkType === "GROUP" &&
              (userStage === "admin" || data.isGroupAdmin);

            return (
              <ChatListItem
                key={data.talkId}
                data={data}
                isActive={!!data.talkId && data.talkId === talkIdState}
                chatuserId={chatuserId}
                draft={draft}
                onSelect={onSelect}
                onPin={onPin}
                onDelete={canDelete ? onDelete : undefined}
                onMarkUnread={onMarkUnread}
                onMute={onMute}
              />
            );
          })}
        </div>
      </Collapsible.Content>
    </Collapsible.Root>
  );
}

// ── Accent color presets ─────────────────────────────────────────────
// const ACCENT_COLORS = [
//   { name: "default", light: "#7c6ce7", dark: "#a78bfa" },
//   { name: "midnight", light: "#4338ca", dark: "#818cf8" },
//   // { name: "red", light: "#ef4444", dark: "#f87171" },
//   // { name: "orange", light: "#f97316", dark: "#fb923c" },
//   // { name: "yellow", light: "#eab308", dark: "#facc15" },
//   // { name: "green", light: "#22c55e", dark: "#4ade80" },
//   { name: "teal", light: "#14b8a6", dark: "#2dd4bf" },
//   { name: "blue", light: "#3b82f6", dark: "#60a5fa" },
//   { name: "pink", light: "#ec4899", dark: "#f472b6" },
//   { name: "ocean", light: "#0ea5e9", dark: "#38bdf8" },
//   // { name: "gunmetal", light: "#2a3439", dark: "#4a5c64" },
//   { name: "emerald", light: "#10b981", dark: "#34d399" },
//   { name: "black", light: "#000000", dark: "#1a1a1a" },
//   { name: "rose", light: "#f43f5e", dark: "#fb7185" },
//   { name: "coral", light: "#ef6c4a", dark: "#f8917a" },
//   { name: "burgundy", light: "#9f1239", dark: "#e11d48" },
//   { name: "bronze", light: "#92400e", dark: "#d97706" },
// ];

// const ACCENT_COLORS = [
//   { name: "default", light: "#7c6ce7", dark: "#a78bfa" },
//   { name: "black", light: "#000000", dark: "#1a1a1a" },
//   { name: "ocean", light: "#0ea5e9", dark: "#38bdf8" },
//   { name: "gunmetal", light: "#2a3439", dark: "#4a5c64" },
//   { name: "emerald", light: "#10b981", dark: "#34d399" },
//   { name: "rose", light: "#f43f5e", dark: "#fb7185" },
//   { name: "coral", light: "#ef6c4a", dark: "#f8917a" },
//   { name: "pink", light: "#ec4899", dark: "#f472b6" },
//   { name: "midnight", light: "#4338ca", dark: "#818cf8" },
//   { name: "burgundy", light: "#9f1239", dark: "#e11d48" },
//   { name: "bronze", light: "#92400e", dark: "#d97706" },
// ];

/** Selectable accent themes; `name` maps to the `accent-<name>` class on <html>. */
const ACCENT_COLORS = [
  { name: "default", themeName: "Default", light: "#7c6ce7", dark: "#a78bfa" },
  {
    name: "midnight",
    themeName: "Midnight",
    light: "#4338ca",
    dark: "#818cf8",
  },
  { name: "teal", themeName: "Lagoon", light: "#14b8a6", dark: "#2dd4bf" },
  { name: "blue", themeName: "Horizon", light: "#3b82f6", dark: "#60a5fa" },
  { name: "pink", themeName: "Blossom", light: "#ec4899", dark: "#f472b6" },
  { name: "ocean", themeName: "Arctic", light: "#0ea5e9", dark: "#38bdf8" },
  { name: "emerald", themeName: "Forest", light: "#10b981", dark: "#34d399" },
  { name: "black", themeName: "Shadow", light: "#000000", dark: "#1a1a1a" },
  { name: "rose", themeName: "Passion", light: "#f43f5e", dark: "#fb7185" },
  { name: "coral", themeName: "Sunset", light: "#ef6c4a", dark: "#f8917a" },
  { name: "burgundy", themeName: "Velvet", light: "#9f1239", dark: "#e11d48" },
  { name: "bronze", themeName: "Autumn", light: "#92400e", dark: "#d97706" },
  { name: "wine", themeName: "Burgundy", light: "#7a1f3d", dark: "#8b2246" },
];

// CSS class prefix and localStorage key for the chosen accent.
const ACCENT_CLASS_PREFIX = "accent-";
const ACCENT_STORAGE_KEY = "xt-accent-color";

/** Saved accent name, or "default" when nothing is stored. */
function getStoredAccent(): string {
  try {
    return localStorage.getItem(ACCENT_STORAGE_KEY) || "default";
  } catch {
    return "default";
  }
}

/** Swap the accent class on <html> and persist the choice. */
function applyAccentClass(name: string) {
  const root = document.documentElement;
  root.classList.forEach((cls) => {
    if (cls.startsWith(ACCENT_CLASS_PREFIX)) root.classList.remove(cls);
  });
  if (name !== "default") {
    root.classList.add(`${ACCENT_CLASS_PREFIX}${name}`);
  }
  try {
    localStorage.setItem(ACCENT_STORAGE_KEY, name);
  } catch {
    /* noop */
  }
}

// ── Remembered section/filter ───────────────────────────────────────

/** Sidebar tab; remembered in sessionStorage so it survives a refresh in this tab. */
type ChatFilter = "all" | "group" | "unread" | "broadcast";
const CHAT_FILTERS: readonly ChatFilter[] = ["all", "group", "unread", "broadcast"];
const CHAT_FILTER_KEY = "xt-sidebar-filter";

/** Saved tab, falling back to "all" for missing/unknown values. */
function readChatFilter(): ChatFilter {
  try {
    const v = sessionStorage.getItem(CHAT_FILTER_KEY) as ChatFilter | null;
    return v && CHAT_FILTERS.includes(v) ? v : "all";
  } catch {
    return "all";
  }
}

function writeChatFilter(v: ChatFilter) {
  try {
    sessionStorage.setItem(CHAT_FILTER_KEY, v);
  } catch {
    /* storage unavailable — it just won't survive a refresh */
  }
}

// ── Main Sidebar ────────────────────────────────────────────────────
/** The chat list sidebar; selecting a row opens that chat in ChatArea. */
export function ChatSidebar() {
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const { currentUser, logout: authLogout } = useAuth();
  const { theme, setTheme } = useTheme();
  const [accentColor, setAccentColor] = useState(getStoredAccent);

  const WS_URL = useChatStore((s) => s.WS_URL);
  const setActiveChat = useChatStore((s) => s.setActiveChat);
  const talkIdState = useChatStore((s) => s.activeChat.talkId);
  const receiverIdState = useChatStore((s) => s.activeChat.receiverId);

  const userList = useUserListStore((s) => s.userList);
  const setUserList = useUserListStore((s) => s.setUserList);
  const getUserList = useUserListStore((s) => s.getUserList);
  const applyPresence = useUserListStore((s) => s.applyPresence);
  const toggleMute = useUserListStore((s) => s.toggleMute);
  const isUserListLoading = useUserListStore((s) => s.isLoading);

  const closeSearchOnMsg = useUIStore((s) => s.closeSearchOnMsg);
  const setCloseSearchOnMsg = useUIStore((s) => s.setCloseSearchOnMsg);

  // Local state
  const [isSearch, setIsSearch] = useState(false);
  const isSearchRef = useRef(false);
  isSearchRef.current = isSearch;
  const [searchInput, setSearchInput] = useState("");
  const [searchResults, setSearchResults] = useState<any[]>([]);
  const [searchHighlightIndex, setSearchHighlightIndex] = useState(-1);
  const searchListRef = useRef<HTMLDivElement>(null);
  const [userDrafts, setUserDrafts] = useState<
    { talkId: string; message: string; attachments?: any[] }[]
  >([]);
  const [profileData, setProfileData] = useState<any>({});
  const [confirmDelete, setConfirmDelete] = useState<{
    open: boolean;
    talkId: string;
  }>({ open: false, talkId: "" });
  // The selected section/filter survives a refresh (this tab only).
  const [chatFilter, setChatFilter] = useState<ChatFilter>(readChatFilter);
  useEffect(() => writeChatFilter(chatFilter), [chatFilter]);
  const [createGroupOpen, setCreateGroupOpen] = useState(false);
  const [profileDialogOpen, setProfileDialogOpen] = useState(false);
  const [colorThemeOpen, setColorThemeOpen] = useState(false);
  const [pendingAccent, setPendingAccent] = useState<string | null>(null);

  const xtoken = getEncodedCookie("token") || "";
  const chatuserId = getEncodedCookie("chatuserId") || "";
  const openEvents = useEventsStore((s) => s.openEvents);
  const activeListId = useBroadcastStore((s) => s.activeListId);
  const openListChat = useBroadcastStore((s) => s.openListChat);
  // While a broadcast list is open in the main area, no chat row is "active".
  const highlightTalkId = activeListId ? "" : talkIdState;

  // ── Contact Socket.IO ──
  useContactSocket({
    baseUrl: WS_URL,
    token: xtoken || null,
    onTalkUpdated: (newMessage: any) => {
      updateUserList(newMessage);
    },
    // Back after a long background stretch — `talkUpdated` events sent while
    // the socket was dead are gone, so re-read the list like a refresh.
    onResume: () => {
      getUserList();
      void useMandatoryPollsStore.getState().fetchPending();
    },
    // Mandatory polls: the REST list is the source of truth — reload it on
    // every connect (a missed `mandatoryPollsChanged` is then harmless).
    onConnect: () => {
      void useMandatoryPollsStore.getState().fetchPending();
    },
    onMandatoryPollsChanged: (data: any) => {
      useMandatoryPollsStore.getState().applyPendingCount(data?.pendingCount);
    },
    // Progress of our own PENDING broadcasts — they only move a progress bar.
    onBroadcastProgress: (frame: any) =>
      useBroadcastStore.getState().applyFrame(frame, false),
    onBroadcastComplete: (frame: any) =>
      useBroadcastStore.getState().applyFrame(frame, true),
    // Keeps every tab/device's lists, history and open screens in step.
    // The store guards against malformed payloads.
    onBroadcastSync: (event, data) => {
      const store = useBroadcastStore.getState();
      if (event === "broadcastListUpdated") store.applyListUpdated(data as BroadcastListUpdatedFrame);
      else if (event === "broadcastListDeleted") store.applyListDeleted(data as BroadcastListDeletedFrame);
      else if (event === "broadcastSent") store.applyBroadcastSent(data as BroadcastSentFrame);
      else if (event === "broadcastRead") store.applyBroadcastRead(data as BroadcastReadFrame);
    },
    // Reminders + scheduled messages — keep this user's devices in step.
    onUserEvent: (event, data) => {
      if (event === "messageReminderUpdated") {
        useRemindersStore.getState().upsert((data as ReminderFrame)?.reminder);
      } else if (event === "messageReminderDue") {
        useRemindersStore.getState().announceDue(data as ReminderFrame);
      } else if (event === "scheduledMessageUpdated") {
        useScheduledStore.getState().applyFrame(data as ScheduledFrame);
      }
    },
    // Another device of THIS user marked a message unread. Nobody else gets
    // this event; a `talkUpdated` with the refreshed count follows it.
    onMessageMarkedUnread: (data: any) => {
      const { talkId, messageId, unreadCount } = data || {};
      if (!talkId) return;
      if (typeof unreadCount === "number") {
        setUserList((prev: any[]) =>
          prev.map((u: any) => (u.talkId === talkId ? { ...u, unreadCount } : u))
        );
      }
      // If it's the chat currently open here, flip the messages locally too.
      if (
        messageId &&
        talkId === useMessageCacheStore.getState().activeTalkId
      ) {
        useMessageCacheStore
          .getState()
          .dispatchMessage({ type: "MARK_UNREAD", payload: { messageId } });
      }
    },
  });

  // Always read the currently-open chat so socket updates use the latest value
  const activeTalkIdRef = useRef(talkIdState);
  activeTalkIdRef.current = talkIdState;

  // Fold one `talkUpdated` payload into the list. Pure — sorting happens once
  // per batch, not per payload.
  const applyTalkUpdate = (prev: any[], newMessage: any): any[] => {
    const talkId = newMessage.talkId;
    const isActiveChat = talkId === activeTalkIdRef.current;
    // For the chat the user is currently viewing, MessageList owns the unread
    // count (it ticks it down as the viewport marks messages read). Don't let
    // the server's talkUpdated value clobber that — preserve the local count.
    const prevEntry = prev.find((u) => u.talkId === talkId);
    // Mute state isn't part of a message update — keep whatever the row
    // already had unless the payload actually carries it, so a mute isn't
    // silently dropped by the next incoming message.
    const muteFields =
      "isMuted" in (newMessage || {})
        ? {}
        : {
            isMuted: prevEntry?.isMuted ?? false,
            muteUntil: prevEntry?.muteUntil ?? null,
          };
    const entry = isActiveChat
      ? { ...newMessage, ...muteFields, unreadCount: prevEntry?.unreadCount ?? 0 }
      : { ...newMessage, ...muteFields };
    const newSendAt = newMessage?.lastMessage?.sendAt
      ? new Date(newMessage.lastMessage.sendAt).getTime()
      : newMessage?.created
        ? new Date(newMessage.created).getTime()
        : 0;

    const updated = [...prev];
    const idx = updated.findIndex((u) => u.talkId === talkId);

    if (idx !== -1) {
      const existing = updated[idx];
      const existingSendAt = existing?.lastMessage?.sendAt
        ? new Date(existing.lastMessage.sendAt).getTime()
        : existing?.created
          ? new Date(existing.created).getTime()
          : 0;
      if (existingSendAt === newSendAt) {
        updated[idx] = entry;
      } else {
        updated.splice(idx, 1);
        updated.push(entry);
      }
    } else {
      updated.push(entry);
    }

    return updated;
  };

  // A broadcast delivers one message per recipient, so the socket can fire
  // hundreds of `talkUpdated` in a burst. Queue them and apply the whole batch
  // in one state update (one sort, one render) instead of one per event.
  const pendingTalkUpdatesRef = useRef<any[]>([]);
  const talkFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const updateUserList = useCallback(
    (newMessage: any) => {
      pendingTalkUpdatesRef.current.push(newMessage);
      if (talkFlushTimerRef.current) return;
      talkFlushTimerRef.current = setTimeout(() => {
        talkFlushTimerRef.current = null;
        const batch = pendingTalkUpdatesRef.current;
        pendingTalkUpdatesRef.current = [];
        setUserList((prev: any[]) =>
          sortChatList(batch.reduce(applyTalkUpdate, prev)),
        );
      }, 50);
    },
    [setUserList],
  );

  // Drop any pending batch flush on unmount.
  useEffect(
    () => () => {
      if (talkFlushTimerRef.current) clearTimeout(talkFlushTimerRef.current);
    },
    [],
  );

  // Pinned chats first, then newest activity first within each group.
  const sortChatList = (list: any[]) => {
    const getSortTime = (item: any) =>
      item?.lastMessage?.sendAt
        ? new Date(item.lastMessage.sendAt).getTime()
        : new Date(item.created).getTime();

    const pinned = list
      .filter((i) => i.isPinned)
      .sort((a, b) => getSortTime(b) - getSortTime(a));
    const unpinned = list
      .filter((i) => !i.isPinned)
      .sort((a, b) => getSortTime(b) - getSortTime(a));
    return [...pinned, ...unpinned];
  };

  // ── Profile ──
  // Logged-in user's profile, shown in the rail's user menu.
  const fetchProfile = async () => {
    const response: any = await getData(
      "auth/profile",
      {},
      apiHeader(false, 0),
    );
    if (
      String(response?.status) === "200" &&
      String(response?.data.status) === "200"
    ) {
      setProfileData(response.data.data);
    }
  };

  // Load the profile once we know who is logged in.
  useEffect(() => {
    if (chatuserId) fetchProfile();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatuserId]);

  // ── Initial user list fetch ──
  useEffect(() => {
    getUserList();
    void useMandatoryPollsStore.getState().fetchPending();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Presence polling (solo chats, every 30s) ──
  // Collect every PRIVATE chat's receiver chatuserId and poll their online status.
  const soloChatuserIds = useMemo(
    () =>
      Array.from(
        new Set(
          userList
            .filter((u: any) => u.talkType === "PRIVATE" && u.receiverId)
            .map((u: any) => u.receiverId),
        ),
      ),
    [userList],
  );
  // Stable key so the interval only resets when the set of ids actually changes,
  // not on every unrelated userList update (new message, unread tick, etc.).
  const soloIdsKey = soloChatuserIds.join(",");
  const soloIdsRef = useRef<any[]>(soloChatuserIds);
  soloIdsRef.current = soloChatuserIds;

  // Fetch presence now and every 30s; restarts only when the id set changes.
  useEffect(() => {
    if (soloIdsRef.current.length === 0) return;

    let cancelled = false;
    const fetchPresence = async () => {
      try {
        const response: any = await postData(
          "chat/talk/presence",
          { chatuserIds: soloIdsRef.current },
          apiHeader(false, 0),
        );
        if (
          !cancelled &&
          String(response?.status) === "200" &&
          String(response?.data.status) === "200"
        ) {
          applyPresence(response.data.data || []);
        }
      } catch (error) {
        logger.error("Presence fetch failed:", error);
      }
    };

    fetchPresence();
    const interval = setInterval(fetchPresence, 30000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [soloIdsKey, applyPresence]);

  // ── Search ──
  // Server search over chats and people (including ones with no chat yet).
  const getSearchUserList = async (search: string = "") => {
    const response: any = await postData(
      "chat/talk/search",
      { term: search },
      apiHeader(false, 0),
    );
    if (
      String(response?.status) === "200" &&
      String(response?.data.status) === "200"
    ) {
      setSearchResults(response.data.data);
      setSearchHighlightIndex(-1);
    }
  };

  // Re-run the search when the term or the open chat changes.
  useEffect(() => {
    getSearchUserList(searchInput);
  }, [searchInput, talkIdState]);

  // Arrow keys move the highlight through results; Enter opens the highlighted one.
  const handleSearchKeyDown = (e: React.KeyboardEvent) => {
    if (!isSearch || searchResults.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSearchHighlightIndex((prev) => {
        const next = prev < searchResults.length - 1 ? prev + 1 : 0;
        scrollSearchItemIntoView(next);
        return next;
      });
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSearchHighlightIndex((prev) => {
        const next = prev > 0 ? prev - 1 : searchResults.length - 1;
        scrollSearchItemIntoView(next);
        return next;
      });
    } else if (e.key === "Enter" && searchHighlightIndex >= 0) {
      e.preventDefault();
      (e.target as HTMLInputElement).blur();
      handleSelect(searchResults[searchHighlightIndex]);
    }
  };

  // Keep the keyboard-highlighted result visible.
  const scrollSearchItemIntoView = (index: number) => {
    const container = searchListRef.current;
    if (!container) return;
    const items = container.querySelectorAll("[data-search-item]");
    items[index]?.scrollIntoView({ block: "nearest" });
  };

  // Leave search mode and reset its state.
  const closeSearch = () => {
    setIsSearch(false);
    setSearchHighlightIndex(-1);
    setSearchInput("");
    setSearchResults([]);
  };

  // ChatArea raises this flag once a new conversation has started — close search.
  useEffect(() => {
    if (closeSearchOnMsg) {
      closeSearch();
      setCloseSearchOnMsg(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [closeSearchOnMsg]);

  // ── Drafts ──
  // Load saved drafts from IndexedDB (decrypted) so rows can show "Draft: …".
  useEffect(() => {
    const fetchDrafts = async () => {
      try {
        const drafts = await getAllDraftsFromDB();
        const previews = drafts.map((d: any) => {
          const decryptedStr = decrypt(d.message);
          const decryptedBytes = new Uint8Array(
            Array.from(decryptedStr).map((ch: string) => ch.charCodeAt(0)),
          );
          const decryptedMessage = new TextDecoder().decode(decryptedBytes);
          return {
            talkId: d.talkId,
            message: decryptedMessage,
            attachments: d.attachments || [],
          };
        });
        setUserDrafts(previews);
      } catch {
        // IndexedDB may not be available
      }
    };
    fetchDrafts();
  }, [talkIdState, userList]);

  // ── Pin/Unpin ──
  // Toggle a chat's pin, then refresh whichever list is on screen.
  const handlePin = async (talkId: string, isPinned: boolean) => {
    const response: any = await postData(
      "chat/talk/pin",
      { id: talkId, isPinned: !isPinned },
      apiHeader(false, 0),
    );
    if (
      String(response?.status) === "200" &&
      String(response?.data.status) === "200"
    ) {
      if (isSearchRef.current) {
        getSearchUserList(searchInput);
      } else {
        getUserList();
      }
    }
  };

  // ── Delete group ──
  // Runs after the confirm dialog; refreshes the list and moves off the group if it was open.
  const handleDeleteConfirm = async () => {
    const response: any = await postData(
      "chat/talk/delete/group",
      { id: confirmDelete.talkId },
      apiHeader(false, 0),
    );
    if (
      String(response?.status) === "200" &&
      String(response?.data.status) === "200"
    ) {
      toast.success("Group deleted");
      const deletedTalkId = confirmDelete.talkId;
      const wasOpen = deletedTalkId === activeTalkIdRef.current;
      if (isSearchRef.current) {
        getSearchUserList(searchInput);
      } else {
        await getUserList();
      }
      // The deleted group was the open chat — don't leave it on screen. On
      // desktop fall through to the first remaining chat; on mobile go back
      // to the list.
      if (wasOpen) {
        const next = useUserListStore
          .getState()
          .userList.find((u: any) => u.talkId && u.talkId !== deletedTalkId);
        if (next && !isMobile) {
          handleSelect(next);
        } else {
          useBroadcastStore.getState().closeListChat();
          useChatStore.getState().clearActiveChat();
          navigate("/chats/");
        }
      }
    }
  };

  // Row "Delete" only opens the confirmation dialog.
  const handleDelete = useCallback(
    (talkId: string) => setConfirmDelete({ open: true, talkId }),
    [],
  );

  // ── Mark a chat unread from the list ──
  // Rewinds this user's `lastReadAt` to the chat's last message, so it counts as
  // unread again. REST form because the /talk socket isn't open from the list.
  const handleMarkUnread = useCallback(
    async (talkId: string, messageId: string) => {
      if (!talkId || !messageId) return;
      try {
        const response: any = await postData(
          "chat/message/unread",
          { talkId, messageId },
          apiHeader(false, 0),
        );
        if (
          String(response?.status) === "200" &&
          String(response?.data?.status) === "200"
        ) {
          const count = response.data?.data?.unreadCount;
          setUserList((prev: any[]) =>
            prev.map((u: any) =>
              u.talkId === talkId
                ? { ...u, unreadCount: typeof count === "number" ? count : 1 }
                : u,
            ),
          );
          if (talkId === useMessageCacheStore.getState().activeTalkId) {
            useMessageCacheStore
              .getState()
              .dispatchMessage({ type: "MARK_UNREAD", payload: { messageId } });
          }
        } else {
          toast.error(
            response?.data?.message || "Couldn't mark the chat as unread",
          );
        }
      } catch (error) {
        logger.error("markUnread failed:", error);
        toast.error("Couldn't mark the chat as unread");
      }
    },
    [setUserList],
  );

  // ── Mute / unmute a talk ──
  // Only wired up for admin builds — `POST /chat/talk/mute` answers 400
  // "Access denied" to anyone else, so employees never see the action.
  const handleMute = useCallback(
    async (talkId: string, isMuted: boolean, muteUntil: string | null) => {
      const ok = await toggleMute(talkId, isMuted, muteUntil);
      if (!ok) {
        toast.error(
          isMuted ? "Couldn't mute this chat" : "Couldn't unmute this chat",
        );
        return;
      }
      if (!isMuted) {
        toast.success("Notifications on");
        return;
      }
      // "Muted until 9:30 PM" for a timed preset, plain "Muted" for Always.
      toast.success(muteStatusLabel({ isMuted: true, muteUntil }) || "Notifications muted");
    },
    [toggleMute],
  );

  // ── Select chat ──
  // Open a chat: make it active in the store and encode it into the URL.
  const handleSelect = useCallback(
    (data: any) => {
      // An existing chat closes the search. A new connection keeps it open
      // until "Start Conversation" succeeds (chat-area sets closeSearchOnMsg),
      // so the user can still pick someone else from the same results.
      if (data.talkId) {
        setIsSearch(false);
        setSearchInput("");
        setSearchResults([]);
      }
      // A chat takes the main area back from any open broadcast list.
      useBroadcastStore.getState().closeListChat();

      setActiveChat({
        talkId: data.talkId || "",
        receiverId: data.receiverId || "",
        receiverName: data.receiverName || "",
        receiverType: data.receiverType || "",
        receiverProfile: data.receiverProfile || "",
        talkType: data.talkType || "",
        talkName: data.talkName || "",
        talkProfile: data.talkProfile || "",
        isActive: data.isActive || false,
        isGroupAdmin: data.isGroupAdmin || false,
        isSelfChat: !!data.isSelfChat,
      });
      navigate(
        `/chats/?data=${encryptUrlData({
          talkId: data.talkId || "",
          receiverId: data.receiverId || "",
          receiverName: data.receiverName || "",
          receiverType: data.receiverType || "",
          talkType: data.talkType || "",
          talkName: data.talkName || "",
          isActive: data.isActive || false,
          isGroupAdmin: data.isGroupAdmin || false,
        })}`,
      );
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [setActiveChat, navigate],
  );

  // ── Logout ──
  const [logoutOpen, setLogoutOpen] = useState(false);
  // Unregister this device's push token, clear auth, then hard-redirect to login.
  const handleLogout = async () => {
    try {
      const { messaging } = await import("@/lib/firebase");
      const { getToken } = await import("firebase/messaging");
      const swReady = await Promise.race([
        navigator.serviceWorker.ready,
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 3000)),
      ]);
      if (swReady) {
        const token = await getToken(messaging, {
          vapidKey:
            "BFog9fo16WkUfO37C9jJZB8l0TfN2tVxNY-Y3Mry-7SzXSbsAMOHvN4ZONHX2DErzLI8JuU7ijhm9teY7nY9dP8",
          serviceWorkerRegistration: swReady,
        });
        if (token) {
          await postData(
            "auth/fcm/remove",
            { token },
            apiHeader(false, 0),
          );
        }
      }
    } catch (error) {
      logger.error("Error removing FCM token:", error);
    }
    authLogout();
    clearCookies();
    // Full reload so sockets, caches and in-memory stores are torn down — but
    // land on the login screen. Reloading in place kept us on /chats, where
    // PrivateRoutes sees no auth and bounces to /unauthorized ("Access
    // denied"), which is for expired/rejected sessions, not a deliberate
    // logout.
    const base = (import.meta.env.BASE_URL || "/").replace(/\/$/, "");
    location.replace(`${base}/auth`);
  };

  // ── Computed lists ──
  // Apply the All/Group/Unread tab, then split into Pinned and Recent.
  const filteredList = useMemo(() => {
    if (chatFilter === "group")
      return userList.filter((u: any) => u.talkType === "GROUP");
    if (chatFilter === "unread")
      return userList.filter((u: any) => u.unreadCount > 0);
    return userList;
  }, [userList, chatFilter]);

  const pinnedItems = useMemo(
    () => filteredList.filter((u: any) => u.isPinned),
    [filteredList],
  );
  const recentItems = useMemo(
    () => filteredList.filter((u: any) => !u.isPinned),
    [filteredList],
  );

  // ── PWA app badge — show unread count on desktop app icon ──
  // const globalUnreadCount = useMemo(
  //   () => userList.reduce((sum: number, u: any) => sum + (u.unreadCount || 0), 0),
  //   [userList],
  // );

  // useEffect(() => {
  //   // App icon badge (PWA installed on desktop/mobile)
  //   if ("setAppBadge" in navigator) {
  //     if (globalUnreadCount > 0) {
  //       navigator.setAppBadge(globalUnreadCount).catch(() => {});
  //     } else {
  //       navigator.clearAppBadge?.().catch(() => {});
  //     }
  //   }
  //   // Title badge (browser tab & PWA window title)
  //   document.title = globalUnreadCount > 0
  //     ? `(${globalUnreadCount})`
  //     : "XpertTalk";
  // }, [globalUnreadCount]);

  const profileName = profileData?.firstName
    ? `${profileData.firstName} ${profileData.lastName || ""}`
    : currentUser?.first_name || "";

  const isBroadcast = chatFilter === "broadcast";
  const unreadChats = userList.filter((u: any) => u.unreadCount > 0).length;
  // Current accent colour for the rail's theme swatch.
  const accentSwatch = (() => {
    const c = ACCENT_COLORS.find((x) => x.name === accentColor);
    return theme === "dark" ? c?.dark : c?.light;
  })();

  // The app's navigation rail — sections, quick actions, and the user menu.
  const rail = (
    <SidebarRail
      section={isBroadcast ? "broadcast" : "chats"}
      unreadChats={unreadChats}
      onChats={() => {
        // Switching sections drops any open search — its results belong to the old one.
        if (isSearch) closeSearch();
        if (isBroadcast) setChatFilter("all");
      }}
      onBroadcast={() => {
        if (isSearch) closeSearch();
        setChatFilter("broadcast");
      }}
      onMeetings={openEvents}
      onScheduled={() => useScheduledStore.getState().open()}
      onReminders={() => useRemindersStore.getState().open()}
      onNewGroup={() => setCreateGroupOpen(true)}
      profileName={profileName}
      profileSubtitle={currentUser?.email || profileData?.designation || "Online"}
      profileAvatar={profileData?.profileUrl || profileData?.profile}
      isDark={theme === "dark"}
      onDarkChange={(dark) => setTheme(dark ? "dark" : "light")}
      accentSwatch={accentSwatch}
      onColorTheme={() => setColorThemeOpen(true)}
      onLogout={() => setLogoutOpen(true)}
    />
  );

  // Show skeleton while initial load
  if (isUserListLoading && userList.length === 0) {
    return (
      <div className="flex h-full w-full overflow-hidden">
        {rail}
        <div className="min-w-0 flex-1">
          <SidebarSkeleton />
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full w-full overflow-hidden">
    {rail}
    <div className="flex min-w-0 flex-1 flex-col overflow-hidden border-r border-border/50 bg-sidebar-background">
      {/* ── Top: section title ── */}
      <div className="flex h-[60px] shrink-0 items-center px-5">
        <h1 className="text-[18px] font-bold tracking-tight text-foreground">
          {isBroadcast ? "Broadcasts" : "Chats"}
        </h1>
      </div>
      {/* ── Search ── */}
      <div className="px-4 pb-3">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground/50" />
          <Input
            placeholder="Search..."
            className="h-9 rounded-xl border-2 border-border bg-card pl-9 pr-8 text-sm text-foreground placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-primary/30 focus-visible:border-primary/50"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            onKeyDown={handleSearchKeyDown}
            onFocus={() => {
              setIsSearch(true);
              getSearchUserList(searchInput);
            }}
          />
          {isSearch && (
            <button
              className="absolute right-2.5 top-1/2 -translate-y-1/2 cursor-pointer rounded-full p-0.5 text-muted-foreground transition-colors hover:text-foreground"
              onClick={closeSearch}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* ── Filter tabs ── */}
      {!isSearch && !isBroadcast && (
        // All three chips fit on one row — no scrolling, no wrapping. If the
        // sidebar is narrower still, a chip's label truncates instead.
        <div className="flex min-w-0 gap-1.5 px-4 pb-2.5">
          {(["all", "group", "unread"] as const).map((filter) => {
            const isActive = chatFilter === filter;
            const unreadCount = filter === "unread"
              ? userList.filter((u: any) => u.unreadCount > 0).length
              : 0;
            return (
              <button
                key={filter}
                onClick={() => setChatFilter(filter)}
                className={cn(
                  "flex min-w-0 items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-1 text-[11px] font-semibold capitalize transition-all",
                  isActive
                    ? "border-primary/50 bg-primary/10 text-primary"
                    : "border-border/50 bg-card/60 text-muted-foreground hover:bg-card",
                )}
              >
                <span className="truncate">{filter}</span>
                {filter === "unread" && unreadCount > 0 && (
                  <span
                    className={cn(
                      "flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full px-1 text-[9px] font-bold",
                      isActive
                        ? "bg-primary text-primary-foreground"
                        : "bg-muted-foreground/20 text-muted-foreground",
                    )}
                  >
                    {unreadCount}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}

      {/* ── Mandatory polls owed ── */}
      {!isSearch && <MandatoryPollsBanner />}

      {/* ── Chat sections ── */}
      <ScrollArea className="min-h-0 flex-1">
        {isSearch ? (
          <div ref={searchListRef} className="space-y-0.5 px-2 pb-2 pt-1">
            {searchResults.length > 0 ? (
              searchResults.map((data: any, index: number) => (
                <div
                  key={`${data.talkId || ""}-${index}`}
                  data-search-item
                  className={cn(
                    "rounded-lg transition-colors",
                    searchHighlightIndex === index && "bg-primary/10",
                  )}
                  onMouseEnter={() => setSearchHighlightIndex(index)}
                >
                  <ChatListItem
                    data={data}
                    isActive={
                      data.talkId
                        ? data.talkId === highlightTalkId
                        : // The not-yet-started person whose Start screen is open.
                          !highlightTalkId &&
                          !!data.receiverId &&
                          String(data.receiverId) === String(receiverIdState)
                    }
                    chatuserId={chatuserId}
                    onSelect={handleSelect}
                    onPin={handlePin}
                    onDelete={
                      data.talkType === "GROUP" &&
                      (userStage === "admin" || data.isGroupAdmin)
                        ? handleDelete
                        : undefined
                    }
                    onMarkUnread={handleMarkUnread}
                    onMute={canMuteTalks ? handleMute : undefined}
                  />
                </div>
              ))
            ) : (
              <p className="py-12 text-center text-sm text-muted-foreground/60">
                No results found
              </p>
            )}
          </div>
        ) : chatFilter === "broadcast" ? (
          <BroadcastSidebarList onOpenList={openListChat} />
        ) : filteredList.length === 0 ? (
          <div className="flex min-h-[calc(100vh-220px)] flex-col items-center justify-center px-8" style={{ animation: 'fadeUpIn 0.5s ease-out' }}>
            {/* ── Unread empty ── */}
            {chatFilter === "unread" && (
              <>
                <div className="relative mb-6">
                  {/* Glowing ring behind */}
                  <div className="absolute inset-0 rounded-full bg-primary/10" style={{ animation: 'scalePulse 3s ease-in-out infinite' }} />
                  {/* Main circle */}
                  <div className="relative flex h-20 w-20 items-center justify-center rounded-full bg-gradient-to-br from-primary/20 to-primary/5">
                    <CheckCheck className="h-9 w-9 text-primary" strokeWidth={1.8} />
                  </div>
                  {/* Sparkle accents */}
                  <div className="absolute -right-1 -top-1" style={{ animation: 'scalePulse 2s ease-in-out infinite 0.3s' }}>
                    <Sparkles className="h-4 w-4 text-primary/60" />
                  </div>
                  <div className="absolute -bottom-0.5 -left-1.5" style={{ animation: 'scalePulse 2.5s ease-in-out infinite 0.8s' }}>
                    <Sparkles className="h-3 w-3 text-primary/40" />
                  </div>
                </div>
                <p className="text-[15px] font-bold text-foreground">All caught up!</p>
                <p className="mt-1.5 text-center text-xs leading-relaxed text-muted-foreground/60">
                  No unread messages waiting for you.
                  <br />
                  Relax, you're all set.
                </p>
              </>
            )}

            {/* ── Group empty ── */}
            {chatFilter === "group" && (
              <>
                <div className="relative mb-6">
                  <div className="absolute inset-0 rounded-full bg-primary/10" style={{ animation: 'scalePulse 3s ease-in-out infinite' }} />
                  <div className="relative flex h-20 w-20 items-center justify-center rounded-full bg-gradient-to-br from-primary/20 to-primary/5" style={{ animation: 'wiggle 3s ease-in-out infinite' }}>
                    <Users className="h-9 w-9 text-primary" strokeWidth={1.8} />
                  </div>
                </div>
                <p className="text-[15px] font-bold text-foreground">No groups yet</p>
                <p className="mt-1.5 text-center text-xs leading-relaxed text-muted-foreground/60">
                  Create a group to start collaborating
                  <br />
                  with your team.
                </p>
              </>
            )}

            {/* ── All empty ── */}
            {chatFilter === "all" && (
              <>
                <div className="relative mb-6 animate-float">
                  <div className="relative flex h-20 w-20 items-center justify-center rounded-full bg-gradient-to-br from-primary/20 to-primary/5">
                    <MessageSquare className="h-9 w-9 text-primary" strokeWidth={1.8} />
                  </div>
                  <div className="absolute -right-1 -top-1" style={{ animation: 'scalePulse 2s ease-in-out infinite' }}>
                    <Sparkles className="h-4 w-4 text-primary/60" />
                  </div>
                </div>
                <p className="text-[15px] font-bold text-foreground">No conversations yet</p>
                <p className="mt-1.5 text-center text-xs leading-relaxed text-muted-foreground/60">
                  Start a new chat to begin
                  <br />
                  your first conversation.
                </p>
              </>
            )}
          </div>
        ) : (
          <div className="space-y-1 pb-2 pt-1">
            {pinnedItems.length > 0 && (
              <ChatSection
                title="Pinned"
                items={pinnedItems}
                defaultOpen={true}
                talkIdState={highlightTalkId}
                chatuserId={chatuserId}
                userDrafts={userDrafts}
                onSelect={handleSelect}
                onPin={handlePin}
                onDelete={handleDelete}
                onMarkUnread={handleMarkUnread}
                onMute={canMuteTalks ? handleMute : undefined}
              />
            )}
            <ChatSection
              title="Recent"
              items={recentItems}
              defaultOpen={true}
              talkIdState={highlightTalkId}
              chatuserId={chatuserId}
              userDrafts={userDrafts}
              onSelect={handleSelect}
              onPin={handlePin}
              onDelete={handleDelete}
              onMarkUnread={handleMarkUnread}
              onMute={canMuteTalks ? handleMute : undefined}
            />
          </div>
        )}
      </ScrollArea>

      {/* Logout confirmation */}
      <ConfirmDialog
        open={logoutOpen}
        onOpenChange={setLogoutOpen}
        title="Logout"
        description="Are you sure you want to logout?"
        confirmText="Logout"
        onConfirm={handleLogout}
      />

      {/* Delete confirmation */}
      <ConfirmDialog
        open={confirmDelete.open}
        onOpenChange={(open) => setConfirmDelete((prev) => ({ ...prev, open }))}
        title="Delete Group"
        description="Are you sure you want to delete this group? This action cannot be undone."
        confirmText="Delete"
        onConfirm={handleDeleteConfirm}
      />

      {/* User profile dialog */}
      <UserProfileDialog
        open={profileDialogOpen}
        onOpenChange={setProfileDialogOpen}
        profileUrl={profileData?.profileUrl || profileData?.profile || ""}
        userName={profileName}
        onProfileChanged={fetchProfile}
      />

      {/* Create group dialog */}
      <CreateGroupDialog
        open={createGroupOpen}
        onOpenChange={setCreateGroupOpen}
        onGroupCreated={(data) => {
          // Select the newly created group
          handleSelect({
            talkId: data.talkId,
            talkType: "GROUP",
            talkName: data.name,
            talkProfile: data.profile,
            receiverId: "",
            receiverName: "",
            receiverType: "",
            receiverProfile: "",
            isActive: false,
            isGroupAdmin: true,
          });
          getUserList();
        }}
      />

      {/* Color Theme Picker Dialog */}
      <Dialog
        open={colorThemeOpen}
        onOpenChange={(open) => {
          setColorThemeOpen(open);
          if (open) setPendingAccent(accentColor);
          else setPendingAccent(null);
        }}
      >
        <DialogContent className="sm:max-w-md" showCloseButton>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Palette className="h-5 w-5 text-primary" />
              Color Theme
            </DialogTitle>
          </DialogHeader>
          <div className="grid grid-cols-3 gap-2">
            {ACCENT_COLORS.map((c) => {
              const selected = (pendingAccent ?? accentColor) === c.name;
              const color = theme === "dark" ? c.dark : c.light;
              return (
                <button
                  key={c.name}
                  onClick={() => setPendingAccent(c.name)}
                  className={cn(
                    "group relative flex items-center gap-2.5 rounded-xl px-3 py-2.5 transition-all",
                    selected
                      ? "ring-2 bg-primary/10"
                      : "hover:bg-muted/60 ring-1 ring-border/40",
                  )}
                  style={
                    selected
                      ? {
                          boxShadow: `inset 0 0 0 0 transparent, 0 0 0 2px ${color}`,
                        }
                      : undefined
                  }
                >
                  <span
                    className="relative flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition-transform group-hover:scale-110"
                    style={{ backgroundColor: color }}
                  >
                    {selected && (
                      <Check
                        className="h-3.5 w-3.5 text-white"
                        strokeWidth={3}
                      />
                    )}
                  </span>
                  <span className="text-xs font-medium capitalize text-foreground">
                    {c.themeName}
                  </span>
                </button>
              );
            })}
          </div>
          {/* Preview — wrap in accent+dark class so CSS vars match the pending theme */}
          {(() => {
            const previewName = pendingAccent ?? accentColor;
            const accentClass = `accent-${previewName}`;
            const isDark = theme === "dark";
            return (
              <div
                className={cn(
                  "rounded-xl border border-border/50 p-4",
                  accentClass,
                  isDark && "dark",
                )}
                style={{ backgroundColor: "var(--color-background)" }}
              >
                <p
                  className="mb-3 text-[10px] font-semibold uppercase tracking-widest"
                  style={{
                    color: "var(--color-muted-foreground)",
                    opacity: 0.6,
                  }}
                >
                  Preview
                </p>
                <div className="flex flex-col gap-2">
                  <div
                    className="bubble-recv self-start rounded-2xl rounded-tl-sm px-3.5 py-2 text-sm"
                    style={{ border: "1px solid var(--bubble-recv-shadow1)" }}
                  >
                    Hey, how are you doing?
                  </div>
                  <div className="bubble-sent self-end rounded-2xl rounded-br-sm px-3.5 py-2 text-sm">
                    I&apos;m great, thanks! 🎉
                  </div>
                </div>
              </div>
            );
          })()}

          <Button
            className="w-full rounded-xl font-semibold [.dark:not(.accent-black)_&]:text-white"
            disabled={!pendingAccent || pendingAccent === accentColor}
            onClick={() => {
              if (pendingAccent && pendingAccent !== accentColor) {
                setAccentColor(pendingAccent);
                applyAccentClass(pendingAccent);
              }
              setColorThemeOpen(false);
              setPendingAccent(null);
            }}
          >
            Apply Theme
          </Button>
        </DialogContent>
      </Dialog>
    </div>
    </div>
  );
}
