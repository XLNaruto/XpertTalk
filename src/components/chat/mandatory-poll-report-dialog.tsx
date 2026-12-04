// "View responses" for a mandatory poll: who answered and who hasn't (creator & super admin).
import { useEffect, useState } from "react";
import { format } from "date-fns";
import { Loader2, RefreshCw } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { UserAvatar } from "@/components/shared/user-avatar";
import { Button } from "@/components/ui/button";
import {
  fetchMandatoryPollReport,
  type MandatoryPollReport,
  type MandatoryReportPerson,
  type Poll,
} from "@/lib/polls";

interface MandatoryPollReportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  messageId: string;
  /** The live poll — a new revision while open refreshes the report. */
  poll: Poll;
}

/** Answered (by first answer time) and Not answered (by name). */
export function MandatoryPollReportDialog({
  open,
  onOpenChange,
  messageId,
  poll,
}: MandatoryPollReportDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[80vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-md">
        {/* Mounted only while open, so every open starts from a fresh load. */}
        {open && <ReportBody messageId={messageId} poll={poll} />}
      </DialogContent>
    </Dialog>
  );
}

function ReportBody({ messageId, poll }: { messageId: string; poll: Poll }) {
  const [report, setReport] = useState<MandatoryPollReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  // Bumped by "Try again" to re-run the load effect.
  const [attempt, setAttempt] = useState(0);

  // On open, on retry, and on every `pollUpdated` (revision / close) while
  // open. A superseded request (or one finishing after unmount) is dropped.
  useEffect(() => {
    let live = true;
    fetchMandatoryPollReport(messageId).then((result) => {
      if (!live) return;
      setLoading(false);
      if (result.report) {
        setReport(result.report);
        setError(null);
      } else {
        // 422 / 404 — shown as a message, never a logout.
        setError(result.error || "Couldn't load responses.");
      }
    });
    return () => {
      live = false;
    };
  }, [messageId, attempt, poll.revision, poll.isClosed]);

  const retry = () => {
    setLoading(true);
    setAttempt((n) => n + 1);
  };

  const answered = [...(report?.answered || [])].sort(
    (a, b) =>
      new Date(a.answeredAt || 0).getTime() -
      new Date(b.answeredAt || 0).getTime(),
  );
  const pending = [...(report?.pending || [])].sort((a, b) =>
    (a.name || "").localeCompare(b.name || ""),
  );

  return (
    <>
      <DialogHeader className="shrink-0 border-b border-border/50 px-5 py-4">
        <DialogTitle className="text-base">Responses</DialogTitle>
        <DialogDescription className="line-clamp-2">
          {poll.question}
        </DialogDescription>
        {report && (
          <p className="pt-1 text-sm font-semibold">
            {report.answeredCount} of {report.requiredCount} answered
            {report.isClosed && (
              <span className="ml-1.5 font-normal text-muted-foreground">
                · Closed
              </span>
            )}
          </p>
        )}
      </DialogHeader>

      {!report && loading && (
        <div className="flex items-center justify-center py-12">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        </div>
      )}

      {!report && !loading && error && (
        <div className="flex flex-col items-center gap-3 px-5 py-10 text-center">
          <p className="text-sm text-muted-foreground">{error}</p>
          <Button variant="outline" size="sm" onClick={retry}>
            <RefreshCw className="h-3.5 w-3.5" /> Try again
          </Button>
        </div>
      )}

      {report && (
        <Tabs
          defaultValue="pending"
          className="flex min-h-0 flex-1 flex-col gap-0"
        >
          <div className="shrink-0 px-5 pt-3">
            <TabsList className="w-full">
              <TabsTrigger value="pending" className="flex-1 text-xs">
                Not answered ({report.pendingCount})
              </TabsTrigger>
              <TabsTrigger value="answered" className="flex-1 text-xs">
                Answered ({report.answeredCount})
              </TabsTrigger>
            </TabsList>
          </div>
          <TabsContent
            value="pending"
            className="mt-0 min-h-0 flex-1 overflow-y-auto px-3 py-2"
          >
            <PeopleList people={pending} empty="Everyone has answered." />
          </TabsContent>
          <TabsContent
            value="answered"
            className="mt-0 min-h-0 flex-1 overflow-y-auto px-3 py-2"
          >
            <PeopleList people={answered} empty="No answers yet." showTime />
          </TabsContent>
        </Tabs>
      )}
    </>
  );
}

function PeopleList({
  people,
  empty,
  showTime = false,
}: {
  people: MandatoryReportPerson[];
  empty: string;
  showTime?: boolean;
}) {
  if (!people.length) {
    return (
      <p className="py-8 text-center text-sm text-muted-foreground">{empty}</p>
    );
  }
  return (
    <ul className="space-y-0.5">
      {people.map((person) => (
        <li
          key={`${person.userType}-${person.chatuserId}`}
          className="flex items-center gap-3 rounded-lg px-2 py-2"
        >
          {/* `profile: null` → the initials avatar. */}
          <UserAvatar
            src={person.profile || undefined}
            name={person.name}
            size="sm"
          />
          <span className="min-w-0 flex-1 truncate text-sm font-medium">
            {person.name}
          </span>
          {showTime && person.answeredAt && (
            <span className="shrink-0 text-[11px] text-muted-foreground">
              {format(new Date(person.answeredAt), "d MMM, h:mm a")}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

export default MandatoryPollReportDialog;
