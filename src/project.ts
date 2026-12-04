import * as vscode from 'vscode';
import { Architecture, buildDashboard, DesignSymbol, entityPorts, entityUnits, HierarchyNode, Instance, packageConstants, PackageConstant, parseArchitectures, SourceFile, SourceLocation } from './design';
import { designHeaders, maskVhdl } from './vhdlSyntax';
import { sourcePaths, TraceNode, TraceEdge, TracePath, wireSource } from './trace';
import { isTestbenchName, ProjectSelection } from './projectScope';

interface FileRecord { uri: vscode.Uri; entities: Set<string>; references: Set<string> }
interface Unit { file: SourceFile; architecture: Architecture; ports: DesignSymbol[] }
export interface ProjectData {
  uri: string; architecture: string; signal: string; root: string; nodes: TraceNode[]; edges: TraceEdge[];
  paths: TracePath[]; parents: HierarchyNode[]; children: HierarchyNode[]; notices: string[]; fileCount: number; sourceUris: string[];
}
const identifiers = (text: string) => [...maskVhdl(text).matchAll(/[a-z][\w]*/gi)].map(match => match[0].toLowerCase());
const cancelled = (token: vscode.CancellationToken) => { if (token.isCancellationRequested) throw new vscode.CancellationError(); };
const sourceOrder = (a: FileRecord, b: FileRecord) => Number(/\.gen|\.cache|\.runs|\.sim|ipshared|netlist/i.test(a.uri.toString())) - Number(/\.gen|\.cache|\.runs|\.sim|ipshared|netlist/i.test(b.uri.toString())) || a.uri.toString().localeCompare(b.uri.toString());

function catalogueRecord(uri: vscode.Uri, text: string): FileRecord {
  const clean = maskVhdl(text);
  const entities = new Set(designHeaders(clean).flatMap(unit => unit.kind === 'entity' ? [unit.name.toLowerCase()] : unit.kind === 'architecture' ? [unit.entity!.toLowerCase()] : []));
  const references = new Set([...clean.matchAll(/\b[a-z]\w*\s*:\s*(?:entity\s+(?:[a-z]\w*\s*\.\s*)?([a-z]\w*)|(?:component\s+)?([a-z]\w*))/gi)].map(match => (match[1] ?? match[2]).toLowerCase()));
  return { uri, entities, references };
}

/** Catalogue used by the Connections view. It never opens documents or computes FSMs. */
export class ProjectIndex {
  private files: readonly vscode.Uri[] = [];
  private sharedFileUris = new Set<string>();
  private sharedConstants = new Map<string, PackageConstant>();
  private includeTestbench = false;
  private allowedFiles = new Set<string>();
  private scopeKey = '';
  private records?: FileRecord[];
  private readonly partialRecords = new Map<string, FileRecord>();
  private readonly units = new Map<string, Unit[]>();
  private readonly parentCache = new Map<string, Array<{ unit: Unit; instance: Instance }>>();
  private readonly interfaces = new Map<string, Map<string, { file: SourceFile; entity: Architecture }>>();
  private source?: SourceFile;
  private scanned = 0;
  private readonly failures = new Set<string>();

  invalidate(): void { this.records = undefined; this.partialRecords.clear(); this.units.clear(); this.parentCache.clear(); this.interfaces.clear(); this.failures.clear(); this.sharedConstants.clear(); }

  setScope(selection: ProjectSelection): void {
    if (selection.key === this.scopeKey) return;
    this.invalidate();
    this.scopeKey = selection.key;
    this.files = selection.files;
    this.sharedFileUris = new Set(selection.sharedFiles.map(uri => uri.toString()));
    this.includeTestbench = selection.includeTestbench;
    this.allowedFiles = new Set(selection.files.map(uri => uri.toString()));
  }

  private async discover(token: vscode.CancellationToken, progress: (message: string) => void): Promise<void> {
    if (this.records) return;
    const files = this.files;
    const records: FileRecord[] = [];
    for (let start = 0; start < files.length; start += 8) {
      cancelled(token);
      await Promise.all(files.slice(start, start + 8).map(async uri => {
        try {
          const cached = this.partialRecords.get(uri.toString());
          if (cached) { records.push(cached); return; }
          const openDocument = vscode.workspace.textDocuments.find(document => document.uri.toString() === uri.toString());
          const text = uri.toString() === this.source?.uri ? this.source.text : openDocument?.getText() ?? Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8');
          cancelled(token);
          if (this.sharedFileUris.has(uri.toString())) {
            const file = { uri: uri.toString(), name: vscode.workspace.asRelativePath(uri), text };
            for (const constant of packageConstants(file)) if (!this.sharedConstants.has(constant.name.toLowerCase())) this.sharedConstants.set(constant.name.toLowerCase(), constant);
          }
          const record = catalogueRecord(uri, text);
          this.partialRecords.set(uri.toString(), record); records.push(record);
        } catch (error) { cancelled(token); this.failures.add(vscode.workspace.asRelativePath(uri)); }
      }));
      progress(`Catalogue VHDL : ${Math.min(start + 8, files.length)} / ${files.length} fichiers`);
      await new Promise<void>(resolve => setImmediate(resolve));
    }
    cancelled(token); this.records = records; this.scanned = files.length;
  }

  private async fileUnits(uri: vscode.Uri, token: vscode.CancellationToken): Promise<Unit[]> {
    cancelled(token);
    const key = uri.toString(), cached = this.units.get(key);
    if (key !== this.source?.uri && !this.allowedFiles.has(key)) return [];
    if (cached) return cached;
    try {
      const openDocument = vscode.workspace.textDocuments.find(document => document.uri.toString() === key);
      const file = key === this.source?.uri ? this.source : { uri: key, name: vscode.workspace.asRelativePath(uri), text: openDocument?.getText() ?? Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8') };
      cancelled(token);
      const entities = entityUnits(file);
      for (const entity of entities) {
        const name = entity.entity.toLowerCase();
        if (key !== this.source?.uri && (!this.allowedFiles.has(key) || (!this.includeTestbench && isTestbenchName(name)))) continue;
        if (!this.interfaces.has(name)) this.interfaces.set(name, new Map());
        this.interfaces.get(name)!.set(key, { file, entity });
      }
      const result = [...parseArchitectures(file), ...entities].filter(architecture => key === this.source?.uri || this.includeTestbench || !isTestbenchName(architecture.entity))
        .map(architecture => ({ file, architecture, ports: architecture.signals.filter(symbol => symbol.kind === 'port') }));
      this.units.set(key, result); return result;
    } catch (error) { cancelled(token); this.failures.add(vscode.workspace.asRelativePath(uri)); return []; }
  }

  private async definitions(entity: string, architecture: string | undefined, token: vscode.CancellationToken): Promise<Unit[]> {
    if (!this.includeTestbench && isTestbenchName(entity)) return [];
    const result: Unit[] = [], interfacesOnly: Unit[] = [];
    const candidates = (this.records ?? []).filter(record => record.entities.has(entity.toLowerCase())).sort(sourceOrder);
    if (this.source && this.allowedFiles.has(this.source.uri) && !candidates.some(record => record.uri.toString() === this.source!.uri)) candidates.unshift({ uri: vscode.Uri.parse(this.source.uri), entities: new Set(), references: new Set() });
    for (const record of candidates) for (const unit of await this.fileUnits(record.uri, token)) {
      if (unit.architecture.entity.toLowerCase() !== entity.toLowerCase()) continue;
      if (!unit.architecture.name) interfacesOnly.push(unit);
      else if (!architecture || unit.architecture.name.toLowerCase() === architecture.toLowerCase()) result.push(unit);
    }
    for (const unit of result) if (!unit.ports.length) {
      const interfaces = [...(this.interfaces.get(entity.toLowerCase())?.values() ?? [])];
      if (interfaces.length === 1) {
        unit.ports = interfaces[0].entity.signals;
        unit.architecture = { ...unit.architecture, signals: [...unit.ports, ...unit.architecture.signals] };
      }
    }
    return result.length ? result : interfacesOnly;
  }

  private async parents(entity: string, token: vscode.CancellationToken): Promise<Array<{ unit: Unit; instance: Instance }>> {
    const key = entity.toLowerCase(), cached = this.parentCache.get(key); if (cached) return cached;
    const result: Array<{ unit: Unit; instance: Instance }> = [];
    const candidates = (this.records ?? []).filter(record => record.references.has(key)).sort(sourceOrder);
    if (this.source && this.allowedFiles.has(this.source.uri) && !candidates.some(record => record.uri.toString() === this.source!.uri)) candidates.push({ uri: vscode.Uri.parse(this.source.uri), entities: new Set(), references: new Set() });
    for (const record of candidates) for (const unit of await this.fileUnits(record.uri, token)) {
      if (!this.includeTestbench && isTestbenchName(unit.architecture.entity)) continue;
      for (const instance of unit.architecture.instances) if (instance.entity.toLowerCase() === key) result.push({ unit, instance });
    }
    for (const parent of new Map(result.map(value => [`${value.unit.file.uri}:${value.unit.architecture.id}`, value.unit])).values()) if (!parent.ports.length) await this.definitions(parent.architecture.entity, parent.architecture.name, token);
    this.parentCache.set(key, result); return result;
  }

  private setSource(source: SourceFile): void {
    if (this.source?.uri !== source.uri || this.source.text !== source.text) {
      this.units.delete(source.uri); if (this.source) this.units.delete(this.source.uri);
      this.partialRecords.delete(source.uri);
      for (const interfaces of this.interfaces.values()) interfaces.delete(source.uri);
      this.parentCache.clear();
      // The current editor buffer supersedes catalogue hints for this file.
      if (this.records && this.allowedFiles.has(source.uri)) {
        this.records = [...this.records.filter(record => record.uri.toString() !== source.uri), catalogueRecord(vscode.Uri.parse(source.uri), source.text)];
      }
    }
    this.source = source;
  }

  async resolvePorts(source: SourceFile, architectureId: string, token: vscode.CancellationToken, progress: (message: string) => void): Promise<DesignSymbol[]> {
    this.setSource(source);
    await this.discover(token, progress);
    const units = await this.fileUnits(vscode.Uri.parse(source.uri), token);
    const root = units.find(unit => unit.architecture.id === architectureId);
    if (!root) return [];
    const definitions = await this.definitions(root.architecture.entity, root.architecture.name, token);
    return (definitions.find(unit => unit.file.uri === source.uri) ?? root).ports;
  }

  async inspect(source: SourceFile, architectureId: string, signalName: string, includeGenerated: boolean, token: vscode.CancellationToken, progress: (message: string) => void, includeHierarchy = true): Promise<ProjectData> {
    this.setSource(source);
    await this.discover(token, progress); cancelled(token);
    const notices = new Set<string>();
    if (!vscode.workspace.workspaceFolders?.length) notices.add('Ouvre le dossier du projet dans VS Code pour retrouver les fichiers parents et enfants.');
    if (!includeGenerated) notices.add('Dossiers Vivado générés exclus. Coche « Inclure les fichiers générés » pour les rechercher aussi.');
    let root = (await this.fileUnits(vscode.Uri.parse(source.uri), token)).find(unit => unit.architecture.id === architectureId);
    const data: ProjectData = { uri: source.uri, architecture: architectureId, signal: signalName, root: '', nodes: [], edges: [], paths: [], parents: [], children: [], notices: [], fileCount: this.scanned, sourceUris: [] };
    if (!root) return { ...data, notices: ['Architecture active introuvable.'] };
    const definitions = await this.definitions(root.architecture.entity, root.architecture.name || undefined, token);
    root = definitions.find(unit => unit.file.uri === source.uri && unit.architecture.name)
      ?? (!root.architecture.name && definitions.length === 1 ? definitions[0] : root);
    const loaded = new Set<string>([source.uri, root.file.uri]);
    let hierarchyBudget = 180;
    const descendants = async (unit: Unit, path: Set<string>, depth: number): Promise<HierarchyNode[]> => {
      const nodes: HierarchyNode[] = [];
      for (const instance of unit.architecture.instances) {
        cancelled(token);
        if (--hierarchyBudget < 0) { notices.add('Hiérarchie limitée à 180 instances. Ouvre une sous-instance pour poursuivre.'); break; }
        const targets = await this.definitions(instance.entity, instance.architecture, token);
        if (!targets.length) nodes.push({ label: instance.label, entity: instance.entity, location: instance.location, children: [], unresolved: true });
        for (const target of targets) {
          loaded.add(target.file.uri);
          const key = `${target.file.uri}:${target.architecture.id}`, cycle = path.has(key);
          if (targets.length > 1) notices.add(`Plusieurs définitions de ${instance.entity} : chaque candidat est affiché avec son fichier.`);
          const interfaces = this.interfaces.get(target.architecture.entity.toLowerCase());
          const definition = interfaces?.get(target.file.uri) ?? (interfaces?.size === 1 ? interfaces.values().next().value : undefined);
          if (definition) loaded.add(definition.file.uri);
          nodes.push({ label: instance.label, entity: instance.entity, location: instance.location,
            definition: definition?.entity.location ?? target.architecture.location, file: definition?.file.name ?? target.file.name,
            cycle, children: !cycle && depth < 4 ? await descendants(target, new Set([...path, key]), depth + 1) : [] });
          if (depth >= 4 && target.architecture.instances.length) notices.add('Hiérarchie arrêtée à cinq niveaux. Clique sur une entité pour continuer.');
        }
      }
      return nodes;
    };
    progress('Résolution des parents et des instances…');
    if (includeHierarchy) data.children = await descendants(root, new Set([`${source.uri}:${root.architecture.id}`]), 0);
    for (const { unit, instance } of await this.parents(root.architecture.entity, token)) {
      if (instance.architecture && root.architecture.name && instance.architecture.toLowerCase() !== root.architecture.name.toLowerCase()) continue;
      loaded.add(unit.file.uri);
      data.parents.push({ label: `${unit.architecture.entity}.${instance.label}`, entity: unit.architecture.entity, location: instance.location, definition: unit.architecture.location, file: unit.file.name, children: [] });
    }
    if (data.parents.length > 1) notices.add('Plusieurs instanciations : les chemins possibles sont affichés avec leur instance et leur fichier.');
    const nodes = new Map<string, TraceNode>(), edges = new Map<string, TraceEdge>();
    interface Binding { parent: Unit; instance: Instance; child: string }
    interface Pending { unit: Unit; signal: string; depth: number; bindings: Binding[] }
    const queue: Pending[] = [];
    const unitKey = (unit: Unit) => `${unit.file.uri}#${unit.architecture.id}`;
    const nodeFor = (unit: Unit, name: string, bindings: Binding[] = []): TraceNode => {
      const context = bindings.map(binding => `${unitKey(binding.parent)}:${binding.instance.label}:${binding.instance.location.line}`).join('/');
      const key = `${unitKey(unit)}#${name.toLowerCase()}#${context}`;
      let node = nodes.get(key);
      if (!node) {
        const symbol = unit.architecture.signals.find(value => value.name.toLowerCase() === name.toLowerCase());
        node = { id: key, label: `${unit.architecture.entity}.${symbol?.name ?? name}`, file: unit.file.name, architecture: unit.architecture.id, signal: symbol?.name ?? name, location: symbol?.location ?? unit.architecture.location, direction: symbol?.direction };
        if (symbol?.kind === 'constant') { node.sourceKind = 'constant'; node.boundary = true; }
        nodes.set(key, node); loaded.add(unit.file.uri);
      }
      return node;
    };
    const addEdge = (from: TraceNode, to: TraceNode, label: string, at: SourceLocation, uncertain = false) => {
      edges.set(`${from.id}>${to.id}:${at.uri}:${at.line}:${at.character}`, { from: from.id, to: to.id, label, location: at, uncertain });
    };
    const enqueue = (unit: Unit, signal: string, depth: number, bindings: Binding[]) => { nodeFor(unit, signal, bindings); queue.push({ unit, signal, depth, bindings }); };
    const expressionSource = (unit: Unit, expression: string, at: SourceLocation, kind: TraceNode['sourceKind'], context = ''): TraceNode => {
      const id = `${unitKey(unit)}#source:${at.line}:${at.character}:${context}`;
      let node = nodes.get(id);
      if (!node) {
        node = { id, label: kind === 'generator' ? `${unit.architecture.entity} · génération` : expression.toLowerCase() === 'open' ? 'Port non raccordé' : expression, file: unit.file.name, architecture: unit.architecture.id, signal: expression, location: at, boundary: true, sourceKind: kind, detail: expression };
        nodes.set(id, node); loaded.add(unit.file.uri);
      }
      return node;
    };
    const packageConstantSource = (name: string): TraceNode | undefined => {
      const constant = this.sharedConstants.get(name.toLowerCase());
      if (!constant) return undefined;
      const id = `${constant.uri}#package-constant:${constant.name.toLowerCase()}`;
      let node = nodes.get(id);
      if (!node) {
        node = { id, label: `${constant.name} · constante`, file: constant.file, architecture: 'commons/package', signal: constant.name, location: constant.location, boundary: true, sourceKind: 'constant', detail: `${constant.name} := ${constant.value}` };
        nodes.set(id, node);
      }
      loaded.add(constant.uri);
      return node;
    };
    if (signalName) { const selected = nodeFor(root, signalName); selected.active = true; data.root = selected.id; enqueue(root, signalName, 0, []); }
    const visited = new Set<string>();
    const processCache = new Map<string, Array<{ first: number; last: number; label: string; location: SourceLocation }>>();
    const writer = (unit: Unit, at: SourceLocation) => {
      let processes = processCache.get(unit.file.uri);
      if (!processes) {
        const clean = maskVhdl(unit.file.text);
        processes = [...clean.matchAll(/\b(?:([a-z][\w]*)\s*:\s*)?process\b[\s\S]*?\bend\s+process(?:\s+[a-z][\w]*)?\s*;/gi)].map(match => {
          const prefix = clean.slice(0, match.index), first = prefix.split('\n').length - 1;
          return { first, last: first + match[0].split('\n').length - 1, label: match[1] ?? 'process', location: { uri: unit.file.uri, line: first, character: (match.index ?? 0) - (prefix.lastIndexOf('\n') + 1) } };
        }); processCache.set(unit.file.uri, processes);
      }
      return processes.find(process => at.line >= process.first && at.line <= process.last);
    };
    while (queue.length && nodes.size < 180) {
      cancelled(token);
      const current = queue.shift()!, node = nodeFor(current.unit, current.signal, current.bindings);
      if (visited.has(node.id) || node.sourceKind === 'constant') continue;
      visited.add(node.id);
      if (current.depth >= 32) { notices.add('Origine recherchée sur 32 étapes. Ouvre le dernier maillon pour poursuivre.'); node.sourceKind = 'unresolved'; continue; }
      progress(`Origine de ${signalName} : ${nodes.size} maillons examinés`);
      const interfaces = [...(this.interfaces.get(current.unit.architecture.entity.toLowerCase())?.values() ?? [])];
      const localFiles = interfaces.length === 1 && interfaces[0].file.uri !== current.unit.file.uri ? [current.unit.file, interfaces[0].file] : [current.unit.file];
      const local = buildDashboard(localFiles, current.unit.file.uri, current.unit.architecture.id, current.signal, 0, { connections: true, fsm: false, hierarchy: false, signals: false });
      // Follow only assignments that DRIVE this net. Computations are a source
      // in their own right; their control inputs and their consumers are not wires.
      for (const edge of local.connections.connections.filter(edge => edge.kind === 'assignment' && edge.to.toLowerCase() === current.signal.toLowerCase())) {
        const alias = wireSource(edge.from);
        if (alias && alias !== current.signal.toLowerCase() && current.unit.architecture.signals.some(symbol => symbol.name.toLowerCase() === alias)) {
          const peer = nodeFor(current.unit, alias, current.bindings);
          addEdge(peer, node, edge.detail, edge.location); enqueue(current.unit, alias, current.depth + 1, current.bindings);
        } else if (alias !== current.signal.toLowerCase()) {
          const constant = alias ? packageConstantSource(alias) : undefined;
          if (constant) addEdge(constant, node, edge.detail, edge.location);
          else {
            const process = writer(current.unit, edge.location), at = process?.location ?? edge.location;
            const peer = expressionSource(current.unit, edge.detail, at, 'generator', node.id);
            peer.label = `${current.unit.architecture.entity}.${process?.label ?? current.signal}`;
            if (!peer.detail?.includes(edge.detail)) peer.detail = [peer.detail, edge.detail].filter(Boolean).join('\n');
            addEdge(peer, node, `Génération de ${current.signal} · ${process?.label ?? edge.detail}`, at);
          }
        }
      }
      // An input port is driven by its parent's actual. When descending into a
      // driver instance, remember that occurrence instead of joining every user
      // of the same entity elsewhere in the project.
      const port = current.unit.ports.find(value => value.name.toLowerCase() === current.signal.toLowerCase());
      if (port && !['out', 'buffer'].includes(port.direction ?? '')) {
        const binding = current.bindings.at(-1);
        const bound = binding?.child === unitKey(current.unit);
        const callers = (bound ? [{ unit: binding!.parent, instance: binding!.instance }] : await this.parents(current.unit.architecture.entity, token))
          .filter(({ instance }) => !instance.architecture || !current.unit.architecture.name || instance.architecture.toLowerCase() === current.unit.architecture.name.toLowerCase());
        let found = false;
        for (const { unit, instance } of callers) {
          if (nodes.size >= 180) break;
          const order = current.unit.ports.indexOf(port);
          for (const association of instance.associations.filter(value => value.formal === `#${order}` || value.formal.toLowerCase().split('(')[0].trim() === port.name.toLowerCase())) {
            found = true;
            const parentBindings = bound ? current.bindings.slice(0, -1) : [];
            const alias = wireSource(association.actual);
            const actual = alias && unit.architecture.signals.find(symbol => symbol.name.toLowerCase() === alias);
            const label = `${instance.label}.${port.name} ← ${association.actual}`;
            if (actual) {
              const peer = nodeFor(unit, actual.name, parentBindings);
              addEdge(peer, node, label, association.location, port.direction !== 'in'); enqueue(unit, actual.name, current.depth + 1, parentBindings);
            } else {
              const packageConstant = alias ? packageConstantSource(alias) : undefined;
              if (packageConstant) {
                addEdge(packageConstant, node, label, association.location, port.direction !== 'in');
                continue;
              }
              const literal = /^(?:'[^']'|[boxd]?"[\w_\s-]+"|\d[\d_]*)$/i.test(association.actual);
              const computation = !alias && identifiers(association.actual).some(name => unit.architecture.signals.some(symbol => symbol.name.toLowerCase() === name));
              const kind = literal ? 'constant' : computation ? 'generator' : 'unresolved';
              const peer = expressionSource(unit, association.actual, association.location, kind, node.id);
              addEdge(peer, node, label, association.location, kind === 'unresolved' || port.direction !== 'in');
            }
          }
        }
        if (!found && port.direction === 'in') {
          node.boundary = true;
          // A missing association in a known parent is an unresolved connection,
          // rather than proof that this input is the source of the signal.
          node.sourceKind = callers.length ? 'unresolved' : 'input';
          node.detail = callers.length
            ? `Le raccordement de ${node.label} n’a pas été reconnu dans les instanciations parentes.`
            : `Aucun parent retrouvé pour ${node.label} dans les dossiers cochés. Le générateur amont peut se trouver hors de ce périmètre.`;
        }
      }
      if (port?.direction === 'in') { await new Promise<void>(resolve => setImmediate(resolve)); continue; }
      // A local net may be driven by a CHILD OUTPUT. Input ports on the same
      // clock net are consumers and must never be included in this route.
      for (const instance of current.unit.architecture.instances) {
        if (nodes.size >= 180) break;
        for (const association of instance.associations.filter(value => wireSource(value.actual) === current.signal.toLowerCase())) {
          const targets = await this.definitions(instance.entity, instance.architecture, token);
          if (!targets.length) {
            const component = entityPorts(current.unit.file).get(instance.entity.toLowerCase()) ?? [];
            const formal = association.formal.startsWith('#') ? component[Number(association.formal.slice(1))] : component.find(port => port.name.toLowerCase() === association.formal.toLowerCase().split('(')[0].trim());
            if (formal?.direction === 'in') continue;
            const knownOutput = formal?.direction === 'out' || formal?.direction === 'buffer';
            if (!knownOutput) { notices.add(`Interface de ${instance.entity} non résolue : ce bloc n’est pas identifié comme source de ${current.signal}.`); continue; }
            const peer = expressionSource(current.unit, `${instance.label}.${formal?.name ?? association.formal}`, association.location, knownOutput ? 'generator' : 'unresolved', `${node.id}:${instance.label}`);
            peer.label = `${instance.label}.${formal?.name ?? association.formal}`;
            addEdge(peer, node, `${peer.label} → ${association.actual}`, association.location, !knownOutput);
            if (!knownOutput) notices.add(`Sens de ${instance.label}.${association.formal} inconnu : origine à confirmer.`);
            continue;
          }
          if (targets.length > 1) notices.add(`Plusieurs définitions de ${instance.entity} : choisis un trajet dans « Origine ».`);
          for (const target of targets) {
            const formal = association.formal.startsWith('#') ? target.ports[Number(association.formal.slice(1))] : target.ports.find(port => port.name.toLowerCase() === association.formal.toLowerCase().split('(')[0].trim());
            if (formal?.direction === 'in') continue;
            if (!formal) {
              notices.add(`Port ${instance.label}.${association.formal} non résolu : origine à confirmer.`); continue;
            }
            const bindings = [...current.bindings, { parent: current.unit, instance, child: unitKey(target) }];
            const peer = nodeFor(target, formal.name, bindings);
            addEdge(peer, node, `${instance.label}.${formal.name} → ${association.actual}`, association.location, !['out', 'buffer'].includes(formal.direction ?? ''));
            enqueue(target, formal.name, current.depth + 1, bindings);
          }
        }
      }
      await new Promise<void>(resolve => setImmediate(resolve));
    }
    if (queue.length || nodes.size >= 180) notices.add('Origines limitées à 180 maillons. Ouvre une étape pour poursuivre depuis ce point.');
    if (this.failures.size) notices.add(`${this.failures.size} fichier(s) illisible(s) : ${[...this.failures].slice(0, 4).join(', ')}.`);
    const destinations = new Set([...edges.values()].map(edge => edge.to));
    for (const node of nodes.values()) {
      if (!destinations.has(node.id)) { node.boundary = true; node.sourceKind ??= 'unresolved'; }
      loaded.add(node.location.uri);
    }
    edges.forEach(edge => loaded.add(edge.location.uri));
    data.nodes = [...nodes.values()]; data.edges = [...edges.values()];
    const routes = sourcePaths(data.root, data.nodes, data.edges);
    data.paths = routes.paths;
    if (routes.limited) notices.add('64 trajets maximum sont proposés. Affine le contexte en ouvrant une instanciation.');
    data.notices = [...notices]; data.sourceUris = [...loaded]; return data;
  }
}
