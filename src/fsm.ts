import type { Architecture, SourceFile, SourceLocation, StateMachine } from './design';
import { maskVhdl } from './vhdlSyntax';

interface Token { value: string; lower: string; start: number; end: number }
export interface Enumeration { name: string; states: string[]; location: SourceLocation }
export interface ExternalConstant { name: string; value: string }
type Statement = { kind: 'write'; target: string; rhs: string; at: number }
  | { kind: 'if'; branches: Array<{ condition: string; body: Statement[] }>; otherwise: Statement[]; at: number }
  | { kind: 'case'; selector: string; arms: Array<{ choices: string[]; body: Statement[]; at: number }>; at: number }
  | { kind: 'block'; body: Statement[]; at: number };
const compact = (value: string) => value.replace(/\s+/g, ' ').trim();
const unparen = (value: string): string => {
  let result = value.trim();
  while (result.startsWith('(') && result.endsWith(')')) {
    let depth = 0, whole = true;
    for (let i = 0; i < result.length - 1; i++) { if (result[i] === '(') depth++; if (result[i] === ')' && --depth === 0) { whole = false; break; } }
    if (!whole) break; result = result.slice(1, -1).trim();
  }
  return result;
};

/** Parse control statements once. Separate output-decode processes never replace a machine. */
export function detectStateMachines(file: SourceFile, architecture: Architecture, enums: Enumeration[], items: Token[], locate: (offset: number) => SourceLocation, externalConstants: ExternalConstant[] = []): StateMachine[] {
  const clean = maskVhdl(file.text, false);
  const expression = (a: number, b: number) => compact(clean.slice(items[a]?.start ?? architecture.end, items[b]?.start ?? architecture.end));
  let cursor = 0;
  const seek = (value: string) => { while (cursor < items.length && items[cursor].lower !== value) cursor++; return cursor < items.length; };
  const close = () => { seek(';'); cursor++; };
  const block = (stops: string[] = []): Statement[] => {
    const result: Statement[] = [];
    while (cursor < items.length && !stops.includes(items[cursor].lower)) {
      const token = items[cursor];
      if (token.lower === 'process') {
        cursor++; if (!seek('begin')) break; cursor++;
        result.push({ kind: 'block', at: token.start, body: block(['end']) }); close(); continue;
      }
      if (token.lower === 'if') {
        const branches: Array<{ condition: string; body: Statement[] }> = [];
        do {
          const start = ++cursor;
          if (!seek('then')) break;
          const condition = expression(start, cursor); cursor++;
          branches.push({ condition, body: block(['elsif', 'else', 'end']) });
        } while (items[cursor]?.lower === 'elsif');
        let otherwise: Statement[] = [];
        if (items[cursor]?.lower === 'else') { cursor++; otherwise = block(['end']); }
        result.push({ kind: 'if', branches, otherwise, at: token.start }); close(); continue;
      }
      if (token.lower === 'case') {
        const start = ++cursor; if (!seek('is')) break;
        const selector = expression(start, cursor); cursor++;
        const arms: Array<{ choices: string[]; body: Statement[]; at: number }> = [];
        while (cursor < items.length && items[cursor].lower !== 'end') {
          if (items[cursor].lower !== 'when') { cursor++; continue; }
          const at = items[cursor++].start, from = cursor;
          if (!seek('=>')) break;
          const choices = expression(from, cursor).split('|').map(value => value.trim()); cursor++;
          arms.push({ choices, at, body: block(['when', 'end']) });
        }
        result.push({ kind: 'case', selector, arms, at: token.start }); close(); continue;
      }
      // A loop is traversed conservatively once. It is reported if it writes a state.
      if (['for', 'while', 'loop'].includes(token.lower)) {
        if (!seek('loop')) break; cursor++;
        result.push({ kind: 'block', at: token.start, body: block(['end']) }); close(); continue;
      }
      if (token.lower === 'with') {
        const start = ++cursor; if (!seek('select')) break;
        const selector = expression(start, cursor); cursor++;
        const target = items[cursor]?.lower; cursor++;
        if (!['<=', ':='].includes(items[cursor]?.value)) continue;
        cursor++;
        const arms: Array<{ choices: string[]; body: Statement[]; at: number }> = [];
        while (cursor < items.length && items[cursor].value !== ';') {
          const rhs = cursor; if (!seek('when')) break;
          const value = expression(rhs, cursor), choice = ++cursor;
          while (cursor < items.length && ![',', ';'].includes(items[cursor].value)) cursor++;
          arms.push({ choices: expression(choice, cursor).split('|').map(value => value.trim()), at: token.start, body: [{ kind: 'write', target, rhs: value, at: token.start }] });
          if (items[cursor]?.value === ',') cursor++;
        }
        result.push({ kind: 'case', selector, arms, at: token.start }); cursor++; continue;
      }
      if (/^[a-z][\w]*$/i.test(token.value) && ['<=', ':='].includes(items[cursor + 1]?.value)) {
        cursor += 2; const start = cursor; if (!seek(';')) break;
        result.push({ kind: 'write', target: token.lower, rhs: expression(start, cursor), at: token.start }); cursor++; continue;
      }
      cursor++;
    }
    return result;
  };
  const statements = block();
  const writes: Extract<Statement, { kind: 'write' }>[] = [];
  const cases: Extract<Statement, { kind: 'case' }>[] = [];
  const collect = (body: Statement[]) => { for (const statement of body) {
    if (statement.kind === 'write') writes.push(statement);
    else if (statement.kind === 'case') { cases.push(statement); statement.arms.forEach(arm => collect(arm.body)); }
    else if (statement.kind === 'if') { statement.branches.forEach(branch => collect(branch.body)); collect(statement.otherwise); }
    else collect(statement.body);
  } };
  collect(statements);
  const constants = new Map<string, string>(externalConstants.map(constant => [constant.name.toLowerCase(), unparen(compact(constant.value)).toLowerCase()]));
  for (const match of clean.slice(architecture.start, architecture.end).matchAll(/\bconstant\s+([a-z][\w]*)\s*:\s*[^;]+?:=\s*([^;]+);/gi)) constants.set(match[1].toLowerCase(), unparen(compact(match[2])).toLowerCase());
  const selector = (value: string) => unparen(value).toLowerCase();
  const candidates = architecture.signals.filter(signal => signal.kind !== 'constant' && (enums.some(type => type.name.toLowerCase() === signal.typeName.toLowerCase()) || /state|fsm|etat/i.test(signal.name) || cases.some(statement => selector(statement.selector) === signal.name.toLowerCase())));
  const groups: Set<string>[] = [];
  for (const signal of candidates) {
    const name = signal.name.toLowerCase(); if (groups.some(group => group.has(name))) continue;
    const group = new Set([name]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const write of writes) {
        const rhs = selector(write.rhs);
        if (!candidates.some(value => value.name.toLowerCase() === write.target) || !candidates.some(value => value.name.toLowerCase() === rhs)) continue;
        if (group.has(write.target) !== group.has(rhs)) { group.add(write.target); group.add(rhs); changed = true; }
      }
    }
    groups.push(group);
  }
  const machines: StateMachine[] = [];
  for (const group of groups) {
    const stateSignal = candidates.find(signal => group.has(signal.name.toLowerCase()) && cases.some(statement => selector(statement.selector) === signal.name.toLowerCase())) ?? candidates.find(signal => group.has(signal.name.toLowerCase()))!;
    const type = enums.find(type => type.name.toLowerCase() === stateSignal.typeName.toLowerCase());
    const states = new Map<string, { name: string; location: SourceLocation; reset: boolean }>();
    const canonical = (value: string) => {
      let normalized = selector(value).replace(/^(?:transport|inertial)\s+/, '');
      if (constants.has(normalized)) normalized = constants.get(normalized)!;
      return normalized;
    };
    const add = (name: string, at: SourceLocation) => {
      const key = canonical(name);
      if (!states.has(key)) states.set(key, { name: name.trim(), location: at, reset: false });
    };
    if (type) type.states.forEach(name => add(name, type.location));
    else for (const statement of cases.filter(value => group.has(selector(value.selector)))) for (const arm of statement.arms) for (const name of arm.choices) {
      if (name.toLowerCase() !== 'others' && (/^(?:[a-z][\w]*|\d[\d_]*|"[01xzuwhl-]+"|'[01xzuwhl-]')$/i.test(name))) add(name, locate(arm.at));
    }
    if (!states.size) for (const write of writes.filter(value => group.has(value.target))) {
      const name = unparen(write.rhs);
      if (constants.has(name.toLowerCase()) || /^(?:\d[\d_]*|"[01xzuwhl-]+"|'[01xzuwhl-]')$/i.test(name)) add(name, locate(write.at));
    }
    if (states.size < 2 && !type) continue;
    const warnings = new Set<string>();
    const machine: StateMachine = { id: stateSignal.name.toLowerCase(), name: `${stateSignal.name} · ${type?.name ?? stateSignal.type}`, signal: stateSignal.name, states: [...states.values()], transitions: [], warnings: [] };
    // Split Boolean operators only at the outer level; unknown inputs remain symbolic.
    const known = (condition: string, source: string): boolean | undefined => {
      const value = unparen(condition), lower = value.toLowerCase();
      if (/^(?:rising_edge|falling_edge)\s*\(/i.test(value) || /\w+'event\s+and\b/i.test(value)) return true;
      for (const operator of ['or', 'and']) {
        let depth = 0;
        const parts: string[] = []; let start = 0;
        const lexical = [...maskVhdl(value).matchAll(/\(|\)|\b(?:or|and)\b/gi)];
        for (const token of lexical) { if (token[0] === '(') depth++; else if (token[0] === ')') depth--; else if (!depth && token[0].toLowerCase() === operator) { parts.push(value.slice(start, token.index)); start = token.index! + token[0].length; } }
        if (parts.length) {
          parts.push(value.slice(start)); const values = parts.map(part => known(part, source));
          return operator === 'and' ? values.includes(false) ? false : values.every(v => v === true) ? true : undefined : values.includes(true) ? true : values.every(v => v === false) ? false : undefined;
        }
      }
      if (lower.startsWith('not ')) { const result = known(value.slice(4), source); return result === undefined ? undefined : !result; }
      const comparison = /^([a-z][\w]*)\s*(=|\/=)\s*(.+)$/i.exec(value);
      if (comparison && group.has(comparison[1].toLowerCase()) && states.has(canonical(comparison[3]))) return comparison[2] === '=' ? source === canonical(comparison[3]) : source !== canonical(comparison[3]);
      if ([...value.matchAll(/[a-z][\w]*/gi)].some(match => group.has(match[0].toLowerCase()))) warnings.add(`Condition d’état à confirmer : ${value}.`);
      return lower === 'true' ? true : lower === 'false' ? false : undefined;
    };
    interface Path { value: string; conditions: string[]; assigned: boolean; at: number; reset: boolean; deferred?: boolean; unresolved?: boolean }
    const negate = (condition: string) => `non (${condition})`;
    const branchPath = (path: Path, condition: string, isReset = false): Path => ({ ...path, conditions: [...path.conditions, condition], reset: path.reset || isReset });
    const resetBranch = (condition: string, body: Statement[]): boolean => {
      const resetSignal = [...condition.matchAll(/[a-z][\w]*/gi)].some(match => {
        const name = match[0].toLowerCase();
        return !states.has(canonical(name)) && !group.has(name) && architecture.signals.some(signal => signal.name.toLowerCase() === name)
          && /(?:^|_)(?:resetn?|rstn?)(?:_|$)|^(?:a|n)?(?:reset|rst)n?$/i.test(name);
      });
      const relevantBody = body.filter(statement => relevant([statement]));
      return resetSignal && relevantBody.length > 0 && relevantBody.every(statement => statement.kind === 'write' && states.has(canonical(statement.rhs)));
    };
    const conditionalWrite = (rhs: string, path: Path, target: string, at: number, source: string): Path[] => {
      const lexical = [...maskVhdl(rhs, false).matchAll(/"(?:""|[^"])*"|'[^']'|\(|\)|\bwhen\b|\belse\b/gi)];
      let depth = 0, when = -1, otherwise = -1;
      for (const token of lexical) {
        if (token[0] === '(') depth++; else if (token[0] === ')') depth--;
        else if (!depth && token[0].toLowerCase() === 'when' && when < 0) when = token.index!;
        else if (!depth && token[0].toLowerCase() === 'else' && when >= 0) { otherwise = token.index!; break; }
      }
      if (when >= 0 && otherwise > when) {
        const condition = compact(rhs.slice(when + 4, otherwise)), result = known(condition, source);
        return [...(result !== false ? conditionalWrite(rhs.slice(0, when), branchPath(path, condition), target, at, source) : []), ...(result !== true ? conditionalWrite(rhs.slice(otherwise + 4), branchPath(path, negate(condition)), target, at, source) : [])];
      }
      const value = canonical(rhs);
      if (states.has(value)) return [{ ...path, value, assigned: true, deferred: false, unresolved: false, at }];
      if (group.has(selector(rhs))) return [{ ...path, value: selector(rhs) === stateSignal.name.toLowerCase() ? source : path.value, assigned: true, deferred: selector(rhs) !== stateSignal.name.toLowerCase(), at }];
      warnings.add(`Affectation d’état non résolue : ${rhs}.`); return [{ ...path, unresolved: true }];
    };
    const execute = (body: Statement[], initial: Path[], source: string): Path[] => {
      let paths = initial;
      for (const statement of body) {
        if (!relevant([statement])) continue;
        const next: Path[] = [];
        for (const path of paths) {
          if (statement.kind === 'write') { next.push(...(group.has(statement.target) ? conditionalWrite(statement.rhs, path, statement.target, statement.at, source) : [path])); }
          else if (statement.kind === 'block') {
            if (/^(?:for|while|loop)\b/i.test(clean.slice(statement.at))) warnings.add('Boucle affectant l’état : analyse partielle, sans déroulement des itérations.');
            next.push(...execute(statement.body, [path], source));
          }
          else if (statement.kind === 'if') {
            let remaining: Path[] = [path];
            for (const arm of statement.branches) {
              const pending: Path[] = [];
              for (const candidate of remaining) {
                const result = known(arm.condition, source);
                if (result !== false) next.push(...execute(arm.body, [branchPath(candidate, arm.condition, resetBranch(arm.condition, arm.body))], source));
                if (result !== true) pending.push(branchPath(candidate, negate(arm.condition)));
              }
              remaining = pending;
            }
            next.push(...execute(statement.otherwise, remaining, source));
          } else {
            const ownState = group.has(selector(statement.selector));
            if (!ownState && [...statement.selector.matchAll(/[a-z][\w]*/gi)].some(match => group.has(match[0].toLowerCase()))) warnings.add(`Sélecteur d’état à confirmer : ${statement.selector}.`);
            const explicit = statement.arms.flatMap(arm => arm.choices.filter(name => name.toLowerCase() !== 'others').map(canonical));
            for (const arm of statement.arms) {
              const other = arm.choices.some(name => name.toLowerCase() === 'others');
              if (ownState && !(other ? !explicit.includes(source) : arm.choices.some(name => canonical(name) === source))) continue;
              const condition = other ? `autres valeurs de ${statement.selector}` : `${statement.selector} = ${arm.choices.join(' ou ')}`;
              if (ownState) {
                const node = states.get(source)!; if (node.location === type?.location) node.location = locate(arm.at);
                next.push(...execute(arm.body, [path], source));
              } else next.push(...execute(arm.body, [branchPath(path, condition)], source));
            }
          }
        }
        // Output-only branches leave the same state and must not multiply FSM paths.
        paths = [...new Map(next.map(path => [`${path.value}:${path.assigned}:${path.reset}:${path.deferred}:${path.unresolved}:${path.conditions.join(';')}`, path])).values()];
        if (paths.length > 256) { warnings.add('Plus de 256 chemins par état : exploration partielle des branches.'); paths = paths.slice(0, 256); }
      }
      return paths;
    };
    const relevant = (body: Statement[]): boolean => body.some(statement => statement.kind === 'write' ? group.has(statement.target) : statement.kind === 'if' ? statement.branches.some(arm => relevant(arm.body)) || relevant(statement.otherwise) : statement.kind === 'case' ? statement.arms.some(arm => relevant(arm.body)) : relevant(statement.body));
    const stateWrites = (body: Statement[]): boolean => body.some(statement => statement.kind === 'write' ? group.has(statement.target) && !group.has(selector(statement.rhs)) : statement.kind === 'if' ? statement.branches.some(arm => stateWrites(arm.body)) || stateWrites(statement.otherwise) : statement.kind === 'case' ? statement.arms.some(arm => stateWrites(arm.body)) : stateWrites(statement.body));
    // Each process is evaluated separately; sequential assignments retain VHDL priority.
    const processes = statements.filter(statement => statement.kind === 'block').map(statement => ({ body: statement.body, at: statement.at }));
    const concurrent = statements.filter(statement => statement.kind !== 'block'); if (concurrent.length) processes.push({ body: concurrent, at: architecture.start });
    for (const process of processes) {
      if (!stateWrites(process.body)) continue;
      for (const source of states.keys()) for (const path of execute(process.body, [{ value: source, conditions: [], assigned: false, at: process.at, reset: false }], source)) {
        if (path.deferred || path.unresolved) continue;
        if (path.reset) { if (path.assigned) states.get(path.value)!.reset = true; continue; }
        machine.transitions.push({ from: states.get(source)!.name, to: states.get(path.value)!.name, condition: path.conditions.join(' et ') || (path.assigned ? 'sans condition' : 'maintien implicite'), location: locate(path.at) });
      }
    }
    machine.transitions = [...new Map(machine.transitions.map(edge => [`${edge.from}:${edge.to}:${edge.condition}`, edge])).values()];
    machine.warnings = [...warnings];
    if (machine.transitions.length || type && writes.some(write => group.has(write.target))) machines.push(machine);
  }
  return machines;
}
