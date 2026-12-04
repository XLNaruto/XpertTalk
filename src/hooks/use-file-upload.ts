// Composer attachments: pick/paste/drop files, validate them, upload, and send as one message.
import { useState, useRef, useCallback } from "react";
import logger from "@/lib/logger";
import { toast } from "sonner";
import { apiHeader, postData } from "@/lib/api-helper";
import { encodeBitmapToBlob } from "@/lib/image-encode";

// ── Constants ─────────────────────────────────────────────────

// Allowed MIME types by category (anything else is rejected).
const DOC_TYPES = [
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "text/plain",
  "application/vnd.oasis.opendocument.text",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "text/csv",
  "application/pdf",
];

const VIDEO_TYPES = [
  "video/mp4",
  "video/x-m4v",
  "video/quicktime",
  "video/x-msvideo",
  "video/x-matroska",
  "video/webm",
];

const IMAGE_TYPES = [
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/gif",
  "image/bmp",
  "image/webp",
  "image/svg+xml",
  "image/heic",
  "image/heif",
];

const ALL_ALLOWED = [...DOC_TYPES, ...VIDEO_TYPES, ...IMAGE_TYPES];

// Per-file size limits (must match the backend).
const MAX_DOC_IMAGE_SIZE = 12 * 1024 * 1024; // 12 MB
const MAX_VIDEO_SIZE = 18 * 1024 * 1024; // 18 MB

// ── HEIC/HEIF handling ────────────────────────────────────────
// Conversion happens on the backend — we just upload the original file.
// HEIC files often report an empty MIME type, so detect by extension as a
// fallback to keep them from being rejected by the type validation below.

const HEIC_EXT = /\.(heic|heif)$/i;

// True for HEIC/HEIF by MIME type, or by extension when the type is empty.
function isHeicFile(file: File): boolean {
  return (
    file.type === "image/heic" ||
    file.type === "image/heif" ||
    (file.type === "" && HEIC_EXT.test(file.name))
  );
}

/**
 * The same type/size rules the chat composer applies, for one file. Returns
 * null when the file is fine, otherwise a short reason. Used by composers that
 * manage their own attachment state (broadcasts).
 */
export function validateAttachment(file: File): string | null {
  const heic = isHeicFile(file);
  if (!heic && !ALL_ALLOWED.includes(file.type)) return "File type not supported";
  if (VIDEO_TYPES.includes(file.type)) {
    return file.size <= MAX_VIDEO_SIZE ? null : "Too large (max 18MB)";
  }
  return file.size <= MAX_DOC_IMAGE_SIZE ? null : "Too large (max 12MB)";
}

/** IMAGE / VIDEO / DOCUMENT, as the upload endpoint expects. */
export function attachmentType(file: File): "IMAGE" | "VIDEO" | "DOCUMENT" {
  if (file.type.startsWith("image/") || isHeicFile(file)) return "IMAGE";
  if (file.type.startsWith("video/")) return "VIDEO";
  return "DOCUMENT";
}

// A pasted image can arrive as a URL/text (e.g. browser "Copy image address")
// rather than file bytes. Detect that and fetch it into a real File.
const IMAGE_URL_RE =
  /^https?:\/\/\S+\.(png|jpe?g|gif|webp|bmp|svg|heic|heif)(\?\S*)?$/i;

// Pasted text looks like a direct image link.
function isProbableImageUrl(text: string): boolean {
  return IMAGE_URL_RE.test(text);
}

// Download an image URL into a File; null if it fails or isn't an image (CORS can block it).
async function fetchUrlAsFile(url: string): Promise<File | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const blob = await res.blob();
    if (!blob.type.startsWith("image/")) return null;
    const name = url.split("?")[0].split("/").pop() || "image";
    return new File([blob], name, { type: blob.type });
  } catch {
    return null;
  }
}

// Re-encode an oversized image to JPEG so it fits under `maxBytes`. Used for
// pasted images: the clipboard hands us a large lossless PNG (Chrome only keeps
// images as PNG), which for a big photo easily exceeds the upload limit even
// though the original file was small. We shrink quality first, then dimensions.
async function compressImageToLimit(file: File, maxBytes: number): Promise<File> {
  const bitmap = await createImageBitmap(file);
  try {
    let width = bitmap.width;
    let height = bitmap.height;
    const encode = (w: number, h: number, q: number) =>
      encodeBitmapToBlob(bitmap, w, h, "image/jpeg", q);

    let quality = 0.9;
    let blob = await encode(width, height, quality);
    // Drop quality first (keeps full resolution).
    while (blob.size > maxBytes && quality > 0.5) {
      quality = Math.round((quality - 0.1) * 10) / 10;
      blob = await encode(width, height, quality);
    }
    // Still too big — scale the dimensions down.
    while (blob.size > maxBytes && width > 1000) {
      width = Math.round(width * 0.8);
      height = Math.round(height * 0.8);
      blob = await encode(width, height, 0.85);
    }

    const name = `${file.name.replace(/\.[^.]+$/, "")}.jpg`;
    return new File([blob], name, {
      type: "image/jpeg",
      lastModified: file.lastModified,
    });
  } finally {
    bitmap.close?.();
  }
}

// ── Types ─────────────────────────────────────────────────────

type FileType = "IMAGE" | "VIDEO" | "DOCUMENT";

interface UseFileUploadOptions {
  /** Talk socket emit, used to send the message after upload. */
  emit: (event: string, data?: any, ack?: (response: any) => void) => void;
  /** Talk socket status — sending is refused while offline. */
  isConnected: boolean;
}

// ── Hook ──────────────────────────────────────────────────────

/**
 * Attachment state and handlers for the chat composer (max 10 files).
 * Spread the `handle*` functions onto the input/textarea/drop zone; call `uploadFiles` on send.
 */
export default function useFileUpload({
  emit,
  isConnected,
}: UseFileUploadOptions) {
  // ── State ──
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  // Mirror the current selection in a ref so the cap check can read the live
  // count WITHOUT doing it inside a setState updater (updaters must be pure —
  // a toast in there re-fires on unrelated re-renders, e.g. removing a file).
  const selectedFilesRef = useRef<File[]>([]);
  selectedFilesRef.current = selectedFiles;
  // Drop-zone highlight and upload-in-progress flags.
  const [isFileDragging, setIsFileDragging] = useState(false);
  const [isUploading, setIsUploading] = useState(false);

  // ── Refs ──
  // Hidden <input type="file"> clicked by openFilePicker.
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Counts nested dragenter/dragleave so child elements don't flicker the overlay.
  const dragCounter = useRef(0);

  // Store latest emit/isConnected in refs to avoid stale closures
  const emitRef = useRef(emit);
  emitRef.current = emit;
  const isConnectedRef = useRef(isConnected);
  isConnectedRef.current = isConnected;

  // ── Utilities ──

  // Upload category for a file (by MIME prefix).
  const getFileType = useCallback((file: File): FileType => {
    if (file.type.startsWith("image/")) return "IMAGE";
    if (file.type.startsWith("video/")) return "VIDEO";
    return "DOCUMENT";
  }, []);

  // Used by the preview to choose thumbnail vs file icon.
  const isImage = useCallback(
    (file: File): boolean => file.type.startsWith("image/"),
    []
  );

  // ── Actions ──

  // Validate a batch of ready-to-use files and append the good ones to the
  // selection (respecting the 10-file cap). Synchronous — no encoding here — so
  // it returns in well under a frame. Bad files raise the usual toasts.
  const commitValidFiles = useCallback((files: File[]) => {
    if (files.length === 0) return;

    const validFiles: File[] = [];
    const oversizedFiles: string[] = [];
    const invalidFiles: string[] = [];

    files.forEach((file) => {
      // HEIC/HEIF often arrives with an empty MIME type — treat it as an image
      // by extension so it isn't rejected here (the backend converts it).
      const heic = isHeicFile(file);

      if (!heic && !ALL_ALLOWED.includes(file.type)) {
        invalidFiles.push(file.name);
        return;
      }

      if (heic || DOC_TYPES.includes(file.type) || IMAGE_TYPES.includes(file.type)) {
        if (file.size <= MAX_DOC_IMAGE_SIZE) {
          validFiles.push(file);
        } else {
          oversizedFiles.push(`${file.name} (max 12MB allowed)`);
        }
      } else if (VIDEO_TYPES.includes(file.type)) {
        if (file.size <= MAX_VIDEO_SIZE) {
          validFiles.push(file);
        } else {
          oversizedFiles.push(`${file.name} (max 18MB allowed)`);
        }
      }
    });

    if (invalidFiles.length > 0) {
      toast.error(
        `The following files are not supported:\n- ${invalidFiles.join("\n- ")}`
      );
    }

    if (oversizedFiles.length > 0) {
      toast.error(
        `The following files exceed allowed size:\n- ${oversizedFiles.join(
          "\n- "
        )}`
      );
    }

    if (validFiles.length > 0) {
      // Decide the cap OUTSIDE the setState updater (using the live ref count)
      // so the toast is a one-off side effect here, not re-run on every render.
      const room = 10 - selectedFilesRef.current.length;
      if (validFiles.length > room) {
        toast.error("Maximum 10 files allowed at a time");
      }
      const toAdd = room > 0 ? validFiles.slice(0, room) : [];
      if (toAdd.length > 0) {
        setSelectedFiles((prev) => [...prev, ...toAdd]);
      }
    }
  }, []);

  // Add files from any source; optionally compress oversized images (used for paste).
  const addFiles = useCallback(async (
    newFiles: File[],
    opts?: { compressOversizedImages?: boolean }
  ) => {
    // A file needs async work (decode + re-encode) only if it's an oversized
    // image we've been asked to compress. Everything else is validated and
    // shown instantly.
    const needsProcessing = (f: File) =>
      !!opts?.compressOversizedImages &&
      f.type.startsWith("image/") &&
      f.size > MAX_DOC_IMAGE_SIZE;

    const fastFiles = newFiles.filter((f) => !needsProcessing(f));
    const slowFiles = newFiles.filter(needsProcessing);

    // Add the no-work files immediately so the preview updates within a frame.
    commitValidFiles(fastFiles);

    if (slowFiles.length === 0) return;

    // Convert/compress the rest in the background; they pop into the preview as
    // they finish instead of blocking the whole batch.
    const toastId = toast.loading("Please wait…");

    const processed = await Promise.all(
      slowFiles.map(async (file) => {
        // Oversized image → re-encode to JPEG to fit the limit.
        try {
          return await compressImageToLimit(file, MAX_DOC_IMAGE_SIZE);
        } catch (error) {
          logger.error("Image compression failed:", file.name, error);
          return file; // fall through to the normal size check
        }
      })
    );

    toast.dismiss(toastId);

    commitValidFiles(processed);
  }, [commitValidFiles]);

  // Remove one file from the selection / clear all.
  const removeFile = useCallback((index: number) => {
    setSelectedFiles((prev) => prev.filter((_, i) => i !== index));
  }, []);

  const clearFiles = useCallback(() => {
    setSelectedFiles([]);
  }, []);

  // Replace the whole selection with a restored draft. Unlike addFiles this
  // SETS instead of appending, so re-running it (e.g. the draft-load effect
  // firing twice) is idempotent and never trips the 10-file cap toast.
  const restoreFiles = useCallback((files: File[]) => {
    setSelectedFiles(files.slice(0, 10));
  }, []);

  // ── Upload ──

  // Upload the whole selection in ONE multipart request (repeated `media`
  // field) and hand back the ids, WITHOUT sending a message. Callers that
  // compose their own emit use this — a poll, for one, carries its attachments
  // on the same `sendMessage` as the `poll` object. Returns null on failure.
  const uploadSelection = useCallback(async (): Promise<string[] | null> => {
    if (selectedFiles.length === 0) return null;
    setIsUploading(true);

    try {
      const param = new FormData();
      selectedFiles.forEach((file) => {
        // Same field name, repeated — `name`/`type` are index-aligned.
        param.append("media", file);
        param.append("name", file.name);
        param.append("type", getFileType(file));
      });

      const response: any = await postData(
        "chat/media/upload",
        param,
        apiHeader(true, 0)
      );

      if (
        String(response?.status) !== "200" ||
        String(response?.data?.status) !== "200"
      ) {
        // Size limits are per file but a single oversized file rejects the
        // WHOLE batch and stores nothing — the user has to re-pick.
        logger.warn("Media upload failed:", response?.data?.message);
        toast.error(
          response?.data?.message ||
            "Couldn't upload the attachments. Please try again."
        );
        return null;
      }

      const data = response.data.data || {};
      const mediaIds: string[] =
        Array.isArray(data.mediaIds) && data.mediaIds.length > 0
          ? data.mediaIds
          : data.mediaId
            ? [data.mediaId]
            : [];

      if (mediaIds.length === 0) {
        toast.error("Couldn't upload the attachments. Please try again.");
        return null;
      }

      // Upload order is album order — the caller passes the ids straight through.
      return mediaIds;
    } catch (error) {
      logger.error("Error uploading attachments:", error);
      toast.error("Couldn't upload the attachments. Please try again.");
      return null;
    } finally {
      setIsUploading(false);
    }
  }, [selectedFiles, getFileType]);

  // Upload the selection and send ONE message carrying every attachment plus
  // the caption. Returns true only when the message was actually emitted, so
  // the caller can keep the composer contents for a retry.
  const uploadFiles = useCallback(
    async (
      _talkId: string,
      replyMessageId?: string | null,
      caption?: string
    ): Promise<boolean> => {
      const mediaIds = await uploadSelection();
      if (!mediaIds) return false;

      if (!isConnectedRef.current) {
        toast.error("You're offline — the attachments weren't sent.");
        return false;
      }

      const messageData: any = {
        // The caption lives in `message`; '' means an uncaptioned album.
        message: caption?.trim() || "",
        mediaIds,
      };
      if (replyMessageId) {
        messageData.replyToMessageId = replyMessageId;
      }
      // Deliberately no `messageType` — the server derives it from the first
      // attachment and the value on the `newMessage` broadcast is authoritative.
      emitRef.current("sendMessage", messageData);

      setSelectedFiles([]);
      return true;
    },
    [uploadSelection]
  );

  // ── File picker ──

  // Open the OS file dialog.
  const openFilePicker = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  // ── Event handlers ──

  // <input type="file"> onChange.
  const handleFileChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(event.target.files || []);
      addFiles(files);
      event.target.value = ""; // reset so same file can be re-selected
    },
    [addFiles]
  );

  // Textarea onPaste: picks up pasted files or a pasted image URL; plain text pastes normally.
  const handlePaste = useCallback(
    (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
      const items = Array.from(event.clipboardData.items);
      const pastedFiles: File[] = [];

      items.forEach((item) => {
        if (item.kind === "file") {
          const file = item.getAsFile();
          if (file) pastedFiles.push(file);
        }
      });

      if (pastedFiles.length > 0) {
        addFiles(pastedFiles, { compressOversizedImages: true });
        return;
      }

      // No file bytes on the clipboard — handle a pasted image URL by fetching
      // it into a File (so it shows in the preview instead of dropping the raw
      // link into the input). preventDefault stops the URL text being inserted.
      const text = event.clipboardData.getData("text/plain")?.trim();
      if (text && isProbableImageUrl(text)) {
        event.preventDefault();
        fetchUrlAsFile(text)
          .then((file) => {
            if (file) addFiles([file], { compressOversizedImages: true });
            else toast.error("Couldn't load the pasted image");
          })
          .catch(() => toast.error("Couldn't load the pasted image"));
      }
    },
    [addFiles]
  );

  // Drag-and-drop handlers for the chat area drop zone.
  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
  }, []);

  const handleDragEnter = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    // Only react to drags that carry files, not dragged text/links/elements.
    if (!e.dataTransfer.types.includes("Files")) return;
    dragCounter.current += 1;
    if (dragCounter.current === 1) {
      setIsFileDragging(true);
    }
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    if (!e.dataTransfer.types.includes("Files")) return;
    dragCounter.current -= 1;
    if (dragCounter.current === 0) {
      setIsFileDragging(false);
    }
  }, []);

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setIsFileDragging(false);
      dragCounter.current = 0;
      const files = Array.from(e.dataTransfer.files);
      addFiles(files);
    },
    [addFiles]
  );

  return {
    selectedFiles,
    isFileDragging,
    isUploading,
    fileInputRef,
    addFiles,
    restoreFiles,
    removeFile,
    clearFiles,
    uploadFiles,
    uploadSelection,
    openFilePicker,
    handleFileChange,
    handlePaste,
    handleDragOver,
    handleDragEnter,
    handleDragLeave,
    handleDrop,
    isImage,
    getFileType,
  };
}
