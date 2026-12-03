/** Client-safe media upload constants (no Node.js imports). */

/** Allowed extensions (lowercase, with dot). */
export const UPLOAD_ALLOWED_EXT = new Set([
  ".mp4",
  ".mov",
  ".webm",
  ".mkv",
  ".m4v",
  ".avi",
  ".mp3",
  ".wav",
  ".aac",
  ".m4a",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
]);

/** For `<input accept="...">` in the media panel. */
export const UPLOAD_ACCEPT_ATTR =
  "video/mp4,video/quicktime,video/webm,video/x-matroska,audio/mpeg,audio/wav,audio/aac,audio/mp4,image/png,image/jpeg,image/webp,.mp4,.mov,.webm,.mkv,.m4v,.avi,.mp3,.wav,.aac,.m4a,.png,.jpg,.jpeg,.webp";
