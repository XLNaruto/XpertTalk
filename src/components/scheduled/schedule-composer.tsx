// Side-sheet composer to create or edit a scheduled message: text, attachments, send time, recipients.
import { useEffect, useMemo, useRef, useState } from "react";
import { addDays, addMinutes, format } from "date-fns";
import {
  AlertTriangle,
  CalendarClock,
  Check,
  FileText,
  Loader2,
  Paperclip,
  RefreshCw,
  Search,
  Users,
  X,
} from "lucide-react";
import { toast } from "sonner";

import {
  SCHEDULE_MAX_AHEAD_DAYS,
  SCHEDULE_MAX_ATTACHMENTS,
  SCHEDULE_MAX_TARGETS,
  SCHEDULE_TEXT_MAX,
  createScheduled,
  mintClientScheduleId,
  scheduleTimeError,
  scheduledDate,
  updateScheduled,
  type ScheduledMessage,
} from "@/lib/scheduled-api";
import { uploadBroadcastFile } from "@/lib/broadcast-api";
import { friendlyDateTime } from "@/lib/reminders-api";
import { fetchPickableUsers, type PickableUser } from "@/lib/events-api";
import { attachmentType, validateAttachment } from "@/hooks/use-file-upload";
import { useScheduledStore } from "@/stores/scheduled-store";
import { useUserListStore } from "@/stores/user-list-store";
import { UserAvatar } from "@/components/shared/user-avatar";
import { Button } from "@/components/ui/button";
import { DatePicker } from "@/components/ui/date-picker";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { TimePicker, type TimeValue } from "@/components/ui/time-picker";
import { getEncodedCookie } from "@/lib/encryption";
import { cn } from "@/lib/utils";

// Module-level counter for unique attachment keys.
let seq = 0;

/** A composer attachment: either already on the server (edit) or a fresh upload. */
interface Attachment {
  key: string;
  name: string;
  kind: string;
  previewUrl?: string;
  status: "uploading" | "done" | "error";
  mediaId?: string;
  error?: string;
  /** Only for a fresh upload — retry needs the file. */
  file?: File;
}

/** One picked recipient: an existing chat, or a person. */
type Pick =
  | { kind: "talk"; key: string; talkId: string; name: string; profile?: string | null; isGroup: boolean }
  | { kind: "user"; key: string; chatuserId: number; name: string; profile?: string | null };

/** Mounted once; the store says whether it's composing a new one or editing. */
export function ScheduleComposer() {
  const composer = useScheduledStore((s) => s.composer);
  const closeComposer = useScheduledStore((s) => s.closeComposer);
  const [busy, setBusy] = useState(false);
  return (
    <Sheet open={!!composer} onOpenChange={(o) => !o && !busy && closeComposer()}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 overflow-hidden p-0 sm:max-w-md">
        {composer && (
          <ComposerForm
            key={composer.mode === "edit" ? composer.item.scheduledmessageId : "new"}
            editing={composer.mode === "edit" ? composer.item : null}
            busy={busy}
            setBusy={setBusy}
            onClose={closeComposer}
          />
        )}
      </SheetContent>
    </Sheet>
  );
}

/** Starting send time: the item's existing time when editing, else ~1 hour from now. */
function initialWhen(item: ScheduledMessage | null): Date {
  const existing = item ? scheduledDate(item) : null;
  if (existing) return existing;
  // Next whole 5 minutes, an hour out.
  const d = addMinutes(new Date(), 60);
  d.setMinutes(Math.ceil(d.getMinutes() / 5) * 5, 0, 0);
  return d;
}

/** The form itself; state is seeded from `editing` (or blank) on each mount. */
function ComposerForm({
  editing,
  busy,
  setBusy,
  onClose,
}: {
  editing: ScheduledMessage | null;
  busy: boolean;
  setBusy: (v: boolean) => void;
  onClose: () => void;
}) {
  const upsert = useScheduledStore((s) => s.upsert);
  const userList = useUserListStore((s) => s.userList);

  // One key per composed message, reused on every retry (idempotent create).
  const [clientScheduleId] = useState(mintClientScheduleId);
  const [text, setText] = useState(editing?.messageText || "");
  const [attachments, setAttachments] = useState<Attachment[]>(() =>
    (editing?.mediaItems || [])
      .slice()
      .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
      .map((m) => ({
        key: `att_${++seq}`,
        name: m.mediaName || "Attachment",
        kind: m.mediaType,
        previewUrl: m.mediaType === "IMAGE" ? m.mediaPath : undefined,
        status: "done" as const,
        mediaId: m.mediaId,
      }))
  );
  const start = useMemo(() => initialWhen(editing), [editing]);
  const [date, setDate] = useState<Date | null>(start);
  const [time, setTime] = useState<TimeValue | null>({
    hours: start.getHours(),
    minutes: start.getMinutes(),
  });
  // When editing, turn saved targets back into picks (TALK targets → chats, else users).
  const [picks, setPicks] = useState<Pick[]>(() =>
    (editing?.targets || []).map((t): Pick =>
      t.targetType === "TALK" && t.talkId
        ? {
            kind: "talk",
            key: `t:${t.talkId}`,
            talkId: t.talkId,
            name: t.isSelfChat ? "You" : t.name,
            profile: t.profile,
            isGroup: String(t.talkType).toUpperCase() === "GROUP",
          }
        : {
            kind: "user",
            key: `u:${t.chatuserId}`,
            chatuserId: Number(t.chatuserId),
            name: t.isSelfChat ? "You" : t.name,
            profile: t.profile,
          }
    )
  );
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  // Combine picked date + time into one Date (null until both are set).
  const when = useMemo(() => {
    if (!date || !time) return null;
    const d = new Date(date);
    d.setHours(time.hours, time.minutes, 0, 0);
    return d;
  }, [date, time]);

  const uploading = attachments.some((a) => a.status === "uploading");
  const ready = attachments.filter((a) => a.status === "done" && a.mediaId);
  const trimmed = text.trim();
  const timeError = scheduleTimeError(when);
  // First blocking problem, shown as the Schedule button's tooltip.
  const formError =
    !trimmed && ready.length === 0
      ? "Write a message or attach a file."
      : picks.length === 0
        ? "Pick at least one chat or person."
        : timeError;
  const canSubmit = !busy && !uploading && !formError;

  // ── Attachments (uploaded first, one file per request) ──
  const upload = async (a: Attachment) => {
    if (!a.file) return;
    setAttachments((p) => p.map((x) => (x.key === a.key ? { ...x, status: "uploading", error: undefined } : x)));
    const r = await uploadBroadcastFile(a.file, a.kind);
    setAttachments((p) =>
      p.map((x) =>
        x.key !== a.key
          ? x
          : r.ok
            ? { ...x, status: "done", mediaId: r.mediaId }
            : { ...x, status: "error", error: r.message }
      )
    );
  };

  // From picker, paste or drop: enforce the attachment cap, validate, then start uploads.
  const addFiles = (files: File[]) => {
    const room = SCHEDULE_MAX_ATTACHMENTS - attachments.length;
    if (room <= 0) return toast.error(`You can attach up to ${SCHEDULE_MAX_ATTACHMENTS} files.`);
    if (files.length > room) toast.error(`Only ${room} more file${room === 1 ? "" : "s"} can be attached.`);
    const next: Attachment[] = [];
    for (const file of files.slice(0, room)) {
      const problem = validateAttachment(file);
      if (problem) {
        toast.error(`${file.name}: ${problem}`);
        continue;
      }
      const kind = attachmentType(file);
      next.push({
        key: `att_${++seq}`,
        name: file.name,
        kind,
        file,
        previewUrl: kind === "IMAGE" ? URL.createObjectURL(file) : undefined,
        status: "uploading",
      });
    }
    setAttachments((p) => [...p, ...next]);
    next.forEach(upload);
  };

  // On unmount, free object URLs we created for local image previews.
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;
  useEffect(
    () => () =>
      attachmentsRef.current.forEach((a) => a.file && a.previewUrl && URL.revokeObjectURL(a.previewUrl)),
    []
  );

  // ── Submit ──
  // Create (with idempotency key) or update; network errors show a safe "Retry" state.
  const submit = async () => {
    if (!canSubmit || !when) return;
    setBusy(true);
    setError(null);
    const payload = {
      messageText: trimmed,
      mediaIds: ready.map((a) => a.mediaId!),
      scheduledAt: when.toISOString(),
      talkIds: picks.filter((p) => p.kind === "talk").map((p) => (p as { talkId: string }).talkId),
      chatuserIds: picks.filter((p) => p.kind === "user").map((p) => (p as { chatuserId: number }).chatuserId),
    };
    const result = editing
      ? await updateScheduled({ scheduledmessageId: editing.scheduledmessageId, ...payload })
      : await createScheduled({ clientScheduleId, ...payload });
    setBusy(false);

    if (result.ok) {
      upsert(result.data);
      toast.success(
        `${editing ? "Updated — sends" : "Scheduled for"} ${friendlyDateTime(when)}`,
        { description: `To ${picks.length === 1 ? picks[0].name : `${picks.length} chats`}` }
      );
      onClose();
      return;
    }
    if (result.kind === "transport") {
      // Create is idempotent and update is a plain overwrite — retrying is safe.
      setUnconfirmed(true);
      return;
    }
    setUnconfirmed(false);
    setError(result.message);
  };

  return (
    <>
      <div className="shrink-0 border-b border-border bg-popover px-4 py-3 pr-12">
        <SheetTitle className="flex items-center gap-2 text-[15px] font-bold tracking-tight text-foreground">
          <CalendarClock className="h-4 w-4 text-primary" />
          {editing ? "Edit scheduled message" : "Schedule a message"}
        </SheetTitle>
        <SheetDescription className="mt-0.5 text-xs text-muted-foreground">
          Each chat gets an ordinary message from you at that time — nobody sees it was scheduled.
        </SheetDescription>
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">
        {/* Message */}
        <div className="space-y-1.5">
          <Label htmlFor="schedule-text">Message</Label>
          <Textarea
            id="schedule-text"
            value={text}
            maxLength={SCHEDULE_TEXT_MAX}
            rows={3}
            placeholder="Type your message…"
            onChange={(e) => setText(e.target.value)}
            onPaste={(e) => {
              const files = Array.from(e.clipboardData.files);
              if (files.length) {
                e.preventDefault();
                addFiles(files);
              }
            }}
            onDragOver={(e) => {
              if (e.dataTransfer.types.includes("Files")) {
                e.preventDefault();
                setDragging(true);
              }
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              setDragging(false);
              const files = Array.from(e.dataTransfer.files);
              if (files.length) {
                e.preventDefault();
                addFiles(files);
              }
            }}
            data-gramm="false"
            data-gramm_editor="false"
            data-enable-grammarly="false"
            className={cn(
              "max-h-40 min-h-20 resize-none",
              dragging && "border-primary border-dashed bg-primary/5",
            )}
          />
          <div className="flex items-center justify-between gap-2">
            <Button
              variant="outline"
              size="xs"
              disabled={attachments.length >= SCHEDULE_MAX_ATTACHMENTS}
              onClick={() => fileRef.current?.click()}
              title={
                attachments.length >= SCHEDULE_MAX_ATTACHMENTS
                  ? `You can attach up to ${SCHEDULE_MAX_ATTACHMENTS} files`
                  : "Attach files (or paste / drop them on the message)"
              }
            >
              <Paperclip /> Attach
              <span className="text-[11px] tabular-nums text-muted-foreground">
                {attachments.length}/{SCHEDULE_MAX_ATTACHMENTS}
              </span>
            </Button>
            <span
              className={cn(
                "shrink-0 text-[11px] tabular-nums",
                text.length > SCHEDULE_TEXT_MAX * 0.9 ? "text-destructive" : "text-muted-foreground/70",
              )}
            >
              {text.length}/{SCHEDULE_TEXT_MAX}
            </span>
            <input
              ref={fileRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                addFiles(Array.from(e.target.files || []));
                e.target.value = "";
              }}
            />
          </div>
          {attachments.length > 0 && (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(76px,1fr))] gap-2 pt-1">
              {attachments.map((a) => (
                <AttachmentTile
                  key={a.key}
                  a={a}
                  onRemove={() => setAttachments((p) => p.filter((x) => x.key !== a.key))}
                  onRetry={() => upload(a)}
                />
              ))}
            </div>
          )}
        </div>

        {/* When */}
        <div className="space-y-1.5">
          <Label>Send at</Label>
          <div className="grid grid-cols-2 gap-2">
            <DatePicker
              value={date}
              onChange={setDate}
              minDate={new Date()}
              maxDate={addDays(new Date(), SCHEDULE_MAX_AHEAD_DAYS)}
              invalid={!!timeError && !!date}
            />
            <TimePicker value={time} onChange={setTime} date={date} minuteStep={1} invalid={!!timeError && !!time} />
          </div>
          <p className={cn("text-[11px]", timeError ? "text-destructive" : "text-muted-foreground")}>
            {timeError || (when ? `Sends ${format(when, "EEEE d MMMM yyyy, hh:mm a")}` : "")}
          </p>
        </div>

        {/* Who */}
        <RecipientPicker picks={picks} setPicks={setPicks} userList={userList} />

        {error && <p className="text-xs font-medium text-destructive">{error}</p>}
      </div>

      {unconfirmed && (
        <div className="flex items-center gap-2 border-t border-amber-500/30 bg-amber-500/10 px-4 py-2 text-xs text-amber-700 dark:text-amber-300">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span className="flex-1">Couldn't confirm it was saved. Retrying is safe — it won't be scheduled twice.</span>
        </div>
      )}

      <div className="flex shrink-0 justify-end gap-2 border-t border-border bg-background px-4 py-3">
        <Button variant="outline" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button
          onClick={submit}
          disabled={!canSubmit}
          title={formError || undefined}
          className="[.dark:not(.accent-black)_&]:text-white"
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : unconfirmed ? <RefreshCw className="h-4 w-4" /> : null}
          {unconfirmed ? "Retry" : editing ? "Save changes" : "Schedule"}
        </Button>
      </div>
    </>
  );
}

/** Square thumbnail (image or file-type badge) with upload/error overlays and remove. */
function AttachmentTile({ a, onRemove, onRetry }: { a: Attachment; onRemove: () => void; onRetry: () => void }) {
  const dot = a.name.lastIndexOf(".");
  const ext = dot > 0 ? a.name.slice(dot + 1).toUpperCase().slice(0, 4) : "FILE";
  const failed = a.status === "error";
  return (
    <div
      className={cn(
        "group relative aspect-square overflow-hidden rounded-lg border bg-muted/40",
        failed ? "border-destructive/60" : "border-border",
      )}
      title={a.error ? `${a.name} — ${a.error}` : a.name}
    >
      {a.previewUrl ? (
        <img src={a.previewUrl} alt={a.name} className="h-full w-full object-cover" />
      ) : (
        <div className="flex h-full w-full flex-col items-center justify-center gap-1 px-1.5">
          <FileText className="h-6 w-6 text-muted-foreground" />
          <span className="rounded bg-background/80 px-1 text-[9px] font-semibold tracking-wide text-muted-foreground">
            {ext}
          </span>
          <span className="w-full truncate text-center text-[10px] leading-tight">{a.name}</span>
        </div>
      )}

      {a.status === "uploading" && (
        <div className="absolute inset-0 flex items-center justify-center bg-background/60">
          <Loader2 className="h-5 w-5 animate-spin text-primary" />
        </div>
      )}
      {failed && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-background/75 text-destructive">
          <AlertTriangle className="h-4 w-4" />
          {a.file ? (
            <button
              type="button"
              onClick={onRetry}
              aria-label={`Retry ${a.name}`}
              className="flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold hover:bg-destructive/10"
            >
              <RefreshCw className="h-3 w-3" /> Retry
            </button>
          ) : (
            <span className="text-[10px] font-semibold">Failed</span>
          )}
        </div>
      )}

      <button
        type="button"
        aria-label={`Remove ${a.name}`}
        onClick={onRemove}
        className="absolute right-1 top-1 flex h-5 w-5 cursor-pointer items-center justify-center rounded-full bg-black/60 text-white opacity-90 transition-opacity hover:bg-black/80 group-hover:opacity-100"
      >
        <X className="h-3 w-3" />
      </button>
    </div>
  );
}

// ── Recipients: your chats + people ─────────────────────────────────

/** Pick targets from existing chats or from all people (capped at SCHEDULE_MAX_TARGETS). */
function RecipientPicker({
  picks,
  setPicks,
  userList,
}: {
  picks: Pick[];
  setPicks: (fn: (p: Pick[]) => Pick[]) => void;
  userList: any[]; // eslint-disable-line @typescript-eslint/no-explicit-any -- the chat list is untyped app-wide
}) {
  const [tab, setTab] = useState<"chats" | "people">("chats");
  const [term, setTerm] = useState("");
  const [people, setPeople] = useState<PickableUser[] | null>(null);
  const [peopleError, setPeopleError] = useState<string | null>(null);

  // Lazy-load the people list the first time the "People" tab is opened.
  useEffect(() => {
    if (tab !== "people" || people) return;
    fetchPickableUsers().then((r) => (r.ok ? setPeople(r.data) : setPeopleError(r.message)));
  }, [tab, people]);

  const picked = new Set(picks.map((p) => p.key));
  const full = picks.length >= SCHEDULE_MAX_TARGETS;
  const q = term.trim().toLowerCase();

  const selfId = String(getEncodedCookie("chatuserId") || "");

  // "You" — your own chat if it's in the list, else a USER target for yourself
  // (the server opens your self chat on send). Shown first on both tabs.
  const self: Pick | null = useMemo(() => {
    if (!selfId) return null;
    const own = userList.find(
      (u) => u.talkId && String(u.talkType).toUpperCase() !== "GROUP" && String(u.receiverId) === selfId
    );
    return own
      ? { kind: "talk", key: `t:${own.talkId}`, talkId: own.talkId, name: "You", profile: own.receiverProfile, isGroup: false }
      : { kind: "user", key: `u:${selfId}`, chatuserId: Number(selfId), name: "You" };
  }, [userList, selfId]);

  // Existing chats (groups + private) as picks, excluding your self chat (shown as "You").
  const chats: Pick[] = useMemo(
    () =>
      userList
        .filter((u) => u.talkId && !(self?.kind === "talk" && self.talkId === u.talkId))
        .map((u): Pick => {
          const isGroup = String(u.talkType).toUpperCase() === "GROUP";
          return {
            kind: "talk",
            key: `t:${u.talkId}`,
            talkId: u.talkId,
            name: (isGroup ? u.talkName : u.receiverName) || u.talkName || "Chat",
            profile: isGroup ? u.talkProfile : u.receiverProfile,
            isGroup,
          };
        }),
    [userList, self]
  );
  const persons: Pick[] = useMemo(
    () =>
      (people || []).filter((p) => String(p.chatuserId) !== selfId).map((p) => ({
        kind: "user" as const,
        key: `u:${p.chatuserId}`,
        chatuserId: Number(p.chatuserId),
        name: `${p.firstName || ""} ${p.lastName || ""}`.trim() || "Unknown",
        profile: p.profileUrl,
      })),
    [people, selfId]
  );
  const rows = [...(self ? [self] : []), ...(tab === "chats" ? chats : persons)].filter(
    (r) => !q || r.name.toLowerCase().includes(q)
  );

  // Add/remove a pick; adding is ignored once the target cap is reached.
  const toggle = (r: Pick) =>
    setPicks((p) =>
      p.some((x) => x.key === r.key) ? p.filter((x) => x.key !== r.key) : full ? p : [...p, r]
    );

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between">
        <Label>Send to</Label>
        <span className="text-[11px] text-muted-foreground">
          {picks.length}/{SCHEDULE_MAX_TARGETS}
        </span>
      </div>

      {picks.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {picks.map((p) => (
            <span
              key={p.key}
              className="flex items-center gap-1 rounded-full border border-primary/40 bg-primary/10 py-0.5 pl-2 pr-1.5 text-xs text-primary"
            >
              <span className="max-w-[120px] truncate">{p.name}</span>
              <button
                type="button"
                aria-label={`Remove ${p.name}`}
                className="cursor-pointer"
                onClick={() => toggle(p)}
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
        </div>
      )}

      <div className="rounded-xl border border-border">
        <div className="flex items-center gap-1 border-b border-border p-1.5">
          {(["chats", "people"] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTab(t)}
              className={cn(
                "cursor-pointer rounded-lg px-3 py-1 text-xs font-medium capitalize transition-colors",
                tab === t ? "bg-primary/10 text-primary" : "text-muted-foreground hover:bg-accent"
              )}
            >
              {t}
            </button>
          ))}
          <div className="relative ml-auto w-40">
            <Search className="absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-muted-foreground/60" />
            <Input
              value={term}
              onChange={(e) => setTerm(e.target.value)}
              placeholder="Search…"
              className="h-7 pl-6 text-xs"
            />
          </div>
        </div>

        <div className="max-h-52 overflow-y-auto p-1">
          {tab === "people" && !people && !peopleError ? (
            <div className="flex h-20 items-center justify-center">
              <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
            </div>
          ) : tab === "people" && peopleError ? (
            <p className="p-4 text-center text-xs text-muted-foreground">{peopleError}</p>
          ) : rows.length === 0 ? (
            <p className="p-4 text-center text-xs text-muted-foreground">No one matches.</p>
          ) : (
            rows.map((r) => {
              const on = picked.has(r.key);
              return (
                <button
                  key={r.key}
                  type="button"
                  disabled={!on && full}
                  onClick={() => toggle(r)}
                  className={cn(
                    "flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-sm transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50",
                    on && "bg-primary/5"
                  )}
                >
                  <UserAvatar src={r.profile || undefined} name={r.name} size="sm" />
                  <span className="min-w-0 flex-1 truncate">{r.name}</span>
                  {r.kind === "talk" && r.isGroup && <Users className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />}
                  <span
                    className={cn(
                      "flex h-4 w-4 shrink-0 items-center justify-center rounded border",
                      on ? "border-primary bg-primary text-primary-foreground" : "border-border"
                    )}
                  >
                    {on && <Check className="h-3 w-3" />}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
      <p className="text-[11px] text-muted-foreground">
        People you don't have a chat with yet get a new private chat when it's sent.
      </p>
    </div>
  );
}
