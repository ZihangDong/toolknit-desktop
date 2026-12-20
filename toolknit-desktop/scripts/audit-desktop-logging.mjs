import { readdir, readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

async function files(folder, suffix) {
  const result = [];
  for (const item of await readdir(folder, { withFileTypes: true })) {
    const name = path.join(folder, item.name);
    if (item.isDirectory()) result.push(...await files(name, suffix));
    else if (item.isFile() && name.endsWith(suffix)) result.push(name);
  }
  return result;
}

// Read a macro's arguments without mistaking parentheses in strings for syntax.
function argumentsAt(source, start) {
  let depth = 1;
  for (let index = start; index < source.length; index++) {
    if (source[index] === '"') {
      for (index++; index < source.length; index++) {
        if (source[index] === '\\') index++;
        else if (source[index] === '"') break;
      }
    } else if (source[index] === '(') depth++;
    else if (source[index] === ')' && --depth === 0) return source.slice(start, index);
  }
  throw Error('Unterminated logging macro');
}

const findings = [];
const native = [];
for (const filename of await files('src-tauri/src', '.rs')) {
  const source = await readFile(filename, 'utf8');
  for (const match of source.matchAll(/\blog::(warn|error)!\(/g)) {
    const args = argumentsAt(source, match.index + match[0].length);
    const line = source.slice(0, match.index).split('\n').length;
    native.push({ file: filename.replaceAll('\\', '/'), line, level: match[1] });
    if (!/\berror_id=/.test(args) || !/\bstage=/.test(args)) {
      findings.push({ file: filename, line, reason: 'missing-error-id-or-stage' });
    }
    if (/\{(?:error|message|stderr|stdout|payload|path|url)(?::[^}]*)?\}/.test(args)
      || /,\s*&?(?:error|message|stderr|stdout|payload|path|url)\s*[,)]/.test(args)) {
      findings.push({ file: filename, line, reason: 'possible-raw-payload' });
    }
  }
}
const frontend = [];
for (const filename of await files('src', '.js')) {
  const source = await readFile(filename, 'utf8');
  for (const match of source.matchAll(/\bconsole\.(warn|error)\(/g)) {
    const line = source.slice(0, match.index).split('\n').length;
    const args = argumentsAt(source, match.index + match[0].length);
    frontend.push({ file: filename.replaceAll('\\', '/'), line, level: match[1] });
    if (!/\b(?:error_id|event|operation)=/.test(args) || !/\bstage=/.test(args)
      || /,\s*(?:error|failure|e|message|payload)(?:[,)?.]|\s*$)/.test(args)) {
      findings.push({ file: filename, line, reason: 'unstructured-console-or-raw-error' });
    }
  }
}
const report = { nativeStatements: native.length, frontendConsoleStatements: frontend.length,
  findings, native, frontend,
  limitation: 'Static syntax audit; it does not prove every error path emits a log or that every dynamic field is safe.' };
const outputIndex = process.argv.indexOf('--out');
if (outputIndex >= 0) {
  const filename = path.resolve(process.argv[outputIndex + 1]);
  await mkdir(path.dirname(filename), { recursive: true });
  await writeFile(filename, JSON.stringify(report, null, 2) + '\n');
}
console.log(`Logging style audit: ${native.length} native failures, ${frontend.length} console statements, ${findings.length} findings.`);
for (const finding of findings) console.log(`${finding.file}:${finding.line} ${finding.reason}`);
if (findings.length) process.exitCode = 1;
