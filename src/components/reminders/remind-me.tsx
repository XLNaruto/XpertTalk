// "Remind me" on a message: context-menu presets and a custom date/time dialog.
import { useMemo, useState } from "react";
import { addDays, addMinutes, format } from "date-fns";
import { AlarmClock, Loader2 } from "lucide-react";

import { minutesUntil, reminderTimeError } from "@/lib/reminders-api";
import { useRemindersStore } from "@/stores/reminders-store";
import { Button } from "@/components/ui/button";
import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "@/components/ui/context-menu";
import { DatePicker } from "@/components/ui/date-picker";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { TimePicker, type TimeValue } from "@/components/ui/time-picker";
import { cn } from "@/lib/utils";

/** Shared styling for the context-menu items. */
const ITEM = "gap-2 rounded-lg px-2.5 py-2 text-sm";

/** Quick "remind me in N minutes" options shown in the submenu. */
const PRESETS: { label: string; minutes: () => number }[] = [
  { label: "In 2 minutes", minutes: () => 2 },
  { label: "In 5 minutes", minutes: () => 5 },
  { label: "In 10 minutes", minutes: () => 10 },
  { label: "In 15 minutes", minutes: () => 15 },
  { label: "In 30 minutes", minutes: () => 30 },
  { label: "In 45 minutes", minutes: () => 45 },
  { label: "In 1 hour", minutes: () => 60 },
];

/**
 * "Remind me" for a message's context menu: quick presets plus "Custom…".
 * Private — nobody else in the chat can tell a reminder was set.
 */
export function RemindMeSubmenu({ messageId }: { messageId: string }) {
  const create = useRemindersStore((s) => s.create);
  const openCustom = useRemindersStore((s) => s.openCustom);
  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger className={ITEM}>
        <AlarmClock className="h-4 w-4" /> Remind me
      </ContextMenuSubTrigger>
      <ContextMenuSubContent className="min-w-[190px] rounded-xl border-border/50 bg-popover p-1.5 shadow-xl">
        {PRESETS.map((p) => (
          <ContextMenuItem
            key={p.label}
            className={ITEM}
            onClick={() => void create(messageId, p.minutes())}
          >
            {p.label}
          </ContextMenuItem>
        ))}
        <ContextMenuSeparator />
        <ContextMenuItem className={ITEM} onClick={() => openCustom(messageId)}>
          Custom…
        </ContextMenuItem>
      </ContextMenuSubContent>
    </ContextMenuSub>
  );
}

/** Mounted once; opens for whichever message asked for "Custom…". */
export function RemindCustomDialog() {
  const messageId = useRemindersStore((s) => s.customFor);
  const closeCustom = useRemindersStore((s) => s.closeCustom);
  return (
    <Dialog open={!!messageId} onOpenChange={(o) => !o && closeCustom()}>
      <DialogContent className="sm:max-w-sm">
        {messageId && <CustomForm key={messageId} messageId={messageId} onDone={closeCustom} />}
      </DialogContent>
    </Dialog>
  );
}

/** Date + time picker form; defaults to ~1 hour from now (minutes rounded up to 5). */
function CustomForm({ messageId, onDone }: { messageId: string; onDone: () => void }) {
  const create = useRemindersStore((s) => s.create);
  const initial = useMemo(() => addMinutes(new Date(), 60), []);
  const [date, setDate] = useState<Date | null>(initial);
  const [time, setTime] = useState<TimeValue | null>({
    hours: initial.getHours(),
    minutes: Math.ceil(initial.getMinutes() / 5) * 5 % 60,
  });
  const [saving, setSaving] = useState(false);

  // Combine the picked date and time into one Date (null until both are set).
  const when = useMemo(() => {
    if (!date || !time) return null;
    const d = new Date(date);
    d.setHours(time.hours, time.minutes, 0, 0);
    return d;
  }, [date, time]);

  const error = reminderTimeError(when);

  // The API takes minutes-from-now, so convert the chosen time before creating.
  const submit = async () => {
    if (error || !when) return;
    setSaving(true);
    const ok = await create(messageId, minutesUntil(when));
    setSaving(false);
    if (ok) onDone();
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          <AlarmClock className="h-5 w-5 text-primary" /> Remind me
        </DialogTitle>
        <DialogDescription>Only you will see this reminder.</DialogDescription>
      </DialogHeader>
      <div className="grid grid-cols-2 gap-2">
        <DatePicker
          value={date}
          onChange={setDate}
          minDate={new Date()}
          maxDate={addDays(new Date(), 30)}
        />
        <TimePicker value={time} onChange={setTime} date={date} minuteStep={5} />
      </div>
      <p className={cn("text-xs", error ? "text-destructive" : "text-muted-foreground")}>
        {error || (when ? `Reminder on ${format(when, "EEEE d MMM, hh:mm a")}` : "")}
      </p>
      <DialogFooter>
        <Button variant="outline" onClick={onDone} disabled={saving}>
          Cancel
        </Button>
        <Button
          onClick={submit}
          disabled={!!error || saving}
          className="[.dark:not(.accent-black)_&]:text-white"
        >
          {saving && <Loader2 className="h-4 w-4 animate-spin" />}
          Set reminder
        </Button>
      </DialogFooter>
    </>
  );
}
