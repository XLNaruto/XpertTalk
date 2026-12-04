// "Media, docs & links" sheet: every attachment shared in the current chat, by tab.
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Image, FileText, Download, Loader2, Play } from "lucide-react";
import { format } from "date-fns";
import { VirtuosoGrid, type GridComponents } from "react-virtuoso";
import { peekThumbnail, requestThumbnail } from "@/lib/media-thumbnails";
import { apiHeader, getData } from "@/lib/api-helper";
import { getEncodedCookie } from "@/lib/encryption";
import { cn } from "@/lib/utils";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ScrollArea } from "@/components/ui/scroll-area";

/** One attachment row as returned by `chat/media/list`. */
interface MediaItem {
  mediaId: string;
  mediaPath: string;
  mediaType: "IMAGE" | "VIDEO" | "DOCUMENT";
  name?: string;
  senderChatuserId?: string;
  senderName?: string;
  messageId?: string;
  created: string;
}

/** Tiles revealed per batch; the next batch appends when the grid bottoms out. */
const MEDIA_PAGE_SIZE = 50;

// Grid tile — renders a small cached thumbnail, never the original file,
// unless thumbnail generation failed.
const MediaTile = React.memo(function MediaTile({
  item,
  chatuserId,
  onPreview,
  onDownload,
}: {
  item: MediaItem;
  chatuserId: string;
  onPreview: (item: MediaItem) => void;
  onDownload: (e: React.MouseEvent, url: string, fileName: string) => void;
}) {
  const isVideo = item.mediaType === "VIDEO";
  // The virtualizer can hand this tile a different item, so a thumbnail is only
  // trusted when it was made for the current URL — otherwise a stale image (or a
  // late callback from the previous item's job) would show on the wrong tile.
  const [loaded, setLoaded] = useState<{ url: string; thumb: string | null } | null>(null);
  // undefined = still generating, null = failed (fall back to the original).
  const thumb =
    loaded?.url === item.mediaPath ? loaded.thumb : peekThumbnail(item.mediaPath);

  // Generate (or reuse cached) thumbnail for this tile's media.
  useEffect(() => {
    const url = item.mediaPath;
    if (peekThumbnail(url) !== undefined) return;
    return requestThumbnail(url, isVideo ? "video" : "image", (next) =>
      setLoaded({ url, thumb: next })
    );
  }, [item.mediaPath, isVideo]);

  return (
    <div
      className="group relative aspect-square cursor-pointer overflow-hidden rounded-lg bg-muted/40"
      onClick={() => onPreview(item)}
    >
      {thumb ? (
        <img
          src={thumb}
          alt={item.name}
          decoding="async"
          draggable={false}
          className="h-full w-full object-cover"
        />
      ) : thumb === null ? (
        isVideo ? (
          <video
            src={item.mediaPath}
            muted
            playsInline
            preload="metadata"
            className="h-full w-full object-cover"
          />
        ) : (
          <img
            src={item.mediaPath}
            alt={item.name}
            loading="lazy"
            decoding="async"
            draggable={false}
            className="h-full w-full object-cover"
          />
        )
      ) : (
        <div className="absolute inset-0 animate-pulse bg-muted/40" />
      )}
      {isVideo && (
        <div className="absolute left-1/2 top-1/2 flex h-7 w-7 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-black/55">
          <Play className="ml-0.5 h-3 w-3 fill-white text-white" />
        </div>
      )}
      {/* Hover overlay with download */}
      <div className="absolute inset-0 flex items-end justify-between bg-gradient-to-t from-black/50 to-transparent opacity-0 transition-opacity group-hover:opacity-100">
        <span className="truncate px-1.5 pb-1 text-[9px] text-white/80">
          {String(item.senderChatuserId) === String(chatuserId) ? "You" : item.senderName}
        </span>
        <button
          className="m-1 flex h-6 w-6 items-center justify-center rounded-full bg-black/50 transition-colors hover:bg-black/70"
          onClick={(e) => onDownload(e, item.mediaPath, item.name || "media")}
        >
          <Download className="h-3 w-3 text-white" />
        </button>
      </div>
    </div>
  );
});

// Stable identity — VirtuosoGrid remounts slots when `components` changes.
const gridComponents: GridComponents = {
  // Cheap stand-in while flinging, so tiles (and thumbnail jobs) aren't
  // created for rows that fly past in a fraction of a second.
  ScrollSeekPlaceholder: () => (
    <div className="aspect-square rounded-lg bg-muted/40" />
  ),
  Footer: ({ context }) =>
    context?.hasMore ? (
      <div className="flex justify-center pb-4">
        <Loader2 className="h-4 w-4 animate-spin text-primary" />
      </div>
    ) : null,
};

// Virtualized 3-column grid: only tiles near the viewport are in the DOM, and
// the list is revealed MEDIA_PAGE_SIZE at a time as the user reaches the end.
function VirtualMediaGrid({
  items,
  chatuserId,
  onPreview,
  onDownload,
}: {
  items: MediaItem[];
  chatuserId: string;
  onPreview: (item: MediaItem) => void;
  onDownload: (e: React.MouseEvent, url: string, fileName: string) => void;
}) {
  const [visibleCount, setVisibleCount] = useState(MEDIA_PAGE_SIZE);
  const visibleItems = useMemo(() => items.slice(0, visibleCount), [items, visibleCount]);
  const hasMore = visibleCount < items.length;

  return (
    <VirtuosoGrid
      className="h-full overscroll-contain"
      data={visibleItems}
      context={{ hasMore }}
      components={gridComponents}
      endReached={() => {
        if (hasMore) setVisibleCount((n) => n + MEDIA_PAGE_SIZE);
      }}
      increaseViewportBy={300}
      scrollSeekConfiguration={{
        enter: (velocity) => Math.abs(velocity) > 1500,
        exit: (velocity) => Math.abs(velocity) < 150,
      }}
      listClassName="grid grid-cols-3 gap-1.5 p-4"
      // mediaId can repeat (e.g. forwarded copies of one file); a duplicate key makes
      // React reuse one tile for several items. The list only ever appends, so
      // pairing it with the index is stable.
      computeItemKey={(index, item) => `${item.mediaId}:${index}`}
      itemContent={(_, item) => (
        <MediaTile
          item={item}
          chatuserId={chatuserId}
          onPreview={onPreview}
          onDownload={onDownload}
        />
      )}
    />
  );
}

interface MediaListSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  talkId: string;
  onMediaClick: (mediaPath: string, mediaType: "image" | "video", allItems: { mediaPath: string; mediaType: string; name?: string; senderChatuserId?: string; messageId?: string; mediaId?: string }[], messageId?: string, mediaId?: string) => void;
}

/** Side sheet listing a talk's media/docs; fetches fresh each time it opens. */
export function MediaListSheet({
  open,
  onOpenChange,
  talkId,
  onMediaClick,
}: MediaListSheetProps) {
  const chatuserId = getEncodedCookie("chatuserId") || "";
  const [mediaItems, setMediaItems] = useState<MediaItem[]>([]);
  const [isLoading, setIsLoading] = useState(false);

  // Load all attachments for the talk from the API.
  const fetchMedia = useCallback(async () => {
    if (!talkId) return;
    setIsLoading(true);
    try {
      const response: any = await getData(
        "chat/media/list",
        { talkId },
        apiHeader(false, 0)
      );
      if (
        String(response?.status) === "200" &&
        String(response?.data.status) === "200"
      ) {
        setMediaItems(response.data.data || []);
      }
    } catch {
      // Silent fail
    } finally {
      setIsLoading(false);
    }
  }, [talkId]);

  // Refetch from scratch whenever the sheet opens (or the talk changes).
  useEffect(() => {
    if (open && talkId) {
      setMediaItems([]);
      fetchMedia();
    }
  }, [open, talkId, fetchMedia]);

  // Download via blob so the file saves instead of navigating; opens a tab on failure.
  const handleDownload = useCallback(async (e: React.MouseEvent, url: string, fileName: string) => {
    e.stopPropagation();
    try {
      const response = await fetch(url);
      const blob = await response.blob();
      const blobUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = blobUrl;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(blobUrl);
    } catch {
      window.open(url, "_blank");
    }
  }, []);

  // Images/videos: close the sheet, then open the lightbox on the item.
  const handlePreview = useCallback((item: MediaItem) => {
    if (item.mediaType === "IMAGE" || item.mediaType === "VIDEO") {
      onOpenChange(false);
      setTimeout(() => {
        onMediaClick(
          item.mediaPath,
          item.mediaType === "VIDEO" ? "video" : "image",
          // Same order the grid renders in, so lightbox next/prev follows
          // what the user sees instead of running backwards.
          [...mediaItems].reverse(),
          item.messageId,
          // Album rows share a messageId — mediaId picks the clicked attachment.
          item.mediaId
        );
      }, 300);
    }
  }, [mediaItems, onOpenChange, onMediaClick]);

  const images = useMemo(
    () =>
      mediaItems
        .filter((m) => m.mediaType === "IMAGE" || m.mediaType === "VIDEO")
        .reverse(),
    [mediaItems]
  );
  const documents = useMemo(
    () => mediaItems.filter((m) => m.mediaType === "DOCUMENT").reverse(),
    [mediaItems]
  );

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="flex w-105 flex-col gap-0 overflow-hidden p-0 sm:max-w-105">
        <SheetHeader className="border-b border-border/50 px-4 py-4">
          <SheetTitle className="flex items-center gap-2 text-base">
            <Image className="h-4 w-4 text-primary" />
            Media & Documents
          </SheetTitle>
        </SheetHeader>

        {isLoading ? (
          <div className="flex flex-1 items-center justify-center">
            <Loader2 className="h-5 w-5 animate-spin text-primary" />
          </div>
        ) : mediaItems.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3">
            <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-primary/10">
              <Image className="h-5 w-5 text-primary" />
            </div>
            <div className="text-center">
              <p className="text-sm font-medium text-foreground">No media shared</p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Photos, videos and documents will appear here
              </p>
            </div>
          </div>
        ) : (
          <Tabs defaultValue="media" className="flex flex-1 flex-col overflow-hidden">
            <TabsList className="mx-4 mt-3 mb-0 grid w-auto grid-cols-2">
              <TabsTrigger value="media" className="text-xs">
                Photos & Videos
                {images.length > 0 && (
                  <span className="ml-1.5 rounded-full bg-primary/15 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                    {images.length}
                  </span>
                )}
              </TabsTrigger>
              <TabsTrigger value="documents" className="text-xs">
                Documents
                {documents.length > 0 && (
                  <span className="ml-1.5 rounded-full bg-primary/15 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                    {documents.length}
                  </span>
                )}
              </TabsTrigger>
            </TabsList>

            {/* Photos & Videos tab */}
            <TabsContent value="media" className="mt-0 min-h-0 flex-1">
              {images.length === 0 ? (
                <div className="flex flex-col items-center justify-center gap-2 py-16">
                  <Image className="h-8 w-8 text-muted-foreground/30" />
                  <p className="text-xs text-muted-foreground">No photos or videos</p>
                </div>
              ) : (
                <VirtualMediaGrid
                  items={images}
                  chatuserId={chatuserId}
                  onPreview={handlePreview}
                  onDownload={handleDownload}
                />
              )}
            </TabsContent>

            {/* Documents tab */}
            <TabsContent value="documents" className="flex-1 overflow-auto mt-0">
              <ScrollArea className="h-full">
                {documents.length === 0 ? (
                  <div className="flex flex-col items-center justify-center gap-2 py-16">
                    <FileText className="h-8 w-8 text-muted-foreground/30" />
                    <p className="text-xs text-muted-foreground">No documents</p>
                  </div>
                ) : (
                  <div className="flex flex-col gap-1 p-4">
                    {documents.map((item) => (
                      <div
                        key={item.mediaId}
                        className="flex items-center gap-3 rounded-xl px-3 py-2.5 transition-colors hover:bg-primary/5"
                      >
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10">
                          <FileText className="h-4 w-4 text-primary" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-[13px] font-medium text-foreground">
                            {item.name || "Document"}
                          </p>
                          <p className="text-[10px] text-muted-foreground">
                            {String(item.senderChatuserId) === String(chatuserId) ? "You" : item.senderName}
                            {" · "}
                            {format(new Date(item.created), "MMM d, h:mm a")}
                          </p>
                        </div>
                        <button
                          className={cn(
                            "flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors hover:bg-primary/10"
                          )}
                          onClick={(e) => handleDownload(e, item.mediaPath, item.name || "document")}
                        >
                          <Download className="h-4 w-4 text-primary/70" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </ScrollArea>
            </TabsContent>
          </Tabs>
        )}
      </SheetContent>
    </Sheet>
  );
}
