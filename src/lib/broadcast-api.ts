/**
 * Broadcast lists API — transport layer for `/chat/broadcast/*`.
 *
 * Contract notes that shape this file (see BROADCAST_WEB_FRONTEND_IMPL.md):
 *  - every business outcome is HTTP 200; `body.status` carries the real one;
 *  - 404/409/422 inside the envelope are never a logout — only 401 is, and
 *    api-helper already handles that before we see the response;
 *  - a FAILED send answers envelope 422 *with* `data` — it must be kept;
 *  - `body.status` (200/422/…) and `data.status` (SENT/PARTIAL/…) are
 *    different fields and must never be conflated;
 *  - unlike the rest of chat, these responses carry real JSON `null`s.
 */
import { apiHeader, getData, postData } from "@/lib/api-helper";
import { parseServerDate } from "@/lib/event-reminders";
import { formatDayTime } from "@/lib/message-formatters";
import type { Socket } from "socket.io-client";
import { getBroadcastTalkSocket } from "@/hooks/use-broadcast-socket";

// ── Limits (mirrored from the server) ───────────────────────────────

export const LIST_NAME_MAX = 200;
export const MAX_MEMBERS = 256;
/** Create needs this many people; a removal can't go below it. */
export const MIN_MEMBERS = 2;
export const MAX_ATTACHMENTS = 10;
export const MESSAGE_TEXT_MAX = 5000;

// ── Models ──────────────────────────────────────────────────────────

/** Overall outcome of one broadcast (PENDING = still fanning out). */
export type BroadcastStatus = "SENT" | "PARTIAL" | "FAILED" | "PENDING";
/** Outcome for a single recipient. */
export type DeliveryStatus = "SENT" | "SKIPPED" | "FAILED" | "PENDING";
/** Report filter. `READ` is a subset of `SENT` — those rows still say SENT. */
export type ReportFilter = DeliveryStatus | "READ";
export type BroadcastMessageType = "TEXT" | "IMAGE" | "VIDEO" | "AUDIO" | "DOCUMENT";
/** Why a person was skipped on send or on add/remove; see REASON_COPY for UI text. */
export type SkipReason =
  | "ACCOUNT_INACTIVE"
  | "ACCOUNT_DELETED"
  | "WRITE_FAILED"
  | "NOT_VISIBLE"
  | "ALREADY_MEMBER"
  | "NOT_MEMBER";

export interface Pagination {
  total: number;
  hasMore: boolean;
}

/** Offset-paginated list response shape used by every list endpoint here. */
export interface Paged<T> {
  list: T[];
  pagination: Pagination;
}

/** The counters every broadcast summary carries. */
export interface BroadcastCounts {
  recipientCount: number;
  sentCount: number;
  skippedCount: number;
  failedCount: number;
}

/** Most recent send on a list, shown as the row's preview. */
export interface LastBroadcast extends BroadcastCounts {
  broadcastId: string;
  messageText: string;
  messageType: BroadcastMessageType | string;
  mediaCount: number;
  status: BroadcastStatus;
  created: string;
}

/** A row on the broadcast-lists screen. */
export interface BroadcastListSummary {
  broadcastlistId: string;
  /** `null` for an unnamed list. Only for prefilling the rename field. */
  name: string | null;
  /** Always the title — the name, or the first members ("Asha, Ravi and 4 more"). */
  displayName: string;
  memberCount: number;
  maxMembers: number;
  lastBroadcast: LastBroadcast | null;
  created: string;
}

/** A list member; `isDeliverable` false means sends will skip them (see `reason`). */
export interface BroadcastMember {
  /** An integer here — unlike events, which send it as a string. */
  chatuserId: number;
  /** Display only; never needed on a write. */
  userType: string;
  name: string;
  profile: string | null;
  inList: boolean;
  isDeliverable: boolean;
  reason: SkipReason | string | null;
}

/** A person a create/add/remove call could not apply, with why. */
export interface SkippedMember {
  chatuserId: number;
  reason: SkipReason | string;
}

/** One list with (a page of) its members. */
export interface BroadcastListDetail {
  broadcastlistId: string;
  name: string | null;
  displayName: string;
  memberCount: number;
  maxMembers: number;
  created: string;
  members: BroadcastMember[];
  pagination: Pagination;
}

/** Create response: the new list plus anyone who couldn't be added. */
export interface CreatedList extends BroadcastListDetail {
  skipped: SkippedMember[];
}

/** A person in the recipient picker. */
export interface Candidate {
  chatuserId: number;
  userType: string;
  name: string;
  profile: string | null;
  inList: boolean;
}

export interface CandidatePage extends Paged<Candidate> {
  /** `null` when picking for a list that doesn't exist yet. */
  listState: { remaining: number } | null;
}

export interface BroadcastMediaItem {
  mediaId: string;
  mediaPath: string;
  mediaName: string;
  mediaType: string;
  position: number;
}

/** Per-recipient result of a send; `talkId`/`messageId` point at their copy. */
export interface Delivery {
  recipientChatuserId: number;
  recipientType: string;
  name: string;
  profile: string | null;
  talkId: string | null;
  messageId: string | null;
  status: DeliveryStatus;
  reason: SkipReason | string | null;
  reasonMessage: string | null;
}

/** A report row adds read/deleted state to a delivery. */
export interface ReportRow extends Delivery {
  isRead: boolean;
  isDeleted: boolean;
}

/** `sendBroadcast` ack payload: the broadcast with every delivery. */
export interface SendResult extends BroadcastCounts {
  broadcastId: string;
  broadcastlistId: string;
  listName: string;
  messageText: string;
  messageType: BroadcastMessageType | string;
  mediaItems: BroadcastMediaItem[];
  mediaCount: number;
  status: BroadcastStatus;
  created: string;
  deliveries: Delivery[];
}

/** One past broadcast in the History view. */
export interface HistoryRow extends BroadcastCounts {
  broadcastId: string;
  /** `null` once the list has been deleted. */
  broadcastlistId: string | null;
  /** The name at send time — never re-derive it from the live list. */
  listName: string;
  listDeleted: boolean;
  messageText: string;
  messageType: BroadcastMessageType | string;
  mediaItems: BroadcastMediaItem[];
  mediaCount: number;
  readCount: number;
  status: BroadcastStatus;
  created: string;
}

/** Detail/report response: the broadcast plus a page of recipient rows. */
export interface BroadcastReport extends Paged<ReportRow> {
  broadcast: HistoryRow;
}

/** Socket frame for `broadcastProgress` / `broadcastComplete` on `/contact`. */
export interface BroadcastProgressFrame extends BroadcastCounts {
  broadcastId: string;
  broadcastlistId: string;
  status: BroadcastStatus;
}

/** `broadcastListUpdated` — create, rename, member add/remove. */
export interface BroadcastListUpdatedFrame {
  broadcastlistId: string;
  list: BroadcastListSummary;
}

/** `broadcastListDeleted`. */
export interface BroadcastListDeletedFrame {
  broadcastlistId: string;
}

/** `broadcastSent` — after every finished send, on every tab and device. */
export interface BroadcastSentFrame {
  broadcastlistId: string;
  broadcast: HistoryRow;
}

/** `broadcastRead` — one recipient read their copy. Fires once per copy. */
export interface BroadcastReadFrame {
  broadcastId: string;
  broadcastlistId: string;
  /** The new total — replace, never increment. */
  readCount: number;
  chatuserId: number;
  name: string;
  profile: string | null;
}

/** Payload emitted with `sendBroadcast`; attachments must be uploaded first. */
export interface SendInput {
  clientBroadcastId: string;
  broadcastlistId: string;
  messageText: string;
  mediaItems: { mediaId: string }[];
}

// ── Result envelope ─────────────────────────────────────────────────

export interface ApiOk<T> {
  ok: true;
  data: T;
  message: string;
}

export interface ApiFail<T = unknown> {
  ok: false;
  /**
   * `rejected` — the server answered 404/409/422 inside the envelope. Show
   * `message`; never retry on the user's behalf.
   * `transport` — HTTP 5xx or a network fault. The request may or may not
   * have landed, so a send must be retried with the SAME clientBroadcastId.
   */
  kind: "rejected" | "transport";
  status: number | null;
  message: string;
  /** Only a FAILED send fills this — its per-person reasons live here. */
  data?: T;
}

export type ApiResult<T> = ApiOk<T> | ApiFail<T>;

const TRANSPORT_MESSAGE = "Couldn't reach the server. Please try again.";

interface RawResponse {
  status?: number | string;
  data?: {
    status?: number | string;
    success?: boolean;
    message?: string;
    data?: unknown;
  };
}

// Envelope → ApiResult; unlike lib/envelope.ts it keeps `data` on a rejection (FAILED send).
function toResult<T>(response: RawResponse | undefined): ApiResult<T> {
  // api-helper returns undefined for network faults, HTTP 5xx, and the 401
  // it already turned into a logout.
  if (!response || String(response.status) !== "200") {
    return { ok: false, kind: "transport", status: null, message: TRANSPORT_MESSAGE };
  }

  const body = response.data;
  const status = Number(body?.status);

  if (status === 200) {
    return { ok: true, data: body?.data as T, message: String(body?.message || "") };
  }

  const data = body?.data;
  return {
    ok: false,
    kind: "rejected",
    status: Number.isFinite(status) ? status : null,
    message: String(body?.message || "Something went wrong."),
    // Keep `data` only when there is something in it (a FAILED send).
    ...(data && typeof data === "object" && Object.keys(data).length > 0
      ? { data: data as T }
      : {}),
  };
}

/** Coerce a paged payload so a missing array never crashes a render. */
function normalisePaged<T, P extends Paged<T>>(result: ApiResult<P>): ApiResult<P> {
  if (!result.ok) return result;
  const data = (result.data || {}) as P;
  return {
    ...result,
    data: {
      ...data,
      list: Array.isArray(data.list) ? data.list : [],
      pagination: data.pagination || { total: 0, hasMore: false },
    },
  };
}

// Plain JSON headers, no payload encryption.
const json = () => apiHeader(false, 0);

// ── Lists ───────────────────────────────────────────────────────────

// GET chat/broadcast/list — a page of the user's lists.
/** Newest activity first — the server sorts, render in the order received. */
export async function fetchBroadcastLists(
  limit = 50,
  offset = 0
): Promise<ApiResult<Paged<BroadcastListSummary>>> {
  const res = await getData("chat/broadcast/list", { limit, offset }, json());
  return normalisePaged(toResult<Paged<BroadcastListSummary>>(res));
}

// POST chat/broadcast/list/create — returns the new list and any skipped people.
/** `name` is optional — empty creates an unnamed list. Needs ≥ 2 people. */
export async function createBroadcastList(
  name: string,
  chatuserIds: number[]
): Promise<ApiResult<CreatedList>> {
  const res = await postData(
    "chat/broadcast/list/create",
    {
      name: name.trim() || null,
      members: chatuserIds.map((chatuserId) => ({ chatuserId })),
    },
    json()
  );
  const result = toResult<CreatedList>(res);
  if (result.ok) {
    result.data = {
      ...result.data,
      members: result.data?.members || [],
      skipped: result.data?.skipped || [],
    };
  }
  return result;
}

// POST chat/broadcast/list/update — rename; returns no data.
/** An empty name clears it — the list goes back to its member displayName. */
export async function renameBroadcastList(
  broadcastlistId: string,
  name: string
): Promise<ApiResult<Record<string, never>>> {
  const res = await postData(
    "chat/broadcast/list/update",
    { broadcastlistId, name: name.trim() || null },
    json()
  );
  return toResult(res);
}

// POST chat/broadcast/list/delete — returns no data.
/** Soft and idempotent. The list's past broadcasts stay in history. */
export async function deleteBroadcastList(
  broadcastlistId: string
): Promise<ApiResult<Record<string, never>>> {
  const res = await postData("chat/broadcast/list/delete", { broadcastlistId }, json());
  return toResult(res);
}

/** POST chat/broadcast/list/detail — one list with its members, optionally filtered by `term`. */
export async function fetchBroadcastListDetail(
  broadcastlistId: string,
  term = "",
  limit = MAX_MEMBERS,
  offset = 0
): Promise<ApiResult<BroadcastListDetail>> {
  const res = await postData(
    "chat/broadcast/list/detail",
    { broadcastlistId, term, limit, offset },
    json()
  );
  const result = toResult<BroadcastListDetail>(res);
  if (result.ok) {
    result.data = {
      ...result.data,
      members: result.data?.members || [],
      pagination: result.data?.pagination || { total: 0, hasMore: false },
    };
  }
  return result;
}

/** POST chat/broadcast/list/member/add — returns how many were added, new count and skips. */
export async function addBroadcastMembers(
  broadcastlistId: string,
  chatuserIds: number[]
): Promise<ApiResult<{ added: number; memberCount: number; skipped: SkippedMember[] }>> {
  const res = await postData(
    "chat/broadcast/list/member/add",
    { broadcastlistId, members: chatuserIds.map((chatuserId) => ({ chatuserId })) },
    json()
  );
  return toResult(res);
}

/** POST chat/broadcast/list/member/remove — returns how many were removed, new count and skips. */
export async function removeBroadcastMembers(
  broadcastlistId: string,
  chatuserIds: number[]
): Promise<ApiResult<{ removed: number; memberCount: number; skipped: SkippedMember[] }>> {
  const res = await postData(
    "chat/broadcast/list/member/remove",
    { broadcastlistId, members: chatuserIds.map((chatuserId) => ({ chatuserId })) },
    json()
  );
  return toResult(res);
}

// POST chat/broadcast/list/member/list — searchable page of people to pick.
/**
 * Recipient picker. Leave out `broadcastlistId` on the create screen: `inList`
 * is then always false and `listState` is null.
 */
export async function fetchBroadcastCandidates(params: {
  broadcastlistId?: string;
  term?: string;
  limit?: number;
  offset?: number;
}): Promise<ApiResult<CandidatePage>> {
  const body: Record<string, unknown> = {
    term: params.term || "",
    limit: params.limit ?? 25,
    offset: params.offset ?? 0,
  };
  if (params.broadcastlistId) body.broadcastlistId = params.broadcastlistId;
  const res = await postData("chat/broadcast/list/member/list", body, json());
  const result = normalisePaged(toResult<CandidatePage>(res));
  if (result.ok) result.data.listState = result.data.listState ?? null;
  return result;
}

// ── Sending ─────────────────────────────────────────────────────────

/** How long to wait for the `sendBroadcast` ack. */
const SEND_ACK_TIMEOUT_MS = 15_000;
/** A disconnected socket gets this long to come back before we give up on it. */
const RECONNECT_WAIT_MS = 10_000;

/** Resolves true once `socket` is connected, false if it isn't within `ms`. */
function waitForConnect(socket: Socket, ms: number): Promise<boolean> {
  if (socket.connected) return Promise.resolve(true);
  return new Promise((resolve) => {
    const done = (ok: boolean) => {
      clearTimeout(timer);
      socket.off("connect", onConnect);
      resolve(ok);
    };
    const onConnect = () => done(true);
    const timer = setTimeout(() => done(false), ms);
    socket.on("connect", onConnect);
  });
}

// Returned when we can't tell whether a send landed — caller retries with the same id.
const UNCONFIRMED: ApiFail<SendResult> = {
  ok: false,
  kind: "transport",
  status: null,
  message: TRANSPORT_MESSAGE,
};

/**
 * Sends over the `/talk` socket (`sendBroadcast`) — the broadcast screen keeps
 * one open on the self-chat (see use-broadcast-socket). There is no REST send.
 *
 * The ack is the REST envelope: branch on `ack.status`, never treat it as a
 * logout. On SENT / PARTIAL / PENDING it is 200. On FAILED it is 422 with the
 * same `data` — the caller reads it off `result.data` of the failure.
 *
 * No ack (timeout / disconnect) or a 500 → `transport`: it may have landed, so
 * the caller must retry with the SAME `clientBroadcastId`, which the server
 * answers with the recorded result instead of sending again.
 */
export async function sendBroadcast(input: SendInput): Promise<ApiResult<SendResult>> {
  const socket = getBroadcastTalkSocket();
  if (!socket || !(await waitForConnect(socket, RECONNECT_WAIT_MS))) return UNCONFIRMED;

  const ack = await new Promise<RawResponse["data"] | undefined>((resolve) => {
    socket
      .timeout(SEND_ACK_TIMEOUT_MS)
      .emit("sendBroadcast", input, (err: unknown, res: RawResponse["data"]) => {
        resolve(err ? undefined : res);
      });
  });
  if (!ack || Number(ack.status) >= 500) return UNCONFIRMED;

  const result = toResult<SendResult>({ status: 200, data: ack });
  if (result.data) {
    result.data = {
      ...result.data,
      deliveries: result.data.deliveries || [],
      mediaItems: result.data.mediaItems || [],
    };
  }
  return result;
}

// POST chat/media/upload (multipart).
/**
 * Upload ONE file through the ordinary chat endpoint. One file per request so
 * an oversized file fails only itself. Returns the mediaId, or an error
 * message to show on that attachment.
 */
export async function uploadBroadcastFile(
  file: File,
  type: string
): Promise<{ ok: true; mediaId: string } | { ok: false; message: string }> {
  const form = new FormData();
  form.append("media", file);
  form.append("name", file.name);
  form.append("type", type);
  const res = await postData("chat/media/upload", form, apiHeader(true, 0));
  const result = toResult<{ mediaId?: string; mediaIds?: string[] }>(res);
  if (!result.ok) {
    return { ok: false, message: result.kind === "rejected" ? result.message : "Upload failed" };
  }
  const data = result.data || {};
  const mediaId =
    (Array.isArray(data.mediaIds) && data.mediaIds[0]) || data.mediaId || "";
  if (!mediaId) return { ok: false, message: "Upload failed" };
  return { ok: true, mediaId };
}

// ── History & report ────────────────────────────────────────────────

/** GET chat/broadcast/history — newest-first sent broadcasts, all lists or one list. */
export async function fetchBroadcastHistory(params: {
  broadcastlistId?: string;
  limit?: number;
  offset?: number;
}): Promise<ApiResult<Paged<HistoryRow>>> {
  const query: Record<string, unknown> = {
    limit: params.limit ?? 50,
    offset: params.offset ?? 0,
  };
  if (params.broadcastlistId) query.broadcastlistId = params.broadcastlistId;
  const res = await getData("chat/broadcast/history", query, json());
  return normalisePaged(toResult<Paged<HistoryRow>>(res));
}

// GET chat/broadcast/detail — the broadcast plus recipient rows, filterable by status.
/** The authoritative state of one broadcast — also the PENDING fallback. */
export async function fetchBroadcastReport(params: {
  broadcastId: string;
  status?: ReportFilter;
  limit?: number;
  offset?: number;
}): Promise<ApiResult<BroadcastReport>> {
  const query: Record<string, unknown> = {
    broadcastId: params.broadcastId,
    limit: params.limit ?? 50,
    offset: params.offset ?? 0,
  };
  if (params.status) query.status = params.status;
  const res = await getData("chat/broadcast/detail", query, json());
  return normalisePaged(toResult<BroadcastReport>(res));
}

// ── Helpers ─────────────────────────────────────────────────────────

/** A list's title. Never blank, never "null". */
export function listTitle(l?: { displayName?: string | null; name?: string | null } | null): string {
  return (l?.displayName || l?.name || "").trim() || "Broadcast list";
}

/** The lists-screen row for a list we only have the detail of (e.g. just created). */
export function summaryFromDetail(
  d: BroadcastListDetail,
  lastBroadcast: LastBroadcast | null = null
): BroadcastListSummary {
  return {
    broadcastlistId: d.broadcastlistId,
    name: d.name ?? null,
    displayName: d.displayName,
    memberCount: d.memberCount,
    maxMembers: d.maxMembers,
    lastBroadcast,
    created: d.created,
  };
}

/** A History row reduced to a list's `lastBroadcast`. */
export function lastBroadcastFromRow(r: HistoryRow): LastBroadcast {
  return {
    broadcastId: r.broadcastId,
    messageText: r.messageText,
    messageType: r.messageType,
    mediaCount: r.mediaCount,
    recipientCount: r.recipientCount,
    sentCount: r.sentCount,
    skippedCount: r.skippedCount,
    failedCount: r.failedCount,
    status: r.status,
    created: r.created,
  };
}

/** A send response as a History row — so a send needs no history refetch. */
export function historyRowFromSend(r: SendResult): HistoryRow {
  return {
    broadcastId: r.broadcastId,
    broadcastlistId: r.broadcastlistId,
    listName: r.listName,
    listDeleted: false,
    messageText: r.messageText,
    messageType: r.messageType,
    mediaItems: r.mediaItems || [],
    mediaCount: r.mediaCount,
    recipientCount: r.recipientCount,
    sentCount: r.sentCount,
    skippedCount: r.skippedCount,
    failedCount: r.failedCount,
    readCount: 0,
    status: r.status,
    created: r.created,
  };
}

/**
 * Insert or replace one broadcast in a newest-first History, de-duplicated by
 * `broadcastId`. The send response and the `broadcastSent` frame can arrive in
 * either order, so a PENDING copy never overwrites a finished one, and a read
 * count never goes backwards.
 */
export function mergeHistoryRow(rows: HistoryRow[], row: HistoryRow): HistoryRow[] {
  const i = rows.findIndex((r) => r.broadcastId === row.broadcastId);
  if (i === -1) return [row, ...rows];
  const old = rows[i];
  if (row.status === "PENDING" && old.status !== "PENDING") return rows;
  const next = [...rows];
  next[i] = { ...row, readCount: Math.max(row.readCount || 0, old.readCount || 0) };
  return next;
}

/** Server order (§4.1): last broadcast time, else creation time; newest first. */
export function sortLists(lists: BroadcastListSummary[]): BroadcastListSummary[] {
  const key = (l: BroadcastListSummary) =>
    parseServerDate(l.lastBroadcast?.created || l.created)?.getTime() ?? 0;
  return [...lists].sort((a, b) => key(b) - key(a));
}

/** One per compose; reused on every retry of that compose. ≤ 64 chars. */
export function mintClientBroadcastId(): string {
  const random = Math.random().toString(36).slice(2, 10);
  return `bcast_${Date.now()}_${random}`;
}

// Fallback UI text per skip reason, used only when the server sends no reasonMessage.
const REASON_COPY: Record<string, string> = {
  ACCOUNT_INACTIVE: "Account deactivated",
  ACCOUNT_DELETED: "Account deleted",
  WRITE_FAILED: "Couldn't deliver — try again",
  NOT_VISIBLE: "Can't be added",
  ALREADY_MEMBER: "Already on the list",
  NOT_MEMBER: "Not on the list",
};

/** Prefer the server's own copy; fall back to the table only when it's null. */
export function reasonText(reason?: string | null, reasonMessage?: string | null): string {
  if (reasonMessage) return reasonMessage;
  if (!reason) return "";
  return REASON_COPY[reason] || "Not delivered";
}

// Media labels for one attachment vs. a count of them.
const MEDIA_SINGULAR: Record<string, string> = {
  IMAGE: "Photo",
  VIDEO: "Video",
  AUDIO: "Audio",
  DOCUMENT: "Document",
};
const MEDIA_PLURAL: Record<string, string> = {
  IMAGE: "photos",
  VIDEO: "videos",
  AUDIO: "audio files",
  DOCUMENT: "documents",
};

/** The text, or — for an uncaptioned send — a media label like "3 photos". */
export function broadcastPreview(b: {
  messageText?: string | null;
  messageType?: string | null;
  mediaCount?: number | null;
}): string {
  const text = (b.messageText || "").trim();
  if (text) return text;
  const type = String(b.messageType || "").toUpperCase();
  const count = b.mediaCount || 0;
  if (count > 1) return `${count} ${MEDIA_PLURAL[type] || "attachments"}`;
  if (count === 1) return MEDIA_SINGULAR[type] || "Attachment";
  return "";
}

/** How many recipients have an outcome (anything but PENDING). */
export function resolvedCount(c: BroadcastCounts): number {
  return (c.sentCount || 0) + (c.skippedCount || 0) + (c.failedCount || 0);
}

/** "Sent to 3 people" / "Sent to 11 of 12" / "Couldn't send to anyone". */
export function outcomeHeadline(r: BroadcastCounts & { status: BroadcastStatus }): string {
  const total = r.recipientCount || 0;
  switch (r.status) {
    case "SENT":
      return `Sent to ${total} ${total === 1 ? "person" : "people"}`;
    case "PARTIAL":
      return `Sent to ${r.sentCount} of ${total}`;
    case "FAILED":
      return "Couldn't send to anyone";
    default:
      return `Sending… ${resolvedCount(r)} of ${total}`;
  }
}

/** " · 1 skipped · 2 failed" — the note under a PARTIAL. */
export function outcomeNote(r: BroadcastCounts): string {
  const parts: string[] = [];
  if (r.skippedCount) parts.push(`${r.skippedCount} skipped`);
  if (r.failedCount) parts.push(`${r.failedCount} failed`);
  return parts.join(" · ");
}

// ── Formatting ──────────────────────────────────────────────────────

/**
 * Same clock as the chat bubbles ("03:07 PM"), prefixed with the day:
 * "Today, 03:07 PM" · "Yesterday, 03:07 PM" · "30 Sep, 03:07 PM" ·
 * "30 Sep 2025, 03:07 PM" (year only when it isn't this year).
 */
export function formatBroadcastTime(iso: string | null | undefined): string {
  return formatDayTime(iso);
}

/** "1 person" / "5 people". */
export function pluralPeople(n: number): string {
  return `${n} ${n === 1 ? "person" : "people"}`;
}
