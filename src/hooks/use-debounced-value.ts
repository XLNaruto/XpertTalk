// Generic debounce hook (e.g. for search inputs).
import { useEffect, useState } from "react";

/** Value that only updates after it has stopped changing for `delay` ms. */
export function useDebouncedValue<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = useState(value);

  // Restart the timer on every change; only the last value survives.
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);

  return debounced;
}
