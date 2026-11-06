/** Preserve UTF-16 offsets while hiding comments and, optionally, literal strings. */
export function maskVhdl(source: string, strings = true): string {
  const chars = source.split('');
  let mode: 'code' | 'line' | 'block' | 'string' = 'code';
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
      if (c === '"') {
        if (next === '"') { if (strings) chars[i + 1] = ' '; i++; }
        else mode = 'code';
      }
    } else if (c === '-' && next === '-') {
      chars[i] = chars[++i] = ' '; mode = 'line';
    } else if (c === '/' && next === '*') {
      chars[i] = chars[++i] = ' '; mode = 'block';
    } else if (c === '"') {
      if (strings) chars[i] = ' ';
      mode = 'string';
    } else if (c === "'" && source[i + 2] === "'") {
      // A character literal; attributes such as state'event remain visible.
      if (strings) chars[i] = chars[i + 1] = chars[i + 2] = ' ';
      i += 2;
    }
  }
  return chars.join('');
}

export function matchingParen(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')' && --depth === 0) return i;
  }
  return -1;
}

export function splitTopLevel(text: string, separator: string): Array<{ text: string; offset: number }> {
  const result: Array<{ text: string; offset: number }> = [];
  let depth = 0;
  let start = 0;
  const push = (end: number) => {
    const raw = text.slice(start, end);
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
