/**
 * Message info ("Read by") — `GET /chat/message/info?messageId=`.
 *
 * Sender-only. The server answers HTTP 200 with the outcome in the envelope:
 * 422 (not the sender / left the group / bad id) and 404 (message deleted) are
 * plain rejections to show, never auth failures. Only a bad x-token (401) ends
 * the session, and `api-helper` already handles that one.
 */
import { apiHeader, getData } from "@/lib/api-helper";
import { toResult, type ApiResult } from "@/lib/envelope";

/** One group member as listed in message info. */
export interface MessageInfoMember {
  chatuserId: number;
  name: string;
  /** A real null when the member has no photo — fall back to initials. */
  profile: string | null;
  externalType: string;
}

/** A `readBy[]` entry. `pending[]` entries have no `readAt`. */
export interface MessageInfoReader extends MessageInfoMember {
  /**
   * When they read it (UTC). `null` = they HAVE read it, but before the server
   * recorded read times — keep them under "Read by", just without a time.
   */
  readAt: string | null;
}

/** Full "Read by" breakdown for one sent message. */
export interface MessageInfo {
  messageId: string;
  talkId: string;
  /** When the message was sent (UTC). */
  sentAt: string;
  /** Recipients when the message was sent (sender excluded). */
  totalCount: number;
  readCount: number;
  pendingCount: number;
  /** Most recent reader first, null `readAt` last — server order, never re-sort. */
  readBy: MessageInfoReader[];
  /** By name, server order. */
  pending: MessageInfoMember[];
}

/** GET chat/message/info — returns read/pending lists, filling missing counts and arrays with safe defaults. */
export async function fetchMessageInfo(messageId: string): Promise<ApiResult<MessageInfo>> {
  const response = await getData("chat/message/info", { messageId }, apiHeader(false, 0));
  const result = toResult<MessageInfo>(response as never);
  if (!result.ok) return result;
  const d = result.data || ({} as Partial<MessageInfo>);
  const readBy = (Array.isArray(d.readBy) ? d.readBy : []).map((r) => ({
    ...r,
    readAt: r.readAt || null,
  }));
  const pending = Array.isArray(d.pending) ? d.pending : [];
  return {
    ...result,
    data: {
      messageId: d.messageId || messageId,
      talkId: d.talkId || "",
      sentAt: d.sentAt || "",
      readBy,
      pending,
      readCount: Number(d.readCount ?? readBy.length),
      pendingCount: Number(d.pendingCount ?? pending.length),
      totalCount: Number(d.totalCount ?? readBy.length + pending.length),
    },
  };
}
