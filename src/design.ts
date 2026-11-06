import { maskVhdl, matchingParen, splitTopLevel } from './vhdlSyntax';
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
const portCache = new Map<string, { text: string; value: Map<string, DesignSymbol[]> }>();
const lineCache = new Map<string, { text: string; starts: number[] }>();
const tokenCache = new WeakMap<Architecture, Token[]>();
const assignmentCache = new WeakMap<Architecture, Assignment[]>();
const fsmCache = new WeakMap<Architecture, { signature: string; machines: StateMachine[] }>();

const id = '[a-z][a-z0-9_]*';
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
  const units: RegExpMatchArray[] = [...clean.matchAll(/\b(entity|component)\s+([a-z][\w]*)(?:\s+is)?\s*(?=generic\b|port\b|end\b)/gi)];
  // Also accept an entity with declarations between its header and interface.
  for (const match of clean.matchAll(/\bentity\s+([a-z][\w]*)\s+is\b/gi)) {
    if (!units.some(unit => unit.index === match.index)) {
      const unit = [match[0], 'entity', match[1]] as unknown as RegExpMatchArray;
      unit.index = match.index;
      units.push(unit);
    }
  }
  for (const match of units) {
    const start = (match.index ?? 0) + match[0].length;
    const ending = /\bend\s+(?:entity|component)\b|\bend\s*;|\barchitecture\s+\w+\s+of\b/gi;
    ending.lastIndex = start;
    const boundary = ending.exec(clean)?.index ?? clean.length;
    const port = /\bport\s*\(/gi; port.lastIndex = match.index ?? 0;
    const portMatch = port.exec(clean);
    if (!portMatch || portMatch.index >= boundary) { result.set(match[2].toLowerCase(), []); continue; }
    const open = clean.indexOf('(', portMatch.index);
    const close = matchingParen(clean, open);
    if (close < 0 || close > boundary) continue;
    const fields: DesignSymbol[] = [];
    for (const part of splitTopLevel(clean.slice(open + 1, close), ';')) {
      const raw = maskVhdl(file.text.slice(open + 1 + part.offset, open + 1 + part.offset + part.text.length), false);
      const declaration = /^(?:signal\s+)?([a-z][\w]*(?:\s*,\s*[a-z][\w]*)*)\s*:\s*(?:(inout|out|in|buffer|linkage)\b\s*)?(.+)$/i.exec(raw);
      if (!declaration) continue;
      const [rawType, rawValue] = declaration[3].split(/:=/, 2);
      const type = compact(rawType);
      const value = rawValue?.replace(/[\r\n]/g, ' ').replace(/[ \t]+/g, ' ').trim();
      for (const item of declaration[1].matchAll(/[a-z][\w]*/gi)) {
        fields.push({ name: item[0], kind: 'port', direction: declaration[2]?.toLowerCase() ?? 'in', type, value: value || undefined, typeName: names(type)[0] ?? '', location: location(file, open + 1 + part.offset + (item.index ?? 0)) });
      }
    }
    result.set(match[2].toLowerCase(), fields);
  }
  if (portCache.size >= 8) portCache.clear();
  portCache.set(file.uri, { text: file.text, value: result });
  return result;
}

export function parseArchitectures(file: SourceFile): Architecture[] {
  const cached = architectureCache.get(file.uri);
  if (cached?.text === file.text) return cached.value;
  const clean = maskVhdl(file.text);
  const headers = [...clean.matchAll(/\barchitecture\s+([a-z][\w]*)\s+of\s+([a-z][\w]*)\s+is\b/gi)];
  const ports = entityPorts(file);
  const result = headers.map((header, i) => {
    const start = header.index ?? 0;
    let end = headers[i + 1]?.index ?? clean.length;
    const ending = new RegExp(`\\bend\\s+(?:architecture(?:\\s+${header[1]})?|${header[1]})\\s*;`, 'ig');
    ending.lastIndex = start + header[0].length;
    const closing = ending.exec(clean);
    if (closing && closing.index < end) end = closing.index + closing[0].length;
    const body = clean.slice(start, end);
    const source = maskVhdl(file.text, false);
    const signals: DesignSymbol[] = [...(ports.get(header[2].toLowerCase()) ?? [])];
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
    const candidates = /\b([a-z][\w]*)\s*:\s*(?:entity\s+(?:[a-z][\w]*\s*\.\s*)?([a-z][\w]*)(?:\s*\(\s*([a-z][\w]*)\s*\))?|(?:component\s+)?([a-z][\w]*))(?![a-z0-9_])/gi;
    for (const match of body.matchAll(candidates)) {
      const at = (match.index ?? 0) + match[0].length;
      const statementEnd = body.indexOf(';', at);
      if (statementEnd < 0) continue;
      const portMap = /\bport\s+map\s*\(/i.exec(body.slice(at, statementEnd));
      if (!portMap) continue;
      const open = at + portMap.index + portMap[0].lastIndexOf('(');
      const close = matchingParen(body, open);
      if (close < 0 || close > statementEnd) continue;
      const associations = splitTopLevel(body.slice(open + 1, close), ',').map((part, order) => {
        const named = /^(.*?)\s*=>\s*([\s\S]+)$/.exec(part.text);
        return { formal: named ? compact(named[1]) : `#${order}`, actual: compact(file.text.slice(start + open + 1 + part.offset, start + open + 1 + part.offset + part.text.length).split('=>').slice(named ? 1 : 0).join('=>')), location: location(file, start + open + 1 + part.offset) };
      });
      instances.push({ label: match[1], entity: match[2] ?? match[4], architecture: match[3], associations, location: location(file, start + (match.index ?? 0)) });
    }
    return { id: `${header[2]}.${header[1]}`.toLowerCase(), name: header[1], entity: header[2], start, end, location: location(file, start), signals: [...new Map(signals.map(signal => [signal.name.toLowerCase(), signal])).values()], instances };
  });
  if (architectureCache.size >= 8) architectureCache.clear();
  architectureCache.set(file.uri, { text: file.text, value: result });
  return result;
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

export function buildDashboard(files: SourceFile[], activeUri: string, requestedArchitecture = '', requestedSignal = '', cursorOffset = 0, views: Partial<DashboardViews> = {}): DashboardData {
  const file = files.find(value => value.uri === activeUri);
  const empty: DashboardData = { file: file?.name ?? '', uri: activeUri, architecture: '', architectures: [], signals: [], selectedSignal: '', connections: { signal: '', connections: [], references: [] }, fsms: [], hierarchy: [] };
  if (!file) return { ...empty, notice: 'Ouvre un fichier VHDL pour explorer son design.' };
  const architectures = parseArchitectures(file);
  const selectedArchitecture = architectures.find(value => value.id === requestedArchitecture) ?? architectures.find(value => cursorOffset >= value.start && cursorOffset < value.end) ?? architectures[0];
  if (!selectedArchitecture) return { ...empty, notice: 'Aucune architecture reconnue dans ce fichier. Ouvre le fichier contenant architecture … of … is.' };
  const current = { ...selectedArchitecture, signals: [...selectedArchitecture.signals] };
  // Interface definitions may live in another file. Scope signal matching to this architecture only.
  const interfaces = new Map<string, DesignSymbol[]>();
  for (const source of files) for (const [name, ports] of entityPorts(source)) if (!interfaces.has(name)) interfaces.set(name, ports);
  if (!current.signals.some(signal => signal.kind === 'port')) current.signals.unshift(...(interfaces.get(current.entity.toLowerCase()) ?? []));
  const selected = current.signals.find(signal => signal.name.toLowerCase() === requestedSignal.toLowerCase()) ?? current.signals[0];
  const signal = selected?.name ?? '';
  const writes = views.connections !== false || views.fsm !== false ? assignments(file, selectedArchitecture) : [];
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
  const allArchitectures = views.hierarchy !== false ? files.flatMap(source => parseArchitectures(source).map(architecture => ({ source, architecture }))) : [];
  let remaining = 180;
  const descend = (instance: Instance, visited: Set<string>, depth: number): HierarchyNode => {
    const target = allArchitectures.find(value => value.architecture.entity.toLowerCase() === instance.entity.toLowerCase() && (!instance.architecture || value.architecture.name.toLowerCase() === instance.architecture.toLowerCase()));
    const key = target ? `${target.source.uri}:${target.architecture.id}` : instance.entity.toLowerCase();
    const cycle = visited.has(key);
    const children = target && !cycle && depth < 5 && remaining-- > 0 ? target.architecture.instances.map(child => descend(child, new Set([...visited, key]), depth + 1)) : [];
    return { label: instance.label, entity: instance.entity, location: instance.location, children, cycle, unresolved: !target };
  };
  const externalFiles = files.filter(source => source.uri !== file.uri);
  const enums = views.fsm !== false ? [...enumTypes(file), ...externalFiles.flatMap(enumTypes)] : [];
  const constants = views.fsm !== false ? externalFiles.flatMap(packageConstants) : [];
  let machines: StateMachine[] = [];
  if (views.fsm !== false) {
    const signature = JSON.stringify([enums, constants, current.signals]);
    const cached = fsmCache.get(selectedArchitecture);
    if (cached?.signature === signature) machines = cached.machines;
    else {
      machines = detectStateMachines(file, current, enums, architectureTokens(file, selectedArchitecture), offset => location(file, offset), constants);
      fsmCache.set(selectedArchitecture, { signature, machines });
    }
  }
  return {
    ...empty, architecture: current.id, architectures: architectures.map(value => ({ id: value.id, label: `${value.entity} · ${value.name}` })),
    signals: current.signals, selectedSignal: signal, connections: { signal, connections, references },
    fsms: machines,
    hierarchy: views.hierarchy !== false ? current.instances.map(instance => descend(instance, new Set([`${file.uri}:${current.id}`]), 0)) : []
  };
}
