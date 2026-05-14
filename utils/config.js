/**
 * utils/config.js — Configuration Constants for SnapScroll
 *
 * Centralized configuration values used across the extension.
 * Import this module in background.js or reference values as needed.
 */

const CONFIG = {
  /** Delay (ms) to wait for lazy-loaded content after scrolling */
  LAZY_LOAD_DELAY: 400,

  /** Maximum number of retry attempts for unstable scrolling */
  MAX_SCROLL_RETRIES: 3,

  /** Overlap between frames to prevent gaps from sticky headers (px) */
  FRAME_OVERLAP: 0,

  /** Default export format */
  DEFAULT_FORMAT: "png",

  /** JPEG quality for PDF image embedding (0.0–1.0) */
  PDF_JPEG_QUALITY: 0.92,

  /** PDF page margins in points */
  PDF_MARGIN_PT: 36,

  /** PDF page width in points (A4 at 72 dpi) */
  PDF_PAGE_WIDTH_PT: 595.28,

  /** PDF page height in points (A4 at 72 dpi) */
  PDF_PAGE_HEIGHT_PT: 841.89,

  /** Filename prefix for downloads */
  FILE_PREFIX: "snapscroll",

  /** Scroll tolerance in pixels (for retry logic) */
  SCROLL_TOLERANCE: 50,
};

// Export for use in other contexts (background.js via importScripts if needed)
if (typeof self !== "undefined") {
  self.SNAPSCROLL_CONFIG = CONFIG;
}
