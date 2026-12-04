// Top-level chat page shell: picks sidebar / chat / broadcast panes per screen size.
import { useChatStore } from "@/stores/chat-store";
import useIsMobile from "@/hooks/use-is-mobile";
import { ChatSidebar } from "@/components/chat/chat-sidebar";
import { ChatArea } from "@/components/chat/chat-area";
import { EmptyState } from "@/components/chat/empty-state";
import { EventsSheet } from "@/components/events/events-sheet";
import { BroadcastSheet } from "@/components/broadcast/broadcast-sheet";
import { BroadcastChat } from "@/components/broadcast/broadcast-chat";
import { useBroadcastStore } from "@/stores/broadcast-store";
import { useEffect } from "react";
import { registerOpenTalk, useOpenTalk } from "@/hooks/use-open-private-chat";
import { RemindersSheet } from "@/components/reminders/reminders-sheet";
import { RemindCustomDialog } from "@/components/reminders/remind-me";
import { ScheduledSheet } from "@/components/scheduled/scheduled-sheet";
import { ScheduleComposer } from "@/components/scheduled/schedule-composer";

/** Root chat UI. Mobile shows one pane at a time; desktop shows sidebar + main pane. */
export function ChatLayout() {
  const isMobile = useIsMobile();
  const talkId = useChatStore((s) => s.activeChat.talkId);
  const receiverId = useChatStore((s) => s.activeChat.receiverId);
  const showChatArea = !!(talkId || receiverId);
  // An open broadcast list takes the main area, like a chat would.
  const showBroadcast = useBroadcastStore((s) => !!s.activeListId);

  // Mobile: show sidebar or chat area
  if (isMobile) {
    if (showBroadcast) {
      return (
        <div className="h-screen bg-background">
          <BroadcastChat />
          <Overlays />
        </div>
      );
    }
    if (showChatArea) {
      return (
        <div className="h-screen bg-background">
          <ChatArea />
          <Overlays />
        </div>
      );
    }
    return (
      <div className="h-screen overflow-hidden bg-background">
        <ChatSidebar />
        <Overlays />
      </div>
    );
  }

  // Desktop: sidebar + chat area
  return (
    <div className="flex h-screen overflow-hidden bg-background">
      <div className="h-full w-[clamp(384px,30vw,464px)] shrink-0 overflow-hidden">
        <ChatSidebar />
      </div>
      <div className="flex flex-1 flex-col overflow-hidden">
        {showBroadcast ? <BroadcastChat /> : showChatArea ? <ChatArea /> : <EmptyState />}
      </div>
      <Overlays />
    </div>
  );
}

/** Panels and dialogs that float over whichever layout is showing. */
function Overlays() {
  // Lets non-React callers (reminder toasts) open a chat at a message.
  const openTalk = useOpenTalk();
  useEffect(() => {
    registerOpenTalk(openTalk);
    return () => registerOpenTalk(null);
  }, [openTalk]);

  return (
    <>
      <EventsSheet />
      <BroadcastSheet />
      <RemindersSheet />
      <ScheduledSheet />
      <ScheduleComposer />
      <RemindCustomDialog />
    </>
  );
}
