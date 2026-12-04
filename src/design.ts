import { designHeaders, maskVhdl, matchingParen, splitTopLevel } from './vhdlSyntax';
import { detectStateMachines, ExternalConstant } from './fsm';

export interface SourceFile { uri: string; name: string; text: string }
export interface SourceLocation { uri: string; line: number; character: number }
export interface DesignSymbol {
  name: string; kind: 'port' | 'signal' | 'constant' | 'variable'; type: string; typeName: string;
  direction?: string; value?: string; location: SourceLocation;
}
export interface PortAssociation { formal: string; actual: string; location: SourceLocation }
export interface Instance { label: string; entity: string; architecture?: string; associations: PortAssociation[]; location: SourceLocation }
interface Assignment { lhs: string; rhs: string; rhsNames: string[]; offset: number; end: number; location: SourceLocation }
interface EnumType { name: string; states: string[]; location: SourceLocation }
export interface PackageConstant extends ExternalConstant { type?: string; uri: string; file: string; location: SourceLocation }
export interface Architecture {
  id: string; name: string; entity: string; start: number; end: number; location: SourceLocation;
  signals: DesignSymbol[]; instances: Instance[];
}
export interface StateNode { name: string; location: SourceLocation; reset: boolean }
export interface StateTransition { from: string; to: string; condition: string; location: SourceLocation }
export interface StateMachine { id: string; name: string; signal: string; states: StateNode[]; transitions: StateTransition[]; warnings?: string[] }
export interface Connection { from: string; to: string; detail: string; bidirectional?: boolean; location: SourceLocation; kind: 'port' | 'assignment' }
export interface SignalConnections { signal: string; connections: Connection[]; references: Array<{ text: string; location: SourceLocation }> }
export interface HierarchyNode { label: string; entity: string; location: SourceLocation; definition?: SourceLocation; file?: string; children: HierarchyNode[]; unresolved?: boolean; cycle?: boolean }
export interface DashboardData {
  file: string; uri: string; architecture: string; architectures: Array<{ id: string; label: string }>;
  signals: DesignSymbol[]; selectedSignal: string; connections: SignalConnections; fsms: StateMachine[]; hierarchy: HierarchyNode[];
  notice?: string;
}
export interface DashboardViews { connections: boolean; fsm: boolean; hierarchy: boolean; signals: boolean }
interface Token { value: string; lower: string; start: number; end: number }
const architectureCache = new Map<string, { text: string; value: Architecture[] }>();
const entityCache = new Map<string, { text: string; value: Architecture[] }>();
const portCache = new Map<string, { text: string; value: Map<string, DesignSymbol[]> }>();
const lineCache = new Map<string, { text: string; starts: number[] }>();
const tokenCache = new WeakMap<Architecture, Token[]>();
const assignmentCache = new WeakMap<Architecture, Assignment[]>();
const fsmCache = new WeakMap<Architecture, { signature: string; machines: StateMachine[] }>();

const compact = (value: string) => value.replace(/\s+/g, ' ').trim();
const names = (text: string) => [...maskVhdl(text).matchAll(/[a-z][a-z0-9_]*/gi)].map(match => match[0].toLowerCase());
const includesName = (text: string, name: string) => names(text).includes(name.toLowerCase());

function location(file: SourceFile, offset: number): SourceLocation {
  let cached = lineCache.get(file.uri);
  if (cached?.text !== file.text) {
    const starts = [0];
    for (let i = 0; i < file.text.length; i++) if (file.text.charCodeAt(i) === 10) starts.push(i + 1);
    if (lineCache.size >= 8) lineCache.clear();
    cached = { text: file.text, starts }; lineCache.set(file.uri, cached);
  }
  let low = 0, high = cached.starts.length;
  while (low + 1 < high) { const mid = (low + high) >>> 1; if (cached.starts[mid] <= offset) low = mid; else high = mid; }
  return { uri: file.uri, line: low, character: offset - cached.starts[low] };
}

function tokens(text: string, offset = 0): Token[] {
  return [...maskVhdl(text, false).matchAll(/"(?:""|[^"])*"|'[^']'|[a-z][a-z0-9_]*|\d[\d_]*(?:#[\da-f_.]+#)?|<=|:=|=>|\/=|>=|[()|;:,=<>+\-*/]/gi)]
    .map(match => ({ value: match[0], lower: match[0].toLowerCase(), start: (match.index ?? 0) + offset, end: (match.index ?? 0) + offset + match[0].length }));
}

function architectureTokens(file: SourceFile, architecture: Architecture): Token[] {
  let result = tokenCache.get(architecture);
  if (!result) { result = tokens(file.text.slice(architecture.start, architecture.end), architecture.start); tokenCache.set(architecture, result); }
  return result;
}

function designUnitEnd(clean: string, from: number, boundary: number, kind: string, name: string): number {
  const body = clean.slice(from, boundary);
  const closing = new RegExp('\\bend(?:\\s+(?:' + kind + '(?:\\s+' + name + ')?|' + name + '))?\\s*;', 'gi');
  const last = [...body.matchAll(closing)].at(-1);
  if (!last) return boundary;
  const end = last.index! + last[0].length;
  return /^(?:\s*(?:library|use|context)\s+[^;]+;)*\s*$/i.test(body.slice(end)) ? from + end : boundary;
}

function nextToken(items: Token[], start: number, value: string, end = items.length): number {
  for (let i = start; i < end; i++) if (items[i].lower === value) return i;
  return -1;
}

function enumTypes(file: SourceFile): EnumType[] {
  const clean = maskVhdl(file.text);
  return [...clean.matchAll(/\btype\s+([a-z][\w]*)\s+is\s*\(([^)]+)\)\s*;/gi)]
    .map(match => ({ name: match[1], states: match[2].split(',').map(value => value.trim()).filter(value => /^[a-z][\w]*$/i.test(value)), location: location(file, match.index ?? 0) }))
    .filter(type => type.states.length > 0);
}

/** Read public VHDL package constants so active-file analysis can resolve their values. */
export function packageConstants(file: SourceFile): PackageConstant[] {
  const clean = maskVhdl(file.text, false);
  const constants: PackageConstant[] = [];
  for (const match of clean.matchAll(/\bconstant\s+([a-z][\w]*(?:\s*,\s*[a-z][\w]*)*)\s*:\s*([^;:=]+?)\s*:=\s*([^;]+);/gi)) {
    const names = [...match[1].matchAll(/[a-z][\w]*/gi)];
    for (const item of names) {
      const offset = (match.index ?? 0) + (item.index ?? 0);
      constants.push({ name: item[0], type: compact(match[2]), value: compact(match[3]), uri: file.uri, file: file.name, location: location(file, offset) });
    }
  }
  return constants;
}

export function entityPorts(file: SourceFile): Map<string, DesignSymbol[]> {
  const cached = portCache.get(file.uri);
  if (cached?.text === file.text) return cached.value;
  const clean = maskVhdl(file.text);
  const result = new Map<string, DesignSymbol[]>();
  const source = maskVhdl(file.text, false);
  const components = [...clean.matchAll(/\bcomponent\s+([a-z]\w*)(?:\s+is)?(?=\s+(?:port|generic|end)\b)/gi)]
    .map(match => ({ name: match[1], headerEnd: match.index! + match[0].length }));
  const entities = designHeaders(clean).filter(unit => unit.kind === 'entity');
  // An actual entity interface takes precedence over a component of the same name.
  for (const unit of [...components, ...entities]) {
    const fields: DesignSymbol[] = [];
    result.set(unit.name.toLowerCase(), fields);
    let start = unit.headerEnd;
    const generic = /\s*generic\s*\(/iy; generic.lastIndex = start;
    if (generic.test(clean)) {
      const end = matchingParen(clean, generic.lastIndex - 1);
      if (end < 0) continue;
      const separator = /\s*;\s*/y; separator.lastIndex = end + 1;
      if (!separator.test(clean)) continue;
      start = separator.lastIndex;
    }
    const port = /\s*port\s*\(/iy; port.lastIndex = start;
    if (!port.test(clean)) continue;
    const open = port.lastIndex - 1;
    const close = matchingParen(clean, open);
    if (close < 0) continue;
    for (const part of splitTopLevel(clean.slice(open + 1, close), ';', source.slice(open + 1, close))) {
      const declaration = /^((?:signal\s+)?)([a-z]\w*(?:\s*,\s*[a-z]\w*)*)\s*:\s*(?:(inout|out|in|buffer|linkage)\b\s*)?([\s\S]+)$/i.exec(part.text);
      if (!declaration) continue;
      const [rawType, rawValue] = declaration[4].split(/:=(.*)/s, 2);
      const type = compact(rawType);
      const value = rawValue && compact(rawValue);
      const firstName = open + 1 + part.offset + declaration[1].length;
      for (const item of declaration[2].matchAll(/[a-z][\w]*/gi)) {
        fields.push({ name: item[0], kind: 'port', direction: declaration[3]?.toLowerCase() ?? 'in', type, value: value || undefined, typeName: names(type)[0] ?? '', location: location(file, firstName + (item.index ?? 0)) });
      }
    }
  }
  if (portCache.size >= 8) portCache.clear();
  portCache.set(file.uri, { text: file.text, value: result });
  return result;
}

export function parseArchitectures(file: SourceFile): Architecture[] {
  const cached = architectureCache.get(file.uri);
  if (cached?.text === file.text) return cached.value;
  const clean = maskVhdl(file.text);
  const headers = designHeaders(clean);
  const ports = entityPorts(file);
  const source = maskVhdl(file.text, false);
  const entities = new Set(headers.filter(header => header.kind === 'entity').map(header => header.name.toLowerCase()));
  const result = headers.flatMap((header, i): Architecture[] => {
    if (header.kind !== 'architecture' || !header.entity) return [];
    const { start, name, entity } = header;
    const end = designUnitEnd(clean, header.headerEnd, headers[i + 1]?.start ?? clean.length, 'architecture', name);
    const body = clean.slice(start, end);
    const signals: DesignSymbol[] = entities.has(entity.toLowerCase()) ? [...(ports.get(entity.toLowerCase()) ?? [])] : [];
    for (const match of body.matchAll(/\b(signal|variable|constant)\s+([a-z][\w]*(?:\s*,\s*[a-z][\w]*)*)\s*:\s*([^;:=]+)(?:\s*:=\s*[^;]*)?;/gi)) {
      const type = compact(match[3]);
      const namesStart = match[0].indexOf(match[2]);
      const statementStart = start + (match.index ?? 0);
      const rawStatement = source.slice(statementStart, statementStart + match[0].length);
      const marker = match[0].indexOf(':=');
      const rawValue = marker < 0 ? undefined : rawStatement.slice(rawStatement.indexOf(':=') + 2, rawStatement.lastIndexOf(';'));
      const initialValue = rawValue?.replace(/[\r\n]/g, ' ').replace(/[ \t]+/g, ' ').trim();
      for (const value of match[2].matchAll(/[a-z][\w]*/gi)) {
        signals.push({ name: value[0], kind: match[1].toLowerCase() as DesignSymbol['kind'], type, value: initialValue || undefined, typeName: names(type)[0] ?? '', location: location(file, start + (match.index ?? 0) + namesStart + (value.index ?? 0)) });
      }
    }
    const instances: Instance[] = [];
    const candidates = /\b([a-z]\w*)\s*:\s*(?:(entity)\s+(?:[a-z]\w*\s*\.\s*)?([a-z]\w*)(?:\s*\(\s*([a-z]\w*)\s*\))?|(component\s+)?([a-z]\w*))(?!\w)/gi;
    for (const match of body.matchAll(candidates)) {
      let at = (match.index ?? 0) + match[0].length;
      const genericMap = /\s*generic\s+map\s*\(/iy; genericMap.lastIndex = at;
      const hasGenerics = genericMap.test(body);
      if (hasGenerics) {
        const close = matchingParen(body, genericMap.lastIndex - 1);
        if (close < 0) continue;
        at = close + 1;
      }
      const portMap = /\s*port\s+map\s*\(/iy; portMap.lastIndex = at;
      let associations: PortAssociation[] = [];
      if (portMap.test(body)) {
        const open = portMap.lastIndex - 1, close = matchingParen(body, open);
        if (close < 0) continue;
        const position = start + open + 1;
        associations = splitTopLevel(body.slice(open + 1, close), ',', source.slice(position, start + close)).map((part, order) => {
          const syntax = clean.slice(position + part.offset, position + part.offset + part.text.length);
          let depth = 0, arrow = -1;
          for (let i = 0; i < syntax.length; i++) {
            if (syntax[i] === '(') depth++;
            else if (syntax[i] === ')') depth--;
            else if (depth === 0 && syntax.slice(i, i + 2) === '=>') { arrow = i; break; }
          }
          return { formal: arrow < 0 ? '#' + order : compact(part.text.slice(0, arrow)), actual: compact(part.text.slice(arrow < 0 ? 0 : arrow + 2)), location: location(file, position + part.offset) };
        });
        at = close + 1;
      } else if (!hasGenerics && !match[2] && !match[5] && !ports.has(match[6].toLowerCase())) continue;
      const endStatement = /\s*;/y; endStatement.lastIndex = at;
      if (!endStatement.test(body)) continue;
      instances.push({ label: match[1], entity: match[3] ?? match[6], architecture: match[4], associations, location: location(file, start + (match.index ?? 0)) });
    }
    return [{ id: (entity + '.' + name).toLowerCase(), name, entity, start, end, location: location(file, header.nameStart), signals: [...new Map(signals.map(signal => [signal.name.toLowerCase(), signal])).values()], instances }];
  });
  if (architectureCache.size >= 8) architectureCache.clear();
  architectureCache.set(file.uri, { text: file.text, value: result });
  return result;
}

export function entityUnits(file: SourceFile): Architecture[] {
  const cached = entityCache.get(file.uri);
  if (cached?.text === file.text) return cached.value;
  const clean = maskVhdl(file.text);
  const headers = designHeaders(clean);
  const ports = entityPorts(file);
  const value = headers.flatMap((header, i): Architecture[] => header.kind !== 'entity' ? [] : [{
    id: header.name.toLowerCase() + '.', name: '', entity: header.name, start: header.start,
    end: designUnitEnd(clean, header.headerEnd, headers[i + 1]?.start ?? clean.length, 'entity', header.name), location: location(file, header.nameStart),
    signals: ports.get(header.name.toLowerCase()) ?? [], instances: []
  }]);
  if (entityCache.size >= 8) entityCache.clear();
  entityCache.set(file.uri, { text: file.text, value });
  return value;
}

export function designUnits(file: SourceFile): Architecture[] {
  const architectures = parseArchitectures(file);
  const implemented = new Set(architectures.map(unit => unit.entity.toLowerCase()));
  return [...architectures, ...entityUnits(file).filter(unit => !implemented.has(unit.entity.toLowerCase()))];
}

function assignments(file: SourceFile, architecture: Architecture): Assignment[] {
  const cached = assignmentCache.get(architecture);
  if (cached) return cached;
  const items = architectureTokens(file, architecture);
  const result: Assignment[] = [];
  for (let i = 1; i < items.length; i++) {
    if (items[i].value !== '<=' && items[i].value !== ':=') continue;
    let left = i - 1;
    if (items[left].value === ')') {
      let depth = 1;
      while (left > 0 && depth > 0) { left--; if (items[left].value === ')') depth++; else if (items[left].value === '(') depth--; }
      left--;
    }
    if (left < 0 || !/^[a-z][\w]*$/i.test(items[left].value)) continue;
    const before = items[left - 1]?.lower;
    if (before && ![';', 'then', 'else', 'begin', 'loop', '=>', ':'].includes(before)) continue;
    if (items[i].value === ':=' && before === ':') continue;
    const end = nextToken(items, i + 1, ';');
    if (end < 0) continue;
    const rhs = compact(file.text.slice(items[i].end, items[end].start));
    result.push({ lhs: items[left].value, rhs, rhsNames: names(rhs), offset: items[left].start, end: items[end].end, location: location(file, items[left].start) });
    i = end;
  }
  assignmentCache.set(architecture, result);
  return result;
}

export function buildDashboard(files: SourceFile[], activeUri: string, requestedArchitecture = '', requestedSignal = '', cursorOffset = 0, views: Partial<DashboardViews> = {}, resolvedPorts: DesignSymbol[] = []): DashboardData {
  const file = files.find(value => value.uri === activeUri);
  const empty: DashboardData = { file: file?.name ?? '', uri: activeUri, architecture: '', architectures: [], signals: [], selectedSignal: '', connections: { signal: '', connections: [], references: [] }, fsms: [], hierarchy: [] };
  if (!file) return { ...empty, notice: 'Ouvre un fichier VHDL pour explorer son design.' };
  const architectures = designUnits(file);
  const contains = (unit: Architecture) => cursorOffset >= unit.start && cursorOffset < unit.end;
  const entityAtCursor = entityUnits(file).find(contains)?.entity.toLowerCase();
  const selectedArchitecture = architectures.find(value => value.id === requestedArchitecture.toLowerCase()) ?? architectures.find(contains)
    ?? architectures.find(value => value.entity.toLowerCase() === entityAtCursor) ?? architectures[0];
  if (!selectedArchitecture) return { ...empty, notice: 'Aucune architecture reconnue dans ce fichier. Ouvre le fichier contenant architecture … of … is.' };
  const current = { ...selectedArchitecture, signals: [...selectedArchitecture.signals] };
  // Interface definitions may live in another file. Scope signal matching to this architecture only.
  const interfaces = new Map<string, DesignSymbol[]>();
  for (const source of files) for (const [name, ports] of entityPorts(source)) if (!interfaces.has(name)) interfaces.set(name, ports);
  if (!current.signals.some(signal => signal.kind === 'port')) current.signals.unshift(...(resolvedPorts.length ? resolvedPorts : interfaces.get(current.entity.toLowerCase()) ?? []));
  const selected = current.signals.find(signal => signal.name.toLowerCase() === requestedSignal.toLowerCase()) ?? current.signals[0];
  const signal = selected?.name ?? '';
  const writes = current.name && (views.connections !== false || views.fsm !== false) ? assignments(file, selectedArchitecture) : [];
  const connections: Connection[] = [];
  if (views.connections !== false) for (const instance of current.instances) {
    const ports = interfaces.get(instance.entity.toLowerCase()) ?? [];
    for (const association of instance.associations) {
      if (!signal || !includesName(association.actual, signal)) continue;
      const port = association.formal.startsWith('#') ? ports[Number(association.formal.slice(1))] : ports.find(value => value.name.toLowerCase() === association.formal.toLowerCase().split('(')[0].trim());
      const portName = `${instance.label}.${port?.name ?? association.formal}`;
      const output = port?.direction === 'out' || port?.direction === 'buffer';
      connections.push({ from: output ? portName : signal, to: output ? signal : portName, bidirectional: port?.direction === 'inout', detail: `${instance.entity} · ${port?.direction ?? 'sens inconnu'} · ${association.actual}`, location: association.location, kind: 'port' });
    }
  }
  if (views.connections !== false) for (const write of writes) {
    if (!signal) break;
    if (write.lhs.toLowerCase() === signal.toLowerCase()) connections.push({ from: write.rhs, to: signal, detail: `${write.lhs} <= ${write.rhs}`, location: write.location, kind: 'assignment' });
    else if (write.rhsNames.includes(signal.toLowerCase())) connections.push({ from: signal, to: write.lhs, detail: `${write.lhs} <= ${write.rhs}`, location: write.location, kind: 'assignment' });
  }
  const references: SignalConnections['references'] = [];
  const seenLines = new Set<number>();
  const sourceLines = file.text.split(/\r?\n/);
  if (signal && views.connections !== false) for (const token of architectureTokens(file, selectedArchitecture)) {
    if (token.lower !== signal.toLowerCase()) continue;
    const at = location(file, token.start);
    if (seenLines.has(at.line)) continue;
    seenLines.add(at.line); references.push({ text: sourceLines[at.line].trim(), location: at });
  }
  const allArchitectures = views.hierarchy !== false ? files.flatMap(source => designUnits(source).map(architecture => ({ source, architecture }))) : [];
  let remaining = 180;
  const descend = (instance: Instance, visited: Set<string>, depth: number): HierarchyNode => {
    const matches = allArchitectures.filter(value => value.architecture.entity.toLowerCase() === instance.entity.toLowerCase());
    const target = matches.find(value => value.architecture.name && (!instance.architecture || value.architecture.name.toLowerCase() === instance.architecture.toLowerCase()))
      ?? matches.find(value => !value.architecture.name);
    const key = target ? `${target.source.uri}:${target.architecture.id}` : instance.entity.toLowerCase();
    const cycle = visited.has(key);
    const children = target && !cycle && depth < 5 && remaining-- > 0 ? target.architecture.instances.map(child => descend(child, new Set([...visited, key]), depth + 1)) : [];
    return { label: instance.label, entity: instance.entity, location: instance.location, children, cycle, unresolved: !target };
  };
  const externalFiles = files.filter(source => source.uri !== file.uri);
  const enums = views.fsm !== false ? [...enumTypes(file), ...externalFiles.flatMap(enumTypes)] : [];
  const constants = views.fsm !== false ? externalFiles.flatMap(packageConstants) : [];
  let machines: StateMachine[] = [];
  if (current.name && views.fsm !== false) {
    const signature = JSON.stringify([enums, constants, current.signals]);
    const cached = fsmCache.get(selectedArchitecture);
    if (cached?.signature === signature) machines = cached.machines;
    else {
      machines = detectStateMachines(file, current, enums, architectureTokens(file, selectedArchitecture), offset => location(file, offset), constants);
      fsmCache.set(selectedArchitecture, { signature, machines });
    }
  }
  return {
    ...empty, architecture: current.id, architectures: architectures.map(value => ({ id: value.id, label: `${value.entity} · ${value.name || 'entité'}` })),
    signals: current.signals, selectedSignal: signal, connections: { signal, connections, references },
    fsms: machines,
    hierarchy: views.hierarchy !== false ? current.instances.map(instance => descend(instance, new Set([`${file.uri}:${current.id}`]), 0)) : []
  };
}
