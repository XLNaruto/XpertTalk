// Route guard for pages that need a logged-in user.
import { Navigate } from "react-router-dom";
import { useAuth } from "@/providers/auth-provider";
import type { PropsWithChildren } from "react";

/** Render children when logged in, otherwise redirect to /unauthorized. */
export function PrivateRoutes({ children }: PropsWithChildren) {
  const { auth } = useAuth();

  if (!auth) {
    return <Navigate to="/unauthorized" replace />;
  }

  return <>{children}</>;
}
