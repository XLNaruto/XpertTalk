// Tiny console wrapper: debug/info only print in dev builds, warn/error always print.
const isDev = import.meta.env.DEV;

/** Use instead of console.* so debug noise stays out of production. */
const logger = {
  debug: (...args: unknown[]) => {
    if (isDev) console.debug("[DEBUG]", ...args);
  },
  info: (...args: unknown[]) => {
    if (isDev) console.info("[INFO]", ...args);
  },
  warn: (...args: unknown[]) => {
    console.warn("[WARN]", ...args);
  },
  error: (...args: unknown[]) => {
    console.error("[ERROR]", ...args);
  },
};

export default logger;
