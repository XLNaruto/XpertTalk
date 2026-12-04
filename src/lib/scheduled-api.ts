/**
 * Scheduled messages — `/chat/schedule/*`.
 *
 * At `scheduledAt` the server writes one ordinary message into each picked
 * chat (existing talks and/or people). Editable/cancellable only while
 * `canEdit` (PENDING and still ahead).
 */
import { apiHeader, getData, postData } from "@/lib/api-helper";
import { mintUuid, toResult, type ApiResult } from "@/lib/envelope";
import { parseServerDate } from "@/lib/event-reminders";

/** Client-side limits mirroring the server's validation. */
export const SCHEDULE_MAX_TARGETS = 50;
export const SCHEDULE_MAX_ATTACHMENTS = 10;
export const SCHEDULE_TEXT_MAX = 5000;
/** At least this far ahead when saved. */
export const SCHEDULE_MIN_AHEAD_MS = 60_000;
export const SCHEDULE_MAX_AHEAD_DAYS = 365;

/** Overall status; PARTIAL = sent to some targets but not all. */
export type ScheduledStatus =
  | "PENDING"
  | "PROCESSING"
  | "SENT"
  | "PARTIAL"
  | "FAILED"
  | "CANCELLED";

export type ScheduledFilter = "UPCOMING" | "SENT" | "FAILED" | "CANCELLED" | "ALL";

export interface ScheduledMediaItem {
  mediaId: string;
  mediaPath: string;
  mediaName: string;
  mediaType: string;
  position: number;
}

/** One destination: an existing chat (TALK) or a person (USER) with its own send status. */
export interface ScheduledTarget {
  scheduledmessagetargetId: string;
  targetType: "TALK" | "USER";
  /** `null` for a USER target until it's sent. */
  talkId: string | null;
  talkType: "PRIVATE" | "GROUP" | string;
  isSelfChat: boolean;
  chatuserId: number | null;
  userType: string | null;
  name: string;
  profile: string | null;
  status: "PENDING" | "SENT" | "SKIPPED" | "FAILED";
  reason: string | null;
  reasonMessage: string | null;
  messageId: string | null;
}

/** A scheduled message with all its targets and send counters. */
export interface ScheduledMessage {
  scheduledmessageId: string;
  clientScheduleId: string;
  messageText: string;
  messageType: string;
  mediaItems: ScheduledMediaItem[];
  scheduledAt: string;
  status: ScheduledStatus;
  canEdit: boolean;
  targetCount: number;
  sentCount: number;
  skippedCount: number;
  failedCount: number;
  targets: ScheduledTarget[];
  createdAt: string;
  updatedAt: string;
  sentAt: string | null;
  cancelledAt: string | null;
}

/** One page of chat/schedule/list. */
export interface ScheduledPage {
  status: ScheduledFilter;
  scheduledMessages: ScheduledMessage[];
  total: number;
  limit: number;
  offset: number;
}

/** Socket payload pushed when a scheduled message changes. */
export interface ScheduledFrame {
  scheduledmessageId: string;
  scheduledMessage: ScheduledMessage;
}

/** Fields for create/update; media must already be uploaded (send their ids). */
export interface ScheduleInput {
  messageText: string;
  mediaIds: string[];
  /** ISO instant with offset or Z. */
  scheduledAt: string;
  talkIds: string[];
  chatuserIds: number[];
}

// Plain JSON headers, no payload encryption.
const json = () => apiHeader(false, 0);

// Guarantee arrays so the UI never has to null-check mediaItems/targets.
function normalise(m: ScheduledMessage): ScheduledMessage {
  return { ...m, mediaItems: m.mediaItems || [], targets: m.targets || [] };
}

// Apply `normalise` to a single-message result.
function withMessage(result: ApiResult<ScheduledMessage>): ApiResult<ScheduledMessage> {
  if (result.ok && result.data) result.data = normalise(result.data);
  return result;
}

// POST chat/schedule/create — returns the created ScheduledMessage.
/** Idempotent: the same `clientScheduleId` returns the existing one. */
export async function createScheduled(
  input: ScheduleInput & { clientScheduleId: string }
): Promise<ApiResult<ScheduledMessage>> {
  const res = await postData("chat/schedule/create", input, json());
  return withMessage(toResult(res));
}

// POST chat/schedule/update — only allowed while `canEdit`; returns the updated message.
/** Every sent field replaces the old value; targets replace the whole selection. */
export async function updateScheduled(
  input: Partial<ScheduleInput> & { scheduledmessageId: string }
): Promise<ApiResult<ScheduledMessage>> {
  const res = await postData("chat/schedule/update", input, json());
  return withMessage(toResult(res));
}

/** POST chat/schedule/cancel — returns the CANCELLED message. */
export async function cancelScheduled(
  scheduledmessageId: string
): Promise<ApiResult<ScheduledMessage>> {
  const res = await postData("chat/schedule/cancel", { scheduledmessageId }, json());
  return withMessage(toResult(res));
}

/** GET chat/schedule/list — one page for a tab (default UPCOMING, 50 per page). */
export async function fetchScheduled(params: {
  status?: ScheduledFilter;
  limit?: number;
  offset?: number;
}): Promise<ApiResult<ScheduledPage>> {
  const res = await getData(
    "chat/schedule/list",
    { status: params.status ?? "UPCOMING", limit: params.limit ?? 50, offset: params.offset ?? 0 },
    json()
  );
  const result = toResult<ScheduledPage>(res);
  if (result.ok) {
    const d = result.data || ({} as ScheduledPage);
    result.data = {
      ...d,
      scheduledMessages: (Array.isArray(d.scheduledMessages) ? d.scheduledMessages : []).map(normalise),
      total: d.total ?? 0,
    };
  }
  return result;
}

/** GET chat/schedule/detail — one scheduled message with per-target results. */
export async function fetchScheduledDetail(
  scheduledmessageId: string
): Promise<ApiResult<ScheduledMessage>> {
  const res = await getData("chat/schedule/detail", { scheduledmessageId }, json());
  return withMessage(toResult(res));
}

/** Idempotency key for createScheduled — mint once per compose, reuse on retry. */
export const mintClientScheduleId = mintUuid;

// ── Helpers ─────────────────────────────────────────────────────────

/** Which list tab a scheduled message belongs to (PARTIAL counts as SENT). */
export function scheduledBucket(m: Pick<ScheduledMessage, "status">): Exclude<ScheduledFilter, "ALL"> {
  switch (m.status) {
    case "PENDING":
    case "PROCESSING":
      return "UPCOMING";
    case "SENT":
    case "PARTIAL":
      return "SENT";
    case "FAILED":
      return "FAILED";
    default:
      return "CANCELLED";
  }
}

/** One-line preview: the text, or a media description when there's none. */
export function scheduledPreview(m: Pick<ScheduledMessage, "messageText" | "mediaItems" | "messageType">): string {
  const text = (m.messageText || "").trim();
  if (text) return text;
  const n = m.mediaItems?.length || 0;
  if (n > 1) return `${n} attachments`;
  if (n === 1) {
    const t = String(m.mediaItems[0]?.mediaType || m.messageType || "").toUpperCase();
    return t === "IMAGE" ? "Photo" : t === "VIDEO" ? "Video" : t === "AUDIO" ? "Audio" : "Document";
  }
  return "";
}

/** "Asha P", "Asha P and Ravi", "Asha P, Ravi and 3 more". */
export function targetsSummary(targets: ScheduledTarget[]): string {
  const names = targets.map((t) => (t.isSelfChat ? "You" : t.name || "Unknown"));
  if (names.length <= 1) return names[0] || "";
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names[0]}, ${names[1]} and ${names.length - 2} more`;
}

/** Error text for a chosen send time, or null when it's allowed. */
export function scheduleTimeError(when: Date | null, now: Date = new Date()): string | null {
  if (!when) return "Pick a date and time.";
  const ahead = when.getTime() - now.getTime();
  if (ahead < SCHEDULE_MIN_AHEAD_MS) return "Pick a time at least 1 minute from now.";
  if (ahead > SCHEDULE_MAX_AHEAD_DAYS * 86_400_000) return "You can schedule at most 1 year ahead.";
  return null;
}

/** Parsed `scheduledAt`, or null when missing/invalid. */
export function scheduledDate(m: Pick<ScheduledMessage, "scheduledAt">): Date | null {
  return parseServerDate(m.scheduledAt);
}
