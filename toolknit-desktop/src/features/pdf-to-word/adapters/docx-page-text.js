// SPDX-License-Identifier: MIT
// Copyright 2026 Zihang Dong.
// Licensed under the MIT License; see LICENSE and NOTICE.
import { LineRuleType, Tab, TabStopType, TextRun } from 'docx';
import { PdfParagraph as Paragraph } from './docx-paragraph.js';
import { runOptions, textMetrics } from './text-layout.js';

const twip = value => Math.round(value * 20);

/** Write normal body paragraphs when the PDF has a single vertical flow.
 * Paragraph spacing preserves the baselines. Tabs separate side-by-side
 * labels. Overlapping layouts retain the existing positioned writer. */
export function pageTextParagraphs(page, context, empty) {
  const flatten = blocks => blocks.flatMap(block => block.type === 'columns'
    ? block.columns.flatMap(column => flatten(column.blocks)) : [block]);
  const blocks = flatten([...page.header, ...page.blocks, ...page.footer]);
  if (!context || !blocks.length || blocks.some(block => block.type !== 'paragraph')) return null;
  const items = blocks.flatMap(block => block.lines.flatMap(line => line.items));
  if (!items.length || items.some(item => !item.nativePageText || item.type !== 'text')) return null;
  const rows = [];
  for (const item of items.sort((a, b) => a.baseline - b.baseline || a.baselineX - b.baselineX)) {
    if (!rows.length || Math.abs(rows.at(-1)[0].baseline - item.baseline) > .01) rows.push([]);
    rows.at(-1).push(item);
  }
  const children = [empty(.1)];
  let cursor = 2;
  for (const row of rows) {
    const size = Math.max(...row.map(item => item.size));
    const baseline = row[0].baseline * 20;
    let line = twip(size * 1.24);
    // New lines in the editor use 1.2 em leading. Trim the extra line-box
    // padding before falling back to frames, keeping the same ink baseline.
    if (Math.round(baseline - line * .8) < cursor) {
      line = Math.floor((baseline - cursor) / .8);
      if (line < twip(size * 1.16)) return null;
    }
    const top = Math.round(baseline - line * .8);
    if (top < cursor || top + line + 10 > twip(page.height)) return null;
    const runs = [], tabStops = [];
    let end = row[0].baselineX;
    for (const item of row) {
      const gap = item.baselineX - end;
      if (gap < -.1 || item.baselineX < 0) return null;
      if (gap > .5) {
        tabStops.push({ type: TabStopType.LEFT, position: twip(item.baselineX) });
        runs.push(new TextRun({ children: [new Tab()], size: 2, snapToGrid: false }));
      }
      const { width } = textMetrics(item, context);
      const spacing = twip((item.advanceWidth - width) / [...item.text].length);
      runs.push(new TextRun({ ...runOptions(item), text: item.text, characterSpacing: spacing }));
      end = item.baselineX + item.advanceWidth;
    }
    children.push(new Paragraph({ children: runs, tabStops, indent: { left: twip(row[0].baselineX) },
      run: runOptions(row.at(-1)), autoSpaceEastAsianText: false, widowControl: false,
      spacing: { before: top - cursor, after: 0, line, lineRule: LineRuleType.EXACT } }));
    cursor = top + line;
  }
  children.push(empty(.1));
  return { children, lines: rows.length };
}
