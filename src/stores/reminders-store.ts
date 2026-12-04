/**
 * Message reminders store.
 *
 * REST is the source of truth: the list is fetched when the panel opens or the
 * tab changes. `messageReminderUpdated` upserts by id in between, and
 * `messageReminderDue` shows a toast — once per reminder, however many times
 * it (or the matching push) arrives.
 */
import { create } from "zustand";
import { toast } from "sonner";

import {
  cancelReminder,
  createReminder,
  fetchReminders,
  friendlyDateTime,
  mintClientReminderId,
  reminderBucket,
  reminderPreview,
  type Reminder,
  type ReminderCounts,
  type ReminderFilter,
  type ReminderFrame,
} from "@/lib/reminders-api";
import { parseServerDate } from "@/lib/event-reminders";
import { openTalk, type TalkTarget } from "@/hooks/use-open-private-chat";

// Page size for list fetches, and zeroed tab counts before the first load.
const PAGE = 50;
const EMPTY_COUNTS: ReminderCounts = { upcoming: 0, sent: 0, missed: 0, cancelled: 0, all: 0 };

/** Reminders already toasted — the socket and the push can both deliver one. */
const announced = new Set<string>();
/** Last known bucket per reminder, so a live update can move the tab counts. */
const knownBucket = new Map<string, Exclude<ReminderFilter, "ALL">>();

// Maps a filter tab to its field in `ReminderCounts`.
const COUNT_KEY: Record<Exclude<ReminderFilter, "ALL">, keyof ReminderCounts> = {
  UPCOMING: "upcoming",
  SENT: "sent",
  MISSED: "missed",
  CANCELLED: "cancelled",
};

// Whether a reminder should appear under the current filter tab.
function belongs(r: Reminder, filter: ReminderFilter) {
  return filter === "ALL" || reminderBucket(r) === filter;
}

// Return a sorted copy: UPCOMING soonest first, other tabs most recent first.
function sortFor(filter: ReminderFilter, list: Reminder[]): Reminder[] {
  const t = (iso: string | null) => parseServerDate(iso)?.getTime() ?? 0;
  const copy = [...list];
  if (filter === "UPCOMING") return copy.sort((a, b) => t(a.remindAt) - t(b.remindAt));
  // Most recent first: when it fired / was cancelled / will fire.
  const key = (r: Reminder) => t(r.sentAt || r.cancelledAt || r.remindAt);
  return copy.sort((a, b) => key(b) - key(a));
}

interface RemindersStore {
  /** Whether the reminders panel is open. */
  isOpen: boolean;
  /** Active tab (UPCOMING, SENT, MISSED, CANCELLED, ALL). */
  filter: ReminderFilter;
  /** Loaded page(s) for the current tab, per-tab badge counts, and the tab's total. */
  reminders: Reminder[];
  counts: ReminderCounts;
  total: number;
  // Fetch status for the current tab
  loading: boolean;
  loaded: boolean;
  error: string | null;

  /** The message whose "Custom…" picker is open. */
  customFor: string | null;

  /** Open the panel and fetch the first page. */
  open: () => void;
  close: () => void;
  /** Switch tab, clear the list and refetch. */
  setFilter: (f: ReminderFilter) => void;
  /** Refetch the first page (and counts) for the current tab. */
  refresh: () => Promise<void>;
  /** Append the next page (infinite scroll), skipping duplicates. */
  loadMore: () => Promise<void>;

  /** Set a reminder `minutes` from now. Resolves true on success. */
  create: (messageId: string, minutes: number) => Promise<boolean>;
  /** Cancel a reminder on the server; refreshes if it already fired. */
  cancel: (id: string) => Promise<void>;
  // Open/close the "Custom…" date-time picker for one message
  openCustom: (messageId: string) => void;
  closeCustom: () => void;

  /** `messageReminderUpdated` (and our own REST answers). */
  upsert: (reminder: Reminder) => void;
  /** `messageReminderDue` or a foreground push — toast it once. */
  announceDue: (
    frame: Partial<ReminderFrame> & { title?: string; body?: string; target?: TalkTarget }
  ) => void;
}

/** Global store for the reminders panel, reminder creation and due-reminder toasts. */
export const useRemindersStore = create<RemindersStore>((set, get) => ({
  isOpen: false,
  filter: "UPCOMING",
  reminders: [],
  counts: EMPTY_COUNTS,
  total: 0,
  loading: false,
  loaded: false,
  error: null,
  customFor: null,

  open: () => {
    set({ isOpen: true });
    get().refresh();
  },
  close: () => set({ isOpen: false }),
  setFilter: (filter) => {
    set({ filter, reminders: [], loaded: false });
    get().refresh();
  },

  refresh: async () => {
    const filter = get().filter;
    set({ loading: true });
    const result = await fetchReminders({ status: filter, limit: PAGE, offset: 0 });
    if (get().filter !== filter) return; // tab changed meanwhile
    if (!result.ok) {
      set({ loading: false, loaded: true, error: result.message });
      return;
    }
    result.data.reminders.forEach((r) => knownBucket.set(r.messagereminderId, reminderBucket(r)));
    set({
      reminders: result.data.reminders,
      counts: result.data.counts,
      total: result.data.total,
      loading: false,
      loaded: true,
      error: null,
    });
  },

  loadMore: async () => {
    const { loading, reminders, total, filter } = get();
    if (loading || reminders.length >= total) return;
    set({ loading: true });
    const result = await fetchReminders({ status: filter, limit: PAGE, offset: reminders.length });
    if (get().filter !== filter) return;
    if (!result.ok) {
      set({ loading: false });
      toast.error(result.message);
      return;
    }
    const seen = new Set(get().reminders.map((r) => r.messagereminderId));
    result.data.reminders.forEach((r) => knownBucket.set(r.messagereminderId, reminderBucket(r)));
    set((s) => ({
      reminders: [...s.reminders, ...result.data.reminders.filter((r) => !seen.has(r.messagereminderId))],
      total: result.data.total,
      counts: result.data.counts,
      loading: false,
    }));
  },

  create: async (messageId, minutes) => {
    // One key per "set reminder" action, reused by its Retry, so a lost
    // answer never leaves two reminders behind.
    const clientReminderId = mintClientReminderId();
    const attempt = async (): Promise<boolean> => {
      const result = await createReminder({ messageId, minutes, clientReminderId });
      if (result.ok) {
        const r = result.data.reminder;
        get().upsert(r);
        const at = parseServerDate(r.remindAt);
        toast.success(at ? `Reminder set for ${friendlyDateTime(at)}` : "Reminder set", {
          description: "Only you will be notified.",
          action: { label: "Undo", onClick: () => get().cancel(r.messagereminderId) },
        });
        return true;
      }
      if (result.kind === "transport") {
        toast.error("Couldn't confirm the reminder", {
          description: "Retrying is safe — you won't get two.",
          action: { label: "Retry", onClick: () => void attempt() },
        });
        return false;
      }
      toast.error(result.message);
      return false;
    };
    return attempt();
  },

  cancel: async (id) => {
    const result = await cancelReminder(id);
    if (result.ok) {
      get().upsert(result.data.reminder);
      toast.success("Reminder cancelled");
      return;
    }
    toast.error(result.message);
    // 422: it fired meanwhile — the list is stale.
    if (result.kind === "rejected") get().refresh();
  },

  openCustom: (messageId) => set({ customFor: messageId }),
  closeCustom: () => set({ customFor: null }),

  upsert: (r) => {
    if (!r?.messagereminderId) return;
    const id = r.messagereminderId;
    const next = reminderBucket(r);
    const prev = knownBucket.get(id);
    knownBucket.set(id, next);

    set((s) => {
      // Move the tab counts when the bucket changed (or the reminder is new).
      let counts = s.counts;
      if (prev !== next) {
        counts = { ...counts };
        if (prev) counts[COUNT_KEY[prev]] = Math.max(0, counts[COUNT_KEY[prev]] - 1);
        else counts.all += 1;
        counts[COUNT_KEY[next]] += 1;
      }
      const inList = s.reminders.some((x) => x.messagereminderId === id);
      let reminders = s.reminders;
      if (belongs(r, s.filter)) {
        reminders = sortFor(
          s.filter,
          inList ? s.reminders.map((x) => (x.messagereminderId === id ? r : x)) : [r, ...s.reminders]
        );
      } else if (inList) {
        reminders = s.reminders.filter((x) => x.messagereminderId !== id);
      }
      return { reminders, counts };
    });
  },

  announceDue: (frame) => {
    const id = frame.messagereminderId || frame.reminder?.messagereminderId;
    if (!id || announced.has(id)) return;
    announced.add(id);
    const r = frame.reminder;
    if (r) get().upsert(r);

    const title =
      frame.title ||
      (r ? (r.talk?.isSelfChat ? "⏰ Reminder" : `⏰ Reminder · ${r.talk?.name || "Chat"}`) : "⏰ Reminder");
    const body =
      frame.body ||
      (r
        ? `${r.message?.sender?.isMe ? "You" : r.message?.sender?.name || ""}: ${reminderPreview(r.message)}`
        : "");
    // Where "Open" goes: the reminder's chat, or (from a push) its talk fields.
    const target: TalkTarget | undefined =
      r?.talk?.talkId && !r.message?.isDeleted
        ? {
            talkId: r.talk.talkId,
            talkType: r.talk.talkType,
            chatuserId: r.talk.chatuserId,
            userType: r.talk.userType,
            name: r.talk.name,
            profile: r.talk.profile,
            messageId: r.message.messageId,
          }
        : frame.target?.talkId
          ? frame.target
          : undefined;
    toast(title, {
      description: body,
      duration: 15_000,
      action: target ? { label: "Open", onClick: () => openTalk(target) } : undefined,
    });
  },
}));
