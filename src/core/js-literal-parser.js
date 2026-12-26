// Safe, eval-free JavaScript literal & JSON assignment extractors (zero chrome.* or DOM globals).

function skipWsAndComments(source, index) {
  let i = index;
  while (i < source.length) {
    const ch = source[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (ch === '/' && source[i + 1] === '/') {
      const nl = source.indexOf('\n', i + 2);
      i = nl === -1 ? source.length : nl + 1;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2);
      i = end === -1 ? source.length : end + 2;
      continue;
    }
    break;
  }
  return i;
}

function readJsString(source, start) {
  const quote = source[start];
  let out = '', i = start + 1;
  while (i < source.length) {
    const ch = source[i++];
    if (ch === quote) return {value: out, end: i};
    if (ch === '\\' && i < source.length) {
      const esc = source[i++];
      if (esc === 'n') out += '\n';
      else if (esc === 'r') out += '\r';
      else if (esc === 't') out += '\t';
      else if (esc === 'b') out += '\b';
      else if (esc === 'f') out += '\f';
      else if (esc === 'u' && /^[0-9a-f]{4}/i.test(source.slice(i, i + 4))) {
        out += String.fromCharCode(parseInt(source.slice(i, i + 4), 16));
        i += 4;
      } else if (esc === 'x' && /^[0-9a-f]{2}/i.test(source.slice(i, i + 2))) {
        out += String.fromCharCode(parseInt(source.slice(i, i + 2), 16));
        i += 2;
      } else {
        out += esc;
      }
    } else {
      out += ch;
    }
  }
  return {value: out, end: i};
}

function readJsValue(source, start, depth) {
  let i = skipWsAndComments(source, start);
  if (i >= source.length || depth > 8) return {value: undefined, end: i};
  const ch = source[i];
  if (ch === "'" || ch === '"' || ch === '`') {
    let {value, end} = readJsString(source, i);
    while (true) {
      const next = skipWsAndComments(source, end);
      if (source[next] === '+') {
        const afterPlus = skipWsAndComments(source, next + 1);
        const q = source[afterPlus];
        if (q === "'" || q === '"' || q === '`') {
          const part = readJsString(source, afterPlus);
          value += part.value;
          end = part.end;
          continue;
        }
      }
      break;
    }
    return {value, end};
  }
  if (ch === '{') return readJsObject(source, i, depth + 1);
  if (ch === '[') return readJsArray(source, i, depth + 1);

  let end = i;
  let parenDepth = 0, braceDepth = 0, bracketDepth = 0;
  while (end < source.length) {
    const cur = source[end];
    if (cur === "'" || cur === '"' || cur === '`') {
      end = readJsString(source, end).end;
      continue;
    }
    if (cur === '(') { parenDepth++; end++; continue; }
    if (cur === ')') {
      if (parenDepth === 0 && braceDepth === 0 && bracketDepth === 0) break;
      if (parenDepth > 0) parenDepth--;
      end++; continue;
    }
    if (cur === '{') { braceDepth++; end++; continue; }
    if (cur === '}') {
      if (parenDepth === 0 && braceDepth === 0 && bracketDepth === 0) break;
      if (braceDepth > 0) braceDepth--;
      end++; continue;
    }
    if (cur === '[') { bracketDepth++; end++; continue; }
    if (cur === ']') {
      if (parenDepth === 0 && braceDepth === 0 && bracketDepth === 0) break;
      if (bracketDepth > 0) bracketDepth--;
      end++; continue;
    }
    if (parenDepth === 0 && braceDepth === 0 && bracketDepth === 0 && cur === ',') break;
    end++;
  }
  const token = source.slice(i, end).trim();
  if (token === 'true') return {value: true, end};
  if (token === 'false') return {value: false, end};
  if (token === 'null') return {value: null, end};
  if (/^-?\d+(?:\.\d+)?$/.test(token)) return {value: Number(token), end};
  return {value: token || undefined, end};
}

function readJsArray(source, start, depth = 0) {
  if (source[start] !== '[' || depth > 8) return {value: null, end: start};
  const items = [];
  let i = skipWsAndComments(source, start + 1);
  while (i < source.length) {
    if (source[i] === ']') return {value: items, end: i + 1};
    const parsed = readJsValue(source, i, depth + 1);
    items.push(parsed.value);
    i = skipWsAndComments(source, parsed.end);
    if (source[i] === ',') {
      i = skipWsAndComments(source, i + 1);
      continue;
    }
    if (source[i] === ']') return {value: items, end: i + 1};
    break;
  }
  return {value: null, end: i};
}

function readJsObject(source, start, depth = 0) {
  if (source[start] !== '{' || depth > 8) return {value: null, end: start};
  const obj = {};
  let i = skipWsAndComments(source, start + 1);
  while (i < source.length) {
    if (source[i] === '}') return {value: obj, end: i + 1};
    let key = '';
    const ch = source[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      const parsedKey = readJsString(source, i);
      key = parsedKey.value;
      i = parsedKey.end;
    } else {
      const keyMatch = source.slice(i).match(/^[A-Za-z0-9_$-]+/);
      if (!keyMatch) break;
      key = keyMatch[0];
      i += key.length;
    }
    i = skipWsAndComments(source, i);
    if (source[i] !== ':') break;
    const parsedVal = readJsValue(source, i + 1, depth + 1);
    if (key) obj[key] = parsedVal.value;
    i = skipWsAndComments(source, parsedVal.end);
    if (source[i] === ',') {
      i = skipWsAndComments(source, i + 1);
      continue;
    }
    if (source[i] === '}') return {value: obj, end: i + 1};
    break;
  }
  return {value: Object.keys(obj).length ? obj : null, end: i};
}

export function parseJsObjectLiteral(source, startIndex) {
  const i = skipWsAndComments(source, startIndex);
  if (source[i] !== '{') return null;
  return readJsObject(source, i, 0).value;
}

export function parseJsArrayLiteral(source, startIndex) {
  const i = skipWsAndComments(source, startIndex);
  if (source[i] !== '[') return null;
  return readJsArray(source, i, 0).value;
}

export function jsonAssignment(html, pattern) {
  const match = pattern.exec(html);
  if (!match) return null;
  const start = match.index + match[0].length;
  let depth = 0, quote = false, escaped = false;
  for (let i = start; i < html.length; i++) {
    const ch = html[i];
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') quote = false;
    } else if (ch === '"') {
      quote = true;
    } else if (ch === '{' || ch === '[') {
      depth++;
    } else if (ch === '}' || ch === ']') {
      if (--depth === 0) {
        try { return JSON.parse(html.slice(start, i + 1)); } catch { return null; }
      }
    } else if (!depth && !/\s/.test(ch)) {
      return null;
    }
  }
  return null;
}

export function extractBalancedJsonFromIndex(text, startIdx, maxScan = 2 * 1024 * 1024) {
  if (startIdx < 0 || startIdx >= text.length) return null;
  const open = text[startIdx];
  if (open !== '{' && open !== '[') return null;
  let depth = 0, inString = false, escaped = false;
  const limit = Math.min(text.length, startIdx + maxScan);
  for (let i = startIdx; i < limit; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; continue; }
    if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') {
      if (--depth === 0) {
        try { return JSON.parse(text.slice(startIdx, i + 1)); } catch { return null; }
      }
    }
  }
  return null;
}
