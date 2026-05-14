/**
 * background.js — Service Worker for SnapScroll
 *
 * Responsibilities:
 * - Listens for the keyboard shortcut command
 * - Coordinates the capture workflow between popup and content script
 * - Ensures content script is injected before sending messages
 * - Tracks ACTUAL scroll positions for accurate stitching
 * - Relays download requests to content script (avoids large data URLs in messages)
 */

/* ========================================================================
   STATE
   ======================================================================== */

/** Active capture state per tab */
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
   COMMAND HANDLER (keyboard shortcut)
   ======================================================================== */

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== "capture-full-page") return;

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.id) return;

  if (!tab.url || !tab.url.startsWith("http")) {
    console.warn("[SnapScroll] Cannot capture non-HTTP pages.");
    return;
  }

  try {
    await initiateCapture(tab.id, tab.windowId);
  } catch (err) {
    console.error("[SnapScroll] Shortcut capture failed:", err);
  }
});

/* ========================================================================
   CONTENT SCRIPT INJECTION
   ======================================================================== */

/**
 * Ensure the content script is injected and ready in the given tab.
 */
async function ensureContentScript(tabId) {
  try {
    const response = await chrome.tabs.sendMessage(tabId, { type: "PING" });
    if (response && response.pong) return true;
  } catch {
    // Not loaded yet
  }

  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["content.js"],
    });
    await delay(200);

    const response = await chrome.tabs.sendMessage(tabId, { type: "PING" });
    if (response && response.pong) {
      console.log("[SnapScroll] Content script injected.");
      return true;
    }
    throw new Error("Content script did not respond after injection.");
  } catch (err) {
    console.error("[SnapScroll] Failed to inject content script:", err);
    throw new Error("Could not inject content script. Please refresh the page and try again.");
  }
}

/* ========================================================================
   CORE CAPTURE WORKFLOW
   ======================================================================== */

/**
 * Initiate a full-page capture for the given tab.
 */
async function initiateCapture(tabId, windowId) {
  if (captureState.has(tabId)) {
    console.warn("[SnapScroll] Capture already in progress for tab", tabId);
    return { success: false, error: "Capture already in progress" };
  }

  const state = {
    tabId,
    windowId,
    frames: [],
    scrollPositions: [], // Track ACTUAL scrollY for each frame
    status: "initiating",
    startTime: Date.now(),
  };
  captureState.set(tabId, state);

  broadcastToPopup({ type: "CAPTURE_STATUS", state: serializeState(state) });

  try {
    await ensureContentScript(tabId);

    const response = await chrome.tabs.sendMessage(tabId, {
      type: "MEASURE_PAGE",
    });

    if (!response || response.error) {
      throw new Error(response?.error || "Failed to measure page");
    }

    state.totalHeight = response.totalHeight;
    state.viewportHeight = response.viewportHeight;
    state.viewportWidth = response.viewportWidth;
    state.devicePixelRatio = response.devicePixelRatio || 1;
    state.scrollStep = response.viewportHeight;
    state.totalFrames = Math.ceil(
      response.totalHeight / response.viewportHeight
    );

    broadcastToPopup({ type: "CAPTURE_STATUS", state: serializeState(state) });

    await captureNextFrame(tabId);
  } catch (err) {
    state.status = "error";
    state.error = err.message;
    captureState.delete(tabId);
    broadcastToPopup({
      type: "CAPTURE_STATUS",
      state: serializeState(state),
    });
    console.error("[SnapScroll] Capture initiation failed:", err);
  }
}

/**
 * Capture a single frame of the current viewport.
 * Tracks actual scroll positions for accurate overlap detection during stitching.
 */
async function captureNextFrame(tabId) {
  const state = captureState.get(tabId);
  if (!state || state.status === "error") return;

  try {
    // First frame: scroll to absolute top
    if (state.frames.length === 0) {
      const scrollResp = await chrome.tabs.sendMessage(tabId, {
        type: "SCROLL_TO",
        y: 0,
      });
      // Record actual scroll position
      state.scrollPositions.push(scrollResp?.scrollY || 0);
      await delay(300);
    }

    // Hide scrollbars before capture
    await chrome.tabs.sendMessage(tabId, { type: "PRE_CAPTURE" });
    await delay(100);

    // Capture the visible tab
    const dataUrl = await chrome.tabs.captureVisibleTab(state.windowId, {
      format: "png",
    });

    state.frames.push(dataUrl);
    state.status = "capturing";
    state.currentFrame = state.frames.length;

    broadcastToPopup({ type: "CAPTURE_STATUS", state: serializeState(state) });

    // Restore page UI
    await chrome.tabs.sendMessage(tabId, { type: "POST_CAPTURE" });

    // Check if we've captured the entire page
    const lastScrollY = state.scrollPositions[state.scrollPositions.length - 1] || 0;
    const maxCaptured = lastScrollY + state.viewportHeight;

    if (maxCaptured >= state.totalHeight || state.frames.length >= state.totalFrames) {
      // Done — send frames + actual scroll positions to content script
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

      return;
    }

    // Scroll to next position
    const nextY = state.frames.length * state.scrollStep;
    const scrollResp = await chrome.tabs.sendMessage(tabId, {
      type: "SCROLL_TO",
      y: nextY,
    });
    // Record the ACTUAL scroll position (browser may not scroll exactly)
    state.scrollPositions.push(scrollResp?.scrollY || nextY);
    await delay(400);

    await captureNextFrame(tabId);
  } catch (err) {
    state.status = "error";
    state.error = err.message;
    captureState.delete(tabId);
    broadcastToPopup({ type: "CAPTURE_STATUS", state: serializeState(state) });
    console.error("[SnapScroll] Frame capture failed:", err);
  }
}

/* ========================================================================
   MESSAGE HANDLERS
   ======================================================================== */

async function handleStartCapture(message, sender, sendResponse) {
  const tabId = message.tabId;
  const windowId = message.windowId;
  const result = await initiateCapture(tabId, windowId);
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
    if (!tab || !tab.id) {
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
  const tabId = sender.tab?.id;
  const state = captureState.get(tabId);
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
