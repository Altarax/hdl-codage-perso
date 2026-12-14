import { interfaceClauses, maskVhdl } from './vhdlSyntax';

export interface AlignmentOptions {
  comments: boolean;
  declarations: boolean;
  ports: boolean;
  tabSize: number;
}

interface Row {
  code: string;
  gap: string;
  comment: string;
  indent: string;
  group: string;
  alignment?: { left: string; separator: string; mode: string; right: string };
}

function column(text: string, tabSize: number): number {
  let result = 0;
  for (const char of text) result += char === '\t' ? tabSize - result % tabSize : 1;
  return result;
}

export function formatVhdl(source: string, options: AlignmentOptions): string[] {
  const comments: number[] = [];
  const clean = maskVhdl(source, true, offset => comments.push(offset));
  const clauses = interfaceClauses(clean);
  const width = (text: string) => column(text, Math.max(1, options.tabSize || 4));
  let start = 0, commentIndex = 0, clauseIndex = 0;
  const rows = [...source.matchAll(/[^\r\n]*(?:\r\n|\n|\r|$)/g)].map(match => {
    const line = match[0].replace(/[\r\n]+$/, '');
    const syntax = clean.slice(start, start + line.length), end = start + line.length;
    while (clauses[clauseIndex]?.close < start) clauseIndex++;
    const first = syntax.search(/\S/);
    const clause = clauses[clauseIndex];
    const inClause = clause && first >= 0 && start + first > clause.open && start + first < clause.close;
    const commentAt = comments[commentIndex] < end ? comments[commentIndex++] - start : -1;
    start += match[0].length;
    const before = commentAt >= 0 ? line.slice(0, commentAt) : line;
    const hasInlineComment = commentAt >= 0 && first >= 0;
    const code = hasInlineComment ? before.trimEnd() : before;
    const row: Row = {
      code, gap: before.slice(code.length),
      comment: commentAt < 0 ? '' : line.slice(commentAt),
      indent: /^\s*/.exec(line)![0], group: inClause ? 'clause:' + clause.open : ''
    };
    if (first < 0) return row;
    const declaration = /^\s*(?:(?:shared\s+)?variable|signal|constant|file)\s+[a-z]\w*(?:\s*,\s*[a-z]\w*)*\s*:(?!=)/i.exec(syntax);
    if (declaration && !inClause) row.group = 'declaration';
    const marker = inClause && options.ports
      ? clause.kind === 'map' ? /^\s*[a-z]\w*(?:\s*\([^()]*\))?\s*=>/i.exec(syntax)
        : /^\s*(?:(?:signal|constant|variable|file)\s+)?[a-z]\w*(?:\s*,\s*[a-z]\w*)*\s*:(?!=)/i.exec(syntax)
      : options.declarations && !inClause ? declaration : null;
    if (marker) {
      const separator = marker[0].endsWith('=>') ? '=>' : ':';
      const separatorAt = marker[0].length - separator.length;
      const right = code.slice(marker[0].length).trimStart();
      if (right) {
        const mode = inClause && clause.kind === 'port' ? /^(inout|in|out|buffer|linkage)\b(?=\s+\S)/i.exec(right)?.[0] ?? '' : '';
        row.alignment = { left: code.slice(0, separatorAt).trimEnd(), separator, mode, right: right.slice(mode.length).trimStart() };
      }
    }
    return row;
  });
  // matchAll also yields an empty match at EOF. It represents the final line only after a newline.
  if (source && !/[\r\n]$/.test(source)) rows.pop();

  const together = (a: Row, b: Row) => a.group === b.group && width(a.indent) === width(b.indent);
  for (let i = 0; i < rows.length;) {
    if (!rows[i].alignment) { i++; continue; }
    let end = i + 1;
    while (end < rows.length && rows[end].alignment && together(rows[i], rows[end])) end++;
    const block = rows.slice(i, end);
    const separatorColumn = Math.max(...block.map(row => width(row.alignment!.left))) + 1;
    const modeWidth = Math.max(...block.map(row => row.alignment!.mode.length));
    for (const row of block) {
      const { left, separator, mode, right } = row.alignment!;
      row.code = left + ' '.repeat(separatorColumn - width(left)) + separator + ' '
        + (modeWidth ? mode.padEnd(modeWidth + 1) : '') + right;
    }
    i = end;
  }
  if (options.comments) for (let i = 0; i < rows.length;) {
    if (!rows[i].code.trim()) { i++; continue; }
    let end = i + 1;
    while (end < rows.length && rows[end].code.trim() && together(rows[i], rows[end])) end++;
    const commented = rows.slice(i, end).filter(row => row.comment);
    const commentColumn = Math.max(0, ...commented.map(row => width(row.code))) + 2;
    for (const row of commented) row.gap = ' '.repeat(commentColumn - width(row.code));
    i = end;
  }
  return rows.map(row => row.code + row.gap + row.comment);
}
