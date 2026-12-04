// Responsive layout switch: true below the mobile breakpoint.
import { useState, useEffect, useRef } from "react";

// Width (px) below which the app uses the single-pane mobile layout.
const MOBILE_BREAKPOINT = 992;

/** True when the window is narrower than MOBILE_BREAKPOINT; updates on resize (debounced 200ms). */
export default function useIsMobile(): boolean {
  const [isMobile, setIsMobile] = useState(
    () => window.innerWidth < MOBILE_BREAKPOINT
  );
  const timeout = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Re-check the width on window resize.
  useEffect(() => {
    const handleResize = () => {
      if (timeout.current) clearTimeout(timeout.current);
      timeout.current = setTimeout(() => {
        setIsMobile(window.innerWidth < MOBILE_BREAKPOINT);
      }, 200);
    };

    window.addEventListener("resize", handleResize);
    return () => {
      window.removeEventListener("resize", handleResize);
      if (timeout.current) clearTimeout(timeout.current);
    };
  }, []);

  return isMobile;
}
