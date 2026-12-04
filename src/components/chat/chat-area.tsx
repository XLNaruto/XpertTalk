// Main chat pane for the open talk: header, message list, composer, and the
// sheets/dialogs around them. Owns the per-talk socket connection.
import React, { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useChatStore } from "@/stores/chat-store";
import { useMessageCacheStore } from "@/stores/message-cache-store";
import { useUIStore } from "@/stores/ui-store";
import { useUserListStore } from "@/stores/user-list-store";
import useIsMobile from "@/hooks/use-is-mobile";
import { useTalkSocket } from "@/hooks/use-socket";
import useMessageSelection from "@/hooks/use-message-selection";
import useMediaLightbox from "@/hooks/use-media-lightbox";
import { getEncodedCookie, encryptUrlData } from "@/lib/encryption";
import { apiHeader, postData } from "@/lib/api-helper";
import { toast } from "sonner";
import { unformatMentionsFromMessage } from "@/lib/message-formatters";
import { getMediaItems } from "@/lib/media-items";
import { canMuteTalks, isTalkMuted, muteStatusLabel } from "@/lib/mute";
import { ArrowLeft, Loader2, Lock, MessageCirclePlus, NotebookPen, Paperclip, SendHorizonal, Download, Trash2, Forward, Pin, PinOff, Reply, Copy } from "lucide-react";
import { copyImageToClipboard, prewarmImage } from "@/lib/copy-image";
import ChatHeader from "@/components/chat/chat-header";
import { MessageList, type MessageListHandle } from "@/components/chat/message-list";
import MessageInput from "@/components/chat/message-input";
import { GroupManagementSheet } from "@/components/group/group-management-sheet";
import type { MessageInputHandle } from "@/components/chat/message-input";
import type { DraftState } from "@/hooks/use-draft";
import { DragOverlay } from "@/components/chat/drag-overlay";
import { ForwardDialog } from "@/components/modals/forward-dialog";
import { PinnedMessagesSheet } from "@/components/chat/pinned-messages-sheet";
import { MessageInfoSheet, type ReadSignal } from "@/components/chat/message-info-sheet";
import { MediaListSheet } from "@/components/chat/media-list-sheet";
import { PollComposeDialog } from "@/components/chat/poll-compose-dialog";
import { usePolls } from "@/hooks/use-polls";
import { useMandatoryPollsStore } from "@/stores/mandatory-polls-store";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

const MediaLightbox = React.lazy(() => import("@/components/chat/media-lightbox"));
import type { LightboxAction } from "@/components/chat/media-lightbox";
import logger from "@/lib/logger";
import { parseMediaConverted } from "@/lib/media-convert";


/** The right-hand chat view. Shows a "Start conversation" screen when no talk exists yet. */
export function ChatArea() {
  const navigate = useNavigate();
  const isMobile = useIsMobile();

  // Chat store
  const WS_URL = useChatStore((s) => s.WS_URL);
  const setActiveChat = useChatStore((s) => s.setActiveChat);
  const talkId = useChatStore((s) => s.activeChat.talkId);
  const receiverId = useChatStore((s) => s.activeChat.receiverId);
  const receiverType = useChatStore((s) => s.activeChat.receiverType);
  const receiverName = useChatStore((s) => s.activeChat.receiverName);
  const receiverProfile = useChatStore((s) => s.activeChat.receiverProfile);
  const talkType = useChatStore((s) => s.activeChat.talkType);
  const talkName = useChatStore((s) => s.activeChat.talkName);
  const talkProfile = useChatStore((s) => s.activeChat.talkProfile);
  const isActive = useChatStore((s) => s.activeChat.isActive);
  const isGroupAdmin = useChatStore((s) => s.activeChat.isGroupAdmin);
  const isSelfChatFlag = useChatStore((s) => s.activeChat.isSelfChat);
  const deepLinkMessageId = useChatStore((s) => s.deepLinkMessageId);
  const setDeepLinkMessageId = useChatStore((s) => s.setDeepLinkMessageId);

  // Message cache store
  const messages = useMessageCacheStore((s) => s.messages);
  const formattedMessages = useMessageCacheStore((s) => s.formattedMessages);
  const dispatchMessage = useMessageCacheStore((s) => s.dispatchMessage);
  const switchChat = useMessageCacheStore((s) => s.switchChat);
  const resyncChat = useMessageCacheStore((s) => s.resyncChat);
  const refreshPolls = useMessageCacheStore((s) => s.refreshPolls);
  // UI store
  const handleCreateGroupClose = useUIStore((s) => s.handleCreateGroupClose);
  // User list store (sidebar)
  const setUserList = useUserListStore((s) => s.setUserList);
  const toggleMute = useUserListStore((s) => s.toggleMute);
  // The talk list row is the source of truth for mute state — `find` returns the
  // existing element, so this selector stays reference-stable.
  const activeTalkRow = useUserListStore((s) =>
    s.userList.find((u: any) => u.talkId === talkId)
  );

  // Auth info
  const xtoken = getEncodedCookie("token") || "";
  const chatuserId = getEncodedCookie("chatuserId") || "";

  // Local state
  const [message, setMessage] = useState("");
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [replyMessage, setReplyMessage] = useState<any>({});
  const [replyMessageId, setReplyMessageId] = useState<string | null>(null);
  const [replyAllMessageIds, setReplyAllMessageIds] = useState<string[]>([]);
  const [isEditing, setIsEditing] = useState(false);
  const [editingHasMedia, setEditingHasMedia] = useState(false);
  const [isReply, setIsReply] = useState(false);
  const [groupMemberCount, setGroupMemberCount] = useState(0);
  const [groupMembers, setGroupMembers] = useState<any[]>([]);
  const [isGroupSheetOpen, setIsGroupSheetOpen] = useState(false);
  const [isFileDragging, setIsFileDragging] = useState(false);
  const [forwardOpen, setForwardOpen] = useState(false);
  const [forwardMessageIds, setForwardMessageIds] = useState<string[]>([]);
  // Non-empty only for a single-attachment forward out of an album (the
  // lightbox toolbar). Every other entry point forwards whole messages.
  const [forwardMediaIds, setForwardMediaIds] = useState<string[]>([]);
  const [lightboxDeleteOpen, setLightboxDeleteOpen] = useState(false);
  const [selectionDeleteOpen, setSelectionDeleteOpen] = useState(false);
  const [isPinnedSheetOpen, setIsPinnedSheetOpen] = useState(false);
  // "Message info" (read by) — the message on screen, plus the socket signals
  // it reacts to while open.
  const [infoMessage, setInfoMessage] = useState<any | null>(null);
  const [infoDeleted, setInfoDeleted] = useState(false);
  const [infoReadSignal, setInfoReadSignal] = useState<ReadSignal | null>(null);
  const infoMessageIdRef = useRef<string | null>(null);
  // Mirror the open info message id into a ref so socket handlers can read it.
  useEffect(() => {
    infoMessageIdRef.current = infoMessage?.messageId ?? null;
  }, [infoMessage]);
  const [isMediaListOpen, setIsMediaListOpen] = useState(false);
  const [isPollComposeOpen, setIsPollComposeOpen] = useState(false);
  const [typingUsers, setTypingUsers] = useState<Map<string, string>>(new Map());
  const typingTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  // ── Message search state ──
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [searchResults, setSearchResults] = useState<any[]>([]);
  const [currentSearchIndex, setCurrentSearchIndex] = useState(0);
  const [isSearching, setIsSearching] = useState(false);
  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Clear typing state and close search on talk change
  useEffect(() => {
    setTypingUsers(new Map());
    typingTimersRef.current.forEach((t) => clearTimeout(t));
    typingTimersRef.current.clear();
    // Close search when switching chats
    setIsSearchOpen(false);
    setSearchTerm("");
    setSearchResults([]);
    setCurrentSearchIndex(0);
  }, [talkId]);

  // Imperative handles into the composer and the virtualised message list.
  const messageInputRef = useRef<MessageInputHandle>(null);
  const messageListRef = useRef<MessageListHandle>(null);

  // Hooks
  // Multi-select mode (checkboxes) for bulk forward/delete.
  const {
    isSelectionMode,
    selectedMessages,
    toggleSelection,
    toggleSelectionMultiple,
    enterSelectionMode,
    enterSelectionModeMultiple,
    cancelSelection,
    canDeleteSelected,
    canForwardSelected,
  } = useMessageSelection({ talkId, chatuserId });

  // Full-screen media viewer state, built from the loaded messages.
  const {
    isOpen: openLightbox,
    slides: mediaSlides,
    currentIndex,
    setCurrentIndex,
    currentSlide,
    openMedia: handleMediaClick,
    openMediaFromList: handleMediaClickFromList,
    close: closeLightbox,
  } = useMediaLightbox(formattedMessages);

  // A poll with per-caller fields (`answerRequired`, `inAudience`) first seen
  // on a broadcast carries neither — re-read the addressed list shortly after
  // so the bubble learns whether it's for us and whether we owe it.
  const pollRereadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleAddressedPollReread = useCallback(() => {
    if (pollRereadTimerRef.current) clearTimeout(pollRereadTimerRef.current);
    const id = talkId;
    pollRereadTimerRef.current = setTimeout(() => {
      pollRereadTimerRef.current = null;
      if (id) refreshPolls(id);
    }, 400);
  }, [talkId, refreshPolls]);
  useEffect(
    () => () => {
      if (pollRereadTimerRef.current) clearTimeout(pollRereadTimerRef.current);
    },
    [talkId]
  );

  // ── Socket.IO (talk namespace) ──

  // One socket per open talk; each handler folds a server event into the message cache.
  const { emit, isConnected } = useTalkSocket({
    baseUrl: WS_URL,
    talkId: talkId || null,
    talkType: talkType || null,
    token: xtoken || null,
    onConnect: (isReconnect: boolean) => {
      
      // On reconnect (including the forced one after a long background
      // stretch), re-sync like a refresh would: messages missed during the
      // gap, plus edits/deletes made meanwhile.
      if (isReconnect && talkId) {
        resyncChat(talkId);
        // The catch-up above only APPENDS — a `pollUpdated` missed during the
        // gap would leave an on-screen poll stale, so re-read the polls too.
        // The list is addressed to us, so `myVotes` and `canClose` come back
        // with it. Any vote backoff is reset: the reason for it has gone.
        refreshPolls(talkId);
        resetPollBackoff();
      }
      // Deliberately NO markRead here. Reading is a consequence of the user
      // actually seeing messages (MessageList marks the newest visible unread),
      // not of the talk being open — a markRead on open would instantly rewind
      // any "mark as unread" the user just made.
    },
    onNewMessage: (newMessage) => {
      const isSelf = String(chatuserId) === String(newMessage?.senderChatuserId);
      const messageToAdd = {
        ...newMessage,
        ...(!("unread" in newMessage) && { unread: 1 }),
      };
      dispatchMessage({
        type: "ADD_MESSAGE",
        payload: isSelf ? newMessage : messageToAdd,
      });
      const newPoll = newMessage?.poll;
      if (newPoll && (newPoll.isMandatory || newPoll.audience)) {
        scheduleAddressedPollReread();
      }
      if (isSelf) {
        readMessagesApi(newMessage.messageId, newMessage.created || newMessage.sendAt, talkId);
      }
    },
    onMessageEdited: (data) => {
      dispatchMessage({
        type: "EDIT_MESSAGE",
        payload: { messageId: data.messageId, messageText: data.messageText },
      });
    },
    onMessageDeleted: (data) => {
      if (data?.messageId && data.messageId === infoMessageIdRef.current) setInfoDeleted(true);
      dispatchMessage({
        type: "DELETE_MESSAGE",
        payload: data.messageId,
      });
    },
    onReadStatusUpdated: (data) => {
      if (infoMessageIdRef.current && data?.chatuserId != null) {
        setInfoReadSignal((prev) => ({
          chatuserId: String(data.chatuserId),
          seq: (prev?.seq ?? 0) + 1,
        }));
      }
      // A read by someone else completes the receipt in a private chat (one
      // recipient); in a group only the server knows, so trust its flag if sent.
      const byOther =
        data?.chatuserId != null && String(data.chatuserId) !== String(chatuserId);
      const readByAll =
        byOther &&
        (talkType?.toUpperCase() === "PRIVATE" ||
          data?.isReadByAll === true ||
          data?.isReadByAll == "1");
      dispatchMessage({
        type: "UPDATE_READ_STATUS",
        payload: {
          messageId: data.messageId,
          readByAll,
          readerChatuserId: byOther ? String(data.chatuserId) : undefined,
        },
      });
    },
    onPresenceChanged: (data) => {
      setActiveChat({ isActive: !!data?.isOnline });
    },
    onUserTyping: (data) => {
      const id = String(data?.chatuserId);
      if (id === String(chatuserId)) return; // ignore self
      setTypingUsers((prev) => {
        const next = new Map(prev);
        next.set(id, data?.name || "Someone");
        return next;
      });
      // Auto-clear after 3s if no stopTyping received
      const existing = typingTimersRef.current.get(id);
      if (existing) clearTimeout(existing);
      typingTimersRef.current.set(
        id,
        setTimeout(() => {
          setTypingUsers((prev) => {
            const next = new Map(prev);
            next.delete(id);
            return next;
          });
          typingTimersRef.current.delete(id);
        }, 3000)
      );
    },
    onUserStopTyping: (data) => {
      const id = String(data?.chatuserId);
      setTypingUsers((prev) => {
        const next = new Map(prev);
        next.delete(id);
        return next;
      });
      const timer = typingTimersRef.current.get(id);
      if (timer) {
        clearTimeout(timer);
        typingTimersRef.current.delete(id);
      }
    },
    onReactionToggled: (data) => {
      dispatchMessage({
        type: "TOGGLE_REACTION",
        payload: {
          messageId: data.messageId,
          chatuserId: data.chatuserId,
          userName: data.userName,
          userProfile: data.userProfile,
          reaction: data.reaction,
        },
      });
    },
    onMediaConverted: (data) => {
      // HEIC/HEIF was converted to PNG server-side — swap in the new path so
      // the bubble drops its loader and paints the image.
      const converted = parseMediaConverted(data);
      if (!converted) return;
      dispatchMessage({ type: "UPDATE_MEDIA", payload: converted });
    },
    onPollUpdated: (data) => {
      // The ONE poll broadcast. `dispatchMessage` drops it when the revision is
      // ≤ the one held and when the message is not in the list (the talk isn't
      // open, or it hasn't loaded) — never fetch on either. `addressed` is false:
      // a broadcast has no single viewer, so it carries no `myVotes`/`canClose`.
      if (!data?.messageId || !data?.poll) return;
      // A mandatory poll that just OPENED: we may now owe it, and only an
      // addressed payload can say so — re-read after applying the broadcast.
      const held = useMessageCacheStore
        .getState()
        .messages.find((m: any) => m.messageId === data.messageId)?.poll;
      const justStarted =
        !!data.poll.isMandatory &&
        data.poll.isStarted !== false &&
        held?.isStarted === false;
      dispatchMessage({
        type: "APPLY_POLL",
        payload: { messageId: data.messageId, poll: data.poll },
      });
      if (justStarted) scheduleAddressedPollReread();
    },
    onMandatoryPollsChanged: (data) => {
      useMandatoryPollsStore.getState().applyPendingCount(data?.pendingCount);
    },
    onPinToggled: (data) => {
      dispatchMessage({
        type: "TOGGLE_PIN",
        payload: {
          messageId: data.messageId,
          isPinned: data.isPinned,
        },
      });
    },
  });

  // ── Polls ──
  // Declared after the socket because it needs `emit`; `onConnect` only reads
  // `resetPollBackoff` when the socket actually reconnects, long after this line.
  const { vote: handleVotePoll, closePoll: handleClosePoll, resetPollBackoff } =
    usePolls({ emit, talkId });

  // ── Read messages API ──

  // Tell the server we've read up to this message (it marks earlier ones too).
  const readMessagesApi = useCallback(
    (messageId: string, _created: string, _talkId: string) => {
      if (!messageId) return;
      emit("markRead", { messageId });
    },
    [emit]
  );

  // Sync the sidebar unread badge to the chat's real remaining-unread count as
  // the user reads through the viewport. The store cascades reads (UPDATE_READ_STATUS
  // marks all messages up to the read one), so MessageList reports the true
  // remaining count and the badge ticks down instead of jumping to 0 on entry.
  const handleUnreadCountChange = useCallback(
    (count: number) => {
      const tid = talkId;
      if (!tid) return;
      setUserList((prev: any[]) =>
        prev.map((u: any) =>
          u.talkId === tid && (u.unreadCount || 0) !== count
            ? { ...u, unreadCount: count }
            : u
        )
      );
    },
    [talkId, setUserList]
  );

  // ── Mute / unmute the open talk ──
  // Muting goes through the header's duration picker (same presets as the chat
  // list); unmuting is a single click, so `muteUntil` is null there.
  // Admin-only, matching `POST /chat/talk/mute`.
  const isMuted = isTalkMuted(activeTalkRow);

  const handleToggleMute = useCallback(
    async (next: boolean, muteUntil: string | null = null) => {
      if (!talkId) return;
      const ok = await toggleMute(talkId, next, next ? muteUntil : null);
      if (!ok) {
        toast.error(next ? "Couldn't mute this chat" : "Couldn't unmute this chat");
        return;
      }
      if (!next) {
        toast.success("Notifications on");
        return;
      }
      // "Muted until 9:30 PM" / "Muted" — same wording as the header tooltip.
      toast.success(muteStatusLabel({ isMuted: true, muteUntil }) || "Notifications muted");
    },
    [talkId, toggleMute]
  );

  // ── Message info ──

  // Nobody else can read a self-chat ("Note to self"), so no Info there.
  // Detected by the server's `isSelfChat` flag, not by comparing ids.
  const isSelfChat = isSelfChatFlag;

  const handleShowInfo = useCallback((msg: any) => {
    if (!msg?.messageId || msg.isDeleted) return;
    setInfoDeleted(false);
    setInfoReadSignal(null);
    setInfoMessage(msg);
  }, []);

  // A different chat is a different talk socket — close the sheet.
  useEffect(() => {
    setInfoMessage(null);
  }, [talkId]);

  // ── Mark as unread ──

  // Rewinds this user's `lastReadAt` to the target message, so it and everything
  // newer count as unread again. Per-user and idempotent — nobody else is
  // notified and no read receipt is withdrawn.
  const handleMarkUnread = useCallback(
    (msg: any) => {
      const messageId = msg?.messageId;
      if (!messageId) return;
      if (msg.isDeleted) {
        // Deleted messages are excluded from every unread count, so the server
        // rejects this rather than silently doing nothing.
        toast.error("Can't mark a deleted message as unread");
        return;
      }
      // NB: check the live socket via emit's return value, never a captured
      // `isConnected` — this callback is frozen inside memoised bubbles.
      const sent = emit("markUnread", { messageId }, (ack: any) => {
        if (!ack?.success) {
          toast.error(ack?.error || "Couldn't mark as unread");
          return;
        }

        // Apply locally: the target and everything newer flips back to unread.
        dispatchMessage({ type: "MARK_UNREAD", payload: { messageId } });
        if (typeof ack.unreadCount === "number" && talkId) {
          setUserList((prev: any[]) =>
            prev.map((u: any) =>
              u.talkId === talkId ? { ...u, unreadCount: ack.unreadCount } : u
            )
          );
        }

        // The user stays in the thread. MessageList stops read-on-view for the
        // rest of this visit (it reacts to `unreadMarkToken`), so the messages
        // just marked aren't re-read the moment they scroll past. Re-entering
        // the chat — or a reload — restores normal read-on-view.
        toast.success("Marked as unread");
      });

      if (!sent) toast.error("You're offline — try again once reconnected");
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [emit, dispatchMessage, talkId, setUserList]
  );

  // ── Delete message ──

  // Delete over the socket; also drops any edit in progress.
  const deleteMessage = useCallback(
    (messageId: string) => {
      if (messageId) {
        const sent = emit("deleteMessage", { messageId }, (ack: any) => {
          if (!ack?.success) {
            toast.error("Failed to delete message");
          }
        });
        if (!sent) toast.error("You're offline — try again once reconnected");
      }
      setEditingMessageId(null);
      setMessage("");
    },
    [emit]
  );

  // ── Toggle reaction ──

  // Add/remove our emoji; the store updates when the server broadcasts it back.
  const handleToggleReaction = useCallback(
    (messageId: string, reaction: string) => {
      if (!messageId) return;
      const sent = emit("toggleReaction", { messageId, reaction }, (ack: any) => {
        if (!ack?.success) {
          toast.error("Failed to toggle reaction");
        }
      });
      if (!sent) toast.error("You're offline — try again once reconnected");
    },
    [emit]
  );

  // ── Toggle pin ──

  // Pin/unpin; the store updates from the `pinToggled` socket event.
  const handleTogglePin = useCallback(
    (messageId: string) => {
      if (!messageId) return;
      const sent = emit("togglePin", { messageId }, (ack: any) => {
        if (!ack?.success) {
          toast.error("Failed to toggle pin");
        }
      });
      if (!sent) toast.error("You're offline — try again once reconnected");
    },
    [emit]
  );

  // ── Start private connection ──

  // Create the private talk with this user, then open it and put it in the URL.
  const makeConnectionChatting = async (
    targetChatuserId: string,
    _uType: string,
    rName: string
  ) => {
    const response: any = await postData(
      "chat/talk/start/private",
      { chatuserId: targetChatuserId },
      apiHeader(false, 0)
    );
    if (
      String(response?.status) === "200" &&
      String(response?.data.status) === "200"
    ) {
      const data = response.data.data;
      // start/private with my own id returns my self-chat. Always use the
      // talkId it returns — never a cached one.
      const isSelf = String(targetChatuserId) === String(chatuserId);
      // The connection now exists — close the sidebar search it was picked from.
      useUIStore.getState().setCloseSearchOnMsg(true);
      setActiveChat({
        talkId: data.talkId,
        receiverId: targetChatuserId,
        receiverName: rName,
        receiverType: "",
        talkType: "PRIVATE",
        isSelfChat: isSelf,
      });
      // Nothing on the socket announces a newly started talk (self-chat or
      // not), so pull its row into the chat list ourselves — that row is what
      // the sidebar highlights as the open chat.
      useUserListStore.getState().getUserList();
      navigate(
        `/chats/?data=${encryptUrlData({
          talkId: data.talkId,
          receiverId: targetChatuserId,
          receiverName: rName,
          receiverType: "",
          talkType: "PRIVATE",
          talkName: "",
          isActive,
          isGroupAdmin,
        })}`
      );
      return true;
    }
    return false;
  };

  // Picking yourself goes through the same Start screen as anyone else —
  // only its wording changes. `chatuserId` is the logged-in user.
  const isSelfTarget =
    !talkId && !!receiverId && String(receiverId) === String(chatuserId);
  /** start/private in flight — the Start button shows a spinner. */
  const [starting, setStarting] = useState(false);

  // ── Fetch group detail for member count ──

  // Group members feed the header count and @mention suggestions.
  const fetchGroupDetail = useCallback(
    async (id: string) => {
      const response: any = await postData(
        "chat/talk/group/detail",
        { id },
        apiHeader(false, 0)
      );
      if (
        String(response?.status) === "200" &&
        String(response?.data.status) === "200"
      ) {
        const data = response.data.data;
        setGroupMemberCount(
          typeof data.genderCounts?.ALL === "number"
            ? data.genderCounts.ALL
            : data.members?.length || 0
        );
        setGroupMembers(data.members || []);
        useMandatoryPollsStore.getState().setMembers(data.members || []);
      }
    },
    []
  );

  // ── Switch chat when talkId changes ──

  // Reset composer/group state and load the new chat's messages.
  useEffect(() => {
    setMessage("");
    setEditingMessageId(null);
    setIsEditing(false);
    setEditingHasMedia(false);
    setReplyMessage({});
    setReplyMessageId(null);
    setReplyAllMessageIds([]);
    setIsReply(false);

    // Reset group state
    setGroupMemberCount(0);
    setGroupMembers([]);
    useMandatoryPollsStore.getState().setMembers([]);
    setIsGroupSheetOpen(false);

    if (talkId) {
      switchChat(talkId);
    }
  }, [talkId, switchChat]);

  // Fetch group members when switching to a group chat
  useEffect(() => {
    if (talkId && talkType === "GROUP") {
      fetchGroupDetail(talkId);
    }
  }, [talkId, talkType, fetchGroupDetail]);

  // ── Deep-link: scroll to a specific message when arriving via encrypted URL ──
  // Fires once per (talkId, deepLinkMessageId) pair, after messages have loaded.
  // Clears the URL `?data=...` param and the store flag so a reload won't re-trigger.
  const deepLinkFiredRef = useRef<string | null>(null);
  const deepLinkWaitRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!deepLinkMessageId || !talkId || messages.length === 0) return;
    const key = `${talkId}:${deepLinkMessageId}`;
    if (deepLinkFiredRef.current === key) return;

    // Commit the jump: land on the notified message AND mark everything up to
    // it as read, instead of parking at the unread divider.
    const commitJump = () => {
      if (deepLinkFiredRef.current === key) return;
      deepLinkFiredRef.current = key;
      if (deepLinkWaitRef.current) {
        clearTimeout(deepLinkWaitRef.current);
        deepLinkWaitRef.current = null;
      }

      // Defer one tick so MessageList has rendered the current page.
      setTimeout(() => {
        messageListRef.current?.openAtMessageMarkingRead(deepLinkMessageId);
      }, 50);

      // Keep the chat identity in the address bar (`?data=...`) so it matches
      // normal navigation and survives a reload, but rebuild it WITHOUT any
      // messageId so reloading reopens the chat without repeating the jump.
      const chatParam = encryptUrlData({
        talkId,
        receiverId,
        receiverType,
        receiverName,
        talkType,
        talkName,
        isActive,
        isGroupAdmin,
      });
      if (chatParam) {
        window.history.replaceState(
          {},
          "",
          `${window.location.pathname}?data=${chatParam}`
        );
      } else if (window.location.search) {
        window.history.replaceState({}, "", window.location.pathname);
      }
      setDeepLinkMessageId(null);
    };

    // The notified message is brand new (pushed while the chat was closed), so
    // it's often NOT in the chat's cached page yet. Jumping now would miss it —
    // openAtMessageMarkingRead's fallback only fetches OLDER messages, never the
    // newer target. So wait until background sync brings it into `messages`;
    // this effect re-runs as the list grows. Fall back after a timeout so a
    // genuinely-missing id still resolves (fetch-and-scroll) and state clears.
    const targetLoaded = messages.some(
      (m: any) =>
        m.messageId === deepLinkMessageId ||
        m.forwardFromMessageId === deepLinkMessageId
    );
    if (targetLoaded) {
      commitJump();
    } else if (!deepLinkWaitRef.current) {
      deepLinkWaitRef.current = setTimeout(commitJump, 5000);
    }
  }, [
    deepLinkMessageId,
    talkId,
    messages,
    receiverId,
    receiverType,
    receiverName,
    talkType,
    talkName,
    isActive,
    isGroupAdmin,
    setDeepLinkMessageId,
  ]);

  // Cancel a pending deep-link wait if the chat (or target) changes mid-wait, so
  // a stale timer can't jump the newly-opened chat to the wrong message.
  useEffect(() => {
    return () => {
      if (deepLinkWaitRef.current) {
        clearTimeout(deepLinkWaitRef.current);
        deepLinkWaitRef.current = null;
      }
    };
  }, [talkId, deepLinkMessageId]);

  // ── Edit/Reply handlers ──

  // Enter edit mode: load the message text into the composer.
  const startEditing = useCallback((msg: any) => {
    if (!msg?.messageId) return;
    // A media message can be edited too — its caption lives in `messageText`,
    // and an uncaptioned attachment starts from an empty composer so the user
    // can add one.
    const hasAttachments = getMediaItems(msg).length > 0;
    if (!msg.messageText && !hasAttachments) return;

    setReplyMessageId(null);
    setReplyMessage({});
    setReplyAllMessageIds([]);
    setIsReply(false);
    setEditingMessageId(msg.messageId);
    setIsEditing(true);
    setMessage(unformatMentionsFromMessage(msg.messageText || ""));
    setEditingHasMedia(hasAttachments);
    setTimeout(() => messageInputRef.current?.focus(), 50);
  }, []);

  // Leave edit mode and clear the composer.
  const cancelEditing = useCallback(() => {
    setEditingMessageId(null);
    setIsEditing(false);
    setEditingHasMedia(false);
    setMessage("");
  }, []);

  // Quote a message above the composer; a forwarded message quotes its original.
  const startReply = useCallback((msg: any) => {

    logger.debug("startReply++++++++++",msg)

    if (msg.forwardFromMessageId) {
      setEditingMessageId(null);
      setIsEditing(false);
      setReplyAllMessageIds([]);
      setReplyMessageId(msg.messageId);
      setReplyMessage({
        ...msg.forwardMessage,
        senderName: msg.senderName,
      });
      setIsReply(true);
    } else if (msg.messageId) {
      setEditingMessageId(null);
      setIsEditing(false);
      setReplyAllMessageIds([]);
      setReplyMessageId(msg.messageId);
      setReplyMessage(msg);
      setIsReply(true);
    }
    // Delay focus until after React re-renders the reply UI
    setTimeout(() => messageInputRef.current?.focus(), 50);
  }, []);

  // Reply to every media item in a group — the typed message is sent
  // once per item (one-by-one over the socket) when the user hits send.
  const startReplyAll = useCallback((msgs: any[]) => {
    if (!msgs?.length) return;
    const ids = msgs.map((m: any) => m.messageId).filter(Boolean);
    if (ids.length === 0) return;
    setEditingMessageId(null);
    setIsEditing(false);
    setReplyMessageId(ids[0]);
    setReplyMessage(msgs[0]);
    setReplyAllMessageIds(ids);
    setIsReply(true);
    setTimeout(() => messageInputRef.current?.focus(), 50);
  }, []);

  // Drop the reply quote (single or reply-all).
  const cancelReply = useCallback(() => {
    setReplyMessageId(null);
    setReplyMessage({});
    setReplyAllMessageIds([]);
    setIsReply(false);
  }, []);

  // Called by MessageInput after a send/edit succeeds: reset composer state.
  const handleSendComplete = useCallback((result?: { isEdit?: boolean }) => {
    setMessage("");
    setEditingMessageId(null);
    setIsEditing(false);
    setEditingHasMedia(false);
    setReplyMessage({});
    setReplyMessageId(null);
    setReplyAllMessageIds([]);
    setIsReply(false);

    // An edit changes a message in place — nothing was appended, so leave the
    // view exactly where the user was editing and don't touch read state.
    if (result?.isEdit) return;

    // Mark all unread messages as read when user sends a message
    messageListRef.current?.markAllAsRead();
    setTimeout(() => messageListRef.current?.scrollToBottom(), 100);
  }, []);

  // Restore edit/reply context from a saved draft when the chat opens.
  const handleDraftLoaded = useCallback((draft: DraftState | null) => {
    if (draft) {
      if (draft.isEditing && draft.editingMessageId) {
        setEditingMessageId(draft.editingMessageId);
        setIsEditing(true);
      }
      if (draft.isReply && draft.replyMessageId) {
        setReplyMessageId(draft.replyMessageId);
        setReplyMessage(draft.replyMessage || {});
        setIsReply(true);
      }
    }
  }, []);

  // ── Message search handlers ──

  // Server-side search within this talk; jumps to the first hit.
  const searchMessages = useCallback(
    async (term: string) => {
      if (!term.trim() || !talkId) {
        setSearchResults([]);
        setCurrentSearchIndex(0);
        setIsSearching(false);
        return;
      }
      setIsSearching(true);
      try {
        const response: any = await postData(
          "chat/message/search",
          { talkId, term: term.trim() },
          apiHeader(false, 0)
        );
        if (
          String(response?.status) === "200" &&
          String(response?.data.status) === "200"
        ) {
          const results = response.data.data || [];
          setSearchResults(results);
          setCurrentSearchIndex(0);
          if (results.length > 0) {
            messageListRef.current?.scrollToMessage(results[0].messageId);
          }
        } else {
          setSearchResults([]);
          setCurrentSearchIndex(0);
        }
      } catch {
        setSearchResults([]);
        setCurrentSearchIndex(0);
      } finally {
        setIsSearching(false);
      }
    },
    [talkId]
  );

  // Debounce the search request by 400ms while typing.
  const handleSearchTermChange = useCallback(
    (term: string) => {
      setSearchTerm(term);
      if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
      searchDebounceRef.current = setTimeout(() => {
        searchMessages(term);
      }, 400);
    },
    [searchMessages]
  );

  // Every Ctrl/Cmd+F bumps this so the header re-focuses the search input,
  // even when the search bar is already open.
  const [searchFocusRequest, setSearchFocusRequest] = useState(0);

  const handleSearchOpen = useCallback(() => {
    setIsSearchOpen(true);
    setSearchFocusRequest((n) => n + 1);
  }, []);

  // Close the search bar and clear its results.
  const handleSearchClose = useCallback(() => {
    setIsSearchOpen(false);
    setSearchTerm("");
    setSearchResults([]);
    setCurrentSearchIndex(0);
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
  }, []);

  // Up arrow = go to older message (higher display number, higher array index)
  const handleSearchPrev = useCallback(() => {
    if (searchResults.length === 0) return;
    const nextIndex = (currentSearchIndex + 1) % searchResults.length;
    setCurrentSearchIndex(nextIndex);
    messageListRef.current?.scrollToMessage(searchResults[nextIndex].messageId);
  }, [searchResults, currentSearchIndex]);

  // Down arrow = go to newer message (lower display number, lower array index)
  const handleSearchNext = useCallback(() => {
    if (searchResults.length === 0) return;
    const prevIndex = (currentSearchIndex - 1 + searchResults.length) % searchResults.length;
    setCurrentSearchIndex(prevIndex);
    messageListRef.current?.scrollToMessage(searchResults[prevIndex].messageId);
  }, [searchResults, currentSearchIndex]);

  // ── Keyboard shortcuts: Escape + Ctrl/Cmd+F ──

  // Escape closes the topmost layer: search, then edit, reply, selection.
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Ctrl+F (Windows/Linux) or Cmd+F (Mac) to open search
      // `key` is "F" with Shift/Caps Lock on; Alt+F is left to the browser.
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "f") {
        if (!talkId) return; // no chat open — let the browser's find work
        e.preventDefault();
        // Open it, or — if it's already open — just put the cursor back in it.
        handleSearchOpen();
        return;
      }

      if (e.key === "Escape") {
        if (isSearchOpen) {
          handleSearchClose();
        } else if (isEditing) {
          cancelEditing();
        } else if (isReply) {
          cancelReply();
        } else if (isSelectionMode) {
          cancelSelection();
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isSearchOpen, isEditing, isReply, isSelectionMode, talkId, handleSearchOpen, handleSearchClose, cancelEditing, cancelReply, cancelSelection]);

  // ── Back button (mobile) ──

  // Close the chat and return to the chat list.
  const handleBack = useCallback(() => {
    handleCreateGroupClose();
    setActiveChat({ talkId: "", receiverId: "", receiverType: "" });
    navigate("/chats/");
  }, [handleCreateGroupClose, setActiveChat, navigate]);

  // ── Stable callbacks ──
  // Memoised wrappers so the memoised bubbles don't re-render on every parent render.

  const handleReply = useCallback((msg: any) => startReply(msg), [startReply]);
  const handleReplyAll = useCallback(
    (msgs: any[]) => startReplyAll(msgs),
    [startReplyAll]
  );
  const handleEdit = useCallback((msg: any) => startEditing(msg), [startEditing]);
  const handleDelete = useCallback(
    (id: string) => deleteMessage(id),
    [deleteMessage]
  );
  const handleSelect = useCallback(
    (msg: any) => toggleSelection(msg),
    [toggleSelection]
  );
  const handleSelectMultiple = useCallback(
    (msgs: any[]) => toggleSelectionMultiple(msgs),
    [toggleSelectionMultiple]
  );
  const handleEnterSelection = useCallback(
    (msg: any) => enterSelectionMode(msg),
    [enterSelectionMode]
  );
  const handleEnterSelectionMultiple = useCallback(
    (msgs: any[]) => enterSelectionModeMultiple(msgs),
    [enterSelectionModeMultiple]
  );
  // Open the forward dialog for the selection (forwards point at the original id).
  const handleForwardSelected = useCallback(() => {
    const ids = selectedMessages
      .map((msg: any) => msg.forwardFromMessageId || msg.messageId)
      .filter(Boolean);
    if (ids.length > 0) {
      setForwardMediaIds([]);
      setForwardMessageIds(ids);
      setForwardOpen(true);
    }
  }, [selectedMessages]);

  const handleForward = useCallback((msg: any) => {
    const id = msg.forwardFromMessageId || msg.messageId;
    if (id) {
      setForwardMediaIds([]);
      setForwardMessageIds([id]);
      setForwardOpen(true);
    }
  }, []);

  const handleForwardMultiple = useCallback((msgs: any[]) => {
    const ids = msgs
      .map((m: any) => m.forwardFromMessageId || m.messageId)
      .filter(Boolean);
    if (ids.length > 0) {
      setForwardMediaIds([]);
      setForwardMessageIds(ids);
      setForwardOpen(true);
    }
  }, []);

  const handleMediaClickCb = useCallback(
    (
      mediaPath: string,
      mediaType: "image" | "video",
      messageId?: string,
      mediaId?: string
    ) => handleMediaClick(mediaPath, mediaType, messageId, mediaId),
    [handleMediaClick]
  );

  // Delete every message of a grouped media grid / reply-all bubble.
  const handleDeleteAll = useCallback(
    (ids: string[]) => {
      ids.forEach((id) => deleteMessage(id));
    },
    [deleteMessage]
  );

  // ── Render ──

  // If we have a receiverId but no talkId, show "Start Conversation" screen
  if (!talkId && receiverId) {
    // Same frame as an open chat — header on top, input at the bottom — but
    // locked until the connection exists. Once start/private returns a talkId
    // the real chat replaces this, header and input unlocked.
    const title = isSelfTarget ? `${receiverName || "Me"} (You)` : receiverName || "New chat";
    const firstName = (receiverName || "").trim().split(/\s+/)[0] || "them";
    const startConversation = async () => {
      if (starting) return;
      setStarting(true);
      const ok = await makeConnectionChatting(receiverId, receiverType, receiverName);
      setStarting(false);
      if (!ok) toast.error("Couldn't start the conversation. Please try again.");
    };
    return (
      <div className="flex h-full flex-col">
        {/* Header — same bar as ChatHeader */}
        <div className="flex h-[60px] shrink-0 items-center gap-3 border-b border-border/50 bg-background px-4">
          {isMobile && (
            <button
              type="button"
              aria-label="Back"
              className="flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-lg transition-colors hover:bg-primary/10 hover:text-primary"
              onClick={handleBack}
            >
              <ArrowLeft className="h-5 w-5" />
            </button>
          )}
          <StartAvatar src={receiverProfile} name={receiverName} className="h-9 w-9 text-xs" />
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-foreground">{title}</p>
            <p className="flex items-center gap-1 text-xs text-muted-foreground">
              <Lock className="h-3 w-3" />
              {isSelfTarget ? "Not started yet" : "Not connected yet"}
            </p>
          </div>
        </div>

        {/* Body — one card, centred */}
        <div className="chat-bg start-stage flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-4 py-8">
          {/* Animated backdrop — decorative, behind the card. */}
          <div aria-hidden className="start-dots" />
          <div aria-hidden className="start-blob start-blob-a" />
          <div aria-hidden className="start-blob start-blob-b" />
          <div aria-hidden className="start-blob start-blob-c" />

          <div className="start-card-in w-full max-w-sm rounded-2xl border border-border/60 bg-card/70 p-6 text-center shadow-xl backdrop-blur-md">
            <div className="relative mx-auto w-fit">
              <span aria-hidden className="start-ring" />
              <span aria-hidden className="start-ring start-ring-delay" />
              <StartAvatar
                src={receiverProfile}
                name={receiverName}
                className="h-20 w-20 text-2xl ring-4 ring-primary/15"
              />
              <span className="absolute -bottom-1 -right-1 flex h-8 w-8 items-center justify-center rounded-full bg-card text-base shadow-md ring-2 ring-border/60">
                {isSelfTarget ? (
                  <NotebookPen className="h-4 w-4 text-primary" />
                ) : (
                  <span aria-hidden className="start-wave">👋</span>
                )}
              </span>
            </div>

            <p className="mt-4 truncate text-base font-semibold text-foreground">{title}</p>
            <p className="mt-1 text-sm text-muted-foreground">
              {isSelfTarget
                ? "Your private space for notes, links and files."
                : `You haven't chatted with ${firstName} yet.`}
            </p>

            <div className="my-5 h-px bg-border/60" />

            <ul className="space-y-2.5 text-left text-xs text-muted-foreground">
              {(isSelfTarget
                ? [
                    { icon: <NotebookPen className="h-3.5 w-3.5" />, text: "Jot down notes and reminders" },
                    { icon: <Paperclip className="h-3.5 w-3.5" />, text: "Save files and links to find later" },
                    { icon: <Lock className="h-3.5 w-3.5" />, text: "Only you can see this chat" },
                  ]
                : [
                    { icon: <MessageCirclePlus className="h-3.5 w-3.5" />, text: `Start a private chat with ${firstName}` },
                    { icon: <Paperclip className="h-3.5 w-3.5" />, text: "Share messages, photos and files" },
                    { icon: <Lock className="h-3.5 w-3.5" />, text: "Only the two of you can see it" },
                  ]
              ).map((row) => (
                <li key={row.text} className="flex items-center gap-2.5">
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                    {row.icon}
                  </span>
                  {row.text}
                </li>
              ))}
            </ul>

            <button
              type="button"
              disabled={starting}
              className="mt-6 flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-primary px-6 py-2.5 text-sm font-semibold text-primary-foreground shadow-sm transition-all hover:opacity-90 active:scale-[0.98] disabled:cursor-default disabled:opacity-70 [.dark:not(.accent-black)_&]:text-white"
              onClick={startConversation}
            >
              {starting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <MessageCirclePlus className="h-4 w-4" />
              )}
              {starting ? "Starting…" : isSelfTarget ? "Start your notes" : "Start Conversation"}
            </button>
          </div>
        </div>

        {/* Input — same bar as MessageInput, locked */}
        <div className="shrink-0 px-4 py-3">
          <div
            aria-disabled
            className="flex cursor-not-allowed select-none items-center gap-2 rounded-xl bg-muted/50 px-3 py-2 opacity-70 ring-1 ring-border"
          >
            <Lock className="h-4 w-4 shrink-0 text-muted-foreground" />
            <span className="min-h-[24px] flex-1 truncate py-0.5 text-sm text-muted-foreground/70">
              Start the conversation to send a message
            </span>
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground/50">
              <SendHorizonal className="h-4.5 w-4.5" />
            </span>
          </div>
        </div>
      </div>
    );
  }

  // Toolbar actions for the open lightbox slide.
  const canDeleteSlide =
    !!currentSlide &&
    String(currentSlide.senderChatuserId) === String(chatuserId) &&
    // Hidden once the message is older than 24 hours (admins are exempt —
    // same rule as the message bubble context menu).
    ((import.meta.env.VITE_APP_USER || "employee") === "admin" ||
      (!!currentSlide.created &&
        Date.now() - new Date(currentSlide.created).getTime() < 24 * 60 * 60 * 1000));

  const lightboxActions: LightboxAction[] = !currentSlide
    ? []
    : [
        ...(currentSlide.type === "image"
          ? [
              {
                key: "copy",
                label: "Copy",
                icon: <Copy className="size-5" />,
                onClick: async () => {
                  try {
                    await copyImageToClipboard(currentSlide.mediaPath);
                    toast.success("Image copied to clipboard");
                  } catch {
                    toast.error("Couldn't copy image");
                  }
                },
              },
            ]
          : []),
        {
          key: "download",
          label: "Download",
          icon: <Download className="size-5" />,
          onClick: async () => {
            const url = currentSlide.mediaPath;
            const fileName = currentSlide.mediaName || "download";
            try {
              const response = await fetch(url);
              const blob = await response.blob();
              const blobUrl = URL.createObjectURL(blob);
              const link = document.createElement("a");
              link.href = blobUrl;
              link.download = fileName;
              document.body.appendChild(link);
              link.click();
              document.body.removeChild(link);
              URL.revokeObjectURL(blobUrl);
            } catch {
              window.open(url, "_blank");
            }
          },
        },
        {
          key: "reply",
          label: "Reply",
          icon: <Reply className="size-5" />,
          onClick: () => {
            handleReply(currentSlide);
            closeLightbox();
          },
        },
        {
          key: "forward",
          label: "Forward",
          icon: <Forward className="size-5" />,
          onClick: () => {
            // From the preview only the open attachment goes: an album
            // forwards just this image, a lone attachment forwards its
            // message (which keeps the "Forwarded" label). Forwarding
            // the whole album is the grid/context-menu action.
            const isAlbumItem = (currentSlide.mediaCount ?? 1) > 1 && !!currentSlide.mediaId;
            if (isAlbumItem) {
              setForwardMediaIds([currentSlide.mediaId!]);
              setForwardMessageIds([]);
              setForwardOpen(true);
              closeLightbox();
              return;
            }
            const id = currentSlide.forwardFromMessageId || currentSlide.messageId;
            if (id) {
              setForwardMediaIds([]);
              setForwardMessageIds([id]);
              setForwardOpen(true);
              closeLightbox();
            }
          },
        },
        {
          key: "pin",
          label: currentSlide.isPinned ? "Unpin" : "Pin",
          icon: currentSlide.isPinned ? <PinOff className="size-5" /> : <Pin className="size-5" />,
          onClick: () => {
            if (currentSlide.messageId) handleTogglePin(currentSlide.messageId);
          },
        },
        ...(canDeleteSlide
          ? [
              {
                key: "delete",
                label: "Delete",
                icon: <Trash2 className="size-5" />,
                onClick: () => setLightboxDeleteOpen(true),
              },
            ]
          : []),
      ];

  return (
    <div className="flex h-full flex-col">
      {/* Header */}
      <ChatHeader
        searchFocusRequest={searchFocusRequest}
        receiverName={receiverName}
        receiverProfile={receiverProfile}
        talkName={talkName}
        talkProfile={talkProfile}
        talkType={talkType}
        isActive={isActive}
        isMobile={isMobile}
        isGroupAdmin={isGroupAdmin}
        isSelfChat={isSelfChat}
        groupMemberCount={groupMemberCount}
        isSelectionMode={isSelectionMode}
        selectedCount={selectedMessages.length}
        canDeleteSelected={canDeleteSelected}
        canForwardSelected={canForwardSelected}
        onBackClick={handleBack}
        onProfileClick={() => setIsGroupSheetOpen(true)}
        onCancelSelection={cancelSelection}
        onForwardSelected={handleForwardSelected}
        onDeleteSelected={() => setSelectionDeleteOpen(true)}
        isSearchOpen={isSearchOpen}
        searchTerm={searchTerm}
        onSearchTermChange={handleSearchTermChange}
        searchResultCount={searchResults.length}
        currentSearchIndex={currentSearchIndex}
        isSearching={isSearching}
        onSearchOpen={handleSearchOpen}
        onSearchClose={handleSearchClose}
        onSearchNext={handleSearchNext}
        onSearchPrev={handleSearchPrev}
        onPinnedClick={() => setIsPinnedSheetOpen(true)}
        onMediaListClick={() => setIsMediaListOpen(true)}
        isMuted={isMuted}
        muteLabel={muteStatusLabel(activeTalkRow)}
        onToggleMute={canMuteTalks ? handleToggleMute : undefined}
      />

      {/* Message list */}
      <div
        className="relative min-h-0 flex-1"
        onDragOver={(e) => messageInputRef.current?.handleDragOver(e)}
        onDragEnter={(e) => messageInputRef.current?.handleDragEnter(e)}
        onDragLeave={(e) => messageInputRef.current?.handleDragLeave(e)}
        onDrop={(e) => messageInputRef.current?.handleDrop(e)}
      >
        <MessageList
          ref={messageListRef}
          talkId={talkId}
          onReply={handleReply}
          onReplyAll={handleReplyAll}
          onEdit={handleEdit}
          onDelete={handleDelete}
          onSelect={handleSelect}
          onSelectMultiple={handleSelectMultiple}
          onEnterSelectionMode={handleEnterSelection}
          onEnterSelectionModeMultiple={handleEnterSelectionMultiple}
          onForward={handleForward}
          onForwardMultiple={handleForwardMultiple}
          onMediaClick={handleMediaClickCb}
          onDeleteAll={handleDeleteAll}
          isSelectionMode={isSelectionMode}
          selectedMessages={selectedMessages}
          readMessagesApi={readMessagesApi}
          onUnreadCountChange={handleUnreadCountChange}
          onToggleReaction={handleToggleReaction}
          onTogglePin={handleTogglePin}
          onMarkUnread={handleMarkUnread}
          onShowInfo={isSelfChat ? undefined : handleShowInfo}
          onVotePoll={handleVotePoll}
          onClosePoll={handleClosePoll}
        />
        <DragOverlay isVisible={isFileDragging} />
      </div>

      {/* Typing indicator */}
      {typingUsers.size > 0 && (
        <div className="flex items-center gap-2 px-4 pt-1.5 chat-bg"
        style={{backgroundImage:"none"}}
        >
          <div className="flex gap-[3px]">
            <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-primary [animation-delay:0ms]" />
            <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-primary [animation-delay:150ms]" />
            <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-primary [animation-delay:300ms]" />
          </div>
          <span className="text-xs text-muted-foreground">
            {(() => {
              const names = Array.from(typingUsers.values());
              if (names.length === 1) return `${names[0]} is typing...`;
              if (names.length === 2) return `${names[0]} and ${names[1]} are typing...`;
              return `${names[0]} and ${names.length - 1} others are typing...`;
            })()}
          </span>
        </div>
      )}

      {/* Message input */}
      <MessageInput
        ref={messageInputRef}
        message={message}
        onMessageChange={setMessage}
        onSend={handleSendComplete}
        isEditing={isEditing}
        editingMessageId={editingMessageId}
        editingHasMedia={editingHasMedia}
        onCancelEdit={cancelEditing}
        isReply={isReply}
        replyMessage={replyMessage}
        replyMessageId={replyMessageId}
        replyAllMessageIds={replyAllMessageIds}
        onCancelReply={cancelReply}
        mentionMembers={groupMembers}
        emit={emit}
        isConnected={isConnected}
        talkId={talkId}
        talkType={talkType}
        onDraftLoaded={handleDraftLoaded}
        onFileDragChange={setIsFileDragging}
        onCreatePoll={() => setIsPollComposeOpen(true)}
      />

      {/* Group management sheet */}
      {talkType === "GROUP" && (
        <GroupManagementSheet
          open={isGroupSheetOpen}
          onOpenChange={setIsGroupSheetOpen}
          talkId={talkId}
          talkName={talkName}
          talkProfile={talkProfile}
          isGroupAdmin={isGroupAdmin}
          onGroupUpdated={(data) => {
            if (data.talkName) {
              setActiveChat({ talkName: data.talkName });
              // Update sidebar userList with new group name
              setUserList((prev: any[]) =>
                prev.map((item: any) =>
                  item.talkId === talkId
                    ? { ...item, talkName: data.talkName }
                    : item
                )
              );
              // Update URL with new group name
              navigate(
                `/chats/?data=${encryptUrlData({
                  talkId,
                  receiverId,
                  receiverName,
                  receiverType,
                  talkType,
                  talkName: data.talkName,
                  isActive,
                  isGroupAdmin,
                })}`,
                { replace: true }
              );
            }
            // `members` only arrives for an unfiltered load; the header
            // count is always the whole group (genderCounts.ALL).
            if (data.members) {
              setGroupMembers(data.members);
              useMandatoryPollsStore.getState().setMembers(data.members);
            }
            if (typeof data.memberCount === "number") {
              setGroupMemberCount(data.memberCount);
            } else if (data.members) {
              setGroupMemberCount(data.members.length);
            }
          }}
        />
      )}

      {/* Pinned messages sheet */}
      <PinnedMessagesSheet
        open={isPinnedSheetOpen}
        onOpenChange={setIsPinnedSheetOpen}
        talkId={talkId}
        onMessageClick={(messageId) => {
          messageListRef.current?.scrollToMessage(messageId);
        }}
        onReply={handleReply}
        onEdit={handleEdit}
        onDelete={handleDelete}
        onForward={handleForward}
        onEnterSelectionMode={handleEnterSelection}
        onMediaClick={handleMediaClickCb}
        onTogglePin={handleTogglePin}
        onMarkUnread={handleMarkUnread}
        onClosePoll={handleClosePoll}
      />

      {/* Message info (read by) */}
      <MessageInfoSheet
        message={infoMessage}
        onClose={() => setInfoMessage(null)}
        readSignal={infoReadSignal}
        deleted={infoDeleted}
        onMediaClick={handleMediaClickCb}
      />

      {/* Media list sheet */}
      <MediaListSheet
        open={isMediaListOpen}
        onOpenChange={setIsMediaListOpen}
        talkId={talkId}
        onMediaClick={handleMediaClickFromList}
      />

      {/* Poll compose */}
      <PollComposeDialog
        open={isPollComposeOpen}
        onOpenChange={setIsPollComposeOpen}
        emit={emit}
        isConnected={isConnected}
        replyToMessageId={replyMessageId}
        onSent={cancelReply}
        isGroup={talkType === "GROUP"}
        groupMembers={groupMembers}
        currentChatuserId={chatuserId}
      />

      {/* Forward dialog */}
      <ForwardDialog
        open={forwardOpen}
        onOpenChange={setForwardOpen}
        messageIds={forwardMessageIds}
        mediaIds={forwardMediaIds}
        onForwarded={cancelSelection}
      />

      {/* Lightbox */}
      {openLightbox && (
        <Suspense fallback={null}>
          <MediaLightbox
            slides={mediaSlides}
            index={currentIndex}
            onClose={closeLightbox}
            onIndexChange={(index) => {
              setCurrentIndex(index);
              // Warm the clipboard cache for the visible image so the toolbar
              // "Copy" is a pure clipboard write (~ms) instead of a slow fetch.
              const slide = mediaSlides[index];
              if (slide?.type === "image" && slide?.mediaPath) {
                prewarmImage(slide.mediaPath);
              }
            }}
            actions={lightboxActions}
          />
        </Suspense>
      )}

      {/* Lightbox delete confirmation */}
      <AlertDialog open={lightboxDeleteOpen} onOpenChange={setLightboxDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Message</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to delete this media? This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => {
                if (!currentSlide) return;
                // An album is one delete target — deleting removes every
                // attachment, so all of that message's slides disappear.
                deleteMessage(currentSlide.messageId);
                setLightboxDeleteOpen(false);
                const remaining = mediaSlides.filter(
                  (s: any) => s.messageId !== currentSlide.messageId
                ).length;
                if (remaining === 0) {
                  closeLightbox();
                } else {
                  setCurrentIndex((prev) => (prev >= remaining ? remaining - 1 : prev));
                }
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Selection delete confirmation */}
      <AlertDialog open={selectionDeleteOpen} onOpenChange={setSelectionDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {selectedMessages.length} message{selectedMessages.length > 1 ? "s" : ""}?</AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently delete the selected message{selectedMessages.length > 1 ? "s" : ""}. This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => {
                selectedMessages.forEach((msg: any) => {
                  if (msg.messageId) deleteMessage(msg.messageId);
                });
                setSelectionDeleteOpen(false);
                cancelSelection();
                toast.success(
                  `${selectedMessages.length} message${selectedMessages.length > 1 ? "s" : ""} deleted`
                );
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/**
 * The Start screen's avatar: the photo, or initials when there's none or it
 * fails to load. Plain <img> — never a blank circle.
 */
function StartAvatar({ src, name, className }: { src?: string; name?: string; className?: string }) {
  // Remember WHICH url failed, so a new src gets a fresh try without an effect.
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const initials =
    (name || "")
      .trim()
      .split(/\s+/)
      .map((w) => w[0])
      .join("")
      .toUpperCase()
      .slice(0, 2) || "?";
  return (
    <span
      className={`relative flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-primary/10 font-semibold text-primary ${className || ""}`}
    >
      {src && failedSrc !== src ? (
        <img src={src} alt={name || ""} className="h-full w-full object-cover" onError={() => setFailedSrc(src)} />
      ) : (
        initials
      )}
    </span>
  );
}
