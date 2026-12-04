// App entry point: mounts React and wraps the routes in theme, auth and tooltip providers.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ThemeProvider } from "next-themes";
import "./index.css";
import { AuthProvider, AuthInit } from "@/providers/auth-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/sonner";
import AppRoutes from "@/routes/app-routes";
import { OfflineOverlay } from "@/components/shared/offline-overlay";

// Provider order matters: AuthInit needs AuthProvider, and routes need auth state.
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider attribute="class" defaultTheme="dark" enableSystem={false}>
      <AuthProvider>
        <AuthInit>
          <TooltipProvider>
            <AppRoutes />
            {/* Global toasts and the "you are offline" blocker sit above every page */}
            <Toaster />
            <OfflineOverlay />
          </TooltipProvider>
        </AuthInit>
      </AuthProvider>
    </ThemeProvider>
  </StrictMode>
);
