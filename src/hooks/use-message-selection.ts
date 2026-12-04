// Multi-select mode for chat messages (bulk forward / delete).
import { useState, useEffect, useCallback } from "react";
import { toast } from "sonner";

// Most messages that can be selected at once.
const MAX_SELECTION = 20;

interface UseMessageSelectionOptions {
  /** Open chat — selection resets when it changes. */
  talkId: string;
  /** Current user's id, used to check which selected messages can be deleted. */
  chatuserId: string;
}

/**
 * Selection state plus toggle/enter/cancel helpers, and `canDeleteSelected` /
 * `canForwardSelected` flags for the selection toolbar.
 */
export default function useMessageSelection({
  talkId,
  chatuserId,
}: UseMessageSelectionOptions) {
  const [isSelectionMode, setIsSelectionMode] = useState(false);
  const [selectedMessages, setSelectedMessages] = useState<any[]>([]);

  // Reset on talk change
  useEffect(() => {
    setIsSelectionMode(false);
    setSelectedMessages([]);
  }, [talkId]);

  // Add or remove one message (capped at MAX_SELECTION).
  const toggleSelection = useCallback((messageObj: any) => {
    setSelectedMessages((prev) => {
      const exists = prev.find(
        (item: any) => item.messageId === messageObj.messageId
      );
      if (exists) {
        return prev.filter(
          (item: any) => item.messageId !== messageObj.messageId
        );
      }
      if (prev.length >= MAX_SELECTION) {
        toast.error(`You can select up to ${MAX_SELECTION} messages`);
        return prev;
      }
      return [...prev, messageObj];
    });
  }, []);

  // Toggle a group (e.g. an album): deselect all if all are selected, else add the rest.
  const toggleSelectionMultiple = useCallback((messageObjs: any[]) => {
    setSelectedMessages((prev) => {
      const ids = new Set(messageObjs.map((m: any) => m.messageId));
      const allSelected = messageObjs.every((m: any) =>
        prev.some((p: any) => p.messageId === m.messageId)
      );
      if (allSelected) {
        return prev.filter((item: any) => !ids.has(item.messageId));
      }
      const newItems = messageObjs.filter(
        (m: any) => !prev.some((p: any) => p.messageId === m.messageId)
      );
      if (prev.length + newItems.length > MAX_SELECTION) {
        toast.error(`You can select up to ${MAX_SELECTION} messages`);
        return prev;
      }
      return [...prev, ...newItems];
    });
  }, []);

  // Start selection mode with one message (or several) already selected.
  const enterSelectionMode = useCallback((messageObj: any) => {
    setIsSelectionMode(true);
    setSelectedMessages([messageObj]);
  }, []);

  const enterSelectionModeMultiple = useCallback((messageObjs: any[]) => {
    setIsSelectionMode(true);
    setSelectedMessages(messageObjs.slice(0, MAX_SELECTION));
    if (messageObjs.length > MAX_SELECTION) {
      toast.error(`You can select up to ${MAX_SELECTION} messages`);
    }
  }, []);

  // Leave selection mode and clear the selection.
  const cancelSelection = useCallback(() => {
    setIsSelectionMode(false);
    setSelectedMessages([]);
  }, []);

  // Admins are exempt from the 24-hour window; the restriction is employee-only.
  const isAdmin = (import.meta.env.VITE_APP_USER || "employee") === "admin";
  const canDeleteSelected = selectedMessages.every(
    (msg: any) =>
      String(msg.senderChatuserId) === String(chatuserId) &&
      (isAdmin ||
        Date.now() - new Date(msg.created).getTime() < 24 * 60 * 60 * 1000)
  );

  // A poll is bound to the talk it was created in — a forwarded copy would
  // carry no tally and could not be voted on, so one poll in the selection
  // takes Forward away.
  const canForwardSelected =
    selectedMessages.length > 0 &&
    selectedMessages.every((msg: any) => !msg.poll);

  return {
    isSelectionMode,
    selectedMessages,
    toggleSelection,
    toggleSelectionMultiple,
    enterSelectionMode,
    enterSelectionModeMultiple,
    cancelSelection,
    canDeleteSelected,
    canForwardSelected,
  };
}
