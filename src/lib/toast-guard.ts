/**
 * Toasts render outside every Sheet / Dialog, so Radix counts a click on one
 * (e.g. "Undo") as a click outside and closes the open panel. Wrap a
 * Content's `onInteractOutside` with this to ignore interactions that land on
 * a toast, while still calling the caller's own handler for everything else.
 */
type OutsideEvent = { target: EventTarget | null; preventDefault: () => void };

/** Wrap an `onInteractOutside` handler so clicks on a Sonner toast don't close the panel. */
export function ignoreToastInteractions<E extends OutsideEvent>(handler?: (event: E) => void) {
  return (event: E) => {
    const target = event.target as Element | null;
    if (target?.closest?.("[data-sonner-toaster]")) {
      event.preventDefault();
      return;
    }
    handler?.(event);
  };
}
