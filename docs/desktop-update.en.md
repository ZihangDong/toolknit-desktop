# ToolKnit Desktop 3.5.0

[Version 3.5.0](https://github.com/ZihangDong/toolknit-desktop/releases/tag/v3.5.0) is available for Windows x64. The official desktop app is permanently free. This release does not update the npm package.

## What's in 3.5

- **95 tools across 12 categories.**
- **PDF to Excel.** Extract native PDF text tables or recognize scanned tables with local OCR, review cells, and export a workbook.
- **Screen recording.** Capture a display, window, or custom area with optional system audio, microphone, camera, and cursor effects. Pause, annotate, add markers, and recover interrupted recordings. Collapse the toolbar during capture. Trim, set smooth 1x to 3x zoom segments, export, or send recordings to Subtitle Workbench. Separate audio buffers improve mixing levels and continuity.
- **Images to PDF.** Drag a thumbnail or its handle to reorder pages as soon as they are imported. Hold the pointer at the top or bottom of a long list to keep it scrolling. The exported PDF follows the new page order.
- **Shortcuts and diagnostics.** Manage global and in-app shortcuts in Settings. Check for conflicts or restore defaults. Screenshot and screen recording diagnostics show timelines and error IDs. Developers can enable F12 for the current session.
- **Files, tasks, and subtitles.** Quick Launcher hands files off to compatible tools. Task Center recovers interrupted image conversion, image compression, audio conversion, and video conversion queues. Document Search updates its index incrementally. Subtitle Workbench can preview and cut media using text selections or burn subtitles into a video. Workflows adds two PDF presets.
- **Interest and everyday tools.** Interest Calculator supports fractional terms, zero rates, paged schedules, and full CSV export. Crypto tools now have English translations. This release also improves large-file transfers, specific error messages, Markdown math and diagram loading, startup, and the update dialog.
- **Reliability fixes.** Restored local meeting drafts, batch rename records and interrupted-operation recovery, and the safe-removal notice while a disk scan stops.

## Setup and usage

> **Windows 11 Smart App Control** may block the unsigned 3.5.0 installer. If Windows reports that an application control policy blocked the file, keep your security settings enabled and use the [web app](https://toolknit.com/) or [standalone CLI](https://www.npmjs.com/package/@toolknit/cli) for supported tasks. Desktop features such as screenshot OCR and clipboard history require a [signed desktop release](../CODE_SIGNING_POLICY.md) on affected PCs.

Compatible idle instances close during an upgrade. If an older version remains open, save your work and exit from the tray. Launch after installation is checked by default and can be cleared. It does not enable startup at login.

- [Windows x64 installer](https://github.com/ZihangDong/toolknit-desktop/releases/download/v3.5.0/toolknit-desktop_3.5.0_x64-setup.exe) · [SHA-256 checksum](https://github.com/ZihangDong/toolknit-desktop/releases/download/v3.5.0/toolknit-desktop_3.5.0_x64-setup.exe.sha256) · [Official download page](https://toolknit.com/exe.html). The installer is not Authenticode-signed. The `current-user` asset is for in-app updates of per-user installations.
- Starting with 3.5.0, selecting an update in the app downloads, verifies, and installs it automatically. Confirm the restart when installation finishes. Updates keep the existing installation scope. Current-user updates run without administrator permissions. All-users updates use the Windows administrator prompt when required. The update dialog also offers a link to the official download page. Users on 3.4.0 or earlier use the existing website link for their first upgrade.
- The app requires Windows 10 version 1803 (build 17134) or later on x64, including Windows 11. Screen capture requires Windows 10 version 2004 or later.
- The installer runs entirely offline. If ToolKnit reports a missing Microsoft Edge WebView2 Runtime at launch, open `WebView2-Setup-Guide.txt` in the installation folder. Download the Evergreen Standalone Installer for the target Windows architecture on a connected PC, copy it to the offline PC, run it, then reopen ToolKnit. [Bilingual WebView2 setup guide](../toolknit-desktop/src-tauri/windows/WebView2-Setup-Guide.txt)
- **Uninstall and data cleanup.** Uninstall keeps user data by default. Optional cleanup shows a preview and reports what was removed, with a retry option if cleanup fails. If screen recording, batch conversion, or local transcription is active, you can wait, stop and keep completed outputs, or cancel uninstall.
- Some recording formats, media processing, and other optional features use on-demand FFmpeg, LibreOffice, or local models.
- The source offers 78 CLI/MCP capabilities. The npm CLI/MCP package is distributed independently. Version 3.3.0 was published on November 15, 2026. [Published npm version](https://www.npmjs.com/package/@toolknit/cli/v/3.3.0)
- Author-owned code uses MIT. File processing runs locally where supported. Explicit AI actions send the selected content to the configured provider. [Full changelog](https://github.com/ZihangDong/toolknit-desktop/blob/main/changelog.md)

### Publishing updates

1. Attach the accepted `toolknit-desktop_VERSION_x64-setup.exe` and `toolknit-desktop_VERSION_x64-current-user-setup.exe` installers to the upstream GitHub release draft. Upload the same files to `release/vVERSION/` in Qicaiyun. The website offers the universal installer and the app selects the installer that matches the existing installation scope. Publish the corresponding `.sha256` files for manual verification.
2. From `toolknit-desktop`, run `node scripts/verify-update-distribution.mjs <universal-installer-path> <current-user-installer-path>` to download and verify the size and SHA-256 of both Qicaiyun files. Publish the upstream GitHub release after the checks pass.
3. Rerun the command with `--published` to verify both public GitHub release asset names, sizes, and SHA-256 values. GitHub and AtomGit tags announce available versions. In-app updates use the upstream GitHub release checksums and the Qicaiyun installers.

---

## ToolKnit Desktop 3.4.0

Released November 30, 2026. The Windows x64 stable release added PDF to PPT, meeting recording and notes, a document workspace, and Windows settings. It also improved AI PPT drafts, Word to PDF, and OCR text editing. [3.4 release notes and download](desktop-update.md#toolknit-desktop-340)

---

# ToolKnit Desktop 3.3.0

Released November 15, 2026. Windows x64 production installer with F12 / DevTools disabled.

## What changed

- **75 desktop tools in 12 categories.** New file search and Word to PDF, with improved local OCR and scanned PDF conversion.
- **File search:** Chinese filenames, pinyin, extension filters, sorting and Explorer reveal. Choose the main window or desktop capsule. Image results show local thumbnails, including static SVG previews. Loading more and refreshing preserve your position. Indexing stops when the app fully exits.
- **Word to PDF:** convert DOC and DOCX files individually or in batches. Cancel, retry or send the result to PDF Editor.
- **Local OCR and translation:** screenshots and scanned PDFs share PP-OCRv5. Recognition works offline after the initial model download. Screenshot translation uses local OCR and local translation without an AI key.
- **PDF to Word:** improved text placement, fonts, tables and common math symbols. Complex diagrams remain images while surrounding text stays editable. Choose pages, edit the result and export DOCX.
- **PDF editing and splitting:** faster large-document previews and page switching. Fixed export failures after deleting, merging or splitting pages, including separate-page ZIP export. PDF Editor exports selected pages.
- **Screenshots and recording:** reduced startup work and repeated rendering. Fixed overlays remaining after Escape and conflicts during rapid reopen. Capturing keeps the main window visible. Shortcut conflicts no longer prevent recording mode from enabling.
- **UI and reliability:** improved file reveal, themes, status updates and floating-window recovery. Updated the first-run release notice, web shortcuts and support page.
- **Downloads and licensing:** optional runtimes and models use pinned Qicaiyun downloads with integrity checks. FFmpeg uses a traceable build. Author-owned code, including the PDF-to-Word Engine and CLI/MCP, uses MIT.

## Download and compatibility

- Windows x64 installer: `toolknit-desktop_3.3.0_x64-setup.exe`, with a SHA-256 file. This release is not Authenticode-signed.
- Windows 10 version 1803 / build 17134 or later, including Windows 11. Installing WebView2 requires a connection if the runtime is missing.
- The 3.3.0 source offers **78 CLI/MCP capabilities**. The published npm package is **3.3.0**, released November 15, 2026. [Published npm version](https://www.npmjs.com/package/@toolknit/cli/v/3.3.0).
- Originals are preserved by default. Check complex equations, handwriting, vertical text and low-quality scans; some regions remain images.
- Tools process files locally where supported. Explicit AI actions send selected content to your configured model provider.
- Use [ToolKnit Web](https://toolknit.com/) for quick access and lightweight tasks, or [Desktop](https://toolknit.com/exe.html) for local files, system integration and offline workflows.

## Source license

Author-owned code uses MIT. Modification, redistribution and commercial use are permitted under its terms; retain copyright and permission notices. A ToolKnit.com credit and normal DoFollow link are appreciated, not required. Third-party components, earlier grants, branding and the hosted web service retain their own boundaries.

[Source and licenses](https://github.com/ZihangDong/toolknit-desktop) · [Full changelog](https://github.com/ZihangDong/toolknit-desktop/blob/main/changelog.md)
