/**
 * content.js — Content Script for SnapScroll (Production v2)
 *
 * Completely rewritten for reliability:
 * - Position-based stitching using actual scroll positions (NO pixel comparison)
 * - Pre-scroll expansion to trigger lazy-loaded content
 * - Fixed/sticky element hiding during capture
 * - Correct last-frame handling (no extra white space)
 * - Conservative bottom-only trimming
 * - Direct Blob-based download (no large data URLs in messages)
 */

/* ========================================================================
   CONFIGURATION
   ======================================================================== */

const LAZY_LOAD_DELAY = 500;
const MAX_SCROLL_RETRIES = 3;
const PDF_JPEG_QUALITY = 0.92;

/* ========================================================================
   STATE
   ======================================================================== */

const originalStyles = new Map();
const hiddenElements = []; // Elements hidden during capture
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

    case "PRE_SCROLL_EXPAND":
      handlePreScrollExpand().then(sendResponse);
      return true;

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
   PRE-SCROLL EXPANSION
   ======================================================================== */

/**
 * Scroll to the bottom of the page to trigger lazy-loaded content,
 * then scroll back to top. This ensures totalHeight is accurate.
 */
async function handlePreScrollExpand() {
  const originalY = window.scrollY;
  const pageHeight = Math.max(
    document.body.scrollHeight,
    document.documentElement.scrollHeight,
    document.body.offsetHeight,
    document.documentElement.offsetHeight
  );

  // Scroll to near-bottom in steps to trigger lazy loading
  const step = window.innerHeight;
  let currentY = 0;

  while (currentY < pageHeight) {
    currentY += step;
    window.scrollTo({ top: currentY, behavior: "instant" });
    await new Promise((r) => setTimeout(r, 200));
  }

  // Go to absolute bottom
  window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" });
  await new Promise((r) => setTimeout(r, 500));

  // Scroll back to top
  window.scrollTo({ top: 0, behavior: "instant" });
  await new Promise((r) => setTimeout(r, 500));

  // Re-measure after expansion
  const expandedHeight = Math.max(
    document.body.scrollHeight,
    document.documentElement.scrollHeight,
    document.body.offsetHeight,
    document.documentElement.offsetHeight
  );

  console.log(`[SnapScroll] Page expanded: ${pageHeight}px → ${expandedHeight}px`);

  return { expanded: true, originalHeight: pageHeight, newHeight: expandedHeight };
}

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

  return {
    totalHeight,
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
    devicePixelRatio: dpr,
    scrollY: window.scrollY,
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

      if (Math.abs(actualY - targetY) > 50 && retries < MAX_SCROLL_RETRIES) {
        handleScrollTo(targetY, retries + 1).then(resolve);
        return;
      }

      resolve({ scrollY: actualY, targetY });
    }, LAZY_LOAD_DELAY);
  });
}

/* ========================================================================
   CAPTURE PREPARATION — Hide scrollbars + fixed/sticky elements
   ======================================================================== */

function preCapture() {
  // 1. Hide scrollbars
  const docOverflow = document.documentElement.style.overflow;
  const bodyOverflow = document.body.style.overflow;
  document.documentElement.style.setProperty("overflow", "hidden", "important");
  document.body.style.setProperty("overflow", "hidden", "important");
  originalStyles.set("docOverflow", docOverflow);
  originalStyles.set("bodyOverflow", bodyOverflow);

  // Compensate for scrollbar removal
  const scrollbarW = window.innerWidth - document.documentElement.clientWidth;
  if (scrollbarW > 0) {
    const oldMargin = document.documentElement.style.marginRight;
    document.documentElement.style.marginRight = `${scrollbarW}px`;
    originalStyles.set("docMarginRight", oldMargin);
  }

  // 2. Hide fixed/sticky elements that could cause duplication
  const allElements = document.querySelectorAll("*");
  for (const el of allElements) {
    try {
      const style = window.getComputedStyle(el);
      if ((style.position === "fixed" || style.position === "sticky") &&
          style.display !== "none" &&
          el.offsetWidth > 50 && el.offsetHeight > 5) {
        // Only hide reasonably-sized elements (skip tiny badges, tooltips, etc.)
        hiddenElements.push({
          el,
          oldDisplay: el.style.display,
          oldVisibility: el.style.visibility,
        });
        el.style.setProperty("display", "none", "important");
      }
    } catch { /* skip */ }
  }

  console.log(`[SnapScroll] Hidden ${hiddenElements.length} fixed/sticky elements`);
  return true;
}

function postCapture() {
  // Restore scrollbars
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

  // Restore hidden elements
  for (const item of hiddenElements) {
    try {
      item.el.style.display = item.oldDisplay;
      item.el.style.removeProperty("display");
    } catch { /* skip */ }
  }
  hiddenElements.length = 0;

  return true;
}

/* ========================================================================
   IMAGE STITCHING — Position-based (NO pixel comparison)
   ======================================================================== */

/**
 * Stitch frames using scroll positions for exact placement.
 * Each frame is drawn at scrollY * dpr on the canvas.
 * Overlap is calculated from actual scroll positions, not pixels.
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

    const dpr = devicePixelRatio || 1;

    // Single frame — just trim to page height
    if (frames.length === 1) {
      const img = await loadImage(frames[0]);
      const canvasW = img.naturalWidth;
      const canvasH = Math.min(img.naturalHeight, Math.round(totalHeight * dpr));

      const canvas = document.createElement("canvas");
      canvas.width = canvasW;
      canvas.height = canvasH;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvasW, canvasH);
      ctx.drawImage(img, 0, 0, canvasW, canvasH, 0, 0, canvasW, canvasH);

      stitchedCanvas = canvas;
      lastResult = { width: canvasW, height: canvasH };
      notifyComplete();
      return { success: true, width: canvasW, height: canvasH };
    }

    // Load all images
    console.log("[SnapScroll] Loading", frames.length, "frames...");
    const images = [];
    for (let i = 0; i < frames.length; i++) {
      images.push(await loadImage(frames[i]));
    }

    const frameW = images[0].naturalWidth;
    const frameH = images[0].naturalHeight;

    // Determine canvas dimensions from actual scroll positions
    const lastScrollY = scrollPositions[scrollPositions.length - 1] || 0;
    const canvasHeight = Math.round((lastScrollY + viewportHeight) * dpr);
    const maxContentH = Math.round(totalHeight * dpr);
    const finalCanvasH = Math.min(canvasHeight, maxContentH);

    console.log("[SnapScroll] Canvas:", {
      frameW, frameH,
      canvasH: finalCanvasH,
      lastScrollY,
      viewportH: viewportHeight,
    });

    const canvas = document.createElement("canvas");
    canvas.width = frameW;
    canvas.height = finalCanvasH;
    const ctx = canvas.getContext("2d");

    // White background
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, frameW, finalCanvasH);

    // === DRAW EACH FRAME ===
    for (let i = 0; i < images.length; i++) {
      const scrollY = scrollPositions[i] || (i * viewportHeight);
      const destY = Math.round(scrollY * dpr); // Where on the canvas this frame's content starts

      // How much of this frame is new (not already covered by previous frames)?
      // Previous frame covers up to scrollPositions[i-1] + viewportHeight
      // This frame covers from scrollY to scrollY + viewportHeight
      // New content starts at max(0, prevScrollEnd - scrollY) from the TOP of this frame
      let sourceStartY = 0;
      if (i > 0) {
        const prevScrollEnd = scrollPositions[i - 1] + viewportHeight;
        const overlap = prevScrollEnd - scrollY; // How many CSS pixels overlap
        if (overlap > 0) {
          sourceStartY = Math.round(overlap * dpr);
        }
      }

      // Source region: from sourceStartY to bottom of frame
      const sourceH = frameH - sourceStartY;

      // Destination: draw at destY + sourceStartY? No.
      // The new content in this frame starts at destY + (overlap in pixels)
      // Actually: destY is where this frame's content starts on the page.
      // Content already drawn covers up to scrollPositions[i-1] + viewportHeight
      // So new content starts at: Math.round((scrollPositions[i-1] + viewportHeight) * dpr)
      let drawDestY;
      if (i === 0) {
        drawDestY = 0; // First frame starts at top
      } else {
        const prevContentEnd = Math.round((scrollPositions[i - 1] + viewportHeight) * dpr);
        drawDestY = Math.min(prevContentEnd, finalCanvasH);
      }

      // How much can we actually draw on the canvas?
      const remainingCanvas = finalCanvasH - drawDestY;

      if (remainingCanvas <= 0) {
        console.log(`[SnapScroll] Frame ${i}: canvas full, skipping`);
        continue;
      }

      // Draw as much as fits
      const drawH = Math.min(sourceH, remainingCanvas);

      if (drawH > 0) {
        ctx.drawImage(
          images[i],
          0, sourceStartY, frameW, drawH,   // Source: skip overlap
          0, drawDestY, frameW, drawH       // Dest: draw at correct position
        );
        console.log(
          `[SnapScroll] Frame ${i}: scrollY=${scrollY}, srcY=${sourceStartY}, srcH=${drawH}, destY=${drawDestY}, drawH=${drawH}`
        );
      }
    }

    // === LIGHT TRIMMING: only remove trailing white space ===
    const trimmedH = trimTrailingWhitespace(ctx, frameW, finalCanvasH, dpr);
    if (trimmedH < finalCanvasH) {
      console.log(`[SnapScroll] Trimmed: ${finalCanvasH} → ${trimmedH}px`);
      const trimCanvas = document.createElement("canvas");
      trimCanvas.width = frameW;
      trimCanvas.height = trimmedH;
      const trimCtx = trimCanvas.getContext("2d");
      trimCtx.drawImage(canvas, 0, 0, frameW, trimmedH, 0, 0, frameW, trimmedH);
      canvas.width = 0;
      canvas.height = 0;
      stitchedCanvas = trimCanvas;
      lastResult = { width: frameW, height: trimmedH };
    } else {
      stitchedCanvas = canvas;
      lastResult = { width: frameW, height: finalCanvasH };
    }

    notifyComplete();
    console.log(`[SnapScroll] Done: ${lastResult.width}×${lastResult.height}px`);

    return { success: true, width: lastResult.width, height: lastResult.height };
  } catch (err) {
    console.error("[SnapScroll] Stitching failed:", err);
    chrome.runtime.sendMessage({ type: "CAPTURE_ERROR", error: err.message }).catch(() => {});
    return { success: false, error: err.message };
  }
}

/**
 * Trim ONLY trailing completely-white rows from the bottom.
 * Very conservative — only removes blank space, never content.
 */
function trimTrailingWhitespace(ctx, width, height, dpr) {
  // Don't trim more than 2 viewport heights of white space
  const maxTrim = Math.round(2 * (window.innerHeight || 900) * dpr);
  const scanStep = Math.max(1, Math.round(dpr * 4)); // Scan every 4 CSS px

  let lastContentRow = height;

  for (let y = height - 1; y >= Math.max(0, height - maxTrim); y -= scanStep) {
    const sampleWidth = Math.min(width, 800);
    const imageData = ctx.getImageData(0, y, sampleWidth, 1);
    const data = imageData.data;
    let hasContent = false;

    for (let i = 0; i < data.length; i += 16) { // Sample every 4th pixel
      if (data[i] < 248 || data[i + 1] < 248 || data[i + 2] < 248) {
        hasContent = true;
        break;
      }
    }

    if (hasContent) {
      lastContentRow = y + scanStep * 2; // Add small padding
      break;
    }
  }

  return Math.max(Math.round(height * 0.5), Math.min(height, lastContentRow)); // Never trim more than half
}

function notifyComplete() {
  chrome.runtime.sendMessage({
    type: "CAPTURE_COMPLETE",
    width: lastResult.width,
    height: lastResult.height,
  }).catch(() => {});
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
    return { success: false, error: err.message };
  }
}

function downloadCanvasAsPng(canvas, filename) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) { reject(new Error("Blob creation failed")); return; }
      triggerDownload(blob, filename || `snapscroll-${Date.now()}.png`);
      resolve();
    }, "image/png");
  });
}

async function downloadAsPdf(filename) {
  if (!stitchedCanvas) throw new Error("No image");

  const w = stitchedCanvas.width;
  const h = stitchedCanvas.height;

  const jpegBlob = await new Promise((resolve, reject) => {
    stitchedCanvas.toBlob(
      (b) => b ? resolve(b) : reject(new Error("JPEG failed")),
      "image/jpeg",
      PDF_JPEG_QUALITY
    );
  });

  const buf = await jpegBlob.arrayBuffer();
  const u8 = new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < u8.length; i += 8192) {
    const chunk = u8.subarray(i, Math.min(i + 8192, u8.length));
    bin += String.fromCharCode(...chunk);
  }
  const b64 = btoa(bin);
  const pdfB64 = buildPdf(b64, w, h);

  const pdfBytes = atob(pdfB64);
  const pdfU8 = new Uint8Array(pdfBytes.length);
  for (let i = 0; i < pdfBytes.length; i++) pdfU8[i] = pdfBytes.charCodeAt(i);

  triggerDownload(new Blob([pdfU8], { type: "application/pdf" }), filename || `snapscroll-${Date.now()}.pdf`);
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
    document.body.removeChild(a);
  }, 1000);
}

/* ========================================================================
   PDF BUILDER
   ======================================================================== */

function buildPdf(base64Img, imgW, imgH) {
  const pW = 595.28, pH = 841.89, m = 36;
  const cW = pW - 2 * m, cH = pH - 2 * m;
  const s = cW / imgW, sW = imgW * s, sH = imgH * s;
  const pages = Math.max(1, Math.ceil(sH / cH));

  let objs = [], n = 1;

  const imgN = n++;
  objs.push(`${imgN} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${imgW} /Height ${imgH} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${base64Img.length} >>\nstream\n${base64Img}\nendstream\nendobj`);

  let pRefs = [];
  for (let i = 0; i < pages; i++) {
    const rN = n++;
    objs.push(`${rN} 0 obj\n<< /XObject << /Im1 ${imgN} 0 R >> >>\nendobj`);
    const dH = Math.min(cH, sH - i * cH);
    const stream = `q ${sW} 0 0 ${dH} ${m} ${m + cH - dH} cm /Im1 Do Q`;
    const cN = n++;
    objs.push(`${cN} 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj`);
    const pN = n++;
    pRefs.push(pN);
    objs.push(`${pN} 0 obj\n<< /Type /Page /Parent 0 0 R /MediaBox [0 0 ${pW} ${pH}] /Contents ${cN} 0 R /Resources ${rN} 0 R >>\nendobj`);
  }

  const pgN = n++;
  objs.push(`${pgN} 0 obj\n<< /Type /Pages /Kids [${pRefs.map(r => r + " 0 R").join(" ")}] /Count ${pages} >>\nendobj`);
  const catN = n++;
  objs.push(`${catN} 0 obj\n<< /Type /Catalog /Pages ${pgN} 0 R >>\nendobj`);
  objs = objs.map(o => o.replace(/\/Parent \d+ 0 R/, `/Parent ${pgN} 0 R`));

  let pdf = "%PDF-1.4\n%\xE2\xE3\xCF\xD3\n";
  let offs = [];
  for (const o of objs) { offs.push(pdf.length); pdf += o + "\n"; }

  const xOff = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offs) pdf += String(off).padStart(10, "0") + " 00000 n \n";
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root ${catN} 0 R >>\nstartxref\n${xOff}\n%%EOF\n`;

  return btoa(unescape(encodeURIComponent(pdf)));
}

/* ========================================================================
   UTILITY
   ======================================================================== */

function loadImage(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Failed to load frame"));
    img.src = dataUrl;
  });
}
