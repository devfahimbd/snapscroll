/**
 * utils/helpers.js — Shared Utility Functions for SnapScroll
 *
 * Generic helper functions used across the extension.
 * These are designed to be self-contained and framework-agnostic.
 */

/**
 * Promise-based delay utility.
 * @param {number} ms - Milliseconds to wait
 * @returns {Promise<void>}
 */
function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Format a timestamp for use in filenames.
 * @param {Date} [date=new Date()] - Date object to format
 * @returns {string} Formatted timestamp string (e.g., "2025-05-15_14-30-00")
 */
function formatTimestamp(date = new Date()) {
  return date
    .toISOString()
    .replace(/[:.]/g, "-")
    .slice(0, 19);
}

/**
 * Format pixel dimensions as a human-readable string.
 * @param {number} width - Width in pixels
 * @param {number} height - Height in pixels
 * @returns {string} Formatted dimension string
 */
function formatDimensions(width, height) {
  const widthIn = (width / 96).toFixed(1);
  const heightIn = (height / 96).toFixed(1);
  return `${width} × ${height} px (${widthIn}" × ${heightIn}")`;
}

/**
 * Clamp a number between a minimum and maximum value.
 * @param {number} value - The value to clamp
 * @param {number} min - Minimum bound
 * @param {number} max - Maximum bound
 * @returns {number} Clamped value
 */
function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

/**
 * Load an image from a data URL and return an HTMLImageElement.
 * @param {string} dataUrl - Base64 data URL of the image
 * @returns {Promise<HTMLImageElement>} Loaded image element
 */
function loadImage(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Failed to load image"));
    img.src = dataUrl;
  });
}

/**
 * Safely parse JSON without throwing.
 * @param {string} str - JSON string to parse
 * @param {*} fallback - Fallback value if parsing fails
 * @returns {*} Parsed value or fallback
 */
function safeJsonParse(str, fallback = null) {
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}
