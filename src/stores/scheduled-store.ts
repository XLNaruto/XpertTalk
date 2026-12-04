/**
 * Scheduled messages store.
 *
 * REST is the source of truth (fetched when the panel opens or the tab
 * changes); `scheduledMessageUpdated` upserts by id in between so other
 * devices stay in step. The messages themselves arrive as ordinary messages.
 */
import { create } from "zustand";
import { toast } from "sonner";

import {
  cancelScheduled,
  fetchScheduled,
  scheduledBucket,
  scheduledDate,
  type ScheduledFilter,
  type ScheduledFrame,
  type ScheduledMessage,
} from "@/lib/scheduled-api";

// Page size for list fetches.
const PAGE = 50;

/** Composer dialog state: creating a new scheduled message or editing an existing one. */
export type ComposerState =
  | { mode: "create" }
  | { mode: "edit"; item: ScheduledMessage };

// Whether a message should appear under the current filter tab.
function belongs(m: ScheduledMessage, filter: ScheduledFilter) {
  return filter === "ALL" || scheduledBucket(m) === filter;
}

// Return a sorted copy matching the server's order for this filter.
function sortFor(filter: ScheduledFilter, list: ScheduledMessage[]) {
  const t = (m: ScheduledMessage) => scheduledDate(m)?.getTime() ?? 0;
  // UPCOMING is soonest first; everything else newest first (like the server).
  return [...list].sort((a, b) => (filter === "UPCOMING" ? t(a) - t(b) : t(b) - t(a)));
}

interface ScheduledStore {
  /** Whether the scheduled-messages panel is open. */
  isOpen: boolean;
  /** Active tab (UPCOMING, ALL, ...). */
  filter: ScheduledFilter;
  /** Loaded page(s) for the current filter, plus the server's total count. */
  items: ScheduledMessage[];
  total: number;
  // Fetch status for the current filter
  loading: boolean;
  loaded: boolean;
  error: string | null;
  /** Open create/edit dialog, or null when closed. */
  composer: ComposerState | null;

  /** Open the panel and fetch the first page. */
  open: () => void;
  close: () => void;
  /** Switch tab, clear the list and refetch. */
  setFilter: (f: ScheduledFilter) => void;
  /** Refetch the first page for the current filter. */
  refresh: () => Promise<void>;
  /** Append the next page (infinite scroll), skipping duplicates. */
  loadMore: () => Promise<void>;
  /** Cancel a scheduled message on the server and update the list. */
  cancel: (id: string) => Promise<void>;

  // Composer dialog open/close
  openComposer: (state: ComposerState) => void;
  closeComposer: () => void;

  /** Insert/replace/remove one item by id depending on whether it fits the current filter. */
  upsert: (m: ScheduledMessage) => void;
  /** Handle a `scheduledMessageUpdated` socket frame. */
  applyFrame: (frame: ScheduledFrame) => void;
}

/** Global store for the scheduled-messages panel and composer. */
export const useScheduledStore = create<ScheduledStore>((set, get) => ({
  isOpen: false,
  filter: "UPCOMING",
  items: [],
  total: 0,
  loading: false,
  loaded: false,
  error: null,
  composer: null,

  open: () => {
    set({ isOpen: true });
    get().refresh();
  },
  close: () => set({ isOpen: false }),
  setFilter: (filter) => {
    set({ filter, items: [], loaded: false });
    get().refresh();
  },

  refresh: async () => {
    const filter = get().filter;
    set({ loading: true });
    const result = await fetchScheduled({ status: filter, limit: PAGE, offset: 0 });
    // Tab changed while fetching — drop this stale response.
    if (get().filter !== filter) return;
    if (!result.ok) {
      set({ loading: false, loaded: true, error: result.message });
      return;
    }
    set({
      items: result.data.scheduledMessages,
      total: result.data.total,
      loading: false,
      loaded: true,
      error: null,
    });
  },

  loadMore: async () => {
    const { loading, items, total, filter } = get();
    if (loading || items.length >= total) return;
    set({ loading: true });
    const result = await fetchScheduled({ status: filter, limit: PAGE, offset: items.length });
    if (get().filter !== filter) return;
    if (!result.ok) {
      set({ loading: false });
      toast.error(result.message);
      return;
    }
    const seen = new Set(get().items.map((m) => m.scheduledmessageId));
    set((s) => ({
      items: [
        ...s.items,
        ...result.data.scheduledMessages.filter((m) => !seen.has(m.scheduledmessageId)),
      ],
      total: result.data.total,
      loading: false,
    }));
  },

  cancel: async (id) => {
    const result = await cancelScheduled(id);
    if (result.ok) {
      get().upsert(result.data);
      toast.success("Scheduled message cancelled");
      return;
    }
    toast.error(result.message);
    // 422: it's being sent or already went out — show the truth.
    if (result.kind === "rejected") get().refresh();
  },

  openComposer: (composer) => set({ composer }),
  closeComposer: () => set({ composer: null }),

  upsert: (m) => {
    if (!m?.scheduledmessageId) return;
    const id = m.scheduledmessageId;
    set((s) => {
      const inList = s.items.some((x) => x.scheduledmessageId === id);
      if (belongs(m, s.filter)) {
        return {
          items: sortFor(
            s.filter,
            inList ? s.items.map((x) => (x.scheduledmessageId === id ? m : x)) : [m, ...s.items]
          ),
          total: inList ? s.total : s.total + 1,
        };
      }
      if (inList) {
        return {
          items: s.items.filter((x) => x.scheduledmessageId !== id),
          total: Math.max(0, s.total - 1),
        };
      }
      return s;
    });
    // An open editor on a message that just went out (or was cancelled
    // elsewhere) can't be saved any more — say so instead of failing on Save.
    const c = get().composer;
    if (c?.mode === "edit" && c.item.scheduledmessageId === id && !m.canEdit) {
      set({ composer: null });
      toast.info(
        m.status === "CANCELLED"
          ? "This scheduled message was cancelled."
          : "This message is being sent and can no longer be changed."
      );
    }
  },

  applyFrame: (frame) => {
    if (frame?.scheduledMessage) get().upsert(frame.scheduledMessage);
  },
}));
