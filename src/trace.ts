import type { SourceLocation } from './design';

export interface TraceNode {
  id: string; label: string; file: string; architecture: string; signal: string; location: SourceLocation;
  direction?: string; active?: boolean; boundary?: boolean;
  sourceKind?: 'input' | 'generator' | 'constant' | 'unresolved'; detail?: string;
}
export interface TraceEdge { from: string; to: string; label: string; location: SourceLocation; uncertain?: boolean }
export interface TracePath { id: string; label: string; nodes: string[]; edges: number[]; complete: boolean }

/** Enumerate source-to-target routes, never the other consumers of a shared net. */
export function sourcePaths(root: string, nodes: TraceNode[], edges: TraceEdge[], limit = 64): { paths: TracePath[]; limited: boolean } {
  const byId = new Map(nodes.map(node => [node.id, node]));
  const incoming = new Map<string, number[]>();
  edges.forEach((edge, index) => { if (!incoming.has(edge.to)) incoming.set(edge.to, []); incoming.get(edge.to)!.push(index); });
  const paths: TracePath[] = [];
  let limited = false;
  const append = (ids: string[], links: number[], complete: boolean) => {
    if (paths.length >= limit) { limited = true; return; }
    const ordered = [...ids].reverse(), orderedLinks = [...links].reverse();
    const first = byId.get(ordered[0]);
    const context = orderedLinks.length ? edges[orderedLinks.at(-1)!].label : first?.file;
    paths.push({ id: `${ordered.join('>')}@${orderedLinks.map(index => { const at = edges[index].location; return `${at.uri}:${at.line}:${at.character}`; }).join('>')}`, label: `${first?.label ?? 'Origine inconnue'} · ${first?.file ?? ''} · ${context ?? ''}`, nodes: ordered, edges: orderedLinks, complete });
  };
  const visit = (id: string, ids: string[], links: number[], seen: Set<string>) => {
    if (paths.length >= limit) { limited = true; return; }
    const previous = incoming.get(id) ?? [];
    if (!previous.length) { const kind = byId.get(id)?.sourceKind; append(ids, links, Boolean(kind && kind !== 'unresolved') && !links.some(index => edges[index].uncertain)); return; }
    if (ids.length >= 33) { append(ids, links, false); limited = true; return; }
    for (const index of previous) {
      const edge = edges[index];
      if (seen.has(edge.from)) { append(ids, links, false); continue; }
      visit(edge.from, [...ids, edge.from], [...links, index], new Set([...seen, edge.from]));
      if (paths.length >= limit) { if (index !== previous.at(-1)) limited = true; break; }
    }
  };
  if (byId.has(root)) visit(root, [root], [], new Set([root]));
  const priority = (path: TracePath) => /(?:\.gen|\.cache|\.runs|\.sim|ipshared|netlist)/i.test(path.nodes.map(id => byId.get(id)?.file).join('/')) ? 1 : 0;
  paths.sort((a, b) => priority(a) - priority(b) || a.label.localeCompare(b.label));
  return { paths, limited };
}

/** Only a wire or a type conversion is followed through. Logic is its own driver. */
export function wireSource(expression: string): string | undefined {
  let value = expression.trim();
  for (let depth = 0; depth < 4; depth++) {
    const conversion = /^(?:std_logic|std_ulogic|std_logic_vector|unsigned|signed)\s*\(([\s\S]*)\)$/i.exec(value);
    if (conversion) { value = conversion[1].trim(); continue; }
    const wrapped = /^\(\s*([a-z][\w]*)\s*\)$/i.exec(value); if (wrapped) value = wrapped[1];
    break;
  }
  return /^([a-z][\w]*)(?:\s*\(\s*(?:[a-z][\w]*|\d+)(?:\s+(?:downto|to)\s+(?:[a-z][\w]*|\d+))?\s*\))?$/i.exec(value)?.[1].toLowerCase();
}
