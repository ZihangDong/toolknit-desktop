import assert from 'node:assert/strict';
import { decodeImageBase64, encodeImageBase64 } from '../src/features/developer-toolbox/image-base64.js';
import { convertCssLength } from '../src/features/developer-toolbox/core.js';

const pngData = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX5sAAAAASUVORK5CYII=';
const png = decodeImageBase64(pngData);
assert.equal(png.extension, 'png');
assert.equal(encodeImageBase64(png.bytes), `data:image/png;base64,${pngData}`);
assert.throws(() => decodeImageBase64(`data:image/jpeg;base64,${pngData}`));
assert.throws(() => decodeImageBase64('PHN2Zy8+'));
assert.equal(convertCssLength('24', '16', 'px-to-rem'), '1.5');
assert.equal(convertCssLength('1.5', '16', 'rem-to-px'), '24');
assert.throws(() => convertCssLength('1', '0', 'rem-to-px'));
import { decodeBase64Utf8, decodeJwt, formatJwt, decodeUrlComponent, describeDeveloperToolError, encodeBase64Utf8, encodeUrlComponent, formatJsonText, generateUuidV4 } from '../src/features/developer-toolbox/core.js';

assert.equal(formatJsonText('{"b":2,"a":[true]}', '2'), '{\n  "b": 2,\n  "a": [\n    true\n  ]\n}');
assert.equal(formatJsonText('{"b":2,"a":[true]}', '0'), '{"b":2,"a":[true]}');
assert.equal(decodeBase64Utf8(encodeBase64Utf8('ToolKnit 中文')), 'ToolKnit 中文');
assert.equal(decodeBase64Utf8(''), '');
assert.equal(decodeBase64Utf8('YQ'), 'a');
assert.equal(decodeBase64Utf8('YQ='), 'a');
assert.equal(decodeUrlComponent(encodeUrlComponent('a & b/中文')), 'a & b/中文');
assert.match(generateUuidV4(), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
const jwt = decodeJwt('eyJhbGciOiJub25lIn0.eyJzdWIiOiJ0b29sa25pdCJ9.signature');
assert.deepEqual(jwt.header, { alg: 'none' });
assert.deepEqual(jwt.payload, { sub: 'toolknit' });
assert.throws(() => decodeJwt('invalid'), /invalid-jwt/);

// #148 / #149: use synthetic JSON text, never an already rounded JS literal.
const header = '{"alg":"none","kid":18446744073709551615}';
const payload = '{"loginid":393012345678906098,"nested":[-9007199254740993,9007199254740991,0,1.25,true,null],"str":"\\"id\\":393012345678906098","393012345678906098":"000123"}';
const token = [header, payload].map(text => Buffer.from(text).toString('base64url')).join('.') + '.';
const raw = JSON.rawJSON;
try {
  for (const implementation of [raw, undefined]) {
    JSON.rawJSON = implementation;
    const decoded = decodeJwt(token);
    assert.equal(decoded.header.kid, '18446744073709551615');
    assert.equal(decoded.payload.loginid, '393012345678906098');
    assert.deepEqual(decoded.payload.nested, ['-9007199254740993', 9007199254740991, 0, 1.25, true, null]);
    assert.equal(decoded.payload.str, '"id":393012345678906098');
    assert.equal(decoded.payload['393012345678906098'], '000123');
    const view = formatJwt(token);
    assert.match(view.payload, /"loginid": 393012345678906098,/);
    assert.match(view.header, /"kid": 18446744073709551615/);
    assert.equal(formatJsonText(view.header, '0'), header);
    assert.equal(formatJsonText(view.payload, '0'), payload);
    assert.equal(formatJsonText('[1.2300,-0,2.3e+90,1e400,"0","1"]', '0'), '[1.2300,-0,2.3e+90,1e400,"0","1"]');
    assert.throws(() => formatJsonText('{"n":0393012345678906098}'), SyntaxError);
    assert.throws(() => formatJwt('e30.ew.'), SyntaxError);
  }
} finally { JSON.rawJSON = raw; }
assert.throws(() => decodeBase64Utf8('@@@'), /invalid-base64/);
assert.throws(() => decodeBase64Utf8('A'), /invalid-base64/);
assert.throws(() => decodeBase64Utf8('YQ==='), /invalid-base64/);
assert.throws(() => decodeBase64Utf8('='), /invalid-base64/);
assert.throws(() => decodeBase64Utf8('YWI=='), /invalid-base64/);
assert.throws(() => decodeBase64Utf8('YWJj='), /invalid-base64/);
assert.equal(describeDeveloperToolError(new Error('developer-tool:invalid-base64'), 'base64'), 'Base64 格式无效，请检查字符和填充符');
assert.equal(
  describeDeveloperToolError(new SyntaxError('Unexpected non-whitespace character after JSON at position 5 (line 1 column 6)'), 'json-tools'),
  'JSON 格式错误：JSON 结束后存在多余字符（第 1 行，第 6 列）'
);
console.log('developer toolbox core tests passed');
