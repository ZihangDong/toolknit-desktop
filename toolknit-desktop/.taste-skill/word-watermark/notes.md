# Word watermark scoped addition

- Mode: Operate; preserve the existing Word tool shell, fonts, light/dark palettes and shared focus underline.
- Style: framed-sheet, seed 1989662750. No redraw; use only the field grouping/quiet border guidance within the incumbent shell.
- Question: which watermark will be applied, and to which pages?
- Face/signature: ToolKnit's existing local document queue, beside a real embedded-font A4 PDF layer preview.
- Objects: up to 20 Word files, including ZIP entry origins; watermark settings shared across the selected pending/retry batch.
- Main action: Convert; optional settings are off initially and reset when leaving or clearing.
- Text: 1–80 Unicode characters, Noto Sans SC; unsupported glyphs fail explicitly.
- Image: PNG/JPEG, 4 MiB and 4 million pixels; preserve alpha.
- Data: opacity 5–100%, A4 width 20–80%, angles -45/0/45, 1-based page ranges.
- Evidence: preview renders the generated PDF, output is checked with independent qpdf and PDF.js pixel comparisons.
- All sample content is synthetic: internally generated DOCX text, red PNG/JPEG and “内部资料 DRAFT”. No invented product metrics or customer claims.
- Preview is placement-only; it has no source document content. Mobile settings stack vertically and the final action remains scroll-reachable.
- Inspector allowances: gradient = existing two flat-color layers implementing the shared animated focus underline; heavy-shadow = existing floating process/result dialogs, not resting panels. Existing bilingual fonts and 12px supporting labels remain. The changed UI's Impeccable detector returned [].
- Captures: 4 themes/languages x 7 widths/states; production entry also checked against built assets. No packaged WebView2 UI or release is claimed.
