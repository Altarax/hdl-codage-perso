import { entityPorts, parseArchitectures, SourceFile } from './design';
import { designHeaders, interfaceClauses, maskVhdl, matchingParen } from './vhdlSyntax';

type Header = ReturnType<typeof designHeaders>[number];
interface Reference { name: string; offset: number; formal?: boolean }
interface Token { text: string; name: string; offset: number }

const words = new Set(('abs access after alias all and architecture array assert assume assume_guarantee attribute begin block body buffer bus case component configuration constant context cover default disconnect downto else elsif end entity exit fair fairness file for force function generate generic group guarded if impure in inertial inout is label library linkage literal loop map mod nand new next nor not null of on open or others out package parameter port postponed procedure process property protected pure range record register reject release rem report restrict restrict_guarantee return rol ror select sequence severity signal shared sla sll sra srl strong subtype then to transport type unaffected units until use variable view vmode vprop vunit wait when while with xnor xor work std ieee ' +
  'true false note warning error failure bit bit_vector boolean character integer natural positive real string time delay_length line text fs ps ns us ms sec min hr std_logic std_ulogic std_logic_vector std_ulogic_vector signed unsigned natural_vector integer_vector boolean_vector real_vector resolved sfixed ufixed float std_output std_input output input math_pi math_2_pi math_1_over_pi math_pi_over_2 math_pi_over_3 math_pi_over_4 math_3_pi_over_2 math_e math_log_of_2 math_log_of_10 math_log2_of_e math_log10_of_e math_sqrt_2 math_sqrt_1_over_2').split(' '));
const implicit = new Set('std.standard std.textio ieee.std_logic_1164 ieee.std_logic_textio ieee.numeric_std ieee.numeric_bit ieee.numeric_std_unsigned ieee.math_real ieee.math_complex ieee.fixed_pkg ieee.float_pkg ieee.std_logic_arith ieee.std_logic_unsigned ieee.std_logic_signed'.split(' '));
const identifier = /^[a-z]\w*$/i;
const namedList = /[a-z]\w*/gi;
const declaration = /\b(?:signal|variable|constant|file)\s+([a-z]\w*(?:\s*,\s*[a-z]\w*)*)\s*:(?!=)/gi;
const interfaceDeclaration = /(?:^|;)\s*(?:(?:signal|variable|constant|file)\s+)?([a-z]\w*(?:\s*,\s*[a-z]\w*)*)\s*:(?!=)/gi;

function scan(file: SourceFile) {
  const clean = maskVhdl(file.text);
  return { file, clean, headers: designHeaders(clean) };
}

function uses(clean: string): Array<[string, string, string]> {
  const imports: Array<[string, string, string]> = [];
  for (const match of clean.matchAll(/\buse\s+([^;]+);/gi)) for (const item of match[1].split(',')) {
    const selection = /^\s*([a-z]\w*)\s*\.\s*([a-z]\w*)\s*\.\s*([a-z]\w*)\s*$/i.exec(item);
    if (selection) imports.push(selection.slice(1).map(word => word.toLowerCase()) as [string, string, string]);
  }
  return imports;
}

export function referenceDependencies(file: SourceFile, related: SourceFile[]): string[] {
  const main = scan(file);
  const available = new Set([main, ...related.map(scan)].flatMap(source => source.headers
    .filter(unit => unit.kind === 'entity' || unit.kind === 'package').map(unit => unit.name.toLowerCase())));
  const required = new Set(main.headers.flatMap(unit => unit.kind === 'architecture' && unit.entity ? [unit.entity.toLowerCase()] : []));
  for (const [library, pkg, member] of uses(main.clean)) if (member === 'all' && !implicit.has(library + '.' + pkg)) required.add(pkg);
  return [...required].filter(name => !available.has(name));
}

function declarations(clean: string): Set<string> {
  const names = new Set<string>();
  const addList = (list: string) => {
    for (const name of list.matchAll(namedList)) names.add(name[0].toLowerCase());
  };
  for (const match of clean.matchAll(declaration)) addList(match[1]);
  for (const match of clean.matchAll(/\b(?:alias|type|subtype|function|procedure|units)\s+([a-z]\w*)\b|\bfor\s+([a-z]\w*)\s+in\b/gi)) {
    names.add((match[1] ?? match[2]).toLowerCase());
  }
  for (const match of clean.matchAll(/\btype\s+\w+\s+is\s*\(([^()]*)\)/gi)) addList(match[1]);
  for (const match of clean.matchAll(/\bunits\b([\s\S]*?)\bend\s+units\b/gi)) {
    for (const unit of match[1].matchAll(/(?:^|;)\s*([a-z]\w*)\s*(?:=|;)/gi)) addList(unit[1]);
  }
  for (const clause of interfaceClauses(clean)) if (clause.kind !== 'map') {
    for (const match of clean.slice(clause.open + 1, clause.close).matchAll(interfaceDeclaration)) addList(match[1]);
  }
  for (const match of clean.matchAll(/\b(?:function|procedure)\s+\w+\s*\(/gi)) {
    const open = match.index! + match[0].length - 1;
    const close = matchingParen(clean, open);
    if (close < 0) continue;
    for (const formal of clean.slice(open + 1, close).matchAll(interfaceDeclaration)) addList(formal[1]);
  }
  return names;
}

function bounds(source: ReturnType<typeof scan>, header: Header): string {
  const index = source.headers.indexOf(header);
  return source.clean.slice(header.headerEnd, source.headers[index + 1]?.start ?? source.clean.length);
}

function leadingContext(clean: string, offset: number): string {
  return /(?:\b(?:library|use|context)\s+[^;]+;\s*)+$/i.exec(clean.slice(0, offset))?.[0] ?? '';
}

function tokensFor(source: string, start: number): Token[] {
  const pattern = /\\(?:\\\\|[^\\\r\n])+\\|(?:[0-9][0-9_]*)?(?:[us]?[box]|d)"[^"\r\n]*"|"(?:""|[^"\r\n])*"|(?<![\w)])'\('|'[^'(\r\n]'|\d[\d_]*(?:#[\da-f_.]+#|\.[\d_]+)?(?:e[+-]?[\d_]+)?|[a-z]\w*|<=|:=|=>|\S/gi;
  return [...source.matchAll(pattern)].map(match => ({
    text: match[0], name: match[0].toLowerCase(), offset: start + match.index!
  }));
}

/** Report plain object names only where syntax identifies a signal or value reference. */
export function undeclaredReferences(file: SourceFile, related: SourceFile[] = []): Reference[] {
  const main = scan(file);
  const sources = [main, ...related.filter(source => source.uri !== file.uri).map(scan)];
  const entities = new Map<string, { names: Set<string>; context: string }>();
  const interfaces = new Map<string, Array<Set<string>>>();
  const packages = new Map<string, Set<string>>();
  for (const source of sources) for (const unit of source.headers) {
    if (unit.kind !== 'entity' && unit.kind !== 'package') continue;
    const key = unit.name.toLowerCase(), names = declarations(bounds(source, unit));
    if (unit.kind === 'entity') {
      if (!entities.has(key)) entities.set(key, { names, context: leadingContext(source.clean, unit.start) });
      const candidates = interfaces.get(key) ?? [];
      candidates.push(new Set((entityPorts(source.file).get(key) ?? []).map(port => port.name.toLowerCase())));
      interfaces.set(key, candidates);
    } else {
      const visible = packages.get(key) ?? new Set<string>();
      names.forEach(name => visible.add(name));
      packages.set(key, visible);
    }
  }
  const result = new Map<number, Reference>();
  const lineStarts = [0, ...[...file.text.matchAll(/\n/g)].map(line => line.index! + 1)];
  const offsetOf = (location: { line: number; character: number }) => lineStarts[location.line] + location.character;
  const unmasked = maskVhdl(file.text, false);
  for (const architecture of parseArchitectures(file)) {
    const header = main.headers.find(unit => unit.start === architecture.start);
    const entity = entities.get(architecture.entity.toLowerCase());
    if (!header || !entity) continue;
    const clean = main.clean.slice(header.headerEnd, architecture.end);
    const context = entity.context + leadingContext(main.clean, architecture.start) + clean;
    if (/\bcontext\s+[\w.]+\s*;/i.test(context)) continue;
    const known = new Set(entity.names);
    for (const match of context.matchAll(/\blibrary\s+([^;]+);/gi)) {
      for (const name of match[1].matchAll(namedList)) known.add(name[0].toLowerCase());
    }
    const processes = [...clean.matchAll(/\bprocess\b[\s\S]*?\bend\s+(?:postponed\s+)?process\b(?:\s+\w+)?\s*;/gi)].map(match => ({
      start: header.headerEnd + match.index!, end: header.headerEnd + match.index! + match[0].length, names: declarations(match[0])
    }));
    let remaining = '', previous = header.headerEnd;
    for (const process of processes) {
      remaining += main.clean.slice(previous, process.start);
      previous = process.end;
    }
    remaining += main.clean.slice(previous, architecture.end);
    declarations(remaining).forEach(name => known.add(name));
    let unresolved = false;
    for (const [library, pkg, member] of uses(context)) {
      if (member !== 'all') known.add(member);
      else if (!implicit.has(library + '.' + pkg)) {
        const exported = packages.get(pkg);
        if (exported) exported.forEach(name => known.add(name));
        else unresolved = true;
      }
    }
    if (unresolved) continue;

    for (const instance of architecture.instances) {
      const at = offsetOf(instance.location);
      const binding = /^[a-z]\w*\s*:\s*entity\s+(?:([a-z]\w*)\s*\.\s*)?[a-z]\w*\b/i.exec(main.clean.slice(at));
      if (!binding || (binding[1] && binding[1].toLowerCase() !== 'work')) continue;
      const candidates = interfaces.get(instance.entity.toLowerCase());
      if (candidates?.length !== 1 || !candidates[0].size) continue;
      for (const association of instance.associations) {
        const name = association.formal;
        if (!identifier.test(name) || candidates[0].has(name.toLowerCase())) continue;
        const offset = offsetOf(association.location);
        result.set(offset, { name, offset, formal: true });
      }
    }

    const tokens = tokensFor(unmasked.slice(header.headerEnd, architecture.end), header.headerEnd);
    const parens = new Map<number, number>(), stack: number[] = [];
    tokens.forEach((token, index) => {
      if (token.text === '(') stack.push(index);
      if (token.text === ')' && stack.length) parens.set(stack.pop()!, index);
    });
    const at = (index: number) => tokens[index]?.name;
    const report = (index: number, objectOnly = false) => {
      const token = tokens[index];
      if (!token || !identifier.test(token.text) || words.has(token.name) || known.has(token.name)) return;
      if (processes.some(scope => scope.start <= token.offset && token.offset < scope.end && scope.names.has(token.name))) return;
      if (at(index - 1) === '.' || at(index - 1) === "'" || at(index + 1) === '=>') return;
      // These may be subprogram/type names or selected package members.
      if (!objectOnly && (at(index + 1) === '(' || at(index + 1) === '.')) return;
      result.set(token.offset, { name: token.text, offset: token.offset });
    };
    const read = (start: number, end: number) => {
      for (let i = start; i < end; i++) {
        const suffix = parens.get(i + 1);
        if (suffix !== undefined && at(suffix + 1) === '=>') { i = suffix; continue; }
        report(i);
      }
    };
    const until = (start: number, stops: string[]) => {
      for (let i = start; i < tokens.length; i++) {
        if (stops.includes(at(i))) return i;
        if (parens.has(i)) i = parens.get(i)!;
      }
      return -1;
    };
    const boundaries = new Set(['begin', ';', 'then', 'else', 'loop', '=>', 'generate', 'select']);
    for (let i = 0; i < tokens.length; i++) {
      const word = at(i);
      if (word === 'process' && at(i - 1) !== 'end' && parens.has(i + 1)) {
        read(i + 2, parens.get(i + 1)!);
      } else if ((word === 'port' || word === 'generic') && at(i + 1) === 'map' && parens.has(i + 2)) {
        const close = parens.get(i + 2)!;
        let valueStart = i + 3;
        for (let j = valueStart; j <= close; j++) {
          if (at(j) === '=>') valueStart = j + 1;
          if (at(j) === ',' || j === close) { read(valueStart, j); valueStart = j + 1; }
          if (parens.has(j)) j = parens.get(j)!;
        }
        i = close;
        continue;
      } else if (['if', 'elsif', 'case', 'while', 'with', 'until', 'assert'].includes(word) && at(i - 1) !== 'end') {
        const stops = word === 'case' ? ['is', 'generate', ';'] : word === 'with' ? ['select', ';'] : word === 'while' ? ['loop', ';']
          : word === 'assert' ? ['report', 'severity', ';'] : word === 'until' ? ['for', ';'] : ['then', 'generate', ';'];
        const end = until(i + 1, stops);
        if (end > i) { read(i + 1, end); i = end - 1; }
        continue;
      }
      if (!boundaries.has(word)) continue;
      let target = i + 1;
      if (at(target + 1) === ':' && identifier.test(tokens[target]?.text ?? '')) target += 2;
      if (!identifier.test(tokens[target]?.text ?? '') || words.has(at(target))) continue;
      let cursor = target + 1;
      while (cursor < tokens.length) {
        if (at(cursor) === '.' && identifier.test(tokens[cursor + 1]?.text ?? '')) cursor += 2;
        else if (parens.has(cursor)) cursor = parens.get(cursor)! + 1;
        else break;
      }
      if (at(cursor) !== '<=' && at(cursor) !== ':=') continue;
      const end = until(cursor + 1, [';']);
      if (end < 0) continue;
      report(target, true);
      read(target + 1, cursor);
      read(cursor + 1, end);
      i = end - 1;
    }
  }
  return [...result.values()].sort((a, b) => a.offset - b.offset);
}
