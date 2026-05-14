/**
 * background.js — Service Worker for SnapScroll
 *
 * Production-ready capture engine with:
 * - Pre-scroll to trigger lazy loading before measurement
 * - Actual scroll position tracking for precise stitching
 * - Robust frame count calculation
 * - Proper handling of last frame
 */

/* ========================================================================
   STATE
   ======================================================================== */

const captureState = new Map();

/* ========================================================================
   MESSAGE HANDLER
   ======================================================================== */

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  switch (message.type) {
    case "START_CAPTURE":
      handleStartCapture(message, sender, sendResponse);
      return true;

    case "CAPTURE_COMPLETE":
      handleCaptureComplete(message, sendResponse);
      return false;

    case "CAPTURE_ERROR":
      handleCaptureError(message, sendResponse);
      return false;

    case "DOWNLOAD_FILE":
      handleDownloadFile(message, sendResponse);
      return true;

    case "GET_STATUS":
      handleGetStatus(sender, sendResponse);
      return true;
  }
});

/* ========================================================================
   COMMAND HANDLER
   ======================================================================== */

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== "capture-full-page") return;

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.id || !tab.url?.startsWith("http")) return;

  try {
    await initiateCapture(tab.id, tab.windowId);
  } catch (err) {
    console.error("[SnapScroll] Shortcut capture failed:", err);
  }
});

/* ========================================================================
   CONTENT SCRIPT INJECTION
   ======================================================================== */

async function ensureContentScript(tabId) {
  try {
    const response = await chrome.tabs.sendMessage(tabId, { type: "PING" });
    if (response && response.pong) return true;
  } catch { /* not loaded */ }

  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["content.js"],
    });
    await delay(300);
    const response = await chrome.tabs.sendMessage(tabId, { type: "PING" });
    if (response && response.pong) return true;
    throw new Error("No response after injection");
  } catch (err) {
    throw new Error("Could not inject content script. Refresh the page and try again.");
  }
}

/* ========================================================================
   CORE CAPTURE WORKFLOW
   ======================================================================== */

async function initiateCapture(tabId, windowId) {
  if (captureState.has(tabId)) {
    return { success: false, error: "Capture already in progress" };
  }

  const state = {
    tabId,
    windowId,
    frames: [],
    scrollPositions: [],
    status: "preparing",
    startTime: Date.now(),
  };
  captureState.set(tabId, state);
  broadcastToPopup({ type: "CAPTURE_STATUS", state: serializeState(state) });

  try {
    await ensureContentScript(tabId);

    // === STEP 1: Pre-scroll to bottom to trigger lazy loading ===
    broadcastToPopup({
      type: "CAPTURE_STATUS",
      state: { ...serializeState(state), status: "preparing" },
    });

    await chrome.tabs.sendMessage(tabId, { type: "PRE_SCROLL_EXPAND" });
    await delay(1500); // Wait for lazy content to load

    // === STEP 2: Measure the FULL page (after lazy load) ===
    const response = await chrome.tabs.sendMessage(tabId, { type: "MEASURE_PAGE" });
    if (!response || response.error) {
      throw new Error(response?.error || "Failed to measure page");
    }

    state.totalHeight = response.totalHeight;
    state.viewportHeight = response.viewportHeight;
    state.viewportWidth = response.viewportWidth;
    state.devicePixelRatio = response.devicePixelRatio || 1;

    // Calculate how many frames we need
    // We capture viewportHeight per frame, last frame may be partial
    state.scrollStep = response.viewportHeight;
    state.totalFrames = Math.ceil(state.totalHeight / state.viewportHeight);

    console.log("[SnapScroll] Page:", {
      totalH: state.totalHeight,
      viewH: state.viewportHeight,
      viewW: state.viewportWidth,
      dpr: state.devicePixelRatio,
      frames: state.totalFrames,
    });

    broadcastToPopup({ type: "CAPTURE_STATUS", state: serializeState(state) });

    // === STEP 3: Scroll to top and begin capture ===
    await chrome.tabs.sendMessage(tabId, { type: "SCROLL_TO", y: 0 });
    await delay(500); // Wait for scroll + render

    // Start capture loop
    await captureLoop(tabId);
  } catch (err) {
    state.status = "error";
    state.error = err.message;
    captureState.delete(tabId);
    broadcastToPopup({ type: "CAPTURE_STATUS", state: serializeState(state) });
    console.error("[SnapScroll] Init failed:", err);
  }
}

/**
 * Capture loop: scrolls and captures frame by frame.
 */
async function captureLoop(tabId) {
  const state = captureState.get(tabId);
  if (!state || state.status === "error") return;

  try {
    for (let i = 0; i < state.totalFrames; i++) {
      if (!captureState.has(tabId)) break; // cancelled

      const targetY = i * state.scrollStep;

      // Scroll to target position
      const scrollResp = await chrome.tabs.sendMessage(tabId, {
        type: "SCROLL_TO",
        y: targetY,
      });
      const actualScrollY = scrollResp?.scrollY ?? targetY;

      // Wait for render and lazy content
      await delay(500);

      // Hide scrollbars and fixed elements before capture
      await chrome.tabs.sendMessage(tabId, { type: "PRE_CAPTURE" });
      await delay(150);

      // Capture the visible tab
      const dataUrl = await chrome.tabs.captureVisibleTab(state.windowId, {
        format: "png",
      });

      // Record frame and actual scroll position
      state.frames.push(dataUrl);
      state.scrollPositions.push(actualScrollY);
      state.status = "capturing";
      state.currentFrame = i + 1;

      console.log(`[SnapScroll] Frame ${i + 1}/${state.totalFrames}: scrollY=${actualScrollY}`);

      broadcastToPopup({ type: "CAPTURE_STATUS", state: serializeState(state) });

      // Restore page
      await chrome.tabs.sendMessage(tabId, { type: "POST_CAPTURE" });
    }

    // === ALL FRAMES CAPTURED — stitch them ===
    state.status = "stitching";
    broadcastToPopup({ type: "CAPTURE_STATUS", state: serializeState(state) });

    await chrome.tabs.sendMessage(tabId, {
      type: "STITCH_IMAGES",
      frames: state.frames,
      scrollPositions: state.scrollPositions,
      viewportWidth: state.viewportWidth,
      viewportHeight: state.viewportHeight,
      totalHeight: state.totalHeight,
      devicePixelRatio: state.devicePixelRatio,
    });

  } catch (err) {
    state.status = "error";
    state.error = err.message;
    captureState.delete(tabId);
    broadcastToPopup({ type: "CAPTURE_STATUS", state: serializeState(state) });
    console.error("[SnapScroll] Capture loop failed:", err);
  }
}

/* ========================================================================
   MESSAGE HANDLERS
   ======================================================================== */

async function handleStartCapture(message, sender, sendResponse) {
  const result = await initiateCapture(message.tabId, message.windowId);
  sendResponse(result || { success: true });
}

function handleCaptureComplete(message, sendResponse) {
  const state = captureState.get(message.tabId);
  if (state) {
    state.status = "complete";
    state.resultWidth = message.width;
    state.resultHeight = message.height;
  }
  broadcastToPopup({
    type: "CAPTURE_COMPLETE",
    width: message.width,
    height: message.height,
  });
  sendResponse({ success: true });
}

function handleCaptureError(message, sendResponse) {
  const state = captureState.get(message.tabId);
  if (state) {
    state.status = "error";
    state.error = message.error;
  }
  captureState.delete(message.tabId);
  broadcastToPopup({ type: "CAPTURE_ERROR", error: message.error });
  sendResponse({ success: true });
}

async function handleDownloadFile(message, sendResponse) {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) {
      sendResponse({ success: false, error: "No active tab." });
      return;
    }
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const filename = message.format === "pdf"
      ? `snapscroll-${timestamp}.pdf`
      : `snapscroll-${timestamp}.png`;
    const response = await chrome.tabs.sendMessage(tab.id, {
      type: "TRIGGER_DOWNLOAD",
      format: message.format,
      filename,
    });
    sendResponse(response);
  } catch (err) {
    sendResponse({ success: false, error: err.message });
  }
}

function handleGetStatus(sender, sendResponse) {
  const state = captureState.get(sender.tab?.id);
  sendResponse(state ? serializeState(state) : { status: "idle" });
}

/* ========================================================================
   HELPERS
   ======================================================================== */

function broadcastToPopup(message) {
  chrome.runtime.sendMessage(message).catch(() => {});
}

function serializeState(state) {
  return {
    status: state.status,
    totalHeight: state.totalHeight,
    viewportHeight: state.viewportHeight,
    viewportWidth: state.viewportWidth,
    totalFrames: state.totalFrames,
    currentFrame: state.currentFrame,
    startTime: state.startTime,
    error: state.error,
    resultWidth: state.resultWidth,
    resultHeight: state.resultHeight,
  };
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
