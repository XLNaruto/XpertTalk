/**
 * Polls — models, state rules and the one REST call.
 *
 * Contract notes that shape this file (see POLLS_WEB_FRONTEND_IMPL.md):
 *  - a poll IS a chat message; it lives on `message.poll`, keyed by messageId;
 *  - every payload is the COMPLETE tally — replace the poll object, never merge
 *    option-by-option;
 *  - `revision` is the only ordering guard: drop a broadcast whose revision is
 *    ≤ the one already held;
 *  - `myVotes` and `canClose` only arrive on payloads addressed to THIS user
 *    (message list, or our own ack) — a broadcast omits them, which is correct,
 *    so they are carried across every update instead of being read off it;
 *  - bars are drawn against `voterCount` (distinct people), never the sum of
 *    `voteCount` — on a multi-answer poll the sum exceeds the headcount;
 *  - options render in `position` order, always. A bar the user is reaching for
 *    must not move when someone else votes.
 */
import { apiHeader, getData } from "@/lib/api-helper";
import { getEncodedCookie } from "@/lib/encryption";

// ── Models ──────────────────────────────────────────────────────────

/** One person who voted, as shown in the voters list. */
export interface PollVoter {
  /** Arrives as a string even though it is numeric. */
  chatuserId: string;
  userType: string;
  name: string;
  /** Absolute URL, or "" when the user has no picture. */
  profileImage: string;
  votedAt: string;
  /** Only present when the voters call was made without an `optionId`. */
  optionId?: string;
}

/** One answer choice with its vote count and first few voters. */
export interface PollOption {
  /** Minted client-side at creation; the server stores it verbatim. */
  optionId: string;
  /** 0-based, contiguous, and never changes after creation. */
  position: number;
  text: string;
  voteCount: number;
  /** Up to 20, oldest first. */
  voters?: PollVoter[];
  /** True when there are more voters than the inline 20. */
  votersTruncated?: boolean;
}

/** The full poll tally carried on `message.poll`. */
export interface Poll {
  /** Opaque — never sent back. Everything addresses a poll by `messageId`. */
  pollId?: string;
  question: string;
  allowMultiple: boolean;
  isAnonymous: boolean;
  resultsVisibility?: string;
  options: PollOption[];
  /** DISTINCT voters — the denominator for every bar. */
  voterCount: number;
  /** Per-poll counter, bumped by the server on every real change. */
  revision: number;
  isClosed: boolean;
  closedAt?: string;
  /** Only meaningful on a payload addressed to this user. */
  canClose?: boolean;
  /** Ours to keep — absent on every broadcast. */
  myVotes?: string[];

  // ── Mandatory / scheduled / audience (all optional; missing = default) ──
  /** The poll's audience must answer it (blocks their ERP attendance). */
  isMandatory?: boolean;
  /** When voting opens; null = opened at send. */
  startsAt?: string | null;
  /** False until `startsAt` passes. Missing = started. */
  isStarted?: boolean;
  /** Auto-close time; null = open until closed by hand. */
  expiresAt?: string | null;
  /** null = whole group. Ids arrive as STRINGS; gender may be null. */
  audience?: PollAudience | null;
  /** Addressed only: THIS user owes the poll an answer right now. */
  answerRequired?: boolean;
  /** Addressed only: THIS user is someone the poll is for. */
  inAudience?: boolean;
}

export type PollGender = "MALE" | "FEMALE" | "OTHER";

/** Who a poll is for: one gender, plus named people (an OR). */
export interface PollAudience {
  gender?: PollGender | null;
  chatuserIds?: Array<string | number>;
}

// ── Reject codes ────────────────────────────────────────────────────

/**
 * The five permanent codes. Anything else — an unknown code, a `success:false`
 * with no code, a missing ack — must fail OPEN and retry: an unknown failure
 * costs a retry, dropping the vote loses the user's input with no trace.
 */
const PERMANENT_CODES = new Set([
  "POLL_CLOSED",
  "POLL_NOT_FOUND",
  "POLL_OPTION_NOT_FOUND",
  "POLL_INVALID_VOTE",
  "POLL_FORBIDDEN",
  // Mandatory / scheduled / audience polls.
  "POLL_NOT_STARTED",
  "POLL_ANSWER_REQUIRED",
  "POLL_NOT_IN_AUDIENCE",
]);

/** Create-time rejections. A rejected create writes nothing server-side. */
const CREATE_CODES = new Set([
  "POLL_INVALID_QUESTION",
  "POLL_INVALID_OPTIONS",
  "POLL_DUPLICATE_OPTION",
  "POLL_MANDATORY_NOT_ALLOWED",
  "POLL_INVALID_SCHEDULE",
  "POLL_INVALID_AUDIENCE",
]);

/** Vote/close rejection that must NOT be retried — revert the optimistic change. */
export function isPermanentPollCode(code: unknown): boolean {
  return typeof code === "string" && PERMANENT_CODES.has(code);
}

/** Poll-create validation failure — show it in the compose form. */
export function isCreatePollCode(code: unknown): boolean {
  return typeof code === "string" && CREATE_CODES.has(code);
}

/**
 * Revert, but say nothing:
 *  - POLL_NOT_FOUND — the message is already a tombstone;
 *  - POLL_CLOSED — the poll closed under us (often because the last eligible
 *    member just voted and the server auto-closed it). Not an error: the
 *    bubble simply shows the closed poll.
 */
export function isSilentPollCode(code: unknown): boolean {
  return code === "POLL_NOT_FOUND" || code === "POLL_CLOSED";
}

// ── The six state rules ─────────────────────────────────────────────

/** Options in `position` order — never by vote count. */
export function sortedOptions(poll: Poll | null | undefined): PollOption[] {
  const options = poll?.options;
  if (!Array.isArray(options)) return [];
  return [...options].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
}

/** Share of the poll's DISTINCT voters that picked this option, 0–100. */
export function optionPercent(option: PollOption, poll: Poll): number {
  const voters = poll.voterCount || 0;
  if (voters <= 0) return 0;
  return Math.max(0, Math.min(100, ((option.voteCount || 0) / voters) * 100));
}

/** The admin build oversees every talk, so results are never withheld from it. */
export function isAdminBuild(): boolean {
  return (import.meta.env.VITE_APP_USER || "employee") === "admin";
}

/**
 * Whether the tally may be shown — bars, counts, turnout, faces, voters list.
 *
 * Results stay hidden until the viewer has a stake in them. Three exceptions:
 *  - the ADMIN build, which oversees the talk rather than taking part in it;
 *  - the CREATOR, who owns the poll and must be able to read it without being
 *    forced to vote in it (`isCreator` is `isSender` on a poll message);
 *  - a CLOSED poll, which can no longer be voted on, so hiding the outcome
 *    would strand anyone who never voted.
 *
 * One definition for every surface — the bubble, its context menu and the
 * pinned sheet all gate on this, or they disagree with each other.
 */
export function pollShowsResults(
  poll: Poll | null | undefined,
  isCreator: boolean
): boolean {
  if (!poll) return false;
  // Not open yet — there is nothing to show, for anyone.
  if (!pollIsStarted(poll)) return false;
  return (
    isAdminBuild() ||
    isCreator ||
    myVotesOf(poll).length > 0 ||
    !!poll.isClosed ||
    // Someone the poll isn't for sees it read-only, results included.
    inAudienceOf(poll) === false
  );
}

// ── Mandatory / scheduled / audience helpers ────────────────────────

/** A payload without `isStarted` predates scheduling — it is open. */
export function pollIsStarted(poll: Poll | null | undefined): boolean {
  return poll?.isStarted !== false;
}

/** The poll's end time has passed on OUR clock (safe to show it as closed). */
export function pollIsExpired(poll: Poll | null | undefined, now = Date.now()): boolean {
  if (!poll?.expiresAt) return false;
  const t = new Date(poll.expiresAt).getTime();
  return Number.isFinite(t) && t <= now;
}

/** Closed by the server, or past `expiresAt` locally. */
export function pollIsEffectivelyClosed(poll: Poll | null | undefined, now = Date.now()): boolean {
  return !!poll?.isClosed || pollIsExpired(poll, now);
}

/** This user's chatuserId, as a string. */
function myChatuserId(): string {
  return String(getEncodedCookie("chatuserId") || "");
}

/**
 * Whether THIS user is in the poll's audience.
 *
 * The addressed `inAudience` wins. Without one (a poll first seen on a
 * broadcast) it is a display hint: whole group → yes; named → yes. A gender
 * audience can't be judged here, so it is `undefined` (unknown) and voting
 * stays open — the server answers POLL_NOT_IN_AUDIENCE if it was wrong, and
 * the addressed re-read that follows a new audience poll fixes it anyway.
 */
export function inAudienceOf(poll: Poll | null | undefined): boolean | undefined {
  if (!poll) return undefined;
  if (typeof poll.inAudience === "boolean") return poll.inAudience;
  const audience = poll.audience;
  if (!audience) return true;
  const me = myChatuserId();
  const ids = (audience.chatuserIds || []).map(String);
  if (me && ids.includes(me)) return true;
  if (audience.gender) return undefined;
  return false;
}

/** Voting is enabled: open, started, and for us. */
export function pollAcceptsVotes(poll: Poll | null | undefined, now = Date.now()): boolean {
  if (!poll) return false;
  return (
    !pollIsEffectivelyClosed(poll, now) &&
    pollIsStarted(poll) &&
    inAudienceOf(poll) !== false
  );
}

/** "You must answer" — ONLY from an addressed `answerRequired: true`. */
export function pollAnswerRequired(poll: Poll | null | undefined, now = Date.now()): boolean {
  return !!poll?.answerRequired && !pollIsEffectivelyClosed(poll, now);
}

const GENDER_LABEL: Record<string, string> = {
  MALE: "Men",
  FEMALE: "Women",
  OTHER: "Other gender",
};

/** Human label for a gender audience ("Women"). */
export function genderLabel(gender: string | null | undefined): string {
  return gender ? GENDER_LABEL[gender] || gender : "";
}

/**
 * "Women", "Asha, Ravi", "Women + 2 people" — ids resolved through
 * `nameOf` (the group's member list); unknown ids count as people.
 */
export function describeAudience(
  audience: PollAudience | null | undefined,
  nameOf: (chatuserId: string) => string | undefined
): string {
  if (!audience) return "";
  const ids = (audience.chatuserIds || []).map(String);
  const gender = genderLabel(audience.gender);
  const people = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;
  if (gender) return ids.length ? `${gender} + ${people(ids.length)}` : gender;
  if (!ids.length) return "";
  const names = ids.map((id) => nameOf(id)).filter(Boolean) as string[];
  if (names.length === ids.length && ids.length <= 3) return names.join(", ");
  if (names.length >= 2) return `${names.slice(0, 2).join(", ")} + ${ids.length - 2} more`;
  return people(ids.length);
}

/** This user's selected option ids ([] when none or unknown). */
export function myVotesOf(poll: Poll | null | undefined): string[] {
  return Array.isArray(poll?.myVotes) ? poll.myVotes : [];
}

/**
 * Fold an incoming poll payload into the one already held.
 *
 * `addressed` means the payload was sent to THIS user (message list, or our own
 * ack) and therefore carries a trustworthy `myVotes` / `canClose`. A broadcast
 * is not addressed: reading `myVotes` off one blanks the user's own selection
 * every time anyone else votes, and its `canClose` is always false because a
 * broadcast has no single viewer.
 *
 * Returns the CURRENT object unchanged when the payload is stale, so callers
 * can compare by identity and skip the re-render.
 */
export function mergePoll(
  current: Poll | null | undefined,
  incoming: Poll | null | undefined,
  addressed: boolean
): Poll | null | undefined {
  if (!incoming) return current;

  // Nothing held yet — take the payload as-is. (A `newMessage` broadcast has no
  // `myVotes`; for a poll that new it is empty anyway.)
  if (!current) {
    if (addressed) return { ...incoming, myVotes: myVotesOf(incoming) };
    // A broadcast carries no per-caller fields: leave `inAudience` to the
    // display hint and assume nothing is owed until an addressed copy lands.
    const fresh: Poll = { ...incoming, myVotes: myVotesOf(incoming), answerRequired: false };
    delete fresh.inAudience;
    return fresh;
  }

  const currentRev = Number(current.revision ?? -1);
  const incomingRev = Number(incoming.revision ?? -1);

  const myVotes =
    addressed && Array.isArray(incoming.myVotes)
      ? incoming.myVotes
      : myVotesOf(current);
  // Never let a broadcast take the Close control away — it reports `false` for
  // everyone, viewer or not.
  const canClose = addressed ? !!incoming.canClose : !!current.canClose;
  // Same rule for the other two per-caller fields.
  let answerRequired = addressed
    ? !!incoming.answerRequired
    : !!current.answerRequired;
  const inAudience = addressed
    ? typeof incoming.inAudience === "boolean"
      ? incoming.inAudience
      : current.inAudience
    : current.inAudience;

  if (incomingRev <= currentRev) {
    // Stale tally — but an addressed payload still corrects who *I* am, which
    // is the one thing no broadcast can tell us.
    const sameVotes =
      myVotes === current.myVotes ||
      (myVotes.length === myVotesOf(current).length &&
        myVotes.every((id) => myVotesOf(current).includes(id)));
    if (current.isClosed) answerRequired = false;
    if (
      sameVotes &&
      canClose === !!current.canClose &&
      answerRequired === !!current.answerRequired &&
      inAudience === current.inAudience
    )
      return current;
    return { ...current, myVotes, canClose, answerRequired, inAudience };
  }

  // A closed poll is owed by nobody — a broadcast close clears it locally.
  if (incoming.isClosed) answerRequired = false;

  // Real change — replace wholesale, carrying our own fields across.
  const merged: Poll = { ...incoming, myVotes, canClose, answerRequired };
  if (inAudience === undefined) delete merged.inAudience;
  else merged.inAudience = inAudience;
  return merged;
}

/**
 * Apply a complete selection locally so the UI answers the click instantly.
 *
 * Counts are adjusted to match, or the bars jump when the real payload lands.
 * All of it is discarded the moment the ack or the broadcast arrives, so it
 * only has to look right for ~100ms — forgetting to reconcile afterwards is the
 * real bug, not a slightly-off intermediate number.
 */
export function applySelectionLocally(poll: Poll, optionIds: string[]): Poll {
  const before = myVotesOf(poll);
  const after = optionIds;

  const options = (poll.options || []).map((option) => {
    const was = before.includes(option.optionId);
    const now = after.includes(option.optionId);
    if (was === now) return option;
    return {
      ...option,
      voteCount: Math.max(0, (option.voteCount || 0) + (now ? 1 : -1)),
    };
  });

  // `voterCount` counts PEOPLE, so it only moves when this user goes from
  // having no votes at all to having some, or back to none.
  let voterCount = poll.voterCount || 0;
  if (before.length === 0 && after.length > 0) voterCount += 1;
  else if (before.length > 0 && after.length === 0)
    voterCount = Math.max(0, voterCount - 1);

  return { ...poll, options, voterCount, myVotes: after };
}

/**
 * The complete selection after clicking `optionId` — never a delta.
 * `[]` is a retraction, a real operation, and must not be short-circuited.
 */
export function nextSelection(poll: Poll, optionId: string): string[] | null {
  const current = myVotesOf(poll);
  // A mandatory answer can be CHANGED, never removed: deselecting the last
  // option is a no-op here (the server would answer POLL_ANSWER_REQUIRED).
  if (poll.isMandatory && current.length > 0) {
    if (poll.allowMultiple) {
      if (current.length === 1 && current[0] === optionId) return null;
    } else if (current.length === 1 && current[0] === optionId) {
      return null;
    }
  }
  if (poll.allowMultiple) {
    return current.includes(optionId)
      ? current.filter((id) => id !== optionId)
      : [...current, optionId];
  }
  // Single-answer: exactly one id, or none when clicking the current pick.
  return current.length === 1 && current[0] === optionId ? [] : [optionId];
}

// ── Compose-side validation ─────────────────────────────────────────

/** Compose limits mirroring the server's validation. */
export const POLL_QUESTION_MAX = 255;
export const POLL_OPTION_MAX = 100;
export const POLL_MIN_OPTIONS = 2;
export const POLL_MAX_OPTIONS = 50;

/** An option row in the compose form (may still be blank). */
export interface PollDraftOption {
  /** Stable across re-orders and removals — used as the React key AND the id. */
  optionId: string;
  text: string;
}

/** The `poll` object sent when creating a poll message. */
export interface PollCreatePayload {
  question: string;
  allowMultiple: boolean;
  resultsVisibility: "ALWAYS";
  isAnonymous: false;
  options: Array<{ optionId: string; position: number; text: string }>;
  // Sent ONLY when the user set them — never `false` / `null` / empty.
  isMandatory?: true;
  startsAt?: string;
  expiresAt?: string;
  audience?: { gender?: PollGender; chatuserIds?: number[] };
}

// ── Schedule / audience validation (the server checks again) ────────

export const POLL_MIN_DURATION_MS = 5 * 60 * 1000;
export const POLL_MAX_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
export const POLL_AUDIENCE_MAX = 1000;

/** The optional extras chosen in the compose form. */
export interface PollExtrasDraft {
  isMandatory: boolean;
  startsAt: Date | null;
  expiresAt: Date | null;
  gender: PollGender | null;
  chatuserIds: number[];
}

export interface PollExtrasValidation {
  scheduleError?: string;
  audienceError?: string;
  extras: Partial<PollCreatePayload>;
}

/** §3.2 / §3.4 rules, and the extras object to spread into the payload. */
export function validatePollExtras(
  draft: PollExtrasDraft,
  isGroup: boolean,
  now = Date.now()
): PollExtrasValidation {
  const extras: Partial<PollCreatePayload> = {};
  let scheduleError: string | undefined;
  let audienceError: string | undefined;

  const start = draft.startsAt?.getTime();
  const end = draft.expiresAt?.getTime();

  if (start !== undefined) {
    if (!Number.isFinite(start)) scheduleError = "Pick a valid start time.";
    else if (start - now > POLL_MAX_WINDOW_MS)
      scheduleError = "The poll must open within 30 days.";
    // A past start is allowed — it simply opens now.
  }
  if (!scheduleError && end !== undefined) {
    const opens = start !== undefined ? Math.max(start, now) : now;
    if (!Number.isFinite(end)) scheduleError = "Pick a valid end time.";
    else if (end - opens < POLL_MIN_DURATION_MS)
      scheduleError = "The poll must stay open at least 5 minutes.";
    else if (end - opens > POLL_MAX_WINDOW_MS)
      scheduleError = "The poll can stay open at most 30 days.";
  }
  if (draft.startsAt && start !== undefined && Number.isFinite(start))
    extras.startsAt = draft.startsAt.toISOString();
  if (draft.expiresAt && end !== undefined && Number.isFinite(end))
    extras.expiresAt = draft.expiresAt.toISOString();

  if (isGroup) {
    if (draft.isMandatory) extras.isMandatory = true;
    if (draft.chatuserIds.length > POLL_AUDIENCE_MAX)
      audienceError = `Pick at most ${POLL_AUDIENCE_MAX} people.`;
    if (draft.gender || draft.chatuserIds.length) {
      extras.audience = {
        ...(draft.gender ? { gender: draft.gender } : {}),
        ...(draft.chatuserIds.length ? { chatuserIds: draft.chatuserIds } : {}),
      };
    }
  }

  return { scheduleError, audienceError, extras };
}

/** Result of validatePollDraft; `payload` is set only when `ok`. */
export interface PollDraftValidation {
  ok: boolean;
  questionError?: string;
  optionsError?: string;
  /** Indices (into the draft array) of options that duplicate an earlier one. */
  duplicateIndexes: number[];
  payload?: PollCreatePayload;
}

/**
 * The server enforces all of this again — this only buys a better error.
 * Blank option rows are DROPPED, not rejected: the compose UI keeps empty rows
 * around for the user to fill, and they are filtered out on submit.
 */
export function validatePollDraft(
  question: string,
  options: PollDraftOption[],
  allowMultiple: boolean
): PollDraftValidation {
  const trimmedQuestion = question.trim();
  const duplicateIndexes: number[] = [];

  let questionError: string | undefined;
  if (!trimmedQuestion) questionError = "Add a question.";
  else if (trimmedQuestion.length > POLL_QUESTION_MAX)
    questionError = `Keep the question under ${POLL_QUESTION_MAX} characters.`;

  const kept: Array<{ index: number; option: PollDraftOption; text: string }> = [];
  options.forEach((option, index) => {
    const text = option.text.trim();
    if (text) kept.push({ index, option, text });
  });

  let optionsError: string | undefined;

  const seen = new Set<string>();
  for (const entry of kept) {
    const key = entry.text.toLowerCase();
    if (seen.has(key)) duplicateIndexes.push(entry.index);
    else seen.add(key);
  }

  const tooLong = kept.find((entry) => entry.text.length > POLL_OPTION_MAX);

  if (kept.length < POLL_MIN_OPTIONS)
    optionsError = `Add at least ${POLL_MIN_OPTIONS} options.`;
  else if (kept.length > POLL_MAX_OPTIONS)
    optionsError = `A poll can have at most ${POLL_MAX_OPTIONS} options.`;
  else if (tooLong)
    optionsError = `Keep each option under ${POLL_OPTION_MAX} characters.`;
  else if (duplicateIndexes.length > 0)
    optionsError = "Two options can't be the same.";

  if (questionError || optionsError) {
    return { ok: false, questionError, optionsError, duplicateIndexes };
  }

  return {
    ok: true,
    duplicateIndexes,
    payload: {
      question: trimmedQuestion,
      allowMultiple,
      resultsVisibility: "ALWAYS",
      isAnonymous: false,
      options: kept.map((entry, position) => ({
        optionId: entry.option.optionId,
        position,
        text: entry.text,
      })),
    },
  };
}

/**
 * The idempotency key for a create. A re-emit (reconnect mid-send, an unguarded
 * double-click) becomes a LOOKUP and returns the existing poll — without it,
 * two bubbles split the tally across two polls and nothing reports it.
 */
export function mintClientMsgId(): string {
  return `web_poll_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

/** Option ids are ours to mint: 1–32 chars of `[A-Za-z0-9_-]`, unique per poll. */
export function mintOptionId(): string {
  return `o${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

// ── Voters — the only REST call ─────────────────────────────────────

// Voters fetched per request.
const VOTERS_PAGE_SIZE = 50;
/** Stop runaway paging even if the server keeps handing back cursors. */
const VOTERS_MAX_PAGES = 20;

interface VotersPage {
  voters: PollVoter[];
  nextCursor?: string;
}

// GET chat/poll/voters — one cursor page of voters (optionally for one option); null on failure.
async function fetchVotersPage(
  messageId: string,
  optionId: string | undefined,
  cursor: string | undefined
): Promise<VotersPage | null> {
  const params: Record<string, any> = { messageId, limit: VOTERS_PAGE_SIZE };
  if (optionId) params.optionId = optionId;
  if (cursor) params.cursor = cursor;

  const response: any = await getData("chat/poll/voters", params, apiHeader(false, 0));

  // A 422 here means "you are not in this chat" and a 404 means the poll or the
  // option is gone. Neither is a session problem — `getData` already leaves
  // those alone, and so do we.
  if (String(response?.data?.status) !== "200") return null;

  const data = response.data.data || {};
  return {
    voters: Array.isArray(data.voters) ? data.voters : [],
    // The LAST page omits the key entirely, so any falsy value means "done".
    nextCursor: data.nextCursor || undefined,
  };
}

/** What fetchAllPollVoters returns. */
export interface VotersResult {
  voters: PollVoter[];
  /** True when a page failed — keep what was collected and say so. */
  partial: boolean;
}

/**
 * Every voter on the poll, across all options. Called only when some option is
 * truncated; a poll that fits inline opens the modal with no request at all.
 *
 * A failed page is not fatal: whatever was already collected is returned with
 * `partial: true` so the modal can keep its rows and show "Couldn't load
 * everyone" instead of emptying itself.
 */
export async function fetchAllPollVoters(
  messageId: string,
  optionId?: string
): Promise<VotersResult> {
  const collected: PollVoter[] = [];
  let cursor: string | undefined;

  for (let page = 0; page < VOTERS_MAX_PAGES; page++) {
    let result: VotersPage | null = null;
    try {
      result = await fetchVotersPage(messageId, optionId, cursor);
    } catch {
      result = null;
    }
    if (!result) return { voters: collected, partial: true };

    collected.push(...result.voters);

    // Done, or the server handed back the cursor we just sent.
    if (!result.nextCursor || result.nextCursor === cursor) {
      return { voters: collected, partial: false };
    }
    cursor = result.nextCursor;
  }

  // Loop guard tripped — treat it as a partial load rather than looping on.
  return { voters: collected, partial: true };
}

/** Merge inline voters with fetched ones, de-duped per (option, user). */
export function mergeVoters(
  inline: PollVoter[],
  fetched: PollVoter[]
): PollVoter[] {
  const byKey = new Map<string, PollVoter>();
  for (const voter of [...inline, ...fetched]) {
    const key = `${voter.optionId || ""}|${voter.chatuserId}`;
    if (!byKey.has(key)) byKey.set(key, voter);
  }
  return Array.from(byKey.values());
}

/** Every inline voter the poll already carries, tagged with its option. */
export function inlineVoters(poll: Poll): PollVoter[] {
  const out: PollVoter[] = [];
  for (const option of sortedOptions(poll)) {
    for (const voter of option.voters || []) {
      out.push({ ...voter, optionId: voter.optionId || option.optionId });
    }
  }
  return out;
}

/** True when any option holds more voters than the inline 20. */
export function hasTruncatedVoters(poll: Poll): boolean {
  return (poll.options || []).some((option) => !!option.votersTruncated);
}

// ── Mandatory polls — pending list and report ───────────────────────

/** One unanswered mandatory poll, as listed for the pending banner. */
export interface PendingMandatoryPoll {
  messageId: string;
  talkId: string;
  talkName: string;
  question: string;
  createdBy: { chatuserId: string; name: string } | null;
  sentAt: string;
  startsAt: string | null;
  expiresAt: string | null;
}

export interface PendingMandatoryPolls {
  pendingCount: number;
  polls: PendingMandatoryPoll[];
}

/** GET chat/poll/mandatory/pending — null on any failure (never a logout). */
export async function fetchPendingMandatoryPolls(): Promise<PendingMandatoryPolls | null> {
  try {
    const response: any = await getData(
      "chat/poll/mandatory/pending",
      {},
      apiHeader(false, 0)
    );
    if (String(response?.data?.status) !== "200") return null;
    const data = response.data.data || {};
    const polls: PendingMandatoryPoll[] = Array.isArray(data.polls) ? data.polls : [];
    return {
      pendingCount: Number(data.pendingCount ?? polls.length) || 0,
      polls,
    };
  } catch {
    return null;
  }
}

export interface MandatoryReportPerson {
  chatuserId: string;
  userType: string;
  name: string;
  profile: string | null;
  answeredAt?: string;
}

export interface MandatoryPollReport {
  messageId: string;
  isClosed: boolean;
  requiredCount: number;
  answeredCount: number;
  pendingCount: number;
  answered: MandatoryReportPerson[];
  pending: MandatoryReportPerson[];
}

/**
 * GET chat/poll/mandatory/report. Envelope 422 (not creator / super admin, or
 * not mandatory) and 404 (gone) come back as `{ error }` — shown, never a logout.
 */
export async function fetchMandatoryPollReport(
  messageId: string
): Promise<{ report?: MandatoryPollReport; error?: string }> {
  try {
    const response: any = await getData(
      "chat/poll/mandatory/report",
      { messageId },
      apiHeader(false, 0)
    );
    const envelope = response?.data;
    if (String(envelope?.status) !== "200") {
      return { error: envelope?.message || "Couldn't load responses." };
    }
    const d = envelope.data || {};
    return {
      report: {
        messageId: String(d.messageId ?? messageId),
        isClosed: !!d.isClosed,
        requiredCount: Number(d.requiredCount) || 0,
        answeredCount: Number(d.answeredCount) || 0,
        pendingCount: Number(d.pendingCount) || 0,
        answered: Array.isArray(d.answered) ? d.answered : [],
        pending: Array.isArray(d.pending) ? d.pending : [],
      },
    };
  } catch {
    return { error: "Couldn't load responses." };
  }
}
