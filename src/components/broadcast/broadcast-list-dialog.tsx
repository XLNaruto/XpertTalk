// Side-sheet form to create a broadcast list, rename one, or add people to it.
import { useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import {
  addBroadcastMembers,
  createBroadcastList,
  LIST_NAME_MAX,
  listTitle,
  MIN_MEMBERS,
  renameBroadcastList,
  type Candidate,
  type CreatedList,
} from "@/lib/broadcast-api";
import { useBroadcastStore } from "@/stores/broadcast-store";
import { RecipientPicker } from "@/components/broadcast/recipient-picker";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/** Which form to show; `null` (in props) means the sheet is closed. */
export type ListDialogMode =
  | { kind: "create" }
  /** `name` is the saved name ("" for an unnamed list) — it prefills the field. */
  | { kind: "rename"; broadcastlistId: string; name: string }
  /** `title` is the list's displayName, for the dialog heading. */
  | { kind: "add"; broadcastlistId: string; title: string };

interface BroadcastListDialogProps {
  mode: ListDialogMode | null;
  onOpenChange: (open: boolean) => void;
  /** Create: the new list. Add/rename: called after success so the host can refresh. */
  onDone?: (created?: CreatedList) => void;
}

/** Heading + helper text per mode. */
const COPY = {
  create: {
    title: "New broadcast list",
    description:
      "Each person gets your message in their own private chat with you. Nobody sees who else it went to.",
  },
  rename: {
    title: "Rename list",
    description: "Only you can see this name. Leave it empty to show the recipients' names instead.",
  },
  add: { title: "Add people", description: "They'll get future broadcasts to this list." },
};

/** The body mounts per open, so all state starts fresh each time. */
export function BroadcastListDialog({ mode, onOpenChange, onDone }: BroadcastListDialogProps) {
  const [submitting, setSubmitting] = useState(false);
  const copy = mode ? COPY[mode.kind] : COPY.create;

  return (
    <Sheet open={!!mode} onOpenChange={(next) => !submitting && onOpenChange(next)}>
      {/* Header and footer stay put; only the form between them scrolls. */}
      <SheetContent
        side="right"
        className="flex w-full flex-col gap-0 overflow-hidden p-0 sm:max-w-md"
      >
        <SheetHeader className="shrink-0 border-b border-border px-5 py-4 pr-12">
          <SheetTitle className="text-base">
            {mode?.kind === "add" ? `Add people to ${mode.title}` : copy.title}
          </SheetTitle>
          <SheetDescription>{copy.description}</SheetDescription>
        </SheetHeader>
        {mode && (
          <ListForm
            key={mode.kind + ("broadcastlistId" in mode ? mode.broadcastlistId : "")}
            mode={mode}
            submitting={submitting}
            setSubmitting={setSubmitting}
            onClose={() => onOpenChange(false)}
            onDone={onDone}
          />
        )}
      </SheetContent>
    </Sheet>
  );
}

/** Form body: name field (create/rename) and recipient picker (create/add). */
function ListForm({
  mode,
  submitting,
  setSubmitting,
  onClose,
  onDone,
}: {
  mode: ListDialogMode;
  submitting: boolean;
  setSubmitting: (v: boolean) => void;
  onClose: () => void;
  onDone?: (created?: CreatedList) => void;
}) {
  const [name, setName] = useState(mode.kind === "rename" ? mode.name : "");
  const [people, setPeople] = useState<Candidate[]>([]);
  const [nameError, setNameError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const patchList = useBroadcastStore((s) => s.patchList);
  const removeList = useBroadcastStore((s) => s.removeList);

  const showName = mode.kind !== "add";
  const showPicker = mode.kind !== "rename";
  const trimmed = name.trim();

  // Validate, then call create / rename / add-members depending on mode; patch the store on success.
  const submit = async () => {
    setFormError(null);
    // The name is optional everywhere — an unnamed list is titled by its members.
    if (showName && trimmed.length > LIST_NAME_MAX) {
      return setNameError(`Keep the name under ${LIST_NAME_MAX} characters.`);
    }
    if (mode.kind === "add" && people.length === 0) {
      return setFormError("Pick at least one person.");
    }
    if (mode.kind === "create" && people.length < MIN_MEMBERS) {
      return setFormError(`Pick at least ${MIN_MEMBERS} people.`);
    }

    setSubmitting(true);
    const ids = people.map((p) => p.chatuserId);

    if (mode.kind === "create") {
      const result = await createBroadcastList(trimmed, ids);
      setSubmitting(false);
      if (!result.ok) return handleFail(result.status, result.message);
      const skipped = result.data.skipped.length;
      toast.success(`"${listTitle(result.data)}" created`, {
        description:
          skipped > 0
            ? `${skipped} ${skipped === 1 ? "person" : "people"} couldn't be added.`
            : undefined,
      });
      onDone?.(result.data);
      onClose();
      return;
    }

    if (mode.kind === "rename") {
      if (trimmed === mode.name) {
        setSubmitting(false);
        onClose();
        return;
      }
      const result = await renameBroadcastList(mode.broadcastlistId, trimmed);
      setSubmitting(false);
      if (!result.ok) return handleFail(result.status, result.message);
      // A cleared name falls back to a member-derived title only the server
      // knows; onDone / broadcastListUpdated bring it.
      patchList(
        mode.broadcastlistId,
        trimmed ? { name: trimmed, displayName: trimmed } : { name: null }
      );
      toast.success(trimmed ? "List renamed" : "Name removed");
      onDone?.();
      onClose();
      return;
    }

    const result = await addBroadcastMembers(mode.broadcastlistId, ids);
    setSubmitting(false);
    if (!result.ok) return handleFail(result.status, result.message);
    patchList(mode.broadcastlistId, { memberCount: result.data.memberCount });
    const notVisible = (result.data.skipped || []).filter((s) => s.reason === "NOT_VISIBLE").length;
    toast.success(
      `Added ${result.data.added} ${result.data.added === 1 ? "person" : "people"}`,
      notVisible > 0
        ? { description: `${notVisible} couldn't be added.` }
        : undefined
    );
    onDone?.();
    onClose();
  };

  // 409 = name clash (show on the field); 404 = list gone (drop it and close); else form error.
  const handleFail = (status: number | null, message: string) => {
    if (status === 409) {
      setNameError(message);
      return;
    }
    if (status === 404 && mode.kind !== "create") {
      toast.error(message);
      removeList(mode.broadcastlistId);
      onClose();
      return;
    }
    setFormError(message);
  };

  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
        {showName && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label htmlFor="broadcast-list-name">
                Broadcast name{" "}
                <span className="font-normal text-muted-foreground">(optional)</span>
              </Label>
              <span className="text-[11px] text-muted-foreground">
                {trimmed.length}/{LIST_NAME_MAX}
              </span>
            </div>
            <Input
              id="broadcast-list-name"
              value={name}
              maxLength={LIST_NAME_MAX}
              placeholder={mode.kind === "create" ? "e.g. Site supervisors" : "Unnamed list"}
              aria-invalid={!!nameError}
              autoFocus
              onChange={(e) => {
                setName(e.target.value);
                setNameError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && mode.kind === "rename") submit();
              }}
            />
            {nameError && <p className="text-xs font-medium text-destructive">{nameError}</p>}
          </div>
        )}

        {showPicker && (
          // Grows to fill the panel so the people list uses the full height.
          <div className="flex min-h-0 flex-1 flex-col gap-1.5">
            {showName && <Label>Recipients</Label>}
            <RecipientPicker
              className="flex-1"
              broadcastlistId={mode.kind === "add" ? mode.broadcastlistId : undefined}
              value={people}
              onChange={(next) => {
                setPeople(next);
                setFormError(null);
              }}
            />
            {mode.kind === "create" && people.length < MIN_MEMBERS && (
              <p className="text-[11px] text-muted-foreground">
                Pick at least {MIN_MEMBERS} people
                {people.length === 1 ? " — 1 more to go." : "."}
              </p>
            )}
          </div>
        )}

        {formError && <p className="text-xs font-medium text-destructive">{formError}</p>}
      </div>

      <SheetFooter className="mt-0 shrink-0 flex-row justify-end border-t border-border bg-background px-5 py-3">
        <Button variant="outline" onClick={onClose} disabled={submitting}>
          Cancel
        </Button>
        <Button
          onClick={submit}
          disabled={
            submitting ||
            (mode.kind === "add" && people.length === 0) ||
            (mode.kind === "create" && people.length < MIN_MEMBERS)
          }
          className="[.dark:not(.accent-black)_&]:text-white"
        >
          {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
          {mode.kind === "create"
            ? "Create list"
            : mode.kind === "rename"
              ? "Save"
              : `Add${people.length ? ` ${people.length}` : ""}`}
        </Button>
      </SheetFooter>
    </>
  );
}
