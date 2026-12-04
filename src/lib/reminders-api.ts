/**
 * Message reminders — `/chat/reminder/*`.
 *
 * "Remind me" on a message: after N minutes (1 – 43 200) the server pushes a
 * reminder about that message to this user only. The server computes
 * `remindAt = now + minutes`, so a wrong device clock doesn't matter.
 */
import { apiHeader, getData, postData } from "@/lib/api-helper";
import { mintUuid, toResult, type ApiResult } from "@/lib/envelope";
import { parseServerDate } from "@/lib/event-reminders";

/** Allowed delay range for a reminder, in minutes (server-enforced). */
export const REMINDER_MIN_MINUTES = 1;
export const REMINDER_MAX_MINUTES = 43_200; // 30 days

/** Server lifecycle of one reminder; see reminderBucket for how it maps to UI tabs. */
export type ReminderStatus =
  | "PENDING"
  | "PROCESSING"
  | "SENT"
  | "SKIPPED"
  | "FAILED"
  | "CANCELLED";

/** `status` query value for the list endpoint (one per tab). */
export type ReminderFilter = "ALL" | "UPCOMING" | "SENT" | "MISSED" | "CANCELLED";

/** The chat the reminded message lives in. */
export interface ReminderTalk {
  talkId: string;
  talkType: "PRIVATE" | "GROUP" | string;
  isSelfChat: boolean;
  /** The other person (private), yourself (self-chat), null (group). */
  chatuserId: number | null;
  userType: string | null;
  name: string;
  profile: string | null;
}

/** Snapshot of the message a reminder points at. */
export interface ReminderMessage {
  messageId: string;
  messageType: string;
  /** null when deleted; the caption on a media message. */
  messageText: string | null;
  isDeleted: boolean;
  created: string;
  mediaCount: number;
  media: { mediaId: string; mediaPath: string; mediaName: string; mediaType: string } | null;
  sender: {
    chatuserId: number;
    name: string;
    profile: string | null;
    userType: string;
    isMe: boolean;
  };
}

/** One reminder as returned by list/create/cancel and socket frames. */
export interface Reminder {
  messagereminderId: string;
  clientReminderId: string | null;
  status: ReminderStatus;
  reason: string | null;
  /** Show verbatim. */
  reasonMessage: string | null;
  minutes: number;
  remindAt: string;
  createdAt: string;
  sentAt: string | null;
  cancelledAt: string | null;
  talk: ReminderTalk;
  message: ReminderMessage;
}

/** Per-tab badge counts sent with every list page. */
export interface ReminderCounts {
  upcoming: number;
  sent: number;
  missed: number;
  cancelled: number;
  all: number;
}

/** One page of chat/reminder/list (offset pagination). */
export interface ReminderPage {
  reminders: Reminder[];
  total: number;
  counts: ReminderCounts;
  limit: number;
  offset: number;
}

/** Socket payload for `messageReminderUpdated` / `messageReminderDue`. */
export interface ReminderFrame {
  messagereminderId: string;
  reminder: Reminder;
}

// Plain JSON headers, no payload encryption.
const json = () => apiHeader(false, 0);

/**
 * POST chat/reminder/create — returns the reminder plus `isDuplicate` when the
 * same clientReminderId was already used (safe retry).
 */
export async function createReminder(input: {
  messageId: string;
  minutes: number;
  clientReminderId: string;
}): Promise<ApiResult<{ reminder: Reminder; isDuplicate: boolean }>> {
  const res = await postData("chat/reminder/create", input, json());
  return toResult(res);
}

/** GET chat/reminder/list — one page for a tab (default ALL, 50), optionally for one talk. */
export async function fetchReminders(params: {
  status?: ReminderFilter;
  talkId?: string;
  limit?: number;
  offset?: number;
}): Promise<ApiResult<ReminderPage>> {
  const query: Record<string, unknown> = {
    status: params.status ?? "ALL",
    limit: params.limit ?? 50,
    offset: params.offset ?? 0,
  };
  if (params.talkId) query.talkId = params.talkId;
  const res = await getData("chat/reminder/list", query, json());
  const result = toResult<ReminderPage>(res);
  if (result.ok) {
    const d = result.data || ({} as ReminderPage);
    result.data = {
      ...d,
      reminders: Array.isArray(d.reminders) ? d.reminders : [],
      total: d.total ?? 0,
      counts: d.counts || { upcoming: 0, sent: 0, missed: 0, cancelled: 0, all: 0 },
    };
  }
  return result;
}

/** POST chat/reminder/cancel — returns the now-CANCELLED reminder. */
export async function cancelReminder(
  messagereminderId: string
): Promise<ApiResult<{ reminder: Reminder }>> {
  const res = await postData("chat/reminder/cancel", { messagereminderId }, json());
  return toResult(res);
}

/** Idempotency key for createReminder — mint once per user action, reuse on retry. */
export const mintClientReminderId = mintUuid;

// ── Helpers ─────────────────────────────────────────────────────────

/** Which list tab a reminder belongs to. */
export function reminderBucket(r: Pick<Reminder, "status">): Exclude<ReminderFilter, "ALL"> {
  switch (r.status) {
    case "PENDING":
    case "PROCESSING":
      return "UPCOMING";
    case "SENT":
      return "SENT";
    case "CANCELLED":
      return "CANCELLED";
    default:
      return "MISSED"; // SKIPPED, FAILED
  }
}

/** Minutes from now until `date`, rounded up, clamped to the allowed range. */
export function minutesUntil(date: Date, now: Date = new Date()): number {
  const mins = Math.ceil((date.getTime() - now.getTime()) / 60_000);
  return Math.min(REMINDER_MAX_MINUTES, Math.max(REMINDER_MIN_MINUTES, mins));
}

/** Error text for a custom reminder time, or null when it's allowed. */
export function reminderTimeError(when: Date | null, now: Date = new Date()): string | null {
  if (!when) return "Pick a date and time.";
  const mins = Math.ceil((when.getTime() - now.getTime()) / 60_000);
  if (mins < REMINDER_MIN_MINUTES) return "Pick a time in the future.";
  if (mins > REMINDER_MAX_MINUTES) return "Reminders can be at most 30 days ahead.";
  return null;
}

/** Tomorrow at the given local time (default 9:15 AM). */
export function tomorrowAt(hours = 9, minutes = 15, now: Date = new Date()): Date {
  const d = new Date(now);
  d.setDate(d.getDate() + 1);
  d.setHours(hours, minutes, 0, 0);
  return d;
}

/** "Today, 3:40 PM" · "Tomorrow, 9:00 AM" · "Mon 1 Dec, 9:00 AM". */
export function friendlyDateTime(d: Date, now: Date = new Date()): string {
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }).toUpperCase();
  const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((startOf(d) - startOf(now)) / 86_400_000);
  if (days === 0) return `Today, ${time}`;
  if (days === 1) return `Tomorrow, ${time}`;
  const sameYear = d.getFullYear() === now.getFullYear();
  const day = d.toLocaleDateString([], {
    weekday: "short",
    day: "numeric",
    month: "short",
    ...(sameYear ? {} : { year: "numeric" }),
  });
  return `${day}, ${time}`;
}

/** "in 4 min" · "in 2 h 5 min" · "in 3 days". */
export function formatIn(iso: string, now: Date = new Date()): string {
  const d = parseServerDate(iso);
  if (!d) return "";
  const mins = Math.round((d.getTime() - now.getTime()) / 60_000);
  if (mins <= 0) return "now";
  if (mins < 60) return `in ${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h < 24) return m ? `in ${h} h ${m} min` : `in ${h} h`;
  const days = Math.round(h / 24);
  return `in ${days} day${days === 1 ? "" : "s"}`;
}

/** A preview of the message the reminder points at. */
export function reminderPreview(m: ReminderMessage | null | undefined): string {
  if (!m) return "";
  if (m.isDeleted) return "This message was deleted";
  const text = (m.messageText || "").trim();
  if (text) return text;
  const n = m.mediaCount || 0;
  const type = String(m.messageType || "").toLowerCase();
  if (n > 1) return `${n} ${type === "image" ? "photos" : "attachments"}`;
  if (n === 1) {
    return type === "image" ? "Photo" : type === "video" ? "Video" : type === "audio" ? "Audio" : "Document";
  }
  return "Message";
}
