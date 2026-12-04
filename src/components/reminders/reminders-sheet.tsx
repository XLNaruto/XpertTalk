// Right-side sheet listing your message reminders, filterable by status.
import { useState } from "react";
import { AlarmClock, AlarmClockOff, Loader2, RefreshCw, X } from "lucide-react";

import {
  formatIn,
  reminderPreview,
  type Reminder,
  type ReminderFilter,
} from "@/lib/reminders-api";
import { formatShortDateTime } from "@/lib/event-reminders";
import { useOpenTalk } from "@/hooks/use-open-private-chat";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { useRemindersStore } from "@/stores/reminders-store";
import { UserAvatar } from "@/components/shared/user-avatar";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Hint } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/** Filter chips: server filter key, label, and which `counts` field to badge with. */
const TABS: { key: ReminderFilter; label: string; count: "upcoming" | "sent" | "missed" | "cancelled" | "all" }[] = [
  { key: "UPCOMING", label: "Upcoming", count: "upcoming" },
  { key: "SENT", label: "Sent", count: "sent" },
  { key: "MISSED", label: "Missed", count: "missed" },
  { key: "CANCELLED", label: "Cancelled", count: "cancelled" },
  { key: "ALL", label: "All", count: "all" },
];

/** Your message reminders — upcoming, sent, missed, cancelled. */
export function RemindersSheet() {
  const isOpen = useRemindersStore((s) => s.isOpen);
  const close = useRemindersStore((s) => s.close);
  const filter = useRemindersStore((s) => s.filter);
  const setFilter = useRemindersStore((s) => s.setFilter);
  const reminders = useRemindersStore((s) => s.reminders);
  const counts = useRemindersStore((s) => s.counts);
  const total = useRemindersStore((s) => s.total);
  const loading = useRemindersStore((s) => s.loading);
  const loaded = useRemindersStore((s) => s.loaded);
  const error = useRemindersStore((s) => s.error);
  const refresh = useRemindersStore((s) => s.refresh);
  const loadMore = useRemindersStore((s) => s.loadMore);
  const cancel = useRemindersStore((s) => s.cancel);
  const openTalk = useOpenTalk();

  // Close the sheet and jump to the reminded message in its chat (or just the chat if deleted).
  const openMessage = (r: Reminder) => {
    close();
    openTalk({
      talkId: r.talk.talkId,
      talkType: r.talk.talkType,
      chatuserId: r.talk.chatuserId,
      userType: r.talk.userType,
      name: r.talk.name,
      profile: r.talk.profile,
      messageId: r.message.isDeleted ? null : r.message.messageId,
    });
  };

  return (
    <Sheet open={isOpen} onOpenChange={(o) => !o && close()}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 overflow-hidden p-0 sm:max-w-md">
        <SheetTitle className="sr-only">Reminders</SheetTitle>
        <SheetDescription className="sr-only">Reminders you set on messages.</SheetDescription>

        <div className="flex items-center gap-2 border-b border-border bg-popover px-4 py-3 pr-12">
          <AlarmClock className="h-4 w-4 text-primary" />
          <span className="text-[15px] font-bold tracking-tight text-foreground">Reminders</span>
          <Hint label="Refresh">
            <Button
              variant="ghost"
              size="icon-sm"
              className="ml-auto"
              aria-label="Refresh reminders"
              onClick={() => refresh()}
              disabled={loading}
            >
              <RefreshCw className={cn("h-4 w-4", loading && "animate-spin")} />
            </Button>
          </Hint>
        </div>

        <div className="flex gap-1.5 overflow-x-auto border-b border-border px-4 py-2.5 [scrollbar-width:none]">
          {TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setFilter(t.key)}
              className={cn(
                "flex shrink-0 cursor-pointer items-center gap-1 rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                filter === t.key
                  ? "border-primary/50 bg-primary/10 text-primary"
                  : "border-border text-muted-foreground hover:bg-accent"
              )}
            >
              {t.label}
              {counts[t.count] > 0 && <span className="opacity-70">{counts[t.count]}</span>}
            </button>
          ))}
        </div>

        {/* List body: loading / error / empty / rows */}
        <div className="min-h-0 flex-1 overflow-y-auto">
          {!loaded && loading ? (
            <div className="flex h-40 items-center justify-center">
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
            </div>
          ) : error && reminders.length === 0 ? (
            <div className="flex flex-col items-center gap-3 p-8 text-center">
              <p className="text-sm text-muted-foreground">{error}</p>
              <Button variant="outline" size="sm" onClick={() => refresh()}>
                <RefreshCw className="h-4 w-4" /> Retry
              </Button>
            </div>
          ) : reminders.length === 0 ? (
            <div className="flex flex-col items-center gap-2 p-10 text-center">
              <AlarmClockOff className="h-9 w-9 text-primary" strokeWidth={1.6} />
              <p className="text-sm font-medium text-foreground">
                {filter === "UPCOMING" ? "No upcoming reminders" : "Nothing here"}
              </p>
              <p className="max-w-[260px] text-xs text-muted-foreground">
                Right-click any message and choose <b>Remind me</b> to get a nudge about it later.
              </p>
            </div>
          ) : (
            <div className="space-y-2 p-3">
              {reminders.map((r) => (
                <ReminderRow
                  key={r.messagereminderId}
                  r={r}
                  onOpen={() => openMessage(r)}
                  onCancel={() => cancel(r.messagereminderId)}
                />
              ))}
              {reminders.length < total && (
                <Button variant="ghost" size="sm" className="w-full" disabled={loading} onClick={loadMore}>
                  {loading && <Loader2 className="h-4 w-4 animate-spin" />}
                  Load more
                </Button>
              )}
            </div>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

/** One reminder card; click opens the message, X cancels (only while PENDING). */
function ReminderRow({
  r,
  onOpen,
  onCancel,
}: {
  r: Reminder;
  onOpen: () => void;
  onCancel: () => void;
}) {
  const upcoming = r.status === "PENDING" || r.status === "PROCESSING";
  // Status line text + colour; FAILED/SKIPPED both show as "Missed".
  const status = upcoming
    ? { text: `Upcoming · ${formatIn(r.remindAt)}`, cls: "text-primary" }
    : r.status === "SENT"
      ? { text: `Reminded ${formatShortDateTime(r.sentAt || r.remindAt)}`, cls: "text-muted-foreground" }
      : r.status === "CANCELLED"
        ? { text: "Cancelled", cls: "text-muted-foreground" }
        : {
            text: `Missed · ${r.reasonMessage || (r.status === "FAILED" ? "Couldn't send" : "Skipped")}`,
            cls: "text-amber-600 dark:text-amber-400",
          };
  const sender = r.message?.sender?.isMe ? "You" : r.message?.sender?.name;
  const [confirmCancel, setConfirmCancel] = useState(false);

  return (
    <div className="flex items-start gap-3 rounded-xl border border-border bg-popover p-3">
      <UserAvatar src={r.talk?.profile || undefined} name={r.talk?.name} size="sm" />
      <button type="button" onClick={onOpen} className="min-w-0 flex-1 cursor-pointer text-left">
        <div className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground">
            {r.talk?.name || "Chat"}
          </span>
          <span className="shrink-0 text-[11px] text-muted-foreground">
            {formatShortDateTime(r.remindAt)}
          </span>
        </div>
        <p
          className={cn(
            "mt-0.5 truncate text-xs",
            r.message?.isDeleted ? "italic text-muted-foreground/70" : "text-muted-foreground"
          )}
        >
          {sender && !r.message?.isDeleted && <span className="font-medium">{sender}: </span>}
          {reminderPreview(r.message)}
        </p>
        <p className={cn("mt-1 truncate text-[11px] font-medium", status.cls)}>{status.text}</p>
      </button>
      {r.status === "PENDING" && (
        <Hint label="Cancel reminder">
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Cancel reminder"
            className="shrink-0 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
            onClick={() => setConfirmCancel(true)}
          >
            <X />
          </Button>
        </Hint>
      )}
      <ConfirmDialog
        open={confirmCancel}
        onOpenChange={setConfirmCancel}
        title="Cancel this reminder?"
        description={`You won't get the reminder set for ${formatShortDateTime(r.remindAt)}. This can't be undone.`}
        confirmText="Cancel reminder"
        onConfirm={onCancel}
      />
    </div>
  );
}
