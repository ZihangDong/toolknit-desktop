<div align="center">

<img src="assets/readme/v3.1/01-hero.webp" alt="ToolKnit Desktop: a boy and his head-perched spider make everyday desktop work simpler" width="100%" />

# ToolKnit Desktop 3.6

> V3.6 is in development and has not been released. The source and local acceptance installers use version 3.6.0. [Changelog](changelog.md#v36未发布) · [Installer and hardware acceptance](docs/DESKTOP_TOOL_INSTALLER_ACCEPTANCE.zh-CN.md#v360-覆盖安装目录复验)

> [Download V3.5.0](https://github.com/ZihangDong/toolknit-desktop/releases/tag/v3.5.0) for Windows x64. The official desktop app is permanently free. Author-owned code uses the MIT License. CLI and MCP are distributed separately through npm. [Release notes](docs/desktop-update.en.md)

> **Windows 11 users** — Smart App Control may block the unsigned V3.5.0 installer. Keep your security settings enabled and use the [web app](https://toolknit.com/) or [standalone CLI](https://www.npmjs.com/package/@toolknit/cli) if installation is blocked. [Signing status](CODE_SIGNING_POLICY.md)

**One toolbox for the little tasks scattered across your desktop.**

124 desktop tools · 12 categories · 78 CLI / MCP capabilities · Local first

[MIT source license and attribution](#source-license)

<p align="center">
<a href="https://toolknit.com/exe.html"><img src="assets/readme/v3.1/link-download-en.svg" alt="Download for Windows" width="192" height="40" /></a>
<a href="https://toolknit.com"><img src="assets/readme/v3.1/link-web-en.svg" alt="Open the web app" width="176" height="40" /></a>
<a href="README.md"><img src="assets/readme/v3.1/link-chinese.svg" alt="简体中文" width="104" height="40" /></a>
</p>

</div>

## About the project and me

Hi, I am Zihang Dong, an independent developer turning everyday annoyances into small tools.
ToolKnit is a spider weaving a growing web. Each need adds a thread and becomes a tool. People discover it, use it and help improve it.
The boy is me; the spider on his head is the toolbox's little companion.

### Try the web app first

Open **[ToolKnit.com](https://toolknit.com)** in a modern desktop or mobile browser. No installation needed.
The web toolbox covers PDF, images, audio, video, text, calculators, time, creative tasks, AI and self-tests.
Most need no account. Supported file tasks run locally in your browser. Network requirements are listed in each tool.

### Then bring it to your desktop

The V3.6 source includes **124 desktop tools across 12 categories**. The 3.5.0 public release includes **95 desktop tools across 12 categories**. The catalog below links to the V3.3 archive.

V3.4 adds **PDF to PPT** for exporting selected pages as image-based PPTX at 144, 200 or 300 DPI. Each slide contains a movable, replaceable full-page picture. The tool supports cancellation and local saving.

**Meeting recorder & minutes** supports microphone recording, pause and resume, local playback, and saving. Desktop users can enable local Whisper transcription during recording and receive timestamped segments. Generate sends the current transcript and meeting name to the configured AI while audio stays local. Long transcripts up to 120,000 characters are processed in parts and combined into one draft with source quotes. Edit and export transcripts as TXT and minutes as Markdown.

**Word to PDF** gains ZIP batch input in Desktop, CLI and MCP, with per-document origins, de-duplication and failed-entry retry in the desktop queue. Limits: 20 Word documents after expansion, 50 MiB per document/ZIP, bounded expansion and safe paths. See the [implementation and acceptance notes](toolknit-desktop/docs/WORD_TO_PDF.zh-CN.md).

An optional **Refresh internal TOCs and fields** setting, off by default, updates TOCs, page numbers/counts, chapters and internal references, with skipped-type counts. Other fields and external data are not explicitly refreshed. CLI/MCP use `refresh_fields:true`.

Optional **text and image watermarks during conversion** support Chinese and English text, transparent PNG and JPEG, opacity, size, rotation, and page ranges, with an A4 placement preview. CLI/MCP accept the same `watermark` settings. Body text stays searchable, failed items publish no PDFs, and cancellation keeps completed results. The isolated V3.4 installer was tested for image selection and Chinese, English, and image watermark previews. [Acceptance record (Chinese)](TODO.md#验收余项与-word-扩展)

Optionally **encrypt PDFs during conversion** with AES-256, an opening password and printing/copying/editing permissions, up to 200 pages per document. This composes with watermarks and internal refresh. CLI/MCP accept `encryption`; passwords apply to the current run and must be re-entered for retry. Failed items publish no plain intermediate PDF.
Available installers are listed on the [Windows download page](https://toolknit.com/exe.html).
Set an output folder and favorite your tools. Install models only when needed.
Enable **one-click recording mode** for startup, clipboard monitoring and floating history. Press `Alt + Q` to capture.
The V3.6 home page groups **What's New** by **V3.6, V3.5, V3.4, V3.3, and V3.2**, newest first.
See [Get started](#08--get-started) for installation requirements and instructions.

### V3.6 development changes

- Adds document scanning and 28 P0/P1 tools, including offline PDF translation, invoice and ID layouts, file archiving, batch watermarking, video compression, QR codes, charts, a planner, and peripheral testing.
- Extends image format conversion, circular cropping, image Base64, subtitle synchronization, OCR text export, multi-size ICO, PX/REM conversion, and ASCII art. [Tool expansion plan](docs/DESKTOP_TOOL_EXPANSION.zh-CN.md)

### V3.5 release changes

- Record a display, window, or region with a collapsible toolbar and independently buffered system and microphone audio. Trim the video, edit smooth zoom segments on a separate track, or send it to Subtitle Workbench.
- Images to PDF improves thumbnail drag reordering. Quick Launcher can hand files off to tools, Subtitle Workbench can edit video by transcript and burn in subtitles, and Task Center can recover supported batch conversions after restart. [V3.5 release notes](docs/desktop-update.en.md)

### V3.4 updates

- Added a global quick launcher, local document content search, text comparison, an SRT/VTT subtitle workbench, and folder automation that preserves original files. [Usage guide (Chinese)](docs/WORKBENCH.zh-CN.md)
- PDF Decrypt now supports up to 50 files per queue, shared or individual passwords, per-file results, stopping pending files, and retry through Task Center. Passwords apply to this run only and originals stay unchanged.
- Added batch rename, Task Center, and reusable workflows. Rename supports live previews, sequences, dates, regular expressions, conflict checks, and undo for the most recent batch. Workflows combine images into a PDF or merge PDFs, optionally add page numbers, and save parameter presets. [Usage guide (Chinese)](docs/PRODUCTIVITY.zh-CN.md).
- Task Center covers these new tools, Word to PDF, image conversion/compression, and batch audio/video conversion, with progress, cancellation, current-session retry, and local history. Supported native batch conversions run in sequence.
- Restore Word history to the conversion page after restart. Source and output fingerprints retain valid PDFs and identify missing results. Confirm changed sources or re-add changed ZIPs; re-enter passwords and watermark contents. Clearing history removes metadata only. [Recovery details (Chinese)](toolknit-desktop/docs/WORD_TO_PDF.zh-CN.md).
- Light and dark modes share one layout, with eight palettes, custom theme colors, preview, save, cancel, and reset.
- Image and video wallpaper works independently of appearance; screenshot and file-search windows follow the selected palette.
- Settings gains a responsive sidebar with a hidden scrollbar, one row of circular color choices, and a clearer order for appearance, storage, daily behavior, and AI/runtime settings.

### V3.3 highlights

- **File search:** a main workspace and desktop capsule with Chinese names, pinyin, filters and sorting. Image previews, pagination and refresh preserve your position.
- **Word to PDF:** batch DOC / DOCX conversion, cancellation, retry and PDF Editor handoff.
- **Local OCR:** screenshots and scanned PDFs share PP-OCRv5. Download models when needed; no AI key is required for recognition.
- **PDF to Word:** improved text placement, fonts, tables and common formulas. Complex diagrams remain images while body text stays editable.
- **Screenshots and PDFs:** reduced capture startup work; fixed overlays remaining after Escape and multi-page PDF export failures.
- **MIT source license:** author-owned code, including the PDF-to-Word Engine, uses MIT. Credits and backlinks are recommended, not required.

See the [changelog](changelog.md) and [V3.3 release notes](docs/desktop-update.en.md#toolknit-desktop-330) for details.

### People weaving it together

<table width="100%">
<tr>
<td align="center" width="33%"><a href="https://github.com/ZihangDong"><img src="assets/readme/v3.1/avatar-zihang.png" width="64" height="64" alt="Zihang Dong's avatar; visit GitHub" /></a><br /><strong>Zihang Dong</strong><br />Product design · Development · Maintenance</td>
<td align="center" width="33%"><a href="https://github.com/Joshua-Zion"><img src="assets/readme/v3.1/avatar-joshua.png" width="64" height="64" alt="Joshua-Zion's avatar; visit GitHub" /></a><br /><strong>Joshua-Zion</strong><br />Color spaces · Interaction improvements</td>
<td align="center" width="33%"><a href="https://github.com/hqyx2025"><img src="assets/readme/v3.1/avatar-hqyx.png" width="64" height="64" alt="hqyx2025's avatar; visit GitHub" /></a><br /><strong>hqyx2025</strong><br />Project verification · Bug testing</td>
</tr>
</table>

Thanks to everyone who uses, tests and improves ToolKnit. Joshua-Zion's contributions: [PR #23](https://github.com/ZihangDong/toolknit-desktop/pull/23), [PR #67](https://github.com/ZihangDong/toolknit-desktop/pull/67).

### Contents

[01 The idea](#01--fewer-apps-more-things-done) · [02 Recording mode](#02--keep-the-things-you-want-to-remember) · [03 Screenshots](#03--a-screenshot-is-just-the-start) · [04 Clipboard](#04--find-what-you-copied)

[05 Files](#05--keep-file-work-in-one-place) · [06 Pictures and sound](#06--a-workbench-for-pictures-and-sound) · [07 CLI / Agents](#07--work-by-hand-or-hand-it-to-an-agent) · [Actual screenshots](#the-actual-workspaces)

[08 Get started](#08--get-started) · [V3.3 tool catalog](#complete-tool-catalog) · [Support and feedback](#support-and-feedback) · [Run and build from source](#run-and-build-from-source) · [Technology stack](#technology-stack) · [License](#source-license) · [Star History](#star-history)

<table width="100%">
<tr>
<td width="50%"><strong>MaLiang AI / 马良 AI</strong><br />Author-recommended AI gateway<br /><a href="https://www.mlai.online/register?aff=5Q2VVMD7YJVB">Explore MaLiang AI →</a></td>
<td width="50%"><strong>Doufu AI / 豆腐 AI</strong><br />Author-recommended multi-model gateway<br /><a href="https://doufuapi.com/register?aff=TWKCBH9RGLN3">Explore Doufu AI →</a></td>
</tr>
</table>

These are referral links. Pricing, model capabilities and availability are determined by the providers.

## 01 / Fewer apps, more things done

[↑ Back to contents](#contents)

Start with one small tool, then weave more of the desktop's everyday friction into one web.

Crop a PDF page. Find the text you just copied. Annotate a screenshot. Remove an image background.
Small jobs often mean switching between several applications.

ToolKnit brings PDF, PPT, image, audio, video, text, system and developer tools together.
Use the desktop app for local files, the web app for quick access, and CLI or Agents for suitable automated workflows.

## 02 / Keep the things you want to remember

[↑ Back to contents](#contents)

![The boy enables recording, copies a note and captures a screenshot; the spider stores them in history](assets/readme/v3.1/02-record.webp)

**Enable one mode in Settings to bring three features together.**

| Enabled together | What it does |
| --- | --- |
| Start with Windows | Keeps ToolKnit ready in the system tray after a restart |
| Live clipboard monitoring | Records newly copied text, images and file paths |
| Floating history | A draggable Logo opens shared clipboard images, text and file records with type filters |

Recording is opt-in and can be paused. Turning the mode off restores previous settings. Each switch also works independently.
Dismiss the home prompt for this session or permanently. The Settings switch remains available.
No keystroke or browsing logging. Monitoring stops when the application fully exits.

## 03 / A screenshot is just the start

[↑ Back to contents](#contents)

![The boy captures a region, annotates it, extracts and translates text, then pins the picture](assets/readme/v3.1/03-screenshot.webp)

**Press `Alt + Q` by default to capture a window or region.** You can change or disable the shortcut.

Add shapes, arrows, pen strokes, mosaic and text. Undo, redo or hold to compare with the original.
Text handles fit the content. The text editor has a quick-copy button.
Copy, save PNG / JPG or open the pinned viewer. Reveal a saved file in its folder and exit capture mode.
Find the tool under Creative. Screenshots share history with content copied from other apps; older images can be reopened.

| Task | How it works |
| --- | --- |
| Extract text | Local PP-OCRv5; downloads models on first use and needs no AI key |
| AI extraction | Sends the selected region to your configured image-capable model for text extraction |
| Screenshot translation | Requires the local Chinese / English model installed in Settings; recognition is followed by local translation and an image overlay |

Screenshot translation supports **Chinese and English**. Local OCR feeds the local translator without calling an AI model.
AI extraction is a separate action; it sends the selected region only when explicitly used. The full translation remains copyable even when it cannot fit.

Translation components are downloaded on demand: approximately **192 MiB downloaded / 225 MiB installed**, separate from the main installer.
AI extraction latency depends on the provider. Check recognition on small text or complex backgrounds, as well as translations.

## 04 / Find what you copied

[↑ Back to contents](#contents)

![The spider retrieves text and a picture from clipboard history; the boy opens the picture in a pinned viewer](assets/readme/v3.1/04-clipboard.webp)

**The note you copied a moment ago does not have to disappear.**

Text, images and file paths stay in a searchable timeline. Filter, favorite and store records with local encryption. Monitoring preferences survive restarts.

| Action | How it works in V3.3 |
| --- | --- |
| Browse floating history | Shares the full history database; shows the first 20 records, type filters and detailed timestamps |
| Search and annotate | Searches content, source and notes as you type; right-click to add a note or delete |
| Reorder | Use the drag handle; new records enter at the top, displaced records remain in full history |
| Save phrases | Add a title and content, or save a text record; search separately and delete manually |
| Copy and drag | Click a phrase to copy; drag phrases, history text and original images into other apps |
| Inspect images | Thumbnails in the list, originals in the viewer; pin images on the desktop |
| Manage the window | Rounded context menus, shortcuts to the main app and history, or hide until ToolKnit restarts |

The recording switch sits at the bottom with a slim scroll indicator. Off-screen windows slide back into view.
Click the menu button again to collapse it. Opening history restores the main window. Copy feedback appears at the primary screen's bottom without taking focus.
Drop support depends on the receiving app. **Dragging never sends a message automatically.** Saved phrases survive history clearing and rotation.

Only newly copied content is recorded. Windows Win + V history is not imported. Pause or clear sensitive records as needed.
A Windows-account-protected backup can restore a missing key file. Without a usable key, the old database is preserved; **lost encrypted content is not guaranteed to be recoverable**.

## 05 / Keep file work in one place

[↑ Back to contents](#contents)

![The boy works with PDF and PPT files while the spider keeps one copy and recycles duplicates](assets/readme/v3.1/05-files.webp)

**Move from preview to output with fewer detours.**

| Workflow | Common tasks |
| --- | --- |
| PDF | Merge, split, crop, page numbers, rotate, export images / Word / Excel, compress, encrypt, decrypt, edit and extract text / Markdown |
| PPT | Export PDF / images, extract pictures and text, compress, generate AI outlines or editable PPTX drafts |
| File search (new in V3.3) | Local filename / pinyin search, filters, sorting, image thumbnails, incremental results, Explorer reveal and a desktop capsule |
| Word (new in V3.3) | Local DOC / DOCX to PDF; batches, cancellation, retry and handoff to PDF Editor |
| Excel | Convert XLSX / XLS / ODS to PDF; select all or visible sheets, paper size, orientation and scaling |
| Cleanup | Analyze large files, clean C drive and scan duplicates by file type |

### PDF to Word: convert, then edit

**Available in V3.3.** The desktop app reconstructs text, paragraphs, tables and columns locally, preserving source page layout in DOCX.
Text-based PDFs need no Python, Office, GPU or extra model. Scanned pages use local OCR with a model downloaded on demand. Files stay on the device.

| Option | Purpose |
| --- | --- |
| Multiple pages | Convert every page or choose pages in a read-only selector |
| Edit document | Open the shared workbench in Word document mode; export DOCX after editing |
| Show in folder | Open File Explorer with the result selected |
| Close result | Clear the current session and keep the saved file |

The conversion page handles processing. Returning from page selection clears the upload. After conversion, edit text, delete content or replace images, with undo, redo and reset.
Mixed fonts, sizes and source positions are preserved. Some common formulas with complete source evidence become editable; complex or uncertain regions remain images. **Not every element will be editable or render identically in every reader.**
Limit: **64 MiB / 100 pages per file**. CLI/MCP retain existing A4/AI options; scanned OCR is currently desktop-only. See the [implementation and verification notes](toolknit-desktop/docs/PDF_TO_WORD.zh-CN.md).
**The author-owned PDF-to-Word Engine has used MIT since V3.3 and can be reused under its terms.** [Read the source license](#source-license).

### PDF to Excel: extract tables page by page

The desktop app extracts tables from text PDFs and can use local OCR for scanned pages. Review each page and export a workbook with one worksheet per extracted page. Each PDF can be up to 50 MiB and 40 pages.

### Images to PDF: turn pictures into a document

- JPG, PNG, BMP, WebP, GIF and common TIFF files. Multi-page TIFF expands; animated files use the first frame.
- Drag to reorder, rotate or remove. Choose A4, original dimensions, margins and orientation.
- Original color, grayscale or scanned-style output, with three quality levels. Transparency becomes white.
- Up to 100 pages, 64 MiB per image. Processes one page at a time, with cancellation, retries and unique output names.

### PDF editing and selection: start with a blank page

Create a blank A4 PDF without uploading a file. Add multiline text, images and shapes, with undo and redo.
PDF Editor initially selects every imported page and exports the checked pages. Export is disabled when none are selected.
Improves rotated-page editing, edge placement and preview/export consistency. Fixes missing images after undo and stale state on rapid reopen.

The split workspace starts with no pages selected. Enter `1-10`, then `15-20`, to select **16 pages** without `11-14`.
Select all, enter a single page or overlap ranges without duplicates. Multiple files use continuous numbering. Each addition clears the input for the next range.

Zoom PDF previews around the pointer with the wheel. Pan with the middle button or Space. Sidebars and text areas still scroll.
Shared navigation, themes, input underlines and completion dialogs reduce flashing and clipped controls.

### Output and cleanup

Excel's All worksheets option includes hidden sheets and changes only a temporary copy. Extract native PDF text directly. For scans, use local screenshot OCR or scanned PDF to Word. AI vision extraction is a separate optional action.
Duplicates are checked by content. Nothing is selected for deletion by default. Keep at least one copy per group; confirmed files are rechecked before moving to the Recycle Bin.

File tools preserve originals by default and write results to the output directory.
**Visual covering in the PDF editor is not secure redaction**, and a scanned-style PDF does not prevent copying.
Cleanup safeguards cannot replace your judgment about your files.

## 06 / A workbench for pictures and sound

[↑ Back to contents](#contents)

![The boy and spider work with a photo, filmstrip and waveform on a sparse black-and-white desk](assets/readme/v3.1/06-media.webp)

Crop, compress, convert and stitch images; generate icons or remove backgrounds with a local model.
Convert audio and video, trim audio, extract sound, capture video frames, create GIFs, transcribe offline and edit Markdown.

FFmpeg, LibreOffice, transcription and background-removal models are installed on demand. Existing usable runtimes are reused where supported.
Runtimes and models use pinned Qicaiyun downloads with resume and integrity checks. Failed updates preserve usable components.
Background removal offers CPU mode. Automatic mode retries on CPU after GPU failure. Missing components get a specific error.
WPS / Microsoft Office is not LibreOffice and cannot replace workflows that need `soffice`.

## 07 / Work by hand, or hand it to an Agent

[↑ Back to contents](#contents)

![A terminal sends file tasks to the boy and spider's workbench](assets/readme/v3.1/07-agent.webp)

**Desktop for visual interaction. CLI for batches. Agents for orchestration.**

The 3.6.0 source offers **78 CLI / MCP capabilities**. Use the parameter reference for the version you run.

> The published npm package, version 3.3.0, offers 78 CLI / MCP capabilities and runs independently of the desktop app. [npm CLI / MCP 3.3.0](https://www.npmjs.com/package/@toolknit/cli/v/3.3.0)

| Area | Examples |
| --- | --- |
| Documents | PDF to Word, Images to PDF, PDF pages and text, Excel to PDF, Markdown export |
| Images | Conversion, compression, cropping, rotation and icon packages |
| Text and calculation | Formatting, statistics, encoding, developer utilities and calculators |
| AI and media | Polishing, translation, document / spreadsheet workflows, media conversion and offline transcription |
| File inspection | Read-only scanning, dependency checks and structured JSON results |

Progress, cancellation and explicit errors are supported. Originals and existing outputs stay protected. Unicode paths, long paths and model downloads are improved.
The desktop app provides window controls, clipboard monitoring, and system cleanup.

Install the stable **`@toolknit/cli` 3.3.0** separately. The [complete catalog](toolknit-desktop/docs/CLI_CAPABILITIES.md) lists the 78 capabilities available in the source. Requires Node.js **22.13+**.

```powershell
npm install --global @toolknit/cli
toolknit doctor --json
toolknit --help
```

<details>
<summary><strong>Connect an MCP-compatible client</strong></summary>

```json
{
  "mcpServers": {
    "toolknit": {
      "command": "toolknit",
      "args": ["mcp", "serve"]
    }
  }
}
```

Basic file capabilities do not require an AI key. AI workflows require `DEEPSEEK_API_KEY` or `TOOLKNIT_AI_API_KEY` in the CLI / MCP process environment, as specified by the command contract.

[CLI / MCP contract](toolknit-desktop/docs/cli-agent.md) · [English Agent guide](toolknit-desktop/docs/agent-guide.en.md) · [中文 Agent 手册](toolknit-desktop/docs/agent-guide.zh-CN.md)

[OrcaRouter custom configuration and verification](toolknit-desktop/docs/orcarouter.en.md): uses existing compatible settings; local protocol checks passed, while real authenticated generation awaits dedicated test credentials.

</details>

## The actual workspaces

### Windows desktop

![ToolKnit Desktop 3.1 home screen in grayscale](assets/readme/v3.1/desktop-home.webp)

An actual capture of this repository's 3.1 home interface, rendered in a browser and converted to grayscale. Native file, shortcut and system features require the installed Windows app.

### No-install web app

![ToolKnit website tool catalog in grayscale](assets/readme/v3.1/web-home.webp)

An actual capture of [ToolKnit.com](https://toolknit.com), converted to grayscale. Desktop and web tool scopes, dependencies and offline support follow each product's own documentation.

The comics share the approved Chinese-language artwork in both READMEs. Their accessible descriptions and the surrounding English text explain each scene and feature.

## 08 / Get started

[↑ Back to contents](#contents)

![The boy and spider wave beside a tidy desk: one developer, improved together](assets/readme/v3.1/08-start.webp)

| Entry | Best for |
| --- | --- |
| [Download for Windows](https://toolknit.com/exe.html) | Local files, recording mode and screenshots. Smart App Control may block the unsigned V3.5.0 installer. |
| [Open ToolKnit.com](https://toolknit.com) | Quick access and cross-platform use without installation |
| [Install the CLI](https://www.npmjs.com/package/@toolknit/cli) | Scripts, batch processing and MCP Agents |

Requires Windows 10 **1803 / build 17134 or later**, or Windows 11, and Microsoft Edge WebView2 Runtime.
Starting in V3.5, ToolKnit setup can run entirely offline. If ToolKnit reports a missing runtime at launch, follow the bilingual guide to install WebView2 manually. You can download it on a connected computer and copy it to your offline PC. [WebView2 setup guide](toolknit-desktop/src-tauri/windows/WebView2-Setup-Guide.txt)
Windows 7 / 8 / 8.1 are unsupported.
Available installer versions follow the download page. See the [code signing policy](CODE_SIGNING_POLICY.md) for signing status.

### Installation and everyday use

| Area | Improved behavior |
| --- | --- |
| Upgrades | Handles incomplete installation records and Unicode paths, waits for file locks, preserves data and startup settings |
| Uninstall failures | Distinguishes cancellation, failure and reboot requirements; keeps registration and offers retry while files remain locked |
| Windows and navigation | Fixes intermittent close failures; tray restores the page, Settings Escape preserves the background tool |
| Themes | Fixes PPT dropdown arrows, extracted text, AI editors and image / media tool colors |
| Inputs and dialogs | Focus underlines stay inside controls; improved narrow layouts, disabled initial focus and nested Escape handling |
| Stability | Improves cancellation, failure recovery and resource cleanup after reopening; updates security dependencies |

Update checks read GitHub and AtomGit. Starting with 3.5.0, when an update is available to install in the app, select it to see download progress. The app verifies the package and installs it automatically using the existing installation scope. Confirm the restart when installation finishes. Current-user updates run without administrator permissions. All-users updates may require confirmation through the Windows administrator prompt. The update dialog still offers the official download page. Users on 3.4.0 or earlier use the existing website link for their first upgrade. [Setup and update instructions](docs/desktop-update.en.md#setup-and-usage)

### Local first, with clear boundaries

Ordinary file tasks run locally by default. When you actively use an AI feature, necessary file content or screenshot regions are sent to your configured provider.
Dependency downloads and update checks need a connection; installed offline capabilities do not require an AI key.
File-size, page, pixel and batch limits vary by tool; support is not unlimited for every format.

## Complete tool catalog

The current source adds Document Scanner for Windows WIA devices, images and PDFs. See the [download page](https://toolknit.com/exe.html) for installer availability. The catalog below follows the current source. See the [V3.3 archive](https://github.com/ZihangDong/toolknit-desktop/blob/v3.3.0/README_EN.md) for the previous list.

<details>
<summary><strong>Expand the source catalog of 124 desktop tools / 12 categories</strong></summary>

| Category | Count | Tools |
| --- | ---: | --- |
| PDF | 28 | Document scanner, merge, split, page numbers, crop, export images, export Word, scanned-style PDF, images to PDF, text / Markdown extraction, editor with blank PDF creation, rotate, encrypt, decrypt, compress, text enhancement, Excel to PDF, Word to PDF, PDF to PPT, PDF to Excel, object removal, redaction, invoice print layout, ID card copy, PDF translation, PDF text outlines, DjVu to PDF, signature maker |
| PPT | 7 | Export PDF, export images, extract images, AI text extraction, compress, AI outline, AI draft / PPTX |
| Image | 17 | Crop, smart color replacement, background removal, format conversion, compress, stitch, icon generator, OCR editor, table scanner, logo designer, image editor, batch watermark, image upscaling, ID photo maker, image inpainting, image split, image metadata |
| Audio | 4 | Format conversion, BPM measurement, trim, extract audio |
| Video | 6 | Format conversion, full-resolution frame, GIF clipping, screen recording, video compressor, video watermark |
| Text | 8 | Markdown editor, media transcription, teleprompter, text statistics, text formatting, subtitle workbench, meeting notes, text to speech |
| Calculator | 8 | Body fat, timestamp, mortgage, interest, password generator, unit converter, number to words, percentage calculator |
| Creative | 9 | Palette extraction, color-space comparison, quick screenshot, typing test, QR code tools, CSV chart maker, whiteboard, gradient generator, screen measure |
| Cleanup | 15 | Quick file search, AI large-file cleanup, C drive cleanup, duplicate files, quick launcher, content search, document comparison, folder automation, batch rename, task center, workflows, disk usage, archive files, focus timer, daily planner |
| AI | 5 | PDF to Markdown, text polishing, translation, document generation, spreadsheet generation |
| Hardware | 10 | System overview, CPU / memory, GPU / displays, motherboard / firmware, storage / health, network / devices, power / sensors, clipboard history, taskbar appearance, peripheral tester |
| Developer | 7 | JSON formatting, Base64, URL encoding / decoding, UUID, JWT viewer, Hash & Crypto, XML tools |

</details>

## Support and feedback

Thanks to [AtomGit](https://atomgit.com/) for code hosting and developer collaboration. Repository mirror: [AtomGit / ToolKnit Desktop](https://atomgit.com/ZihangDong/toolknit-desktop).

**ToolKnit recommends: help open-source ideas reach more people.** AtomGit brings code hosting, project management and developer collaboration together. Discover useful tools, share your work and build good ideas with other developers. [Explore AtomGit.](https://atomgit.com/)

[Report a bug](https://github.com/ZihangDong/toolknit-desktop/issues/new?template=bug_report.yml) · [Suggest a feature](https://github.com/ZihangDong/toolknit-desktop/issues/new?template=feature_request.yml) · [Contribution guide](CONTRIBUTING.md)

If ToolKnit saves you time, a Star or [one-time donation](assets/readme/donation-support.webp) helps support development, AI testing and maintenance.
[Thank you to our supporters](assets/readme/supporters-thanks.webp). Donations do not purchase a feature or promise implementation.
Custom tools: WeChat **wunanvip6**. Code licensing requests, including commercial licensing: [info@toolknit.com](mailto:info@toolknit.com).

## Run and build from source

[↑ Back to contents](#contents)

### Prerequisites

**Build and reuse under MIT.** This branch includes the PDF-to-Word Engine.
You may run, test and build this source under MIT; retain the copyright and permission notices when distributing it.
Current author-owned desktop and CLI/MCP code, including the PDF-to-Word Engine, uses the [MIT License](LICENSE).

Use a supported Windows 10 / 11 system with Node.js **22.13+** (24 recommended), Rust stable **1.90+**, Visual Studio C++ Build Tools (Desktop development with C++ and Windows SDK), and Microsoft Edge WebView2 Runtime.
Initial npm and Rust dependency installation requires a connection. Install using the existing lockfiles.

### Start the desktop app

```powershell
git clone --branch main https://github.com/ZihangDong/toolknit-desktop.git
Set-Location toolknit-desktop\toolknit-desktop
npm ci
npm run tauri dev
```

This checks out `main`. Once authorized, run `npm run dev` for a frontend preview at `http://localhost:1420/` by default.
Native files, the system tray and global screenshots need the Tauri desktop environment.

### Build an installer

From the nested `toolknit-desktop/` directory:

```powershell
npm run build:release-package
```

Builds the frontend, then the desktop app. Production settings disable DevTools. Code signing needs separate configuration.
Default NSIS output: `src-tauri/target/release/bundle/nsis/`. A custom Cargo target directory changes that location.
FFmpeg, LibreOffice and optional models are installed on demand. Source code does not include user keys or complete model packages.

### Source layout

```text
Repository root/
├── README.md / README_EN.md   Project introduction
├── BUILD.md                  Full build guide
├── assets/                   Documentation and artwork
└── toolknit-desktop/          npm / Tauri working directory
    ├── src/features/         Tool pages, logic and styles
    ├── src/app/              App orchestration and lifecycle
    ├── src/shared/           Shared UI and runtimes
    ├── src/platform/         Browser and native adapters
    ├── src-tauri/            Rust native capabilities and configuration
    ├── cli/                  CLI / MCP interfaces
    └── scripts/              Checks, tests and build scripts
```

Read more: [Build guide](BUILD.md) · [Contributing](CONTRIBUTING.md) · [Architecture and maintenance (Chinese)](toolknit-desktop/docs/V3_MAINTENANCE_GUIDE.zh-CN.md) · [CLI / MCP](toolknit-desktop/docs/cli-agent.md).

### Technology stack

| Layer | Technologies | Role in ToolKnit |
| --- | --- | --- |
| Desktop and native | Tauri 2, Rust, Windows API, WebView2 | Windows, system tray, shortcuts, screenshots, local OCR and file operations |
| Frontend and build | Vanilla JavaScript (ES Modules), HTML / CSS, Vite 8, Lucide | Modular tool pages, lazy loading, themes and icons |
| PDF and office files | PDF.js, pdf-lib, docx, ExcelJS, JSZip | PDF preview and editing, editable Word, spreadsheets and document archives |
| Markdown and editing | CodeMirror 6, markdown-it, KaTeX, Mermaid, DOMPurify | Editing, typesetting, math, diagrams and HTML sanitization |
| Images and media | Canvas, Rust image / oxipng, FFmpeg | Image processing and compression, media conversion; FFmpeg is installed on demand |
| Local models and external runtimes | ONNX Runtime, offline recognition and Chinese / English translation components, LibreOffice | Background removal, transcription, local translation and office rendering, installed per feature |
| Data and networking | SQLite, AES-GCM / Argon2, Tokio, reqwest | Local history and encryption, asynchronous tasks and native requests |
| Automation and AI | Node.js CLI, MCP, OpenAI-compatible APIs | Batches, Agent access and AI workflows actively configured by the user |

Third-party components retain their own licenses. See `package-lock.json` and `src-tauri/Cargo.lock` in the desktop project for exact versions. Optional runtimes and models are not all bundled in the main installer.

## Source license

**Author-owned desktop source has used the [MIT License](LICENSE) since V3.3, including the PDF-to-Word Engine and CLI/MCP adapter.**

- Commercial and noncommercial use, modification, compilation, redistribution, and integration are permitted. No separate Engine permission is required.
- Retain the MIT copyright and permission notice with copies or substantial portions.
- Please consider crediting [ToolKnit.com](https://toolknit.com) and adding a DoFollow link in your project description. This is a recommendation, not a license condition.
- Third-party code, fonts, models, runtimes, and the Apache-2.0 contribution from PR #67 retain their licenses. See [NOTICE](NOTICE).
- The license does not grant ToolKnit branding, domains, hosted services, or web code absent from this repository. Input files and converted output remain with their respective rightsholders.

Earlier releases retain their distributed notices and existing Apache-2.0 and other grants remain valid. The [historical Engine terms](LICENSES/ToolKnit-PDF-Word-Source-View-1.0.md) record the license for earlier releases.

### Project sponsors

<table>
  <tr>
    <td width="104" align="center" valign="middle"><a href="https://bunny.net?ref=0sfbqc6oes"><img src="assets/readme/sponsors/bunny-net.png" alt="Bunny.net" width="72" height="72" /></a></td>
    <td valign="middle">
      <strong><a href="https://bunny.net?ref=0sfbqc6oes">Bunny.net · Global CDN and website protection</a></strong><br />
      We use Bunny.net for the ToolKnit web app and recommend it to independent developers. Bunny CDN serves files from locations close to visitors. Bunny Shield provides a web application firewall (WAF) and DDoS protection.
    </td>
  </tr>
  <tr>
    <td width="104" align="center" valign="middle"><img src="assets/readme/v3.1/spider-wave.svg" alt="The ToolKnit spider blinks and waves hello" width="88" height="88" /></td>
    <td valign="middle">
      <strong><a href="https://cf.cowxapi.com/register?aff=28G79Z33FT63">Author's pick: Niuniu API · Sign up for tokens from its own GPT Pro account pool (no individual accounts)</a></strong><br />
      Niuniu advertises prices 50% below those of API resellers, with a minimum top-up of 100. For trial credit, message wcnmmde on WeChat with the code Toolknit. Check the provider's site for current pricing, credits, and terms.
    </td>
  </tr>
</table>

![Exa logo](https://exa.imgix.net/site/brand/exa-mark-email.png)

Sponsored by **Exa**, the search engine for AI. [Try Exa Search →](<https://exa.ai/?utm_source=github&utm_medium=readme&utm_campaign=oss_builder_grant&utm_content=oss_2915941446fd0fa2c593d5516e473090>)

## Star History

[![ToolKnit GitHub stars, updated by Star History](https://api.star-history.com/chart?repos=ZihangDong/toolknit-desktop&type=date&legend=top-left&sealed_token=EEoF4uyEt78cKNHZvUBEUdT5yBOuWINv90m_TWMMcy6U8sziyyBtrHlNdiHMyYXLcobnnBnywdq7HDcegwIk0Yz4IZQieMCISiRGhbR2JeweVhmBWpGlwQPb1EQB_6ZlH62IB9O1vzTDofo6dhca9fEGaXwNwNbOe5u4ZR4-McXwDHUCSiZ234AMgx3j)](https://star-history.com/#ZihangDong/toolknit-desktop&Date)
