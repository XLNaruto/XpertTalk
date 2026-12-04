// "Message info" sheet: read / delivered / pending receipts for one message.
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Check, CheckCheck, Clock, Info, Loader2, RefreshCw, Trash2, Users } from "lucide-react";

import MessageBubble from "@/components/chat/message-bubble";
import { UserAvatar } from "@/components/shared/user-avatar";
import { Badge } from "@/components/ui/badge";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Hint } from "@/components/ui/tooltip";
import {
  fetchMessageInfo,
  type MessageInfo,
  type MessageInfoMember,
  type MessageInfoReader,
} from "@/lib/message-info-api";
import { formatDayTime } from "@/lib/message-formatters";
import { cn } from "@/lib/utils";

/** One `readStatusUpdated` from the talk socket; `seq` makes repeats distinct. */
export interface ReadSignal {
  chatuserId: string;
  seq: number;
}

interface MessageInfoSheetProps {
  /** The message whose info is shown; null closes the sheet. */
  message: any | null; // eslint-disable-line @typescript-eslint/no-explicit-any -- messages are untyped app-wide
  onClose: () => void;
  /** Latest `readStatusUpdated` in this talk (forwarded by the chat area). */
  readSignal: ReadSignal | null;
  /** Set when `messageDeleted` arrived for this message while open. */
  deleted: boolean;
  onMediaClick: (
    mediaPath: string,
    mediaType: "image" | "video",
    messageId?: string,
    mediaId?: string
  ) => void;
}

// Wait this long after a read event before refetching (groups send bursts).
const REFRESH_DEBOUNCE_MS = 500;
// Pull-down distance (px) that triggers a touch refresh.
const PULL_THRESHOLD = 70;

const noop = () => {};

/** Receipt details for `message`; open when a message is set, refreshes on read signals. */
export function MessageInfoSheet({
  message,
  onClose,
  readSignal,
  deleted,
  onMediaClick,
}: MessageInfoSheetProps) {
  const open = !!message;
  const messageId: string | undefined = message?.messageId;

  const [info, setInfo] = useState<MessageInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Drops answers for a message that is no longer the one on screen.
  const currentIdRef = useRef<string | undefined>(messageId);
  useEffect(() => {
    currentIdRef.current = messageId;
  }, [messageId]);

  // Fetch receipts, ignoring results for a message we've since moved off.
  const load = useCallback(async () => {
    if (!messageId) return;
    setLoading(true);
    const result = await fetchMessageInfo(messageId);
    if (currentIdRef.current !== messageId) return;
    setLoading(false);
    if (result.ok) {
      setInfo(result.data);
      setError(null);
    } else {
      // 4xx envelopes are shown as-is — never a logout, never an auto-retry.
      setError(result.message);
    }
  }, [messageId]);

  // Fresh read every time the sheet opens on a message.
  useEffect(() => {
    setInfo(null);
    setError(null);
    if (messageId) load();
  }, [messageId, load]);

  // Someone read something in this talk. Only refetch when that person is still
  // listed as pending here — the server decides whether the read reached this
  // message, so nobody is moved between lists locally. Debounced: a busy group
  // fires a burst of these at once.
  const pendingIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    pendingIdsRef.current = new Set((info?.pending || []).map((m) => String(m.chatuserId)));
  }, [info]);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!readSignal || !open || deleted) return;
    if (!pendingIdsRef.current.has(readSignal.chatuserId)) return;
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(load, REFRESH_DEBOUNCE_MS);
  }, [readSignal, open, deleted, load]);
  // Cancel any pending debounced refetch when the message changes/unmounts.
  useEffect(
    () => () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    },
    [messageId]
  );

  // ── Pull to refresh (touch) ──
  const scrollRef = useRef<HTMLDivElement>(null);
  const pullStartRef = useRef<number | null>(null);
  const [pull, setPull] = useState(0);
  const onTouchStart = (e: React.TouchEvent) => {
    pullStartRef.current = (scrollRef.current?.scrollTop ?? 0) <= 0 ? e.touches[0].clientY : null;
  };
  const onTouchMove = (e: React.TouchEvent) => {
    if (pullStartRef.current === null) return;
    const dy = e.touches[0].clientY - pullStartRef.current;
    setPull(dy > 0 ? Math.min(dy * 0.5, PULL_THRESHOLD + 20) : 0);
  };
  const onTouchEnd = () => {
    if (pull >= PULL_THRESHOLD && !loading && !deleted) load();
    pullStartRef.current = null;
    setPull(0);
  };

  const readAll = !!info && info.totalCount > 0 && info.readCount === info.totalCount;

  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="flex w-full flex-col gap-0 overflow-hidden p-0 sm:w-110 sm:max-w-110">
        <SheetHeader className="border-b border-border/50 px-4 py-4">
          <SheetTitle className="flex items-center gap-2 text-base">
            <Info className="h-4 w-4 text-primary" />
            Message info
            <span className="ml-auto mr-8 flex">
            <Hint label="Refresh">
              <button
                type="button"
                onClick={load}
                disabled={loading || deleted || !messageId}
                aria-label="Refresh"
                className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-default disabled:opacity-40"
              >
                <RefreshCw className={cn("h-3.5 w-3.5", loading && info && "animate-spin")} />
              </button>
            </Hint>
            </span>
          </SheetTitle>
          <SheetDescription className="sr-only">Who has read this message</SheetDescription>
        </SheetHeader>

        <div
          ref={scrollRef}
          className="min-h-0 flex-1 overflow-y-auto"
          onTouchStart={onTouchStart}
          onTouchMove={onTouchMove}
          onTouchEnd={onTouchEnd}
        >
          {/* Pull indicator */}
          <div
            className="flex items-center justify-center overflow-hidden text-muted-foreground transition-[height] duration-150"
            style={{ height: pull }}
          >
            <RefreshCw
              className={cn("h-4 w-4 transition-transform", pull >= PULL_THRESHOLD && "text-primary")}
              style={{ transform: `rotate(${pull * 3}deg)` }}
            />
          </div>

          {/* Message preview — the real bubble, read-only. Its own context menu
              is swallowed here: this screen is about the message, not acting on it. */}
          {message && (
            <div
              className="chat-bg border-b border-border/50 px-3 py-4"
              onContextMenuCapture={(e) => e.stopPropagation()}
            >
              <MessageBubble
                message={message}
                isSender
                showSenderInfo={false}
                isSelected={false}
                isSelectionMode={false}
                readOnly
                bubbleMaxWidthClass="max-w-[85%]"
                onReply={noop}
                onEdit={noop}
                onDelete={noop}
                onSelect={noop}
                onEnterSelectionMode={noop}
                onForward={noop}
                onMediaClick={(path, type, id, mediaId) => {
                  onClose();
                  setTimeout(() => onMediaClick(path, type, id, mediaId), 300);
                }}
                onToggleReaction={noop}
                onTogglePin={noop}
                onMarkUnread={noop}
                onVotePoll={noop}
                onClosePoll={async () => {}}
              />
            </div>
          )}

          {deleted ? (
            <StateBlock icon={<Trash2 className="h-5 w-5 text-muted-foreground" />} title="This message was deleted" />
          ) : !info && loading ? (
            <div className="flex items-center justify-center py-12">
              <Loader2 className="h-5 w-5 animate-spin text-primary" />
            </div>
          ) : !info && error ? (
            <StateBlock
              icon={<AlertTriangle className="h-5 w-5 text-destructive" />}
              title={error}
            />
          ) : info ? (
            <div className="py-2">
              {error && (
                // A refresh failed after a good read — keep the lists, say why.
                <p className="mx-4 mb-2 rounded-md bg-destructive/10 px-3 py-2 text-xs text-destructive">
                  {error}
                </p>
              )}

              {formatDayTime(info.sentAt) && (
                <div className="flex items-center gap-1.5 px-4 pb-1 pt-2 text-xs text-muted-foreground">
                  <Check className="h-3.5 w-3.5" />
                  <span className="font-semibold uppercase tracking-wide">Sent</span>
                  <span className="ml-auto tabular-nums text-foreground/80">
                    {formatDayTime(info.sentAt)}
                  </span>
                </div>
              )}

              {info.totalCount === 0 ? (
                <StateBlock
                  icon={<Users className="h-5 w-5 text-muted-foreground" />}
                  title="No one else in this chat yet"
                />
              ) : (
                <>
                  {readAll && (
                    <div className="mx-4 mb-1 mt-1 flex items-center gap-2 rounded-lg bg-primary/10 px-3 py-2 text-xs font-medium text-primary">
                      <CheckCheck className="h-4 w-4" /> Read by everyone
                    </div>
                  )}

                  {info.readBy.length > 0 && (
                    <Section
                      icon={<CheckCheck className="h-3.5 w-3.5 text-sky-500" />}
                      title="Read by"
                      count={info.readCount}
                      members={info.readBy}
                    />
                  )}
                  {info.pending.length > 0 && (
                    <Section
                      icon={<Clock className="h-3.5 w-3.5" />}
                      title="Not read yet"
                      count={info.pendingCount}
                      members={info.pending}
                      dimmed
                    />
                  )}
                </>
              )}
            </div>
          ) : null}
        </div>
      </SheetContent>
    </Sheet>
  );
}

/** Titled member list (e.g. "Read by") with count and per-member timestamps. */
function Section({
  icon,
  title,
  count,
  members,
  dimmed,
}: {
  icon: React.ReactNode;
  title: string;
  count: number;
  /** Readers carry `readAt`; pending members don't. */
  members: (MessageInfoMember | MessageInfoReader)[];
  dimmed?: boolean;
}) {
  return (
    <section className="py-1">
      <h3 className="flex items-center gap-1.5 px-4 py-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
        {icon}
        {title} · {count}
      </h3>
      {/* Server order is kept as-is: readers newest first, pending by name. */}
      <ul>
        {members.map((m) => (
          <li
            key={m.chatuserId}
            className={cn("flex items-center gap-3 px-4 py-2", dimmed && "opacity-60")}
          >
            <UserAvatar src={m.profile ?? undefined} name={m.name} />
            <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground">
              {m.name}
            </span>
            {m.externalType === "ADMIN" && (
              <Badge
                variant="secondary"
                className="h-[18px] rounded-full bg-primary/10 px-1.5 text-[10px] font-semibold text-primary"
              >
                Admin
              </Badge>
            )}
            {"readAt" in m && m.readAt && formatDayTime(m.readAt) && (
              // null = read before read times were recorded — just no time shown.
              <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
                {formatDayTime(m.readAt)}
              </span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Centered icon + text for loading / error / empty states. */
function StateBlock({ icon, title }: { icon: React.ReactNode; title: string }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 px-6 py-14 text-center">
      <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-muted">{icon}</div>
      <p className="text-sm font-medium text-foreground">{title}</p>
    </div>
  );
}
