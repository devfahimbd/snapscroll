/**
 * content.js — Content Script for SnapScroll
 *
 * Injected into every web page. Responsibilities:
 * - Respond to PING for injection verification
 * - Measure full page dimensions
 * - Scroll to specific Y positions
 * - Hide UI chrome before capture, restore after
 * - Stitch frames with OVERLAP DETECTION to prevent duplication
 * - Download directly from Canvas using Blob + <a> tag
 * - Generate PDF from the stitched image
 */

/* ========================================================================
   CONFIGURATION
   ======================================================================== */

/** Delay (ms) to wait for lazy-loaded content after scrolling */
const LAZY_LOAD_DELAY = 400;

/** Maximum number of retry attempts for unstable scrolling */
const MAX_SCROLL_RETRIES = 3;

/** JPEG quality for PDF image embedding */
const PDF_JPEG_QUALITY = 0.92;

/**
 * Overlap detection: how many pixel rows to sample when comparing
 * adjacent frames for overlap. Higher = more accurate, slower.
 */
const OVERLAP_DETECT_SAMPLE_SIZE = 50;

/**
 * Maximum overlap (in CSS px) to search for between adjacent frames.
 * Prevents runaway matching on repetitive content.
 */
const MAX_OVERLAP_CSS_PX = 400;

/* ========================================================================
   STATE
   ======================================================================== */

const originalStyles = new Map();
let isCapturing = false;

/** The stitched Canvas stored in memory for direct download */
let stitchedCanvas = null;

let lastResult = null;

/* ========================================================================
   MESSAGE HANDLER
   ======================================================================== */

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  switch (message.type) {
    case "PING":
      sendResponse({ pong: true });
      return false;

    case "MEASURE_PAGE":
      sendResponse(measurePage());
      return false;

    case "SCROLL_TO":
      handleScrollTo(message.y).then(sendResponse);
      return true;

    case "PRE_CAPTURE":
      sendResponse(preCapture());
      return false;

    case "POST_CAPTURE":
      sendResponse(postCapture());
      return false;

    case "STITCH_IMAGES":
      handleStitchImages(message).then(sendResponse);
      return true;

    case "TRIGGER_DOWNLOAD":
      handleTriggerDownload(message).then(sendResponse);
      return true;
  }
});

/* ========================================================================
   PAGE MEASUREMENT
   ======================================================================== */

function measurePage() {
  const dpr = window.devicePixelRatio || 1;

  const totalHeight = Math.max(
    document.body.scrollHeight,
    document.documentElement.scrollHeight,
    document.body.offsetHeight,
    document.documentElement.offsetHeight
  );

  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;

  return {
    totalHeight,
    viewportWidth,
    viewportHeight,
    devicePixelRatio: dpr,
    scrollY: window.scrollY,
    scrollHeight: document.documentElement.scrollHeight,
  };
}

/* ========================================================================
   SCROLLING
   ======================================================================== */

async function handleScrollTo(targetY, retries = 0) {
  return new Promise((resolve) => {
    window.scrollTo({ top: targetY, behavior: "instant" });

    setTimeout(() => {
      const actualY = window.scrollY;

      const tolerance = 50;
      if (Math.abs(actualY - targetY) > tolerance && retries < MAX_SCROLL_RETRIES) {
        handleScrollTo(targetY, retries + 1).then(resolve);
        return;
      }

      resolve({ scrollY: actualY, targetY });
    }, LAZY_LOAD_DELAY);
  });
}

/* ========================================================================
   CAPTURE PREPARATION
   ======================================================================== */

function preCapture() {
  isCapturing = true;

  document.documentElement.style.setProperty("overflow", "hidden", "important");
  document.body.style.setProperty("overflow", "hidden", "important");
  originalStyles.set("docOverflow", document.documentElement.style.overflow);
  originalStyles.set("bodyOverflow", document.body.style.overflow);

  const scrollbarWidth =
    window.innerWidth - document.documentElement.clientWidth;
  if (scrollbarWidth > 0) {
    document.documentElement.style.marginRight = `${scrollbarWidth}px`;
    originalStyles.set(
      "docMarginRight",
      document.documentElement.style.marginRight
    );
  }

  return true;
}

function postCapture() {
  if (originalStyles.has("docOverflow")) {
    document.documentElement.style.overflow = originalStyles.get("docOverflow");
    document.documentElement.style.removeProperty("overflow");
  }
  if (originalStyles.has("bodyOverflow")) {
    document.body.style.overflow = originalStyles.get("bodyOverflow");
    document.body.style.removeProperty("overflow");
  }
  if (originalStyles.has("docMarginRight")) {
    document.documentElement.style.marginRight = originalStyles.get("docMarginRight");
    document.documentElement.style.removeProperty("marginRight");
  }
  originalStyles.clear();
  isCapturing = false;
  return true;
}

/* ========================================================================
   IMAGE STITCHING (with overlap detection)
   ======================================================================== */

/**
 * Stitch multiple screenshot frames into a single full-page image.
 * Uses pixel-based overlap detection to prevent footer/content duplication.
 *
 * @param {Object} params
 * @param {string[]} params.frames - Array of data URLs for each captured frame
 * @param {number[]} params.scrollPositions - Actual scrollY for each frame
 * @param {number} params.viewportWidth - Viewport width in CSS pixels
 * @param {number} params.viewportHeight - Viewport height in CSS pixels
 * @param {number} params.totalHeight - Total page height in CSS pixels
 * @param {number} params.devicePixelRatio - Device pixel ratio
 * @returns {Promise<Object>} Success status and dimensions
 */
async function handleStitchImages({
  frames,
  scrollPositions,
  viewportWidth,
  viewportHeight,
  totalHeight,
  devicePixelRatio,
}) {
  try {
    if (!frames || frames.length === 0) {
      throw new Error("No frames to stitch");
    }

    // Single frame — no stitching needed
    if (frames.length === 1) {
      const img = await loadImage(frames[0]);
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth;
      // Trim to actual page height
      const trimmedHeight = Math.min(img.naturalHeight, Math.round(totalHeight * devicePixelRatio));
      canvas.height = trimmedHeight;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0, img.naturalWidth, trimmedHeight, 0, 0, img.naturalWidth, trimmedHeight);

      stitchedCanvas = canvas;
      lastResult = { width: canvas.width, height: canvas.height };

      chrome.runtime.sendMessage({
        type: "CAPTURE_COMPLETE",
        width: canvas.width,
        height: canvas.height,
      }).catch(() => {});

      return { success: true, width: canvas.width, height: canvas.height };
    }

    // Load all frame images
    console.log("[SnapScroll] Loading", frames.length, "frames for stitching...");
    const images = [];
    for (let i = 0; i < frames.length; i++) {
      images.push(await loadImage(frames[i]));
    }

    const framePixelW = images[0].naturalWidth;
    const framePixelH = images[0].naturalHeight;
    const dpr = devicePixelRatio || 1;

    // Use a hidden canvas to read pixel data for overlap detection
    const tempCanvas = document.createElement("canvas");
    tempCanvas.width = framePixelW;
    tempCanvas.height = framePixelH;
    const tempCtx = tempCanvas.getContext("2d", { willReadFrequently: true });

    /**
     * Get a horizontal strip of pixel data from a frame.
     * Used for overlap comparison — samples a thin row of pixels.
     */
    function getPixelStrip(img, yPx) {
      tempCtx.clearRect(0, 0, tempCanvas.width, tempCanvas.height);
      tempCtx.drawImage(img, 0, 0);
      // Sample pixels at y position — use multiple rows for accuracy
      const rows = [];
      for (let dy = 0; dy < OVERLAP_DETECT_SAMPLE_SIZE && (yPx + dy) < framePixelH; dy++) {
        try {
          const row = tempCtx.getImageData(0, yPx + dy, framePixelW, 1).data;
          rows.push(row);
        } catch {
          break;
        }
      }
      return rows;
    }

    /**
     * Compare two pixel strips and return a similarity score (0–1).
     */
    function compareStrips(stripA, stripB) {
      if (stripA.length === 0 || stripB.length === 0) return 0;
      const len = Math.min(stripA.length, stripB.length);
      let matching = 0;
      let total = 0;

      // Sample every 4th pixel for performance (RGBA = 4 bytes per pixel)
      const sampleStep = 16; // Check every 4th pixel

      for (let r = 0; r < len; r++) {
        const rowA = stripA[r];
        const rowB = stripB[r];
        const rowLen = Math.min(rowA.length, rowB.length);

        for (let i = 0; i < rowLen; i += sampleStep) {
          total++;
          // Compare RGB (skip alpha for tolerance)
          if (
            Math.abs(rowA[i] - rowB[i]) < 10 &&
            Math.abs(rowA[i + 1] - rowB[i + 1]) < 10 &&
            Math.abs(rowA[i + 2] - rowB[i + 2]) < 10
          ) {
            matching++;
          }
        }
      }

      return total > 0 ? matching / total : 0;
    }

    /**
     * Detect overlap between two adjacent frames by comparing
     * the bottom of the previous frame with the top of the current frame.
     *
     * @returns {number} Overlap in device pixels
     */
    function detectOverlap(prevImg, currImg, prevScrollY, currScrollY) {
      const expectedScrollDiff = Math.abs(currScrollY - prevScrollY);
      const maxOverlapPx = Math.min(
        Math.round(MAX_OVERLAP_CSS_PX * dpr),
        framePixelH - 100 // always leave at least 100px of new content
      );
      const searchStartPx = Math.max(0, Math.round((expectedScrollDiff - 100) * dpr));

      // Get reference strip from bottom of previous frame
      const refStrip = getPixelStrip(prevImg, framePixelH - OVERLAP_DETECT_SAMPLE_SIZE);

      // Search in current frame from top, starting where overlap likely begins
      const step = Math.round(dpr * 2); // Search in 2 CSS-pixel increments

      for (let y = Math.max(searchStartPx, 0); y < maxOverlapPx; y += step) {
        const testStrip = getPixelStrip(currImg, y);
        const similarity = compareStrips(refStrip, testStrip);

        // 92% similarity = confident match
        if (similarity >= 0.92) {
          console.log(
            `[SnapScroll] Overlap found at ${y}px (${Math.round(y / dpr)} CSS px), similarity: ${(similarity * 100).toFixed(1)}%`
          );
          // The overlap is the distance from top of current frame to the matching point
          return y + OVERLAP_DETECT_SAMPLE_SIZE;
        }
      }

      // No overlap detected — use expected offset from scroll positions
      const expectedOverlap = Math.max(0, framePixelH - Math.round(expectedScrollDiff * dpr));
      console.log(`[SnapScroll] No pixel overlap detected. Using expected offset: ${expectedOverlap}px`);
      return Math.max(0, expectedOverlap);
    }

    // === STITCHING ===

    // Calculate canvas height: use actual scroll positions to determine real page height
    // The last frame's scrollY + viewportHeight should give us the true bottom
    const lastScrollY = scrollPositions[scrollPositions.length - 1] || 0;
    const realContentHeight = Math.min(
      totalHeight,
      lastScrollY + viewportHeight
    );
    const canvasWidth = framePixelW;
    const canvasHeight = Math.round(realContentHeight * dpr);

    const canvas = document.createElement("canvas");
    canvas.width = canvasWidth;
    canvas.height = canvasHeight;
    const ctx = canvas.getContext("2d");

    // White background
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvasWidth, canvasHeight);

    let currentY = 0; // Current draw position in device pixels

    // Draw frame 0 at position 0
    ctx.drawImage(images[0], 0, 0);
    currentY = framePixelH;
    console.log(`[SnapScroll] Frame 0: drawn at y=0, new currentY=${currentY}`);

    // Draw remaining frames with overlap detection
    for (let i = 1; i < images.length; i++) {
      const prevScrollY = scrollPositions[i - 1] || 0;
      const currScrollY = scrollPositions[i] || (i * viewportHeight);

      // Detect overlap between previous frame's bottom and current frame's top
      const overlapPx = detectOverlap(images[i - 1], images[i], prevScrollY, currScrollY);

      // Calculate where to draw this frame
      const drawY = currentY - overlapPx;

      // Only draw the new (non-overlapping) portion
      const sourceY = overlapPx;
      const sourceH = framePixelH - overlapPx;
      const destH = Math.min(sourceH, canvasHeight - drawY);

      if (destH > 0 && drawY >= 0) {
        ctx.drawImage(
          images[i],
          0, sourceY, framePixelW, sourceH,
          0, drawY, framePixelW, destH
        );
        currentY = drawY + destH;
        console.log(
          `[SnapScroll] Frame ${i}: overlap=${overlapPx}px, drawn at y=${drawY}, sourceY=${sourceY}, destH=${destH}, new currentY=${currentY}`
        );
      } else {
        console.log(`[SnapScroll] Frame ${i}: skipped (drawY=${drawY}, destH=${destH})`);
      }
    }

    // === TRIM CANVAS ===
    // Find the actual content height by scanning from the bottom
    // (removes any trailing white space below the real content)
    const trimmedHeight = findContentBottom(ctx, canvasWidth, canvasHeight);
    if (trimmedHeight < canvasHeight) {
      console.log(`[SnapScroll] Trimming canvas: ${canvasHeight} → ${trimmedHeight}px`);
      const trimmedCanvas = document.createElement("canvas");
      trimmedCanvas.width = canvasWidth;
      trimmedCanvas.height = trimmedHeight;
      const trimmedCtx = trimmedCanvas.getContext("2d");
      trimmedCtx.drawImage(canvas, 0, 0, canvasWidth, trimmedHeight, 0, 0, canvasWidth, trimmedHeight);

      // Free the old canvas memory
      canvas.width = 0;
      canvas.height = 0;

      stitchedCanvas = trimmedCanvas;
      lastResult = { width: canvasWidth, height: trimmedHeight };
    } else {
      stitchedCanvas = canvas;
      lastResult = { width: canvasWidth, height: canvasHeight };
    }

    // Free temp canvas
    tempCanvas.width = 0;
    tempCanvas.height = 0;

    chrome.runtime.sendMessage({
      type: "CAPTURE_COMPLETE",
      width: lastResult.width,
      height: lastResult.height,
    }).catch(() => {});

    console.log(`[SnapScroll] Stitching complete: ${lastResult.width}×${lastResult.height}px`);

    return {
      success: true,
      width: lastResult.width,
      height: lastResult.height,
    };
  } catch (err) {
    console.error("[SnapScroll] Stitching failed:", err);
    chrome.runtime.sendMessage({
      type: "CAPTURE_ERROR",
      error: err.message,
    }).catch(() => {});

    return { success: false, error: err.message };
  }
}

/**
 * Find the last row of non-white content in the canvas.
 * Scans from bottom to top to determine where real content ends.
 *
 * @param {CanvasRenderingContext2D} ctx - Canvas 2D context
 * @param {number} width - Canvas width
 * @param {number} height - Canvas height
 * @returns {number} Trimmed height in pixels
 */
function findContentBottom(ctx, width, height) {
  const sampleInterval = Math.max(1, Math.round(2 * (window.devicePixelRatio || 1)));

  for (let y = height - 1; y >= 0; y -= sampleInterval) {
    const imageData = ctx.getImageData(0, y, Math.min(width, 400), 1);
    const data = imageData.data;

    for (let i = 0; i < data.length; i += 4) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];

      // If pixel is not white (or near-white)
      if (r < 250 || g < 250 || b < 250) {
        // Found content — return the height including this row + some padding
        return Math.min(height, y + Math.round(sampleInterval * 4));
      }
    }
  }

  return height; // All white, don't trim
}

/* ========================================================================
   DIRECT DOWNLOAD
   ======================================================================== */

async function handleTriggerDownload({ format, filename }) {
  try {
    if (!stitchedCanvas) {
      throw new Error("No captured image. Please capture again.");
    }

    if (format === "pdf") {
      await downloadAsPdf(filename);
    } else {
      await downloadCanvasAsPng(stitchedCanvas, filename);
    }

    return { success: true, filename };
  } catch (err) {
    console.error("[SnapScroll] Download failed:", err);
    return { success: false, error: err.message };
  }
}

function downloadCanvasAsPng(canvas, filename) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error("Failed to create image blob."));
        return;
      }

      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename || `snapscroll-${Date.now()}.png`;
      link.style.display = "none";
      document.body.appendChild(link);
      link.click();

      setTimeout(() => {
        URL.revokeObjectURL(url);
        document.body.removeChild(link);
        resolve();
      }, 1000);
    }, "image/png");
  });
}

async function downloadAsPdf(filename) {
  if (!stitchedCanvas) throw new Error("No captured image.");

  const imgWidth = stitchedCanvas.width;
  const imgHeight = stitchedCanvas.height;

  const jpegBlob = await new Promise((resolve, reject) => {
    stitchedCanvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("JPEG conversion failed"))),
      "image/jpeg",
      PDF_JPEG_QUALITY
    );
  });

  const arrayBuffer = await jpegBlob.arrayBuffer();
  const uint8Array = new Uint8Array(arrayBuffer);
  let binaryString = "";
  const chunkSize = 8192;
  for (let i = 0; i < uint8Array.length; i += chunkSize) {
    const chunk = uint8Array.subarray(i, Math.min(i + chunkSize, uint8Array.length));
    binaryString += String.fromCharCode(...chunk);
  }
  const jpegBase64 = btoa(binaryString);

  const pdfBase64 = buildPdf(jpegBase64, imgWidth, imgHeight);
  const pdfBytes = atob(pdfBase64);
  const pdfUint8 = new Uint8Array(pdfBytes.length);
  for (let i = 0; i < pdfBytes.length; i++) {
    pdfUint8[i] = pdfBytes.charCodeAt(i);
  }
  const pdfBlob = new Blob([pdfUint8], { type: "application/pdf" });

  const url = URL.createObjectURL(pdfBlob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename || `snapscroll-${Date.now()}.pdf`;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();

  setTimeout(() => {
    URL.revokeObjectURL(url);
    document.body.removeChild(link);
  }, 1000);
}

/* ========================================================================
   PDF BUILDER
   ======================================================================== */

function buildPdf(base64Image, imgWidth, imgHeight) {
  const pageW = 595.28;
  const pageH = 841.89;
  const margin = 36;

  const contentW = pageW - 2 * margin;
  const contentH = pageH - 2 * margin;
  const scale = contentW / imgWidth;
  const scaledW = imgWidth * scale;
  const scaledH = imgHeight * scale;
  const pages = Math.max(1, Math.ceil(scaledH / contentH));

  let objects = [];
  let objNum = 1;

  const imgObjNum = objNum++;
  objects.push(
    `${imgObjNum} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${imgWidth} /Height ${imgHeight} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${base64Image.length} >>\nstream\n${base64Image}\nendstream\nendobj`
  );

  let pageRefs = [];

  for (let i = 0; i < pages; i++) {
    const resNum = objNum++;
    objects.push(
      `${resNum} 0 obj\n<< /XObject << /Im1 ${imgObjNum} 0 R >> >>\nendobj`
    );

    const drawH = Math.min(contentH, scaledH - i * contentH);
    const stream = `q ${scaledW} 0 0 ${drawH} ${margin} ${margin + contentH - drawH} cm /Im1 Do Q`;
    const contentNum = objNum++;
    objects.push(
      `${contentNum} 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj`
    );

    const pageNum = objNum++;
    pageRefs.push(pageNum);
    objects.push(
      `${pageNum} 0 obj\n<< /Type /Page /Parent 0 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Contents ${contentNum} 0 R /Resources ${resNum} 0 R >>\nendobj`
    );
  }

  const pagesNum = objNum++;
  const kids = pageRefs.map((r) => `${r} 0 R`).join(" ");
  objects.push(
    `${pagesNum} 0 obj\n<< /Type /Pages /Kids [${kids}] /Count ${pages} >>\nendobj`
  );

  const catNum = objNum++;
  objects.push(
    `${catNum} 0 obj\n<< /Type /Catalog /Pages ${pagesNum} 0 R >>\nendobj`
  );

  // Fix Parent references
  objects = objects.map((obj) =>
    obj.replace(/\/Parent \d+ 0 R/, `/Parent ${pagesNum} 0 R`)
  );

  let pdf = "%PDF-1.4\n%\xE2\xE3\xCF\xD3\n";
  let offsets = [];

  for (const obj of objects) {
    offsets.push(pdf.length);
    pdf += obj + "\n";
  }

  const xrefOffset = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += `0000000000 65535 f \n`;
  for (const off of offsets) {
    pdf += String(off).padStart(10, "0") + " 00000 n \n";
  }

  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catNum} 0 R >>\n`;
  pdf += `startxref\n${xrefOffset}\n%%EOF\n`;

  return btoa(unescape(encodeURIComponent(pdf)));
}

/* ========================================================================
   UTILITY
   ======================================================================== */

function loadImage(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Failed to load image frame"));
    img.src = dataUrl;
  });
}
