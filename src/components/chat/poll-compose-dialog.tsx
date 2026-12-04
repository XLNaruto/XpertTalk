// Side sheet for creating a poll (question, options, multi-select, and the
// optional schedule / audience / mandatory settings) and sending it over the socket.
import { useCallback, useMemo, useRef, useState } from "react";
import { addHours, format, startOfHour } from "date-fns";
import { AlertCircle, ImagePlus, Loader2, Plus, Search, X } from "lucide-react";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Checkbox } from "@/components/ui/checkbox";
import { DatePicker } from "@/components/ui/date-picker";
import { TimePicker, type TimeValue } from "@/components/ui/time-picker";
import { UserAvatar } from "@/components/shared/user-avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { FilePreview } from "@/components/chat/file-preview";
import useFileUpload from "@/hooks/use-file-upload";
import { cn } from "@/lib/utils";
import {
  mintClientMsgId,
  mintOptionId,
  POLL_MAX_OPTIONS,
  POLL_OPTION_MAX,
  POLL_QUESTION_MAX,
  genderLabel,
  POLL_MAX_WINDOW_MS,
  validatePollDraft,
  validatePollExtras,
  type PollDraftOption,
  type PollGender,
} from "@/lib/polls";
import { Hint } from "@/components/ui/tooltip";

/** Socket emit signature (with optional ack callback), passed down from the chat. */
type Emit = (
  event: string,
  data?: any,
  ack?: (response: any) => void,
) => boolean;

/** No ack in this long → the send was lost; retrying is safe (same clientMsgId). */
const ACK_TIMEOUT_MS = 10_000;

/** The server caps a message at 10 attachments; the picker enforces it too. */
const MAX_ATTACHMENTS = 10;

/**
 * Attaching photos/videos to a poll question is supported end to end — the
 * upload, the emit and the bubble rendering all handle it — but the composer
 * does not offer it. Flip this to show the picker again. Polls that arrive WITH
 * attachments (from the mobile app, say) still render them either way.
 */
const POLL_ATTACHMENTS_ENABLED: boolean = false;

interface PollComposeDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  emit: Emit;
  isConnected: boolean;
  /** Optional — a poll replies exactly like a text message. */
  replyToMessageId?: string | null;
  onSent?: () => void;
  /** Mandatory and Audience exist only in GROUP chats. */
  isGroup?: boolean;
  /** The group's members (from group/detail) for the audience picker. */
  groupMembers?: Array<{ chatuserId: string | number; name?: string; profile?: string; externalType?: string }>;
  /** Left out of the audience picker — the creator never owes their own poll. */
  currentChatuserId?: string;
}

/** A date-picker day + a time-picker time → one local Date. */
function combine(day: Date | null, time: TimeValue | null): Date | null {
  if (!day || !time) return null;
  const d = new Date(day);
  d.setHours(time.hours, time.minutes, 0, 0);
  return d;
}

function timeOf(date: Date): TimeValue {
  return { hours: date.getHours(), minutes: date.getMinutes() };
}

const GENDERS: Array<{ value: PollGender | null; label: string }> = [
  { value: null, label: "Anyone" },
  { value: "MALE", label: "Male" },
  { value: "FEMALE", label: "Female" },
  { value: "OTHER", label: "Other" },
];

// Blank option row with a fresh client-side id.
function emptyOption(): PollDraftOption {
  return { optionId: mintOptionId(), text: "" };
}

/** Dialog shell; the form inside remounts per open so every poll starts blank. */
export function PollComposeDialog({
  open,
  onOpenChange,
  emit,
  isConnected,
  replyToMessageId,
  onSent,
  isGroup = false,
  groupMembers = [],
  currentChatuserId = "",
}: PollComposeDialogProps) {
  const [submitting, setSubmitting] = useState(false);

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => !submitting && onOpenChange(next)}
    >
      {/* Header and footer stay put; only the fields between them scroll, so
          "Send poll" is reachable however many options there are. */}
      <SheetContent
        side="right"
        className="flex w-full flex-col gap-0 overflow-hidden p-0 sm:max-w-md"
      >
        <SheetHeader className="shrink-0 border-b border-border/50 px-5 py-4">
          <SheetTitle className="text-base">New poll</SheetTitle>
          <SheetDescription>
            {isGroup
              ? "Ask the group. You can schedule it, pick who it's for, or make it mandatory."
              : "Everyone in this chat can vote and see the results."}
          </SheetDescription>
        </SheetHeader>
        {/* Mounted only while open, so every field — including the
            `clientMsgId` — is initialised once per dialog instance. */}
        {open && (
          <PollForm
            emit={emit}
            isConnected={isConnected}
            replyToMessageId={replyToMessageId}
            isGroup={isGroup}
            groupMembers={groupMembers}
            currentChatuserId={currentChatuserId}
            submitting={submitting}
            setSubmitting={setSubmitting}
            onDone={() => {
              // `submitting` lives here and outlives the form — clear it, or
              // the next poll opens with a spinning, disabled Send button.
              setSubmitting(false);
              onOpenChange(false);
              onSent?.();
            }}
          />
        )}
      </SheetContent>
    </Sheet>
  );
}

/** Form state, validation and the emit-with-ack send flow. */
function PollForm({
  emit,
  isConnected,
  replyToMessageId,
  isGroup,
  groupMembers,
  currentChatuserId,
  submitting,
  setSubmitting,
  onDone,
}: {
  emit: Emit;
  isConnected: boolean;
  replyToMessageId?: string | null;
  isGroup: boolean;
  groupMembers: NonNullable<PollComposeDialogProps["groupMembers"]>;
  currentChatuserId: string;
  submitting: boolean;
  setSubmitting: (value: boolean) => void;
  onDone: () => void;
}) {
  const [question, setQuestion] = useState("");
  const [options, setOptions] = useState<PollDraftOption[]>(() => [
    emptyOption(),
    emptyOption(),
  ]);
  const [allowMultiple, setAllowMultiple] = useState(false);
  const [questionError, setQuestionError] = useState<string>();
  const [optionsError, setOptionsError] = useState<string>();
  const [duplicates, setDuplicates] = useState<number[]>([]);
  const [formError, setFormError] = useState<string>();

  // ── Schedule ──
  const [scheduleStart, setScheduleStart] = useState(false);
  const [startDay, setStartDay] = useState<Date | null>(null);
  const [startTime, setStartTime] = useState<TimeValue | null>(null);
  const [scheduleEnd, setScheduleEnd] = useState(false);
  const [endDay, setEndDay] = useState<Date | null>(null);
  const [endTime, setEndTime] = useState<TimeValue | null>(null);
  const [scheduleError, setScheduleError] = useState<string>();
  // The latest day a start can be picked (30 days out), fixed per form.
  const [maxStartDay] = useState(() => new Date(Date.now() + POLL_MAX_WINDOW_MS));

  // ── Audience (groups only) ──
  const [gender, setGender] = useState<PollGender | null>(null);
  const [pickedIds, setPickedIds] = useState<number[]>([]);
  const [memberQuery, setMemberQuery] = useState("");
  const [audienceError, setAudienceError] = useState<string>();

  // ── Mandatory (groups only) ──
  const [isMandatory, setIsMandatory] = useState(false);
  const [mandatoryError, setMandatoryError] = useState<string>();

  // One id for the life of this dialog: a re-emit (a double-click we failed to
  // guard, a reconnect mid-send) is then a LOOKUP, not a second poll. Two
  // bubbles would split the tally and nothing anywhere would report it.
  const clientMsgIdRef = useRef(mintClientMsgId());
  const optionRefs = useRef<Array<HTMLInputElement | null>>([]);
  // Media already stored server-side. A retry after a REJECTED create reuses
  // these rather than uploading the same files a second time.
  const uploadedIdsRef = useRef<string[] | null>(null);

  // The same upload the composer uses — there is no poll-specific route, and
  // this brings the type/size validation and the picker along with it.
  const {
    selectedFiles,
    isUploading,
    fileInputRef,
    removeFile,
    uploadSelection,
    openFilePicker,
    handleFileChange,
    isImage,
  } = useFileUpload({ emit, isConnected });

  const clearErrors = useCallback(() => {
    setQuestionError(undefined);
    setOptionsError(undefined);
    setDuplicates([]);
    setFormError(undefined);
    setScheduleError(undefined);
    setAudienceError(undefined);
    setMandatoryError(undefined);
  }, []);

  // Members that can be named — not the creator, not a system admin row.
  const pickableMembers = useMemo(
    () =>
      groupMembers
        .filter(
          (m) =>
            String(m.chatuserId) !== String(currentChatuserId) &&
            m.externalType !== "ADMIN" &&
            Number.isFinite(Number(m.chatuserId))
        )
        .sort((a, b) => (a.name || "").localeCompare(b.name || "")),
    [groupMembers, currentChatuserId]
  );
  const filteredMembers = useMemo(() => {
    const q = memberQuery.trim().toLowerCase();
    return q
      ? pickableMembers.filter((m) => (m.name || "").toLowerCase().includes(q))
      : pickableMembers;
  }, [pickableMembers, memberQuery]);

  const togglePicked = (id: number) => {
    setPickedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
    clearErrors();
  };

  // "Women, plus 2 people" — gender and people are an OR.
  const audienceSummary = (() => {
    const n = pickedIds.length;
    const people = `${n} ${n === 1 ? "person" : "people"}`;
    if (gender && n) return `${genderLabel(gender)}, plus ${people}`;
    if (gender) return `${genderLabel(gender)} only`;
    if (n) return `Only ${people}`;
    return "Everyone in the group";
  })();

  const toggleStart = (on: boolean) => {
    setScheduleStart(on);
    clearErrors();
    if (on && !startDay) {
      const at = startOfHour(addHours(new Date(), 1));
      setStartDay(at);
      setStartTime(timeOf(at));
    }
  };
  const toggleEnd = (on: boolean) => {
    setScheduleEnd(on);
    clearErrors();
    if (on && !endDay) {
      const opens = (scheduleStart && combine(startDay, startTime)) || new Date();
      const at = startOfHour(addHours(opens, 2));
      setEndDay(at);
      setEndTime(timeOf(at));
    }
  };


  const setOptionText = (index: number, text: string) => {
    setOptions((prev) =>
      prev.map((option, i) => (i === index ? { ...option, text } : option)),
    );
    clearErrors();
  };

  const addOption = () => {
    if (options.length >= POLL_MAX_OPTIONS) return;
    setOptions((prev) => [...prev, emptyOption()]);
    clearErrors();
    // Focus the row that is about to appear.
    requestAnimationFrame(() => optionRefs.current[options.length]?.focus());
  };

  const removeOption = (index: number) => {
    // Blank rows are dropped on submit, so the floor here is only about keeping
    // the form usable, not about validity.
    if (options.length <= 2) {
      setOptionText(index, "");
      return;
    }
    setOptions((prev) => prev.filter((_, i) => i !== index));
    clearErrors();
  };

  // Enter jumps to the next option, or adds a new one from the last row.
  const handleOptionKeyDown = (
    event: React.KeyboardEvent<HTMLInputElement>,
    index: number,
  ) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    const next = optionRefs.current[index + 1];
    if (next) next.focus();
    else addOption();
  };

  // Validate, upload any attachments, emit the poll and wait for the server ack.
  const submit = async () => {
    if (submitting || isUploading) return;
    clearErrors();

    const result = validatePollDraft(question, options, allowMultiple);
    if (!result.ok || !result.payload) {
      setQuestionError(result.questionError);
      setOptionsError(result.optionsError);
      setDuplicates(result.duplicateIndexes);
      return;
    }

    const startsAt = scheduleStart ? combine(startDay, startTime) : null;
    const expiresAt = scheduleEnd ? combine(endDay, endTime) : null;
    if ((scheduleStart && !startsAt) || (scheduleEnd && !expiresAt)) {
      setScheduleError("Pick a date and a time.");
      return;
    }
    const extras = validatePollExtras(
      { isMandatory, startsAt, expiresAt, gender, chatuserIds: pickedIds },
      isGroup
    );
    if (extras.scheduleError || extras.audienceError) {
      setScheduleError(extras.scheduleError);
      setAudienceError(extras.audienceError);
      return;
    }

    setSubmitting(true);

    // Upload BEFORE the emit. A poll can never be edited, so emitting after a
    // failed upload would strand a poll with no images and no way to add them.
    let mediaIds = uploadedIdsRef.current;
    if (selectedFiles.length > 0 && !mediaIds) {
      mediaIds = await uploadSelection();
      if (!mediaIds) {
        // `uploadSelection` has already explained why.
        setSubmitting(false);
        return;
      }
      uploadedIdsRef.current = mediaIds;
    }

    let settled = false;
    const finish = () => {
      if (settled) return true;
      settled = true;
      return false;
    };

    const timeout = setTimeout(() => {
      if (finish()) return;
      setSubmitting(false);
      setFormError("Couldn't create the poll. Please try again.");
    }, ACK_TIMEOUT_MS);

    // The server derives `messageType`, sets the message text from the question
    // and stamps the time — so no `messageType`, no `message`, no `created`.
    const sent = emit(
      "sendMessage",
      {
        clientMsgId: clientMsgIdRef.current,
        // Upload order is display order — pass the ids straight through.
        ...(mediaIds?.length ? { mediaIds } : {}),
        // New fields only when the user set them — an untouched form sends
        // exactly the payload of an ordinary poll.
        poll: { ...result.payload, ...extras.extras },
        ...(replyToMessageId ? { replyToMessageId } : {}),
      },
      (ack: any) => {
        clearTimeout(timeout);
        if (finish()) return;

        if (ack?.success) {
          // The poll arrives in the list on the `newMessage` broadcast, which
          // carries the same `clientMsgId` and is de-duplicated there.
          onDone();
          return;
        }

        // A rejected create writes NOTHING server-side — no orphan message, no
        // empty bubble. Keep the sheet open and show the server's wording
        // next to the section it is about.
        setSubmitting(false);
        const text = ack?.message || "Couldn't create the poll. Please try again.";
        if (ack?.code === "POLL_INVALID_SCHEDULE") setScheduleError(text);
        else if (ack?.code === "POLL_INVALID_AUDIENCE") setAudienceError(text);
        else if (ack?.code === "POLL_MANDATORY_NOT_ALLOWED") setMandatoryError(text);
        else setFormError(text);
      },
    );

    if (!sent) {
      clearTimeout(timeout);
      if (finish()) return;
      setSubmitting(false);
      setFormError("You're offline — the poll wasn't sent.");
    }
  };

  const trimmedQuestion = question.trim();

  return (
    <>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <Label htmlFor="poll-question">Question</Label>
            <span className="text-[11px] text-muted-foreground">
              {trimmedQuestion.length}/{POLL_QUESTION_MAX}
            </span>
          </div>
          <Input
            id="poll-question"
            autoFocus
            value={question}
            maxLength={POLL_QUESTION_MAX}
            placeholder="Ask something…"
            aria-invalid={!!questionError}
            onChange={(e) => {
              setQuestion(e.target.value);
              clearErrors();
            }}
          />
          {questionError && (
            <p className="text-xs font-medium text-destructive">
              {questionError}
            </p>
          )}
        </div>

        {/* Attachments ride on the question, not on any option. */}
        {POLL_ATTACHMENTS_ENABLED && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label>Photos & videos</Label>
              <span className="text-[11px] text-muted-foreground">
                {selectedFiles.length}/{MAX_ATTACHMENTS}
              </span>
            </div>

            {selectedFiles.length > 0 && (
              <FilePreview
                files={selectedFiles}
                onRemove={(index) => {
                  removeFile(index);
                  // The stored upload no longer matches the selection.
                  uploadedIdsRef.current = null;
                }}
                isImage={isImage}
                className="px-0 pb-0 pt-1"
              />
            )}

            {selectedFiles.length < MAX_ATTACHMENTS && (
              <button
                type="button"
                onClick={openFilePicker}
                disabled={submitting}
                className="flex cursor-pointer items-center gap-1.5 pt-0.5 text-xs font-semibold text-primary transition-opacity hover:opacity-80 disabled:opacity-50"
              >
                <ImagePlus className="h-3.5 w-3.5" />
                {selectedFiles.length > 0
                  ? "Add more"
                  : "Attach photos or videos"}
              </button>
            )}

            <input
              type="file"
              ref={fileInputRef}
              className="hidden"
              multiple
              onChange={(e) => {
                handleFileChange(e);
                uploadedIdsRef.current = null;
              }}
            />
          </div>
        )}

        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <Label>Options</Label>
            <span className="text-[11px] text-muted-foreground">
              {options.length}/{POLL_MAX_OPTIONS}
            </span>
          </div>

          {/* Each option is ONE field: the number, the text and the remove control
            share a bordered row, so the list reads as a list rather than a
            stack of inputs with something floating beside them. Capped at ~6
            rows, then the list scrolls on its own; the padding keeps the
            focus ring from being clipped by the overflow. */}
          <div className="-mx-1 max-h-74 space-y-2 overflow-y-auto px-1 py-1">
            {options.map((option, index) => {
              const invalid = duplicates.includes(index);
              // Blank rows are dropped on submit, so the only reason to keep a
              // remove control off an empty row is that there is nothing to undo.
              const removable = !!option.text || options.length > 2;

              return (
                <div
                  key={option.optionId}
                  className={cn(
                    "group/row flex h-10 items-center gap-2 rounded-lg border bg-transparent pl-2.5 pr-1.5 shadow-xs transition-[color,box-shadow] dark:bg-input/30",
                    "focus-within:ring-[3px]",
                    invalid
                      ? "border-destructive ring-destructive/20 dark:ring-destructive/40"
                      : "border-input focus-within:border-ring focus-within:ring-ring/50",
                  )}
                >
                  {/* Fills in as the row is written: a solid brand chip once it
                    has text, a quiet tint while it is still empty. */}
                  <span
                    className={cn(
                      "flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-md text-[10px] font-bold tabular-nums transition-colors",
                      option.text
                        ? "bg-primary text-primary-foreground shadow-sm [.dark:not(.accent-black)_&]:text-white"
                        : "bg-primary/12 text-primary/60",
                    )}
                  >
                    {index + 1}
                  </span>

                  <input
                    ref={(el) => {
                      optionRefs.current[index] = el;
                    }}
                    value={option.text}
                    maxLength={POLL_OPTION_MAX}
                    placeholder={`Option ${index + 1}`}
                    onChange={(e) => setOptionText(index, e.target.value)}
                    onKeyDown={(e) => handleOptionKeyDown(e, index)}
                    className="h-full min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
                  />

                  {/* Near the cap, how much room is left — a badge rather than a
                    bare number, so it can't be read as part of the answer, and
                    it warms up as the limit closes in. */}
                  {option.text.length > POLL_OPTION_MAX - 20 &&
                    (() => {
                      const left = POLL_OPTION_MAX - option.text.length;
                      return (
                        <Hint label={`${left} characters left`}>
                          <span
                            className={cn(
                              "shrink-0 rounded-full px-1.5 py-[2px] text-[10px] font-bold tabular-nums",
                              left === 0
                                ? "bg-destructive/15 text-destructive"
                                : left <= 10
                                  ? "bg-amber-500/15 text-amber-600 dark:text-amber-400"
                                  : "bg-foreground/[0.08] text-muted-foreground",
                            )}
                          >
                            {left}
                          </span>
                        </Hint>
                      );
                    })()}

                  <button
                    type="button"
                    onClick={() => removeOption(index)}
                    aria-label={`Remove option ${index + 1}`}
                    tabIndex={removable ? 0 : -1}
                    className={cn(
                      "flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-all",
                      "hover:bg-destructive/10 hover:text-destructive",
                      // Dimmed rather than hidden: a hover-only control is
                      // unreachable on a touch screen.
                      removable
                        ? "cursor-pointer opacity-50 group-hover/row:opacity-100 group-focus-within/row:opacity-100"
                        : "pointer-events-none opacity-0",
                    )}
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              );
            })}
          </div>

          {/* Sized to its label — a secondary action, not another full-width row.
            The remaining-count lives in the header above. */}
          {options.length < POLL_MAX_OPTIONS && (
            <button
              type="button"
              onClick={addOption}
              className={cn(
                "group/add ml-auto flex h-9 w-fit cursor-pointer items-center gap-2 rounded-lg border border-dashed border-input py-0 pl-1.5 pr-3 transition-colors",
                "hover:border-primary/60 hover:bg-primary/5",
              )}
            >
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-primary/12 text-primary transition-colors group-hover/add:bg-primary group-hover/add:text-primary-foreground [.dark:not(.accent-black)_&]:group-hover/add:text-white">
                <Plus className="h-3.5 w-3.5 stroke-[2.5]" />
              </span>
              <span className="text-[13px] font-medium text-muted-foreground transition-colors group-hover/add:text-primary">
                Add option
              </span>
            </button>
          )}

          {optionsError && (
            <p className="text-xs font-medium text-destructive">
              {optionsError}
            </p>
          )}
        </div>

        <div className="flex items-center justify-between gap-4 rounded-lg border border-border/60 px-3 py-2.5">
          <div className="min-w-0">
            <Label htmlFor="poll-multiple" className="cursor-pointer">
              Allow multiple answers
            </Label>
            <p className="text-[11px] text-muted-foreground">
              People can pick more than one option.
            </p>
          </div>
          <Switch
            id="poll-multiple"
            checked={allowMultiple}
            onCheckedChange={(next) => {
              setAllowMultiple(next);
              clearErrors();
            }}
          />
        </div>

        {/* ── Schedule ── */}
        <div className="space-y-3 rounded-lg border border-border/60 px-3 py-2.5">
          <ToggleRow
            id="poll-schedule-start"
            label="Schedule start"
            hint="Voting opens later. Until then the poll is visible but locked."
            checked={scheduleStart}
            onChange={toggleStart}
          />
          {scheduleStart && (
            <div className="grid grid-cols-2 gap-2">
              <DatePicker
                value={startDay}
                minDate={new Date()}
                maxDate={maxStartDay}
                invalid={!!scheduleError}
                onChange={(d) => {
                  setStartDay(d);
                  clearErrors();
                }}
              />
              <TimePicker
                value={startTime}
                date={startDay}
                invalid={!!scheduleError}
                onChange={(t) => {
                  setStartTime(t);
                  clearErrors();
                }}
              />
            </div>
          )}

          <div className="border-t border-border/50" />

          <ToggleRow
            id="poll-schedule-end"
            label="Set end time"
            hint="The poll closes on its own. At least 5 minutes, at most 30 days."
            checked={scheduleEnd}
            onChange={toggleEnd}
          />
          {scheduleEnd && (
            <div className="grid grid-cols-2 gap-2">
              <DatePicker
                value={endDay}
                minDate={startDay && scheduleStart ? startDay : new Date()}
                invalid={!!scheduleError}
                onChange={(d) => {
                  setEndDay(d);
                  clearErrors();
                }}
              />
              <TimePicker
                value={endTime}
                date={endDay}
                invalid={!!scheduleError}
                onChange={(t) => {
                  setEndTime(t);
                  clearErrors();
                }}
              />
            </div>
          )}
          {(scheduleStart || scheduleEnd) && !scheduleError && (
            <p className="text-[11px] text-muted-foreground">
              {(() => {
                const s = scheduleStart ? combine(startDay, startTime) : null;
                const e = scheduleEnd ? combine(endDay, endTime) : null;
                const fmt = (d: Date) => format(d, "EEE d MMM, h:mm a");
                return [
                  s ? `Opens ${fmt(s)}` : "Opens now",
                  e ? `closes ${fmt(e)}` : "stays open until closed",
                ].join(" · ");
              })()}
            </p>
          )}
          {scheduleError && (
            <p className="text-xs font-medium text-destructive">{scheduleError}</p>
          )}
        </div>

        {isGroup && (
          <>
            {/* ── Audience ── */}
            <div className="space-y-2.5 rounded-lg border border-border/60 px-3 py-2.5">
              <div className="flex items-center justify-between gap-2">
                <Label>Who is it for?</Label>
                <span className="truncate text-[11px] font-medium text-primary">
                  {audienceSummary}
                </span>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {GENDERS.map((g) => (
                  <button
                    key={g.label}
                    type="button"
                    onClick={() => {
                      setGender(g.value);
                      clearErrors();
                    }}
                    className={cn(
                      "cursor-pointer rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                      gender === g.value
                        ? "border-primary bg-primary text-primary-foreground [.dark:not(.accent-black)_&]:text-white"
                        : "border-input text-muted-foreground hover:border-primary/60 hover:text-foreground"
                    )}
                  >
                    {g.label}
                  </button>
                ))}
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium">
                    {gender ? "Plus these people" : "Only these people"}
                  </span>
                  {pickedIds.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setPickedIds([])}
                      className="cursor-pointer text-[11px] font-medium text-muted-foreground hover:text-foreground"
                    >
                      Clear ({pickedIds.length})
                    </button>
                  )}
                </div>
                {pickableMembers.length === 0 ? (
                  <p className="text-[11px] text-muted-foreground">Loading members…</p>
                ) : (
                  <>
                    <div className="relative">
                      <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                      <Input
                        value={memberQuery}
                        onChange={(e) => setMemberQuery(e.target.value)}
                        placeholder="Search members"
                        className="h-8 pl-8 text-sm"
                      />
                    </div>
                    <div className="max-h-48 space-y-0.5 overflow-y-auto">
                      {filteredMembers.map((m) => {
                        const id = Number(m.chatuserId);
                        const checked = pickedIds.includes(id);
                        return (
                          <label
                            key={String(m.chatuserId)}
                            className="flex cursor-pointer items-center gap-2.5 rounded-md px-1.5 py-1.5 hover:bg-accent/60"
                          >
                            <Checkbox
                              checked={checked}
                              onCheckedChange={() => togglePicked(id)}
                            />
                            <UserAvatar src={m.profile} name={m.name} size="sm" />
                            <span className="min-w-0 flex-1 truncate text-sm">{m.name}</span>
                          </label>
                        );
                      })}
                      {filteredMembers.length === 0 && (
                        <p className="py-2 text-center text-[11px] text-muted-foreground">
                          No members match.
                        </p>
                      )}
                    </div>
                  </>
                )}
              </div>
              <p className="text-[11px] text-muted-foreground">
                Everyone else sees the poll but can't vote. Members with no gender
                on file only count if you name them.
              </p>
              {audienceError && (
                <p className="text-xs font-medium text-destructive">{audienceError}</p>
              )}
            </div>

            {/* ── Mandatory ── */}
            <div
              className={cn(
                "rounded-lg border px-3 py-2.5",
                isMandatory ? "border-amber-500/50 bg-amber-500/5" : "border-border/60"
              )}
            >
              <ToggleRow
                id="poll-mandatory"
                label="Mandatory"
                hint="Members must answer. Until they do, they can't mark attendance."
                checked={isMandatory}
                onChange={(next) => {
                  setIsMandatory(next);
                  clearErrors();
                }}
              />
              {isMandatory && (
                <p className="mt-2 flex items-start gap-1.5 text-[11px] text-amber-700 dark:text-amber-400">
                  <AlertCircle className="mt-px h-3 w-3 shrink-0" />
                  Only HR and the super admin can send mandatory polls. Answers can
                  be changed, but not removed.
                </p>
              )}
              {mandatoryError && (
                <p className="mt-2 text-xs font-medium text-destructive">{mandatoryError}</p>
              )}
            </div>
          </>
        )}

        {formError && (
          <p className="text-xs font-medium text-destructive">{formError}</p>
        )}
      </div>

      <SheetFooter className="mt-0 shrink-0 flex-row justify-end border-t border-border/50 px-5 py-3">
        <Button variant="outline" onClick={onDone} disabled={submitting}>
          Cancel
        </Button>
        <Button
          onClick={submit}
          disabled={submitting || isUploading}
          // White label on dark accents; black accent's light-grey button keeps dark text.
          className="[.dark:not(.accent-black)_&]:text-white"
        >
          {(submitting || isUploading) && (
            <Loader2 className="h-4 w-4 animate-spin" />
          )}
          {isUploading
            ? "Uploading…"
            : scheduleStart
              ? "Schedule poll"
              : "Send poll"}
        </Button>
      </SheetFooter>
    </>
  );
}

/** A labelled switch row with a one-line hint. */
function ToggleRow({
  id,
  label,
  hint,
  checked,
  onChange,
}: {
  id: string;
  label: string;
  hint: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0">
        <Label htmlFor={id} className="cursor-pointer">
          {label}
        </Label>
        <p className="text-[11px] text-muted-foreground">{hint}</p>
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
    </div>
  );
}

export default PollComposeDialog;
