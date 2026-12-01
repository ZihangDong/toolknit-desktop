import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { deflateSync } from 'node:zlib';
import path from 'node:path';
import { PDFDocument, PDFName, PDFRawStream, StandardFonts } from 'pdf-lib';
import { analyzeRemovalPdf, buildRemovalPdf } from '../src/features/pdf-object-remove/processor.js';
import { decodeRemovalStream } from '../src/features/pdf-object-remove/content-stream.js';
import { exactRemovalMatches, removalPages } from '../src/features/pdf-object-remove/core.js';
import { encodeFixtureAscii85, encodeFixtureLzw } from './lib/pdf-object-fixtures.mjs';
import { pdfRemovalRenderQa } from './lib/pdf-removal-render-qa.mjs';
const N = PDFName.of, qa = await pdfRemovalRenderQa('tmp/pdf-filter-chains-forms');
const chains = [
  ['ASCIIHexDecode', 'ASCII85Decode'], ['ASCII85Decode', 'ASCIIHexDecode'],
  ['ASCIIHexDecode', 'ASCII85Decode', 'ASCIIHexDecode'], ['ASCII85Decode', 'ASCIIHexDecode', 'ASCII85Decode'],
].flatMap(prefix => ['FlateDecode', 'LZWDecode', 'RunLengthDecode'].map(last => [...prefix, last]));
chains.push(['ASCIIHexDecode', 'ASCII85Decode'], ['ASCII85Decode', 'ASCIIHexDecode']);
const checks = [];
function encode(bytes, chain) {
  let result = Buffer.from(bytes);
  for (const filter of [...chain].reverse()) {
    if (filter === 'FlateDecode') result = deflateSync(result);
    else if (filter === 'LZWDecode') result = Buffer.from(encodeFixtureLzw(result, 1));
    else if (filter === 'RunLengthDecode') {
      const parts = []; for (let i = 0; i < result.length; i += 128) { const part = result.subarray(i, i + 128); parts.push(Buffer.from([part.length - 1]), part); }
      result = Buffer.concat([...parts, Buffer.from([128])]);
    } else if (filter === 'ASCIIHexDecode') result = Buffer.from(result.toString('hex') + '>');
    else result = Buffer.from(encodeFixtureAscii85(result));
  }
  return result;
}
const body = 'BT /F0 12 Tf 20 155 Td (Wrapped retained body) Tj ET\n';
const mark = 'BT /F0 18 Tf 30 70 Td (CHAIN MARK) Tj ET\n';
async function chainsFixture({ encoded = true, clean = false } = {}) {
  const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Helvetica);
  for (const chain of chains) {
    const page = doc.addPage([300, 190]), bytes = Buffer.from(body + (clean ? '' : mark));
    page.node.set(N('Resources'), doc.context.obj({ Font: { F0: font.ref } }));
    const stream = encoded ? PDFRawStream.of(doc.context.obj({ Filter: chain.map(N) }), encode(bytes, chain)) : doc.context.flateStream(bytes);
    page.node.set(N('Contents'), doc.context.register(stream));
    if (encoded) assert.deepEqual(Buffer.from(await decodeRemovalStream(stream, { bytes: 0 })), bytes);
  }
  return doc.save();
}
const sourceBytes = await chainsFixture(), analysis = await analyzeRemovalPdf(sourceBytes);
assert.ok(analysis.summary.pages.every(page => !page.reason));
const targets = analysis.candidates.filter(item => item.label === 'CHAIN MARK');
assert.equal(targets.length, chains.length);
const output = await buildRemovalPdf(analysis, targets.map(item => item.id));
const reopened = await analyzeRemovalPdf(output);
assert.equal(reopened.candidates.filter(item => item.label === 'Wrapped retained body').length, chains.length);
assert.ok(!reopened.candidates.some(item => item.label === 'CHAIN MARK'));
checks.push(`${chains.length} bounded ASCII wrapper chains decode and remove independently`);
const source = await qa.save('chains-source', sourceBytes), edited = await qa.save('chains-edited', output);
await qa.verify(edited);
await qa.compare(source, await qa.save('chains-source-reference', await chainsFixture({ encoded: false })), chains.length, { allPdfjsPages: true });
await qa.compare(edited, await qa.save('chains-clean-reference', await chainsFixture({ encoded: false, clean: true })), chains.length, { allPdfjsPages: true });
const { context } = await PDFDocument.create();
for (const filters of [chains[0].concat(['ASCIIHexDecode', 'ASCII85Decode']), ['FlateDecode', 'ASCIIHexDecode'], ['ASCIIHexDecode', 'FlateDecode', 'LZWDecode']]) {
  await assert.rejects(decodeRemovalStream(PDFRawStream.of(context.obj({ Filter: filters.map(N) }), new Uint8Array([0])), { bytes: 0 }), /filter/);
}
checks.push('overlong, reversed and multiple compression stages remain rejected');

async function inheritedFixture(clean = false) {
  const doc = await PDFDocument.create(), ctx = doc.context;
  const fonts = await Promise.all([StandardFonts.Helvetica, StandardFonts.TimesRoman].map(name => doc.embedFont(name)));
  const inner = ctx.register(ctx.flateStream('q 0 .2 .5 RG 10 20 240 10 re S Q\n' + (clean ? '' : 'BT /F0 16 Tf 25 60 Td (INHERITED MARK) Tj ET\n'), { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 300, 190] }));
  const outer = ctx.register(ctx.flateStream('q 0 .3 0 RG 10 110 240 5 re S /Inner Do Q\n', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 300, 190] }));
  for (const font of fonts) {
    const page = doc.addPage([300, 190]);
    page.node.set(N('Resources'), ctx.obj({ Font: { F0: font.ref }, XObject: { Inner: inner, Outer: outer } }));
    page.node.set(N('Contents'), ctx.register(ctx.flateStream('BT /F0 12 Tf 20 150 Td (Inherited retained body) Tj ET\nq /Outer Do Q\n')));
  }
  return doc.save();
}
const inheritedBytes = await inheritedFixture(), inherited = await analyzeRemovalPdf(inheritedBytes);
const innerTargets = inherited.candidates.filter(item => item.label === 'INHERITED MARK' && item.formDepth === 2);
assert.equal(innerTargets.length, 2);
assert.equal(exactRemovalMatches(inherited.candidates, innerTargets[0], removalPages('', 2)).length, 1);
checks.push('shared nested resource-less Forms resolve each caller font independently');
const innerOutput = await buildRemovalPdf(inherited, innerTargets.map(item => item.id));
const final = await analyzeRemovalPdf(innerOutput);
assert.equal(final.candidates.filter(item => item.label === 'Inherited retained body').length, 2);
assert.ok(!final.candidates.some(item => item.label === 'INHERITED MARK'));
const inheritedSource = await qa.save('inherited-source', inheritedBytes), inheritedEdited = await qa.save('inherited-edited', innerOutput);
await qa.verify(inheritedEdited);
await qa.compare(inheritedEdited, await qa.save('inherited-clean-reference', await inheritedFixture(true)), 2, { allPdfjsPages: true });
checks.push('per-call clones receive explicit resources and preserve both page bodies');
const report = { measuredAt: new Date().toISOString(), checks, chains, ...qa.report() };
await writeFile(path.join(qa.root, 'report.json'), JSON.stringify(report, null, 2));
console.log(`PDF advanced streams/Forms: ${checks.length} groups, ${report.pixelChecks} Poppler pages, ${report.pdfjsComparisons} PDF.js comparisons.`);
