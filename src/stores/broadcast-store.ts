/**
 * Broadcast lists store.
 *
 * Holds the broadcast surface's navigation, the cached lists and history, and
 * the tracker for sends that answered `PENDING`. Socket frames only move a
 * progress bar — the final state of a tracked send always comes from
 * `GET /chat/broadcast/detail`, fetched on `broadcastComplete` or when frames
 * stop arriving.
 *
 * The sync events (`broadcastListUpdated` / `broadcastListDeleted` /
 * `broadcastSent` / `broadcastRead`) keep every open tab in step. They are
 * advisory too: screens still re-fetch when they open.
 */
import { create } from "zustand";
import { toast } from "sonner";
import {
  fetchBroadcastHistory,
  fetchBroadcastLists,
  fetchBroadcastReport,
  lastBroadcastFromRow,
  mergeHistoryRow,
  outcomeHeadline,
  outcomeNote,
  sortLists,
  type BroadcastCounts,
  type BroadcastListDeletedFrame,
  type BroadcastListSummary,
  type BroadcastListUpdatedFrame,
  type BroadcastProgressFrame,
  type BroadcastReadFrame,
  type BroadcastSentFrame,
  type BroadcastStatus,
  type HistoryRow,
  type SendResult,
} from "@/lib/broadcast-api";

/** A screen pushed over the broadcast home: a list's detail or one send's report. */
export type BroadcastView =
  | { kind: "list"; broadcastlistId: string }
  | { kind: "report"; broadcastId: string };

/** Tabs on the broadcast home screen. */
export type BroadcastTab = "lists" | "history";

/** A send the user is watching finish. */
export interface TrackedSend extends BroadcastCounts {
  broadcastId: string;
  broadcastlistId: string;
  listName: string;
  status: BroadcastStatus;
}

/**
 * Sync events for screens that hold their own copy of server data (a list's
 * chat thread, list detail, a report). Each event is delivered exactly once to
 * every subscriber — unlike a "last event" field in state, two events landing
 * in one render can't overwrite each other.
 */
export type BroadcastSyncEvent =
  | { type: "listUpdated"; frame: BroadcastListUpdatedFrame }
  | { type: "sent"; frame: BroadcastSentFrame }
  | { type: "read"; frame: BroadcastReadFrame };

// Subscribers registered via subscribeBroadcastSync.
const syncListeners = new Set<(e: BroadcastSyncEvent) => void>();

/** Listen for broadcast sync events (use inside a useEffect); returns an unsubscribe function. */
export function subscribeBroadcastSync(listener: (e: BroadcastSyncEvent) => void) {
  syncListeners.add(listener);
  return () => {
    syncListeners.delete(listener);
  };
}

// Deliver one sync event to every subscriber.
function emitSync(e: BroadcastSyncEvent) {
  syncListeners.forEach((l) => {
    try {
      l(e);
    } catch {
      // One broken screen must not stop the others hearing it.
    }
  });
}

// Page size for lists and history fetches.
const PAGE = 50;

/**
 * The list open in the main area survives a page refresh (this tab only —
 * sessionStorage, which logout clears). A list that has since been deleted
 * answers 404 on open, and `removeList` clears it again.
 */
const ACTIVE_LIST_KEY = "xt-broadcast-active-list";

// Restore the open list id on load (null if storage is blocked).
function readActiveList(): string | null {
  try {
    return sessionStorage.getItem(ACTIVE_LIST_KEY) || null;
  } catch {
    return null;
  }
}

// Persist (or clear) the open list id.
function writeActiveList(id: string | null) {
  try {
    if (id) sessionStorage.setItem(ACTIVE_LIST_KEY, id);
    else sessionStorage.removeItem(ACTIVE_LIST_KEY);
  } catch {
    /* storage unavailable — it just won't survive a refresh */
  }
}
/** No frame for this long → ask the server instead of waiting. */
const FRAME_WATCHDOG_MS = 10_000;
/** While the server still says PENDING, re-ask this often. */
const PENDING_POLL_MS = 3_000;
/** A finished card lingers this long before it clears itself. */
const FINISHED_LINGER_MS = 8_000;

interface BroadcastStore {
  /** Whether the broadcast sheet is open, and which home tab it shows. */
  isOpen: boolean;
  tab: BroadcastTab;
  /** Screens pushed over the tabbed home — the last one is showing. */
  stack: BroadcastView[];

  /** Paginated broadcast lists ("Lists" tab) and their fetch status. */
  lists: BroadcastListSummary[];
  listsLoading: boolean;
  listsLoaded: boolean;
  listsError: string | null;
  listsHasMore: boolean;

  /** Paginated past sends ("History" tab) and their fetch status. */
  history: HistoryRow[];
  historyLoading: boolean;
  historyLoaded: boolean;
  historyError: string | null;
  historyHasMore: boolean;

  /** In-progress sends shown as progress cards, keyed by broadcastId. */
  tracked: Record<string, TrackedSend>;

  /** The list open as a chat in the main area, if any. */
  activeListId: string | null;

  /** Open the sheet and refresh the visible tab's data. */
  open: () => void;
  /** Close the sheet and drop any pushed screens. */
  close: () => void;
  /** Switch home tab (fetches history when needed). */
  setTab: (tab: BroadcastTab) => void;
  // Navigation stack: push a screen / go back one
  push: (view: BroadcastView) => void;
  pop: () => void;
  /** Show a send's report, opening the sheet if needed (e.g. from a toast). */
  openReport: (broadcastId: string) => void;

  // Fetch first page / next page of lists and history
  refreshLists: () => Promise<void>;
  loadMoreLists: () => Promise<void>;
  refreshHistory: () => Promise<void>;
  loadMoreHistory: () => Promise<void>;

  /** Patch a row locally — rename, member count — without a refetch. */
  patchList: (id: string, patch: Partial<BroadcastListSummary>) => void;
  /** Drop a list that was deleted, or that the server says is gone (404). */
  removeList: (id: string) => void;
  /** Insert or replace a list row and keep the list sorted. */
  upsertList: (list: BroadcastListSummary) => void;

  /** Open a list as a chat in the main area (closes the sheet). */
  openListChat: (broadcastlistId: string) => void;
  /** Leave the broadcast list chat in the main area. */
  closeListChat: () => void;

  /** Called with a `PENDING` send result — starts watching it. */
  trackPending: (result: SendResult) => void;
  /** `broadcastProgress` / `broadcastComplete` from the `/contact` socket. */
  applyFrame: (frame: BroadcastProgressFrame, complete: boolean) => void;
  /** Stop watching a send and remove its progress card. */
  dismissTracked: (broadcastId: string) => void;

  /** `broadcastListUpdated` — upsert the row, re-sort, tell open screens. */
  applyListUpdated: (frame: BroadcastListUpdatedFrame) => void;
  /** `broadcastListDeleted` — drop it and close anything showing it. */
  applyListDeleted: (frame: BroadcastListDeletedFrame) => void;
  /** `broadcastSent` — prepend to History, move the list's last broadcast. */
  applyBroadcastSent: (frame: BroadcastSentFrame) => void;
  /** `broadcastRead` — REPLACE the read count wherever it shows. */
  applyBroadcastRead: (frame: BroadcastReadFrame) => void;
  /**
   * A send has a result (its response, or the tracker's final detail). Merged
   * locally into History, the list row and the open thread — no refetch;
   * `broadcastSent` on the socket carries it to other tabs and devices.
   */
  afterSend: (row: HistoryRow) => void;
}

// Timers live outside the store: they're not state anyone renders.
// Per-send watchdog timers, and sends with a detail fetch already running.
const watchdogs = new Map<string, ReturnType<typeof setTimeout>>();
const inflight = new Set<string>();

// Cancel and forget a send's watchdog timer.
function clearTimer(id: string) {
  const t = watchdogs.get(id);
  if (t) clearTimeout(t);
  watchdogs.delete(id);
}

/** Global store for broadcast lists, history, navigation and send tracking. */
export const useBroadcastStore = create<BroadcastStore>((set, get) => {
  // (Re)start the timer that reconciles with the server if no frame arrives in `ms`.
  const armWatchdog = (id: string, ms = FRAME_WATCHDOG_MS) => {
    clearTimer(id);
    watchdogs.set(
      id,
      setTimeout(() => reconcile(id), ms)
    );
  };

  /** Ask the server for the authoritative state of a tracked send. */
  const reconcile = async (id: string) => {
    clearTimer(id);
    if (!get().tracked[id] || inflight.has(id)) return;
    inflight.add(id);
    const result = await fetchBroadcastReport({ broadcastId: id, limit: 1 });
    inflight.delete(id);

    const current = get().tracked[id];
    if (!current) return;

    if (!result.ok) {
      if (result.kind === "rejected" && result.status === 404) {
        get().dismissTracked(id);
        return;
      }
      // Transport fault — keep trying, a little slower.
      armWatchdog(id, PENDING_POLL_MS * 2);
      return;
    }

    const b = result.data.broadcast;
    const next: TrackedSend = {
      ...current,
      recipientCount: b.recipientCount,
      sentCount: b.sentCount,
      skippedCount: b.skippedCount,
      failedCount: b.failedCount,
      status: b.status,
    };
    set((s) => ({ tracked: { ...s.tracked, [id]: next } }));

    if (b.status === "PENDING") {
      armWatchdog(id, PENDING_POLL_MS);
      return;
    }
    finish(next, b);
  };

  // Send is done: toast the outcome, merge it into History/lists, then clear the card.
  const finish = (t: TrackedSend, row: HistoryRow) => {
    clearTimer(t.broadcastId);
    const headline = outcomeHeadline(t);
    const note = outcomeNote(t);
    const description = [t.listName, note].filter(Boolean).join(" · ");
    const action = {
      label: "View report",
      onClick: () => get().openReport(t.broadcastId),
    };
    if (t.status === "FAILED") toast.error(headline, { description, action });
    else toast.success(headline, { description, action });

    get().afterSend(row);
    setTimeout(() => get().dismissTracked(t.broadcastId), FINISHED_LINGER_MS);
  };

  return {
    isOpen: false,
    tab: "lists",
    stack: [],

    lists: [],
    listsLoading: false,
    listsLoaded: false,
    listsError: null,
    listsHasMore: false,

    history: [],
    historyLoading: false,
    historyLoaded: false,
    historyError: null,
    historyHasMore: false,

    tracked: {},
    activeListId: readActiveList(),

    open: () => {
      set({ isOpen: true });
      get().refreshLists();
      if (get().tab === "history") get().refreshHistory();
    },
    close: () => set({ isOpen: false, stack: [] }),
    setTab: (tab) => {
      set({ tab });
      if (tab === "history") get().refreshHistory();
    },
    push: (view) => set((s) => ({ stack: [...s.stack, view] })),
    pop: () => set((s) => ({ stack: s.stack.slice(0, -1) })),
    openReport: (broadcastId) => {
      const { isOpen } = get();
      set((s) => ({
        isOpen: true,
        stack: [...(isOpen ? s.stack : []), { kind: "report", broadcastId }],
      }));
      if (!isOpen) get().refreshLists();
    },

    refreshLists: async () => {
      set({ listsLoading: true });
      const result = await fetchBroadcastLists(PAGE, 0);
      if (result.ok) {
        set({
          lists: result.data.list,
          listsHasMore: result.data.pagination.hasMore,
          listsLoading: false,
          listsLoaded: true,
          listsError: null,
        });
        return;
      }
      set({ listsLoading: false, listsLoaded: true, listsError: result.message });
    },

    loadMoreLists: async () => {
      const { listsLoading, listsHasMore, lists } = get();
      if (listsLoading || !listsHasMore) return;
      set({ listsLoading: true });
      const result = await fetchBroadcastLists(PAGE, lists.length);
      if (result.ok) {
        const seen = new Set(get().lists.map((l) => l.broadcastlistId));
        set((s) => ({
          lists: [
            ...s.lists,
            ...result.data.list.filter((l) => !seen.has(l.broadcastlistId)),
          ],
          listsHasMore: result.data.pagination.hasMore,
          listsLoading: false,
        }));
        return;
      }
      set({ listsLoading: false });
      toast.error(result.message);
    },

    refreshHistory: async () => {
      set({ historyLoading: true });
      const result = await fetchBroadcastHistory({ limit: PAGE, offset: 0 });
      if (result.ok) {
        set({
          history: result.data.list,
          historyHasMore: result.data.pagination.hasMore,
          historyLoading: false,
          historyLoaded: true,
          historyError: null,
        });
        return;
      }
      set({ historyLoading: false, historyLoaded: true, historyError: result.message });
    },

    loadMoreHistory: async () => {
      const { historyLoading, historyHasMore, history } = get();
      if (historyLoading || !historyHasMore) return;
      set({ historyLoading: true });
      const result = await fetchBroadcastHistory({ limit: PAGE, offset: history.length });
      if (result.ok) {
        const seen = new Set(get().history.map((h) => h.broadcastId));
        set((s) => ({
          history: [
            ...s.history,
            ...result.data.list.filter((h) => !seen.has(h.broadcastId)),
          ],
          historyHasMore: result.data.pagination.hasMore,
          historyLoading: false,
        }));
        return;
      }
      set({ historyLoading: false });
      toast.error(result.message);
    },

    patchList: (id, patch) =>
      set((s) => ({
        lists: s.lists.map((l) => (l.broadcastlistId === id ? { ...l, ...patch } : l)),
      })),

    removeList: (id) =>
      set((s) => ({
        lists: s.lists.filter((l) => l.broadcastlistId !== id),
        // Anything open on that list goes too — it would only 404.
        stack: s.stack.filter((v) => !(v.kind === "list" && v.broadcastlistId === id)),
        activeListId: s.activeListId === id ? null : s.activeListId,
        history: s.history.map((h) =>
          h.broadcastlistId === id ? { ...h, listDeleted: true } : h
        ),
      })),

    upsertList: (list) =>
      set((s) => {
        const exists = s.lists.some((l) => l.broadcastlistId === list.broadcastlistId);
        return {
          lists: sortLists(
            exists
              ? s.lists.map((l) => (l.broadcastlistId === list.broadcastlistId ? list : l))
              : [list, ...s.lists]
          ),
        };
      }),

    openListChat: (broadcastlistId) => {
      set({ activeListId: broadcastlistId, isOpen: false, stack: [] });
      if (!get().listsLoaded) get().refreshLists();
    },
    closeListChat: () => set({ activeListId: null }),

    trackPending: (result) => {
      const t: TrackedSend = {
        broadcastId: result.broadcastId,
        broadcastlistId: result.broadcastlistId,
        listName: result.listName,
        recipientCount: result.recipientCount,
        sentCount: result.sentCount,
        skippedCount: result.skippedCount,
        failedCount: result.failedCount,
        status: "PENDING",
      };
      set((s) => ({ tracked: { ...s.tracked, [t.broadcastId]: t } }));
      armWatchdog(t.broadcastId);
    },

    applyFrame: (frame, complete) => {
      const id = frame?.broadcastId;
      const current = id ? get().tracked[id] : undefined;
      // Only sends this tab is watching. A finished one ignores late frames.
      if (!current || current.status !== "PENDING") return;
      set((s) => ({
        tracked: {
          ...s.tracked,
          [id]: {
            ...current,
            recipientCount: frame.recipientCount ?? current.recipientCount,
            sentCount: frame.sentCount ?? current.sentCount,
            skippedCount: frame.skippedCount ?? current.skippedCount,
            failedCount: frame.failedCount ?? current.failedCount,
            // The bar keeps saying PENDING until the detail fetch confirms.
            status: "PENDING",
          },
        },
      }));
      if (complete) reconcile(id);
      else armWatchdog(id);
    },

    dismissTracked: (broadcastId) => {
      clearTimer(broadcastId);
      set((s) => {
        if (!s.tracked[broadcastId]) return s;
        const next = { ...s.tracked };
        delete next[broadcastId];
        return { tracked: next };
      });
    },

    applyListUpdated: (frame) => {
      if (!frame?.broadcastlistId || !frame.list) return;
      get().upsertList(frame.list);
      emitSync({ type: "listUpdated", frame });
    },

    applyListDeleted: (frame) => {
      if (!frame?.broadcastlistId) return;
      get().removeList(frame.broadcastlistId);
    },

    applyBroadcastSent: (frame) => {
      const row = frame?.broadcast;
      if (!row?.broadcastId) return;
      set((s) => {
        // De-duplicate: our own send's response may have got here first.
        const history = s.historyLoaded ? mergeHistoryRow(s.history, row) : s.history;

        const listId = frame.broadcastlistId || row.broadcastlistId;
        const lists = sortLists(
          s.lists.map((l) => {
            if (l.broadcastlistId !== listId) return l;
            // Only move forward — a late frame never replaces a newer send.
            const current = l.lastBroadcast;
            if (current && current.broadcastId !== row.broadcastId && current.created > row.created) {
              return l;
            }
            if (current?.broadcastId === row.broadcastId && row.status === "PENDING" && current.status !== "PENDING") {
              return l;
            }
            return { ...l, lastBroadcast: lastBroadcastFromRow(row) };
          })
        );
        return { history, lists };
      });
      emitSync({ type: "sent", frame });
    },

    applyBroadcastRead: (frame) => {
      if (!frame?.broadcastId || typeof frame.readCount !== "number") return;
      set((s) => ({
        history: s.history.map((h) =>
          h.broadcastId === frame.broadcastId ? { ...h, readCount: frame.readCount } : h
        ),
      }));
      emitSync({ type: "read", frame });
    },

    afterSend: (row) => {
      // Same path as a `broadcastSent` frame — whichever lands second merges.
      get().applyBroadcastSent({ broadcastlistId: row.broadcastlistId || "", broadcast: row });
    },
  };
});

// Save the open list whenever it changes — open, close, deleted, or 404.
useBroadcastStore.subscribe((state, prev) => {
  if (state.activeListId !== prev.activeListId) writeActiveList(state.activeListId);
});
