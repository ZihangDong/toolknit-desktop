// SPDX-License-Identifier: MIT
// Copyright 2026 Zihang Dong.
// Licensed under the MIT License; see LICENSE and NOTICE.
import { union, intersect, right, bottom, contains, median } from './geometry.js';
import { lineText } from './text.js';
import { validateCoverage } from './layout.js';
import { wordError } from './input.js';
import { fitStyledText } from './rich-text-edit.js';

const sections = ['header', 'blocks', 'footer'];
const textOnly = block => block.type === 'paragraph' && block.lines.every(line => line.items.every(item => item.type !== 'image'));
const targetKey = (page, id) => page + '/' + id;
const groups = line => {
  const result = [];
  for (const item of line.items) {
    const last = result.at(-1);
    if (item.type !== 'image' && last?.type === 'text') last.items.push(item);
    else result.push({ type: item.type === 'image' ? 'image' : 'text', items: [item] });
  }
  return result;
};

/** Targets refer to the immutable conversion baseline, never to canvas pixels. */
export function resultTargets(page) {
  const targets = [];
  const image = item => targets.push({ key: targetKey(page.number, item.id), type: 'image', rect: item.rect, item });
  const text = (id, lines, container, inline = false) => {
    const items = lines.flatMap(line => line.items);
    targets.push({ key: targetKey(page.number, id), type: 'text', rect: union(lines.map(line => line.rect)),
      text: lines.reduce((value, line) => {
        const next = lineText(line.items).trim();
        // PDF line endings are physical wrapping within an inferred paragraph.
        const space = value && next && !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]$/u.test(value)
          && !/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}，。！？；：、]/u.test(next) && !/[-\s]$/.test(value);
        return value + (space ? ' ' : '') + next;
      }, ''), size: median(items.map(item => item.size)), items, lines, container, inline });
  };
  const walk = (blocks, container) => {
    for (const block of blocks) {
      if (block.type === 'columns') block.columns.forEach(column => walk(column.blocks, intersect(container, column.rect) || container));
      else if (['table', 'option-grid'].includes(block.type)) block.cells.forEach(cell =>
        walk(cell.blocks, block.aiInferred ? container : intersect(container, cell.rect) || container));
      else if (block.type === 'image') image(block);
      else if (textOnly(block)) text(block.id, block.lines, intersect(container, block.column || container) || container);
      else for (const line of block.lines || []) for (const group of groups(line)) {
        if (group.type === 'image') image(group.items[0]);
        else text(line.id + '/' + group.items[0].id, [{ ...line, items: group.items, rect: union(group.items.map(item => item.rect)) }],
          intersect(container, block.column || container) || container, true);
      }
    }
  };
  sections.forEach(section => walk(page[section], { x: 0, y: 0, width: page.width, height: page.height }));
  return targets;
}

function contentRect(target, edit) {
  return edit?.type === 'text' ? union(edit.lines.flatMap(line => line.items?.length ? line.items.map(item => item.rect) : [{ x: line.x ?? target.rect.x,
    y: line.baseline - edit.size, width: line.width, height: edit.size * 1.2 }])) : target.rect;
}

export function editedTextRect(target, edit) {
  const rect = contentRect(target, edit);
  return edit?.position ? { ...rect, ...edit.position } : rect;
}

export function pagePosition(page, rect, x, y) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw wordError('geometry');
  return { x: Math.max(0, Math.min(page.width - rect.width, x)),
    y: Math.max(0, Math.min(page.height - rect.height, y)) };
}

// Moved text floats above normal paragraphs, below explicit foreground layers.
export const targetLayer = (target, edit) => edit?.layer ?? (target.type === 'image' ? -1 : edit?.position ? 1 : 0);

// Edited overlays are independent leaves. Removing their old owner prevents
// a second copy in a table, mixed line or column. All geometry is in points.
function placeLines(lines, dx, dy) {
  const translated = rect => ({ ...rect, x: rect.x + dx, y: rect.y + dy });
  const move = item => {
    const value = { ...item, rect: translated(item.rect) };
    if (Number.isFinite(item.baselineX)) value.baselineX += dx;
    if (Number.isFinite(item.baseline)) value.baseline += dy;
    if (item.advanceRect) value.advanceRect = translated(item.advanceRect);
    if (item.words) value.words = item.words.map(move);
    return value;
  };
  return lines.map(line => ({ ...move(line), items: line.items.map(move) }));
}

/** Grow only into unoccupied space in this column/cell, including previous edits. */
export function availableTextRect(target, page, edits = {}) {
  const position = page && edits[target.key]?.position;
  // A moved paragraph has left its source column or cell. Fit against the
  // neighbours at its new location, then return to the source coordinates
  // used by the style fitter. Placement is applied exactly once at export.
  const rect = position ? editedTextRect(target, edits[target.key]) : target.rect;
  const dx = rect.x - target.rect.x, dy = rect.y - target.rect.y;
  let container = position ? { x: 0, y: 0, width: page.width, height: page.height }
    : page ? target.container || target.rect : target.rect;
  const size = Math.round(target.size * 2) / 2;
  const neighbours = (page ? resultTargets(page) : []).filter(item => item.key !== target.key && edits[item.key]?.type !== 'delete');
  for (const item of neighbours) if (item.type === 'image' && contains(item.rect, rect)) container = intersect(container, item.rect) || container;
  const origin = dx + Math.min(target.rect.x, ...target.items.map(item => Number.isFinite(item.baselineX) ? item.baselineX : item.rect.x));
  const x = Math.max(container.x, origin), top = Math.max(container.y, Math.min(rect.y, target.lines[0].baseline + dy - size));
  let x2 = Math.max(right(rect), right(container)), y2 = Math.max(bottom(rect), bottom(container)), y = top;
  const obstacles = neighbours.filter(item => !item.item?.backgroundPaintIndexes?.length)
    .map(item => editedTextRect(item, edits[item.key])).filter(other => !contains(other, rect));
  const gap = Math.min(2, size * .15), overlapsAxis = (a, a2, b, b2) => Math.min(a2, b2) - Math.max(a, b) > .5;
  for (const other of obstacles) {
    if (other.x >= right(rect) - .5 && overlapsAxis(rect.y, bottom(rect), other.y, bottom(other))) x2 = Math.min(x2, other.x - gap);
  }
  x2 = Math.max(right(rect), x2);
  for (const other of obstacles) {
    if (!overlapsAxis(x, x2, other.x, right(other))) continue;
    if (other.y >= bottom(rect) - .5) y2 = Math.min(y2, other.y - gap);
    if (bottom(other) <= rect.y + .5) y = Math.max(y, bottom(other) + gap);
  }
  return { x: x - dx, y: y - dy, width: Math.max(.1, x2 - x), height: Math.max(.1, y2 - y) };
}

/** Preserve source runs and geometry; unchanged text is not an edit. */
export function layoutEditedText(target, text, measure, { page, edits = {} } = {}) {
  if (typeof text !== 'string' || text.length > 10000 || !text.trim() || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)) throw wordError('edit-text');
  if (!Number.isFinite(target.size) || target.size <= 0 || typeof measure !== 'function') throw wordError('edit-text');
  text = text.replace(/\r\n?/g, '\n');
  if (text === target.text) return { type: 'noop' };
  const previous = edits[target.key];
  if (previous?.type === 'text' && previous.text === text) return previous;
  // Text detached from a mixed image/text line can wrap independently.
  const flow = target.inline && previous?.position ? { ...target, inline: false } : target;
  return fitStyledText(flow, text, measure, availableTextRect(target, page, edits), previous);
}

/** Create a validated export document; user deletions are removed from its source ledger. */
export function applyResultEdits(original, edits = {}) {
  if (!Object.values(edits).some(edit => edit?.type !== 'noop')) return original;
  // The conversion baseline and unchanged pages are read-only. Copy only
  // pages with edits, including edits restored by undo/redo.
  const numbers = new Set(Object.keys(edits).filter(key => edits[key] && edits[key].type !== 'noop')
    .map(key => Number(key.split('/')[0])));
  const document = { ...original, pages: original.pages.slice() };
  for (const [index, sourcePage] of original.pages.entries()) {
    if (!numbers.has(sourcePage.number)) continue;
    const page = document.pages[index] = structuredClone(sourcePage);
    const targets = new Map(resultTargets(page).map(target => [target.key, target]));
    const changedKeys = new Set([...targets.keys()].filter(key => edits[key] && edits[key].type !== 'noop'));
    if (!changedKeys.size) continue;
    const hasEdit = id => changedKeys.has(targetKey(page.number, id));
    const changedGroup = (line, group) => hasEdit(group.type === 'image' ? group.items[0].id : line.id + '/' + group.items[0].id);
    const affected = new WeakMap();
    const changedBlock = block => {
      if (!affected.has(block)) affected.set(block,
        block.type === 'columns' ? block.columns.some(column => column.blocks.some(changedBlock))
          : ['table','option-grid'].includes(block.type) ? block.cells.some(cell => cell.blocks.some(changedBlock))
            : block.type === 'image' || textOnly(block) ? hasEdit(block.id)
              : (block.lines || []).some(line => groups(line).some(group => changedGroup(line, group))));
      return affected.get(block);
    };
    const removed = new Set(), rewritten = new Map();
    const discard = ids => ids.forEach(id => removed.add(id));
    const overlays = [];
    const replaceImage = item => {
      const edit = edits[targetKey(page.number, item.id)];
      if (!edit || edit.type === 'noop' || edit.type === 'layout') return item;
      if (edit.type === 'delete') { discard(item.sourceIds); return null; }
      if (edit.type !== 'image' || !/^word-edit-[a-z0-9-]+$/.test(edit.assetId)) throw wordError('image');
      // A replacement is an image chosen by the user, not an inferred formula.
      return { id: item.id, type: 'image', rect: { ...item.rect }, sourceIds: item.sourceIds,
        ...(item.nativePageBackdrop ? { nativePageBackdrop: true } : {}),
        assetId: edit.assetId, order: item.order, baseline: item.baseline, size: item.size };
    };
    const editImage = item => {
      const value = replaceImage(item), edit = edits[targetKey(page.number, item.id)];
      if (!value || !edit?.layer) return value;
      overlays.push({ ...value, layer: edit.layer });
      return null;
    };
    const replaceText = (id, sourceLines) => {
      const key = targetKey(page.number, id), edit = edits[key];
      if (!edit || edit.type === 'noop' || edit.type === 'layout') return sourceLines;
      const target = targets.get(key), ids = target.items.flatMap(item => item.sourceIds);
      if (edit.type === 'delete') { discard(ids); return []; }
      if (edit.type !== 'text' || !edit.lines?.length || !Number.isFinite(edit.size)) throw wordError('edit-text');
      ids.forEach((sourceId, index) => rewritten.set(sourceId, index ? '' : edit.text));
      return edit.lines.map((value, index) => {
        if (value.items?.length) {
          const items = value.items.map((item, run) => ({ ...item, id: id + ':edited:' + index + ':' + run,
            sourceIds: index === 0 && run === 0 ? ids : [] }));
          const rect = union(items.map(item => item.rect));
          return { id: id + ':edited:' + index + ':line', type: 'line', text: value.text, items,
            sourceIds: items.flatMap(item => item.sourceIds), rect, size: value.size, baseline: value.baseline };
        }
        const rect = { x: value.x ?? target.rect.x, y: value.baseline - edit.size, width: value.width, height: edit.size * 1.2 };
        const sourceIds = index ? [] : ids;
        const item = { id: id + ':edited:' + index, type: 'text', text: value.text, sourceIds, rect,
          size: edit.size, baseline: value.baseline, baselineX: rect.x, advanceWidth: value.width,
          font: target.items[0].font, fontFamily: target.items[0].fontFamily, color: target.items[0].color,
          bold: target.items[0].bold, italic: target.items[0].italic, preciseInk: true };
        return { id: item.id + ':line', type: 'line', text: value.text, items: [item], sourceIds, rect, size: edit.size, baseline: value.baseline };
      });
    };
    const editText = (id, sourceLines) => {
      const key = targetKey(page.number, id), edit = edits[key];
      const lines = replaceText(id, sourceLines);
      if (!lines.length || !edit?.position && !edit?.layer) return lines;
      const rect = union(lines.flatMap(line => line.items.map(item => item.rect)));
      const pos = edit.position ? pagePosition(page, rect, edit.position.x, edit.position.y) : rect;
      const placed = placeLines(lines, pos.x - rect.x, pos.y - rect.y);
      overlays.push({ id, type: 'paragraph', layer: targetLayer(targets.get(key), edit), rect: { ...rect, x: pos.x, y: pos.y },
        size: targets.get(key).size, lines: placed, sourceIds: placed.flatMap(line => line.items.flatMap(item => item.sourceIds)) });
      return [];
    };
    const walk = blocks => blocks.flatMap(block => {
      if (!changedBlock(block)) return [block];
      if (['columns', 'table', 'option-grid'].includes(block.type)) {
        const parts = block.type === 'columns' ? block.columns : block.cells;
        block.sourceIds = parts.flatMap(part => {
          part.blocks = walk(part.blocks);
          const ids = part.blocks.flatMap(child => child.sourceIds);
          if (part.sourceIds) part.sourceIds = ids;
          return ids;
        });
      }
      else if (block.type === 'image') { const value = editImage(block); return value ? [value] : []; }
      else if (textOnly(block)) {
        block.lines = editText(block.id, block.lines);
        if (!block.lines.length) return [];
      } else if (block.lines) {
        block.lines = block.lines.flatMap(line => {
          if (!groups(line).some(group => changedGroup(line, group))) return [line];
          const items = groups(line).flatMap(group => {
            if (group.type === 'image') { const item = editImage(group.items[0]); return item ? [item] : []; }
            const part = { ...line, items: group.items, rect: union(group.items.map(item => item.rect)) };
            return editText(line.id + '/' + group.items[0].id, [part]).flatMap(value => value.items);
          });
          return items.length ? [{ ...line, items, rect: union(items.map(item => item.rect)), sourceIds: items.flatMap(item => item.sourceIds), text: lineText(items) }] : [];
        });
        if (!block.lines.length) return [];
      }
      if (block.lines) {
        block.sourceIds = block.lines.flatMap(line => line.items.flatMap(item => item.sourceIds));
        block.rect = union(block.lines.map(line => line.rect));
      }
      return [block];
    });
    sections.forEach(section => { page[section] = walk(page[section]); });
    page.blocks.push(...overlays.sort((a, b) => a.layer - b.layer));
    page.sources = page.sources.filter(source => !removed.has(source.id) && !(source.disposition === 'redraw' && removed.has(source.equivalentTo)))
      .map(source => rewritten.has(source.id) ? { ...source, text: rewritten.get(source.id), disposition: 'editable' } : source);
  }
  document.quality = validateCoverage(document);
  return document;
}
