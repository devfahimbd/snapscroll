/**
 * popup.js — UI Controller for SnapScroll Popup
 *
 * Manages the popup interface states:
 * - Idle: Ready to capture
 * - Capturing: Showing progress
 * - Stitching: Waiting for image assembly
 * - Complete: Offering download options
 * - Error: Showing error message with retry
 *
 * IMPORTANT: The stitched image stays in the content script (to avoid
 * passing large data URLs through Chrome messages). Download requests
 * are relayed through the background service worker to the content script.
 */

/* ========================================================================
   DOM REFERENCES
   ======================================================================== */

const elements = {
  // State containers
  stateIdle: document.getElementById("state-idle"),
  stateCapturing: document.getElementById("state-capturing"),
  stateStitching: document.getElementById("state-stitching"),
  stateComplete: document.getElementById("state-complete"),
  stateError: document.getElementById("state-error"),

  // Buttons
  btnCapture: document.getElementById("btn-capture"),
  btnCancel: document.getElementById("btn-cancel"),
  btnDownloadPng: document.getElementById("btn-download-png"),
  btnDownloadPdf: document.getElementById("btn-download-pdf"),
  btnNewCapture: document.getElementById("btn-new-capture"),
  btnRetry: document.getElementById("btn-retry"),

  // Progress
  progressBar: document.getElementById("progress-bar"),
  progressText: document.getElementById("progress-text"),

  // Result
  resultDimensions: document.getElementById("result-dimensions"),

  // Error
  errorMessage: document.getElementById("error-message"),
};

/* ========================================================================
   STATE
   ======================================================================== */

/** Whether a capture result is available for download */
let hasCaptureResult = false;

/** Current capture result metadata (dimensions) */
let captureMetadata = null;

/** Whether a download is in progress */
let isDownloading = false;

/* ========================================================================
   INITIALIZATION
   ======================================================================== */

document.addEventListener("DOMContentLoaded", () => {
  bindEvents();
  showState("idle");
  checkExistingCapture();
});

/**
 * Check if a capture was already completed (e.g., user reopened popup).
 */
async function checkExistingCapture() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.id) return;

    const response = await chrome.runtime.sendMessage({
      type: "GET_STATUS",
      tabId: tab.id,
    });

    if (response && response.status === "complete" && response.resultWidth) {
      hasCaptureResult = true;
      captureMetadata = {
        width: response.resultWidth,
        height: response.resultHeight,
      };
      showCaptureComplete(response.resultWidth, response.resultHeight);
    }
  } catch {
    // Ignore — popup just opened
  }
}

/* ========================================================================
   EVENT BINDING
   ======================================================================== */

function bindEvents() {
  elements.btnCapture.addEventListener("click", startCapture);
  elements.btnCancel.addEventListener("click", resetToIdle);
  elements.btnDownloadPng.addEventListener("click", () => downloadFile("png"));
  elements.btnDownloadPdf.addEventListener("click", () => downloadFile("pdf"));
  elements.btnNewCapture.addEventListener("click", resetToIdle);
  elements.btnRetry.addEventListener("click", startCapture);

  // Listen for messages from background service worker
  chrome.runtime.onMessage.addListener(handleMessage);
}

/* ========================================================================
   CAPTURE WORKFLOW
   ======================================================================== */

/**
 * Initiate the capture process by messaging the background service worker.
 */
async function startCapture() {
  try {
    const [tab] = await chrome.tabs.query({
      active: true,
      currentWindow: true,
    });

    if (!tab || !tab.id) {
      showError("Could not find the active tab.");
      return;
    }

    if (!tab.url || !tab.url.startsWith("http")) {
      showError("Cannot capture this page. Navigate to a website first.");
      return;
    }

    // Reset previous state
    hasCaptureResult = false;
    captureMetadata = null;
    isDownloading = false;

    showState("capturing");
    updateProgress(0, "Starting capture...");

    // Send capture request to background script
    chrome.runtime.sendMessage(
      {
        type: "START_CAPTURE",
        tabId: tab.id,
        windowId: tab.windowId,
      },
      (response) => {
        if (chrome.runtime.lastError) {
          showError(chrome.runtime.lastError.message);
        }
      }
    );
  } catch (err) {
    showError(`Failed to start capture: ${err.message}`);
  }
}

/* ========================================================================
   MESSAGE HANDLER
   ======================================================================== */

/**
 * Handle incoming messages from the background service worker.
 */
function handleMessage(message) {
  switch (message.type) {
    case "CAPTURE_STATUS":
      handleCaptureStatus(message.state);
      break;

    case "CAPTURE_COMPLETE":
      handleCaptureComplete(message);
      break;

    case "CAPTURE_ERROR":
      handleCaptureError(message);
      break;

    case "DOWNLOAD_SUCCESS":
      handleDownloadSuccess(message);
      break;

    case "DOWNLOAD_ERROR":
      handleDownloadError(message);
      break;
  }
}

/**
 * Handle status updates during capture.
 */
function handleCaptureStatus(state) {
  switch (state.status) {
    case "preparing":
      showState("capturing");
      updateProgress(0, "Expanding page & detecting content...");
      break;

    case "initiating":
      showState("capturing");
      updateProgress(0, "Preparing page...");
      break;

    case "capturing":
      showState("capturing");
      const percent = state.totalFrames
        ? Math.round((state.currentFrame / state.totalFrames) * 100)
        : 0;
      updateProgress(
        percent,
        `Capturing frame ${state.currentFrame} of ${state.totalFrames}...`
      );
      break;

    case "stitching":
      showState("stitching");
      break;

    case "error":
      showError(state.error || "An unknown error occurred.");
      break;
  }
}

/**
 * Handle capture completion — image is ready in the content script.
 * NOTE: No dataUrl is received; the image stays in the content script.
 */
function handleCaptureComplete(message) {
  hasCaptureResult = true;
  captureMetadata = {
    width: message.width,
    height: message.height,
  };

  showCaptureComplete(message.width, message.height);
}

/**
 * Show the capture complete UI with dimensions.
 */
function showCaptureComplete(width, height) {
  const widthIn = (width / 96).toFixed(1);
  const heightIn = (height / 96).toFixed(1);

  elements.resultDimensions.textContent =
    `${width} × ${height} px (${widthIn}" × ${heightIn}")`;

  showState("complete");
}

/**
 * Handle capture error.
 */
function handleCaptureError(message) {
  hasCaptureResult = false;
  captureMetadata = null;
  showError(message.error || "Capture failed unexpectedly.");
}

/**
 * Handle successful download.
 */
function handleDownloadSuccess(message) {
  isDownloading = false;
  // Stay on complete state — user can download again
}

/**
 * Handle download error.
 */
function handleDownloadError(message) {
  isDownloading = false;
  showError(message.error || "Download failed. Please try again.");
}

/* ========================================================================
   DOWNLOAD
   ======================================================================== */

/**
 * Request download from the content script via background relay.
 * The content script converts the stored canvas to Blob and downloads directly.
 *
 * @param {"png"|"pdf"} format - Download format
 */
async function downloadFile(format) {
  if (!hasCaptureResult || isDownloading) return;

  isDownloading = true;

  // Update button text to show busy state
  const btn = format === "pdf" ? elements.btnDownloadPdf : elements.btnDownloadPng;
  const originalText = btn.textContent;
  btn.textContent = format === "pdf" ? "Generating PDF..." : "Downloading...";
  btn.disabled = true;

  try {
    const response = await chrome.runtime.sendMessage({
      type: "DOWNLOAD_FILE",
      format,
    });

    if (!response || !response.success) {
      throw new Error(response?.error || "Download failed.");
    }

    // Success — handled by DOWNLOAD_SUCCESS message listener
  } catch (err) {
    isDownloading = false;
    showError(`Download failed: ${err.message}`);
  } finally {
    btn.textContent = originalText;
    btn.disabled = false;
  }
}

/* ========================================================================
   UI STATE MANAGEMENT
   ======================================================================== */

/**
 * Switch the popup to display the given state.
 */
function showState(stateName) {
  const allStates = document.querySelectorAll(".state");
  allStates.forEach((el) => el.classList.remove("active"));

  const stateMap = {
    idle: elements.stateIdle,
    capturing: elements.stateCapturing,
    stitching: elements.stateStitching,
    complete: elements.stateComplete,
    error: elements.stateError,
  };

  if (stateMap[stateName]) {
    stateMap[stateName].classList.add("active");
  }
}

/**
 * Update the progress bar and status text.
 */
function updateProgress(percent, text) {
  elements.progressBar.style.width = `${Math.min(percent, 100)}%`;
  elements.progressText.textContent = text;
}

/**
 * Show an error state with a message.
 */
function showError(message) {
  elements.errorMessage.textContent = message;
  showState("error");
}

/**
 * Reset the popup to the idle state and clear stored results.
 */
function resetToIdle() {
  hasCaptureResult = false;
  captureMetadata = null;
  isDownloading = false;
  showState("idle");
  updateProgress(0, "Preparing...");
}
