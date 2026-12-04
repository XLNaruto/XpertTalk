// Right-side sheet listing scheduled messages by status, with edit/cancel and per-target outcomes.
import { useState } from "react";
import {
  CalendarClock,
  CalendarPlus,
  ChevronDown,
  Loader2,
  Paperclip,
  Pencil,
  RefreshCw,
  X,
} from "lucide-react";

import {
  scheduledPreview,
  targetsSummary,
  type ScheduledFilter,
  type ScheduledMessage,
  type ScheduledTarget,
} from "@/lib/scheduled-api";
import { formatShortDateTime } from "@/lib/event-reminders";
import { formatIn } from "@/lib/reminders-api";
import { useOpenTalk } from "@/hooks/use-open-private-chat";
import { useScheduledStore } from "@/stores/scheduled-store";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { UserAvatar } from "@/components/shared/user-avatar";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Hint } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/** Status filter chips (keys are the server's filter values). */
const TABS: { key: ScheduledFilter; label: string }[] = [
  { key: "UPCOMING", label: "Upcoming" },
  { key: "SENT", label: "Sent" },
  { key: "FAILED", label: "Failed" },
  { key: "CANCELLED", label: "Cancelled" },
  { key: "ALL", label: "All" },
];

/** Badge label + colour for each scheduled-message status. */
const STATUS: Record<string, { label: string; cls: string }> = {
  PENDING: { label: "Scheduled", cls: "bg-primary/10 text-primary" },
  PROCESSING: { label: "Sending…", cls: "bg-primary/10 text-primary" },
  SENT: { label: "Sent", cls: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400" },
  PARTIAL: { label: "Partly sent", cls: "bg-amber-500/10 text-amber-600 dark:text-amber-400" },
  FAILED: { label: "Failed", cls: "bg-destructive/10 text-destructive" },
  CANCELLED: { label: "Cancelled", cls: "bg-muted text-muted-foreground" },
};

/** Your scheduled messages; new / edit open the composer. */
export function ScheduledSheet() {
  const isOpen = useScheduledStore((s) => s.isOpen);
  const close = useScheduledStore((s) => s.close);
  const filter = useScheduledStore((s) => s.filter);
  const setFilter = useScheduledStore((s) => s.setFilter);
  const items = useScheduledStore((s) => s.items);
  const total = useScheduledStore((s) => s.total);
  const loading = useScheduledStore((s) => s.loading);
  const loaded = useScheduledStore((s) => s.loaded);
  const error = useScheduledStore((s) => s.error);
  const refresh = useScheduledStore((s) => s.refresh);
  const loadMore = useScheduledStore((s) => s.loadMore);
  const cancel = useScheduledStore((s) => s.cancel);
  const openComposer = useScheduledStore((s) => s.openComposer);
  const openTalk = useOpenTalk();
  const [confirmCancel, setConfirmCancel] = useState<ScheduledMessage | null>(null);

  // Close the sheet and open the chat where this target's message was delivered.
  const openTarget = (t: ScheduledTarget) => {
    if (!t.talkId) return;
    close();
    openTalk({
      talkId: t.talkId,
      talkType: t.talkType,
      chatuserId: t.chatuserId,
      userType: t.userType,
      name: t.name,
      profile: t.profile,
      messageId: t.messageId,
    });
  };

  return (
    <Sheet open={isOpen} onOpenChange={(o) => !o && close()}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 overflow-hidden p-0 sm:max-w-md">
        <SheetTitle className="sr-only">Scheduled messages</SheetTitle>
        <SheetDescription className="sr-only">Messages set to send later.</SheetDescription>

        <div className="flex items-center gap-2 border-b border-border bg-popover px-4 py-3 pr-12">
          <CalendarClock className="h-4 w-4 text-primary" />
          <span className="text-[15px] font-bold tracking-tight text-foreground">Scheduled</span>
          <div className="ml-auto flex items-center gap-1">
            <Hint label="Refresh">
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Refresh scheduled messages"
                onClick={() => refresh()}
                disabled={loading}
              >
                <RefreshCw className={cn("h-4 w-4", loading && "animate-spin")} />
              </Button>
            </Hint>
            <Button
              size="sm"
              className="[.dark:not(.accent-black)_&]:text-white"
              onClick={() => openComposer({ mode: "create" })}
            >
              <CalendarPlus className="h-4 w-4" /> New
            </Button>
          </div>
        </div>

        <div className="flex gap-1.5 overflow-x-auto border-b border-border px-4 py-2.5 [scrollbar-width:none]">
          {TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setFilter(t.key)}
              className={cn(
                "shrink-0 cursor-pointer rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                filter === t.key
                  ? "border-primary/50 bg-primary/10 text-primary"
                  : "border-border text-muted-foreground hover:bg-accent"
              )}
            >
              {t.label}
            </button>
          ))}
        </div>

        {/* List body: loading / error / empty / rows */}
        <div className="min-h-0 flex-1 overflow-y-auto">
          {!loaded && loading ? (
            <div className="flex h-40 items-center justify-center">
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
            </div>
          ) : error && items.length === 0 ? (
            <div className="flex flex-col items-center gap-3 p-8 text-center">
              <p className="text-sm text-muted-foreground">{error}</p>
              <Button variant="outline" size="sm" onClick={() => refresh()}>
                <RefreshCw className="h-4 w-4" /> Retry
              </Button>
            </div>
          ) : items.length === 0 ? (
            <div className="flex flex-col items-center gap-2 p-10 text-center">
              <CalendarClock className="h-9 w-9 text-primary" strokeWidth={1.6} />
              <p className="text-sm font-medium text-foreground">
                {filter === "UPCOMING" ? "Nothing scheduled" : "Nothing here"}
              </p>
              <p className="max-w-[260px] text-xs text-muted-foreground">
                Write a message now and send it later — to one chat or many.
              </p>
              <Button
                size="sm"
                className="mt-2 [.dark:not(.accent-black)_&]:text-white"
                onClick={() => openComposer({ mode: "create" })}
              >
                <CalendarPlus className="h-4 w-4" /> Schedule a message
              </Button>
            </div>
          ) : (
            <div className="space-y-2 p-3">
              {items.map((m) => (
                <ScheduledRow
                  key={m.scheduledmessageId}
                  m={m}
                  onEdit={() => openComposer({ mode: "edit", item: m })}
                  onCancel={() => setConfirmCancel(m)}
                  onOpenTarget={openTarget}
                />
              ))}
              {items.length < total && (
                <Button variant="ghost" size="sm" className="w-full" disabled={loading} onClick={loadMore}>
                  {loading && <Loader2 className="h-4 w-4 animate-spin" />}
                  Load more
                </Button>
              )}
            </div>
          )}
        </div>

        <ConfirmDialog
          open={!!confirmCancel}
          onOpenChange={(o) => !o && setConfirmCancel(null)}
          title="Cancel this scheduled message?"
          description="It won't be sent. This can't be undone."
          confirmText="Cancel message"
          onConfirm={() => confirmCancel && cancel(confirmCancel.scheduledmessageId)}
        />
      </SheetContent>
    </Sheet>
  );
}

/** One scheduled message card; the "To …" line expands into per-recipient status. */
function ScheduledRow({
  m,
  onEdit,
  onCancel,
  onOpenTarget,
}: {
  m: ScheduledMessage;
  onEdit: () => void;
  onCancel: () => void;
  onOpenTarget: (t: ScheduledTarget) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const status = STATUS[m.status] || STATUS.PENDING;
  const preview = scheduledPreview(m);
  const upcoming = m.status === "PENDING" || m.status === "PROCESSING";

  return (
    <div className="rounded-xl border border-border bg-popover p-3">
      <div className="flex items-center gap-2">
        <span className={cn("rounded-full px-2 py-0.5 text-[10px] font-semibold", status.cls)}>
          {status.label}
        </span>
        <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">
          {formatShortDateTime(m.sentAt || m.scheduledAt)}
          {upcoming && m.status === "PENDING" && ` · ${formatIn(m.scheduledAt)}`}
        </span>
        {m.canEdit && (
          <>
            <Hint label="Edit">
              <Button variant="ghost" size="icon-xs" aria-label="Edit scheduled message" onClick={onEdit}>
                <Pencil />
              </Button>
            </Hint>
            <Hint label="Cancel">
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label="Cancel scheduled message"
                className="hover:bg-destructive/10 hover:text-destructive"
                onClick={onCancel}
              >
                <X />
              </Button>
            </Hint>
          </>
        )}
      </div>

      <p className="mt-1.5 line-clamp-3 whitespace-pre-wrap break-words text-sm text-foreground">
        {preview || <span className="text-muted-foreground">(no text)</span>}
      </p>
      {m.mediaItems.length > 0 && m.messageText?.trim() && (
        <p className="mt-1 flex items-center gap-1 text-[11px] text-muted-foreground">
          <Paperclip className="h-3 w-3" /> {m.mediaItems.length} attachment
          {m.mediaItems.length === 1 ? "" : "s"}
        </p>
      )}

      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="mt-2 flex w-full cursor-pointer items-center gap-1 text-left text-xs text-muted-foreground hover:text-foreground"
      >
        <span className="min-w-0 flex-1 truncate">
          To {targetsSummary(m.targets)}
          {(m.status === "PARTIAL" || m.status === "FAILED") &&
            ` · ${m.sentCount} of ${m.targetCount} sent`}
        </span>
        <ChevronDown className={cn("h-3.5 w-3.5 shrink-0 transition-transform", expanded && "rotate-180")} />
      </button>

      {/* Per-target outcomes */}
      {expanded && (
        <div className="mt-1.5 space-y-0.5 border-t border-border pt-1.5">
          {m.targets.map((t) => (
            <div key={t.scheduledmessagetargetId} className="flex items-center gap-2.5 rounded-lg px-1 py-1">
              <UserAvatar src={t.profile || undefined} name={t.name} size="sm" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm text-foreground">{t.isSelfChat ? "You" : t.name}</p>
                {(t.status === "SKIPPED" || t.status === "FAILED") && (
                  <p className="truncate text-[11px] text-amber-600 dark:text-amber-400">
                    {t.reasonMessage || (t.status === "FAILED" ? "Couldn't send" : "Skipped")}
                  </p>
                )}
              </div>
              {t.status === "SENT" && t.talkId ? (
                <Button variant="ghost" size="xs" className="text-primary" onClick={() => onOpenTarget(t)}>
                  Open chat
                </Button>
              ) : (
                t.status === "PENDING" &&
                !upcoming && <span className="text-[11px] text-muted-foreground">Pending</span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
