import { useEffect, useRef } from "react";
import { useIsAuthenticated } from "@/lib/backend-react";
import { clearAppBadge, shouldClearOnAuthChange } from "@/lib/app-badge";

/**
 * Clears the app-icon badge at the moment a person signs out (signed in -> signed out), manually or by the idle timeout.
 * Opening the app already signed out does NOT clear it: pushes that arrived meanwhile are still waiting for them.
 */
export default function AppBadgeAuthSync() {
  const { isLoading, isAuthenticated } = useIsAuthenticated();
  const was = useRef<boolean | null>(null);
  useEffect(() => {
    if (isLoading) return;
    if (shouldClearOnAuthChange(was.current, isLoading, isAuthenticated)) void clearAppBadge();
    was.current = isAuthenticated;
  }, [isLoading, isAuthenticated]);
  return null;
}
