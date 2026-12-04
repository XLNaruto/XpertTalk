/**
 * The chat API envelope, as the reminder and scheduled-message routes use it:
 * every answer is HTTP 200 and the outcome is `body.status`
 * (200 ok · 404 not found / not yours · 422 rejected · 500 fault).
 *
 * `api-helper` returns `undefined` for network faults and non-200 HTTP, which
 * we report as `transport` — the request may or may not have landed, so any
 * retry must reuse the same client key.
 */
/** Successful call: `data` is the envelope's inner payload. */
export interface ApiOk<T> {
  ok: true;
  data: T;
  message: string;
}

/** Failed call: check `kind` to decide between showing `message` and offering a retry. */
export interface ApiFail {
  ok: false;
  /** `rejected`: the server said no (show `message`). `transport`: unknown — retry is safe. */
  kind: "rejected" | "transport";
  status: number | null;
  message: string;
}

/** Discriminated union: narrow with `if (result.ok)`. */
export type ApiResult<T> = ApiOk<T> | ApiFail;

/** Generic user-facing text for network / server faults. */
export const TRANSPORT_MESSAGE = "Couldn't reach the server. Please try again.";

// Minimal axios-response shape we read from api-helper.
interface RawResponse {
  status?: number | string;
  data?: { status?: number | string; message?: string; data?: unknown };
}

/** Turn an api-helper response into an ApiResult (ok / rejected / transport). */
export function toResult<T>(response: RawResponse | undefined): ApiResult<T> {
  if (!response || String(response.status) !== "200") {
    return { ok: false, kind: "transport", status: null, message: TRANSPORT_MESSAGE };
  }
  const body = response.data;
  const status = Number(body?.status);
  if (status === 200) {
    return { ok: true, data: body?.data as T, message: String(body?.message || "") };
  }
  // A server fault is safe to retry with the same key — treat it like transport.
  if (status >= 500) {
    return { ok: false, kind: "transport", status, message: TRANSPORT_MESSAGE };
  }
  return {
    ok: false,
    kind: "rejected",
    status: Number.isFinite(status) ? status : null,
    message: String(body?.message || "Something went wrong."),
  };
}

/** A UUID v4 for client idempotency keys. */
export function mintUuid(): string {
  try {
    if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  } catch {
    /* fall through */
  }
  // Fallback for non-secure contexts (plain http) where randomUUID is missing.
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });
}
