import { TextDecoder } from 'node:util';

const MAX_JSON_DEPTH = 64;
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function invalidJson() {
  return new Error('TEMP_AUTH_HTTPS_INVALID_JSON');
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    throw invalidJson();
  }
}

/** Scans the byte-limited response for duplicate decoded names before parsing values. */
export function parseTempAuthResponseJson(bytes) {
  let text;
  try {
    text = decoder.decode(bytes);
  } catch {
    throw new Error('TEMP_AUTH_HTTPS_INVALID_UTF8');
  }

  let offset = 0;
  const scalar = /(?:true|false|null|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)/y;

  function skipWhitespace() {
    while (offset < text.length && ' \t\r\n'.includes(text[offset])) offset += 1;
  }

  function take(character) {
    if (text[offset] !== character) return false;
    offset += 1;
    return true;
  }

  function scanString() {
    if (!take('"')) throw invalidJson();
    while (offset < text.length) {
      const character = text[offset++];
      if (character === '"') return;
      // Native parsing validates the escapes and control characters. The scan
      // only needs to find the closing quote without mistaking an escape for it.
      if (character === '\\') offset += 1;
    }
    throw invalidJson();
  }

  function scanContainer(closing, depth) {
    if (depth > MAX_JSON_DEPTH) throw new Error('TEMP_AUTH_HTTPS_JSON_DEPTH_LIMIT');
    const names = closing === '}' ? new Set() : null;
    skipWhitespace();
    if (take(closing)) return;
    do {
      if (names) {
        skipWhitespace();
        const start = offset;
        scanString();
        const name = parseJson(text.slice(start, offset));
        if (names.has(name)) throw new Error('TEMP_AUTH_HTTPS_JSON_DUPLICATE_MEMBER');
        names.add(name);
        skipWhitespace();
        if (!take(':')) throw invalidJson();
      }
      scanValue(depth);
      skipWhitespace();
    } while (take(','));
    if (!take(closing)) throw invalidJson();
  }

  function scanValue(depth) {
    skipWhitespace();
    if (take('{')) return scanContainer('}', depth + 1);
    if (take('[')) return scanContainer(']', depth + 1);
    if (text[offset] === '"') return scanString();
    scalar.lastIndex = offset;
    if (!scalar.test(text)) throw invalidJson();
    offset = scalar.lastIndex;
  }

  scanValue(0);
  skipWhitespace();
  if (offset !== text.length) throw invalidJson();
  return parseJson(text);
}
