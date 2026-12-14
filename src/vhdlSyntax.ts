/** Preserve UTF-16 offsets while hiding comments and, optionally, literal strings. */
export function maskVhdl(source: string, strings = true, onLineComment?: (offset: number) => void): string {
  const chars = source.split('');
  let mode: 'code' | 'line' | 'block' | 'string' | 'extended' = 'code';
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    const next = source[i + 1];
    const blank = () => { if (c !== '\n' && c !== '\r') chars[i] = ' '; };
    if (mode === 'line') {
      if (c === '\n') mode = 'code'; else blank();
    } else if (mode === 'block') {
      blank();
      if (c === '*' && next === '/') { chars[++i] = ' '; mode = 'code'; }
    } else if (mode === 'string') {
      if (strings) blank();
      if (c === '\r' || c === '\n') mode = 'code';
      else if (c === '"') {
        if (next === '"') { if (strings) chars[i + 1] = ' '; i++; }
        else mode = 'code';
      }
    } else if (mode === 'extended') {
      if (strings) blank();
      if (c === '\r' || c === '\n') mode = 'code';
      else if (c === '\\') {
        if (next === '\\') { if (strings) chars[i + 1] = ' '; i++; }
        else mode = 'code';
      }
    } else if (c === '-' && next === '-') {
      onLineComment?.(i);
      chars[i] = chars[++i] = ' '; mode = 'line';
    } else if (c === '/' && next === '*') {
      chars[i] = chars[++i] = ' '; mode = 'block';
    } else if (c === '"') {
      if (strings) chars[i] = ' ';
      mode = 'string';
    } else if (c === '\\') {
      if (strings) chars[i] = ' ';
      mode = 'extended';
    } else if (c === "'" && source[i + 2] === "'" && !(next === '(' && /[\w)]/.test(source[i - 1] ?? ''))) {
      // A character literal; attributes such as state'event remain visible.
      if (strings) chars[i] = chars[i + 1] = chars[i + 2] = ' ';
      i += 2;
    }
  }
  return chars.join('');
}

export function interfaceClauses(clean: string): Array<{ kind: 'port' | 'generic' | 'map'; open: number; close: number }> {
  const clauses: Array<{ kind: 'port' | 'generic' | 'map'; open: number; close: number }> = [];
  for (const match of clean.matchAll(/\b(port|generic)\s*(?:(map)\s*)?\(/gi)) {
    const open = match.index! + match[0].length - 1;
    const close = matchingParen(clean, open);
    if (close < 0) continue;
    const kind = match[2] ? 'map' : match[1].toLowerCase() as 'port' | 'generic';
    clauses.push({ kind, open, close });
  }
  return clauses;
}

export function matchingParen(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')' && --depth === 0) return i;
  }
  return -1;
}

export function splitTopLevel(text: string, separator: string, source = text): Array<{ text: string; offset: number }> {
  const result: Array<{ text: string; offset: number }> = [];
  let depth = 0;
  let start = 0;
  const push = (end: number) => {
    const raw = source.slice(start, end);
    const leading = raw.length - raw.trimStart().length;
    if (raw.trim()) result.push({ text: raw.trim(), offset: start + leading });
    start = end + 1;
  };
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')') depth--;
    else if (text[i] === separator && depth === 0) push(i);
  }
  push(text.length);
  return result;
}

export function lineAt(text: string, offset: number): number {
  let line = 0;
  for (let i = 0; i < Math.min(offset, text.length); i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

/** Design-unit headers from masked source. Require "is" to reject instantiations and bindings. */
export function designHeaders(clean: string): Array<{ kind: string; name: string; entity?: string; start: number; headerEnd: number; nameStart: number }> {
  const headers = /\b(?:(entity|context|package(?:\s+body)?)\s+([a-z]\w*)\s+is\b(?!\s+new\b)|(architecture|configuration)\s+([a-z]\w*)\s+of\s+([a-z]\w*)\s+is\b)/gi;
  return [...clean.matchAll(headers)].map(match => {
    const start = match.index ?? 0;
    const kind = (match[1] ?? match[3]).toLowerCase().replace(/\s+/g, ' ');
    const name = match[2] ?? match[4];
    return { kind, name, entity: match[5], start, headerEnd: start + match[0].length, nameStart: start + /^\S+(?:\s+body\b)?\s+/i.exec(match[0])![0].length };
  });
}
