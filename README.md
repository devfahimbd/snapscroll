# SnapScroll – Full Page Screen Capture

<p align="center">
  <img src="icons/icon128.png" alt="SnapScroll Icon" width="80" height="80" />
</p>

<p align="center">
  <strong>Capture entire webpages as high-resolution images or PDFs — with one click.</strong>
</p>

---

## Overview

SnapScroll is a modern, lightweight Chrome Extension that captures the **full scrollable content** of any webpage — not just the visible viewport. It automatically scrolls through the page, captures each section at full device resolution, stitches all frames together seamlessly using the Canvas API, and lets you download the result as a lossless PNG or a multi-page PDF.

Built with **Manifest V3**, SnapScroll is designed for performance, reliability, and a clean user experience. Whether you're archiving a research article, capturing a design for review, or saving a receipt, SnapScroll delivers pixel-perfect results every time.

---

## Features

- **Full-Page Capture** — Scrolls through the entire page and captures every pixel from top to bottom, including content below the fold.

- **High-Resolution Output** — Respects the device pixel ratio (Retina / HiDPI) for crisp, lossless PNG screenshots with no quality degradation.

- **Automatic Image Stitching** — Uses the HTML5 Canvas API to seamlessly stitch multiple viewport captures into a single continuous image with no visible seams.

- **PDF Export** — Convert the captured screenshot into a properly formatted multi-page PDF document, scaled to A4 page dimensions.

- **Lazy-Load Handling** — Intelligent scroll delays allow dynamically loaded content (images, infinite scroll feeds, lazy-loaded sections) to fully render before capture.

- **Keyboard Shortcut** — Trigger a capture instantly with `Alt+Shift+S` (customizable in Chrome's extension settings), without opening the popup.

- **Progress Indicator** — Real-time progress bar shows the capture status: measuring page, capturing frames (with frame count), and stitching.

- **Clean Minimal UI** — Professional popup interface with a single capture button, clear status transitions, and download options.

- **Scrollbar Hiding** — Automatically hides scrollbars during capture to prevent visual artifacts in the final image.

- **One-Click Download** — Download the final result directly with a save-as dialog. Filenames include timestamps for easy organization.

---

## Installation

### From Source (Developer Mode)

1. **Clone or download** this repository:
   ```bash
   git clone https://github.com/your-username/snapscroll.git
   cd snapscroll
   ```

2. **Open Chrome** and navigate to:
   ```
   chrome://extensions/
   ```

3. **Enable Developer Mode** by toggling the switch in the top-right corner.

4. **Click "Load unpacked"** and select the `snapscroll` folder (the directory containing `manifest.json`).

5. The SnapScroll icon will appear in your browser toolbar. Click it to open the popup.

### Using the Keyboard Shortcut

After installation, you can capture the current page at any time by pressing:

```
Alt + Shift + S
```

You can customize this shortcut by visiting `chrome://extensions/shortcuts`.

---

## How It Works

SnapScroll follows a carefully orchestrated multi-step capture pipeline:

### 1. Page Measurement
When you click "Capture Full Page" (or press the keyboard shortcut), the background service worker sends a message to the content script injected into the active tab. The content script measures the full scrollable height of the page using multiple measurement methods (`scrollHeight`, `offsetHeight`) and returns the total dimensions, viewport size, and device pixel ratio.

### 2. Scroll & Capture Loop
The background script initiates an iterative capture loop:
- It instructs the content script to scroll to a specific Y position.
- After a configurable delay (to allow lazy-loaded content to render), it calls `chrome.tabs.captureVisibleTab()` to capture the current viewport as a PNG data URL.
- This process repeats, scrolling one viewport-height at a time, until the entire page has been captured.

### 3. Pre/Post-Capture UI Handling
Before each frame capture, the content script temporarily hides scrollbars and compensates for the resulting layout shift to ensure clean, artifact-free frames. After capture, the original styles are restored.

### 4. Image Stitching
Once all frames are captured, they are sent to the content script which:
- Creates a large Canvas element sized to the full page dimensions (accounting for device pixel ratio).
- Draws each captured frame at its correct vertical position.
- Converts the canvas to a single PNG data URL.

### 5. Download
The final image (or PDF) data URL is passed to the background script, which uses Chrome's `downloads` API to save the file with a timestamped filename.

---

## Permissions

SnapScroll requests the following permissions, each justified by a specific feature:

| Permission | Purpose |
|---|---|
| `activeTab` | Access the currently active tab to inject the content script and capture its content. |
| `scripting` | Programmatically inject the content script into web pages for scrolling and measurement. |
| `downloads` | Save the captured screenshot or PDF to the user's local filesystem. |
| `storage` | Store user preferences and extension settings for future sessions. |
| `<all_urls>` (host) | Allow the extension to operate on any website the user navigates to. |

SnapScroll does **not** collect, transmit, or store any personal data. All processing happens locally within the browser.

---

## Folder Structure

```
snapscroll/
├── manifest.json          # Extension manifest (Manifest V3)
├── background.js          # Service worker — coordinates capture workflow
├── content.js             # Content script — scrolling, measurement, stitching
├── popup.html             # Popup UI markup
├── popup.js               # Popup UI logic and state management
├── styles.css             # Popup styles and design system
├── icons/
│   ├── icon16.png         # Toolbar icon (16×16)
│   ├── icon32.png         # Toolbar icon (32×32)
│   ├── icon48.png         # Extensions page icon (48×48)
│   └── icon128.png        # Chrome Web Store icon (128×128)
├── utils/
│   ├── image-stitcher.js  # Canvas-based image stitching module
│   └── pdf-exporter.js    # PDF generation module
└── README.md              # This file
```

### File Descriptions

- **manifest.json** — The extension configuration file. Declares permissions, registers the service worker, content scripts, popup, icons, and keyboard shortcut.

- **background.js** — The service worker (background script) that runs independently of web pages. Manages the capture state machine, orchestrates the scroll-and-capture loop, handles downloads, and relays messages between the popup and content script.

- **content.js** — Injected into every web page. Responsible for measuring page dimensions, scrolling to precise positions, hiding/showing scrollbars around captures, stitching frame images via Canvas, and generating PDF output.

- **popup.html** — The popup interface markup. Contains five UI states: idle (ready), capturing (progress), stitching (spinner), complete (download options), and error (retry).

- **popup.js** — Controls popup state transitions, sends capture commands to the background script, listens for progress updates, and triggers file downloads.

- **styles.css** — Complete design system with CSS custom properties, clean typography, animated transitions, responsive layout, and accessible focus states.

- **utils/** — Modular utility files for image stitching and PDF export logic (included inline in content.js for Manifest V3 compatibility with content scripts).

---

## Technical Details

### Browser Compatibility
- Google Chrome 110+ (Manifest V3 required)
- Microsoft Edge 110+ (Chromium-based)
- Brave (Chromium-based)

### Performance Considerations
- Frames are captured as PNG data URLs and stitched using the Canvas API, which is optimized by the browser's GPU pipeline.
- Memory is freed promptly after stitching by resetting canvas dimensions.
- The scroll delay is configurable to balance speed and lazy-load compatibility.
- Very long pages (10,000px+) may take longer to stitch; this is inherent to the Canvas API's memory requirements.

### Known Limitations
- Cannot capture `chrome://`, `about:`, or other browser-internal pages.
- Pages with complex fixed-position overlays may leave slight artifacts.
- Cross-origin iframes are captured as blank areas due to browser security policies.
- Some pages with aggressive scroll-jacking may not scroll to precise positions.

---

## Configuration

### Adjusting Capture Delay

In `content.js`, modify the `LAZY_LOAD_DELAY` constant to increase or decrease the wait time after each scroll (default: 400ms). Higher values improve lazy-load compatibility at the cost of capture speed.

```javascript
const LAZY_LOAD_DELAY = 400; // milliseconds
```

### Adjusting Frame Overlap

In `content.js`, modify `FRAME_OVERLAP` to add overlapping pixels between frames (default: 0). This can help with sticky headers that shift during scroll.

```javascript
const FRAME_OVERLAP = 0; // pixels
```

---

## Future Improvements

- **Visible Area Capture** — Option to capture only the visible viewport (single frame).
- **Region Selection** — Click-and-drag to capture a specific area of the page.
- **Annotation Tools** — Draw, highlight, or add text overlays before saving.
- **Cloud Upload** — Integrate with cloud storage (Google Drive, Dropbox) for direct uploading.
- **Smart Cropping** — Automatically detect and remove repetitive footers/headers.
- **Scroll-to-End Detection** — Dynamically scroll to page bottom before measuring to ensure full lazy-load expansion.
- **WebP Output** — Support WebP format for smaller file sizes with near-lossless quality.
- **Options Page** — Full settings page for delay, format, quality, and naming conventions.
- **Dark/Light Theme** — Auto-detect browser theme and adapt popup appearance.
- **Tab Capture** — Support capturing entire browser tabs including overflow content.

---

## License

This project is licensed under the **MIT License**. You are free to use, modify, and distribute this software with attribution.

```
MIT License

Copyright (c) 2025 SnapScroll Team

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

<p align="center">
  Made with care by <strong>SnapScroll Team</strong>
</p>
