// Narrow vertical nav rail on the far left of the sidebar (sections, tools, profile).
import type { ComponentType, ReactNode } from "react";
import {
  AlarmClock,
  CalendarClock,
  CalendarDays,
  LogOut,
  Megaphone,
  MessageSquare,
  Moon,
  Palette,
} from "lucide-react";

import { AppLogo } from "@/components/shared/app-logo";
import { UserAvatar } from "@/components/shared/user-avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import { Hint } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/** Which list the sidebar is showing; drives the rail's active item. */
export type RailSection = "chats" | "broadcast";

interface SidebarRailProps {
  section: RailSection;
  /** Chats with unread messages — badge on the Chats item. */
  unreadChats: number;
  onChats: () => void;
  onBroadcast: () => void;
  onMeetings: () => void;
  onScheduled: () => void;
  onReminders: () => void;
  onNewGroup: () => void;

  profileName: string;
  profileSubtitle: string;
  profileAvatar?: string;

  isDark: boolean;
  onDarkChange: (dark: boolean) => void;
  accentSwatch?: string;
  onColorTheme: () => void;
  onLogout: () => void;
}

/**
 * The app's left navigation rail: sections and quick actions at the top, the
 * signed-in user (with theme + logout) at the bottom.
 */
export function SidebarRail({
  section,
  unreadChats,
  onChats,
  onBroadcast,
  onMeetings,
  onScheduled,
  onReminders,
  onNewGroup,
  profileName,
  profileSubtitle,
  profileAvatar,
  isDark,
  onDarkChange,
  accentSwatch,
  onColorTheme,
  onLogout,
}: SidebarRailProps) {
  return (
    <nav
      aria-label="Main"
      className="flex h-full w-[64px] shrink-0 flex-col items-center border-r border-border/50 bg-card/70 py-4"
    >
      {/* Brand */}
      <Hint label="XpertTalk" side="right">
        <div className="mb-5 flex items-center justify-center">
          <AppLogo className="drop-shadow-[0_2px_4px_rgba(0,0,0,0.18)] dark:drop-shadow-none" />
        </div>
      </Hint>

      {/* Sections & actions */}
      <div className="flex flex-1 flex-col items-center gap-2">
        <RailItem
          icon={MessageSquare}
          label="Chats"
          active={section === "chats"}
          badge={unreadChats}
          onClick={onChats}
        />
        <RailItem
          icon={Megaphone}
          label="Broadcast"
          active={section === "broadcast"}
          onClick={onBroadcast}
        />
        <RailItem icon={CalendarClock} label="Scheduled messages" onClick={onScheduled} />
        <RailItem icon={AlarmClock} label="Reminders" onClick={onReminders} />
        <RailItem icon={CalendarDays} label="Meetings" onClick={onMeetings} />
        <RailItem icon={GroupIcon} label="New group" onClick={onNewGroup} />
      </div>

      {/* Profile */}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          {/* Same right-side tooltip as the rail items. */}
          <Hint label={profileName || "Profile & settings"} side="right">
            <button
              type="button"
              aria-label="Profile and settings"
              className="flex cursor-pointer items-center justify-center rounded-full p-1 text-muted-foreground transition-colors hover:bg-primary/10 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
            >
              <UserAvatar src={profileAvatar} name={profileName} size="default" online />
            </button>
          </Hint>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          side="right"
          align="end"
          sideOffset={10}
          className="w-60 rounded-xl border-border/50 p-1.5"
        >
          <div className="flex items-center gap-3 px-2.5 pb-2.5 pt-1.5">
            <UserAvatar src={profileAvatar} name={profileName} size="default" online />
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-foreground">{profileName}</p>
              <p className="truncate text-[11px] text-muted-foreground">{profileSubtitle}</p>
            </div>
          </div>
          <DropdownMenuSeparator className="my-1" />
          <MenuRow onClick={() => onDarkChange(!isDark)}>
            <Moon className="h-4 w-4 text-primary" />
            <span className="flex-1 font-medium">Dark Mode</span>
            <Switch
              checked={isDark}
              onCheckedChange={onDarkChange}
              onClick={(e) => e.stopPropagation()}
              className="scale-[0.8]"
            />
          </MenuRow>
          <MenuRow onClick={onColorTheme}>
            <Palette className="h-4 w-4 shrink-0 text-primary" />
            <span className="flex-1 font-medium">Color Theme</span>
            {accentSwatch && (
              <span
                className="h-4 w-4 rounded-full ring-2 ring-background"
                style={{ backgroundColor: accentSwatch }}
              />
            )}
          </MenuRow>
          <DropdownMenuSeparator className="my-1" />
          <DropdownMenuItem onClick={onLogout} className="gap-2.5 rounded-lg px-2.5 py-2 text-sm">
            <LogOut className="h-4 w-4 text-primary" />
            Logout
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </nav>
  );
}

/** Icon button with tooltip, active highlight and optional unread badge. */
function RailItem({
  icon: Icon,
  label,
  active = false,
  badge = 0,
  onClick,
}: {
  icon: ComponentType<{ className?: string }>;
  label: string;
  active?: boolean;
  badge?: number;
  onClick: () => void;
}) {
  return (
    <Hint label={label} side="right">
      <button
        type="button"
        onClick={onClick}
        aria-label={label}
        aria-current={active ? "page" : undefined}
        className={cn(
          "relative flex h-11 w-11 cursor-pointer items-center justify-center rounded-xl transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
          active
            ? "bg-primary text-primary-foreground shadow-md [.dark:not(.accent-black)_&]:text-white"
            : "text-muted-foreground hover:bg-primary/10 hover:text-primary"
        )}
      >
        {/* Icon only — the name lives in the tooltip and aria-label. */}
        <Icon className="h-5 w-5" />
        {badge > 0 && (
          <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[9px] font-bold text-white ring-2 ring-card">
            {badge > 99 ? "99+" : badge}
          </span>
        )}
      </button>
    </Hint>
  );
}

/** A non-closing menu row (holds its own control, like a switch). */
function MenuRow({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <div
      role="menuitem"
      tabIndex={-1}
      onClick={onClick}
      className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm transition-colors hover:bg-accent"
    >
      {children}
    </div>
  );
}

/** The same people glyph the old "New group" header button used. */
function GroupIcon({ className }: { className?: string }) {
  return (
    <svg fill="currentColor" viewBox="0 -64 640 640" className={className} aria-hidden>
      <path d="M96 224c35.3 0 64-28.7 64-64s-28.7-64-64-64-64 28.7-64 64 28.7 64 64 64zm448 0c35.3 0 64-28.7 64-64s-28.7-64-64-64-64 28.7-64 64 28.7 64 64 64zm32 32h-64c-17.6 0-33.5 7.1-45.1 18.6 40.3 22.1 68.9 62 75.1 109.4h66c17.7 0 32-14.3 32-32v-32c0-35.3-28.7-64-64-64zm-256 0c61.9 0 112-50.1 112-112S381.9 32 320 32 208 82.1 208 144s50.1 112 112 112zm76.8 32h-8.3c-20.8 10-43.9 16-68.5 16s-47.6-6-68.5-16h-8.3C179.6 288 128 339.6 128 403.2V432c0 26.5 21.5 48 48 48h288c26.5 0 48-21.5 48-48v-28.8c0-63.6-51.6-115.2-115.2-115.2zm-223.7-13.4C161.5 263.1 145.6 256 128 256H64c-35.3 0-64 28.7-64 64v32c0 17.7 14.3 32 32 32h65.9c6.3-47.4 34.9-87.3 75.2-109.4z" />
    </svg>
  );
}
