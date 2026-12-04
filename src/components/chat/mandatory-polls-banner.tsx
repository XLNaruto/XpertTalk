// App-wide "You have N polls to answer" banner, with a list that jumps to each poll.
import { format, isSameDay } from "date-fns";
import { AlertCircle, ChevronRight, Loader2 } from "lucide-react";
import { BiPoll } from "react-icons/bi";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useMandatoryPollsStore } from "@/stores/mandatory-polls-store";
import { useOpenTalk } from "@/hooks/use-open-private-chat";
import type { PendingMandatoryPoll } from "@/lib/polls";
import { cn } from "@/lib/utils";

function formatWhen(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return isSameDay(d, new Date()) ? format(d, "h:mm a") : format(d, "d MMM, h:mm a");
}

/**
 * Shown while `pendingCount > 0`, so a user whose attendance is blocked knows
 * why and can fix it. The count is the server's — never computed here.
 */
export function MandatoryPollsBanner({ className }: { className?: string }) {
  const pendingCount = useMandatoryPollsStore((s) => s.pendingCount);
  const polls = useMandatoryPollsStore((s) => s.polls);
  const loading = useMandatoryPollsStore((s) => s.loading);
  const listOpen = useMandatoryPollsStore((s) => s.listOpen);
  const setListOpen = useMandatoryPollsStore((s) => s.setListOpen);
  const openTalk = useOpenTalk();

  if (pendingCount <= 0) return null;

  const openPoll = (poll: PendingMandatoryPoll) => {
    setListOpen(false);
    openTalk({ talkId: poll.talkId, talkType: "GROUP", name: poll.talkName, messageId: poll.messageId });
  };

  return (
    <div className={cn("px-3 pb-2", className)}>
      <Popover open={listOpen} onOpenChange={setListOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            className="flex w-full cursor-pointer items-center gap-2.5 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-left transition-colors hover:bg-amber-500/15"
          >
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-amber-500/20 text-amber-700 dark:text-amber-400">
              <AlertCircle className="h-4 w-4" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-semibold text-amber-800 dark:text-amber-300">
                You have {pendingCount} {pendingCount === 1 ? "poll" : "polls"} to answer
              </span>
              <span className="block truncate text-[11px] text-amber-700/80 dark:text-amber-400/80">
                Attendance is blocked until you answer
              </span>
            </span>
            <ChevronRight className="h-4 w-4 shrink-0 text-amber-700/70 dark:text-amber-400/70" />
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-[min(340px,calc(100vw-24px))] p-1.5">
          <p className="px-2 pb-1.5 pt-1 text-xs font-semibold text-muted-foreground">
            Mandatory polls
          </p>
          {polls.length === 0 ? (
            <div className="flex items-center justify-center py-6">
              {loading ? (
                <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
              ) : (
                <span className="text-xs text-muted-foreground">Nothing to answer right now.</span>
              )}
            </div>
          ) : (
            <ul className="max-h-80 space-y-0.5 overflow-y-auto">
              {polls.map((poll) => (
                <li key={poll.messageId}>
                  <button
                    type="button"
                    onClick={() => openPoll(poll)}
                    className="flex w-full cursor-pointer items-start gap-2.5 rounded-lg px-2 py-2 text-left hover:bg-accent"
                  >
                    <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-primary/12 text-primary">
                      <BiPoll className="h-3.5 w-3.5" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="line-clamp-2 text-[13px] font-medium leading-snug">
                        {poll.question}
                      </span>
                      <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
                        {poll.talkName}
                        {poll.createdBy?.name ? ` · ${poll.createdBy.name}` : ""}
                      </span>
                      {poll.expiresAt && (
                        <span className="mt-0.5 block text-[11px] font-medium text-amber-700 dark:text-amber-400">
                          Closes {formatWhen(poll.expiresAt)}
                        </span>
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </PopoverContent>
      </Popover>
    </div>
  );
}

export default MandatoryPollsBanner;
