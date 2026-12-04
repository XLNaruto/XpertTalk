// Mandatory polls: the user's pending count + list (the app-wide banner), and
// the open group's member names (so a poll bubble can say "For: Asha, Ravi").
import { create } from "zustand";
import {
  fetchPendingMandatoryPolls,
  type PendingMandatoryPoll,
} from "@/lib/polls";

interface MandatoryPollsStore {
  /** The FULL count from the server — replaced, never added to. */
  pendingCount: number;
  polls: PendingMandatoryPoll[];
  /** True once the list has answered at least once. */
  loaded: boolean;
  loading: boolean;
  /** The banner's list is open — a count change refetches it. */
  listOpen: boolean;
  /** chatuserId (string) → name, for the open group. */
  memberNames: Record<string, string>;

  /** GET chat/poll/mandatory/pending — the source of truth. */
  fetchPending: () => Promise<void>;
  /** `mandatoryPollsChanged` — arrives on both sockets; applying it twice is harmless. */
  applyPendingCount: (pendingCount: unknown) => void;
  setListOpen: (open: boolean) => void;
  setMembers: (members: Array<{ chatuserId: string | number; name?: string }>) => void;
  reset: () => void;
}

// Collapse overlapping fetches (two sockets, reconnect + open) into one.
let inFlight: Promise<void> | null = null;
let refetchQueued = false;

export const useMandatoryPollsStore = create<MandatoryPollsStore>((set, get) => ({
  pendingCount: 0,
  polls: [],
  loaded: false,
  loading: false,
  listOpen: false,
  memberNames: {},

  fetchPending: async () => {
    if (inFlight) {
      // Something may have changed since that request left — run once more.
      refetchQueued = true;
      return inFlight;
    }
    set({ loading: true });
    inFlight = (async () => {
      try {
        const result = await fetchPendingMandatoryPolls();
        if (result) {
          set({ pendingCount: result.pendingCount, polls: result.polls, loaded: true });
        }
      } finally {
        set({ loading: false });
        inFlight = null;
        if (refetchQueued) {
          refetchQueued = false;
          void get().fetchPending();
        }
      }
    })();
    return inFlight;
  },

  applyPendingCount: (pendingCount) => {
    const n = Number(pendingCount);
    if (!Number.isFinite(n) || n < 0) {
      void get().fetchPending();
      return;
    }
    const prev = get().pendingCount;
    set({ pendingCount: n });
    // The list may have changed: refetch it when it's on screen, or when it
    // no longer matches the count (so it's ready the moment it opens).
    if (get().listOpen || n !== get().polls.length || n !== prev) {
      void get().fetchPending();
    }
  },

  setListOpen: (open) => {
    set({ listOpen: open });
    if (open) void get().fetchPending();
  },

  setMembers: (members) => {
    const memberNames: Record<string, string> = {};
    for (const m of members || []) {
      if (m?.chatuserId != null && m.name) memberNames[String(m.chatuserId)] = m.name;
    }
    set({ memberNames });
  },

  reset: () =>
    set({ pendingCount: 0, polls: [], loaded: false, listOpen: false, memberNames: {} }),
}));
