import * as vscode from 'vscode';
import { entityUnits } from './design';
import { designHeaders, maskVhdl as maskCommentsAndStrings } from './vhdlSyntax';
export { maskCommentsAndStrings };

export type HdlLanguage = 'vhdl';
export type NamingScope = 'signal' | 'port' | 'constant' | 'variable' | 'parameter' | 'designUnit' | 'type' | 'function' | 'class';

export interface HdlDeclaration {
  name: string;
  scope: NamingScope;
  kind: vscode.SymbolKind;
  offset: number;
  endOffset: number;
}

export function languageForDocument(document: vscode.TextDocument): HdlLanguage | undefined {
  const extension = document.uri.path.split('.').pop()?.toLowerCase();
  if (extension === 'vhd' || extension === 'vhdl' || document.languageId.toLowerCase().includes('vhdl')) return 'vhdl';
  return undefined;
}

export function collectDeclarations(source: string, uri = ''): HdlDeclaration[] {
  const clean = maskCommentsAndStrings(source);
  const declarations: HdlDeclaration[] = [];
  const seen = new Set<string>();
  const add = (name: string, scope: NamingScope, kind: vscode.SymbolKind, offset: number, endOffset = offset + name.length) => {
    const key = `${offset}:${name}`;
    if (!name || seen.has(key)) return;
    seen.add(key);
    declarations.push({ name, scope, kind, offset, endOffset });
  };
  for (const unit of designHeaders(clean)) {
    add(unit.name, 'designUnit', unit.kind === 'architecture' ? vscode.SymbolKind.Module : vscode.SymbolKind.Interface, unit.nameStart);
  }
  const lineStarts = [0];
  for (const match of clean.matchAll(/\n/g)) lineStarts.push(match.index! + 1);
  for (const unit of entityUnits({ uri, name: '', text: source })) for (const port of unit.signals) {
    add(port.name, 'port', vscode.SymbolKind.Field, lineStarts[port.location.line] + port.location.character);
  }
  for (const match of clean.matchAll(/\b(end\s+)?(type|subtype|function|procedure)\s+([a-z]\w*)\b/gi)) {
    if (match[1]) continue;
    const subprogram = /^(function|procedure)$/i.test(match[2]);
    add(match[3], subprogram ? 'function' : 'type', subprogram ? vscode.SymbolKind.Function : vscode.SymbolKind.Struct,
      match.index! + match[0].lastIndexOf(match[3]));
  }
  for (const match of clean.matchAll(/\b(signal|constant|variable|file)(\s+)([a-z]\w*(?:\s*,\s*[a-z]\w*)*)\s*:(?!=)/gi)) {
    const keyword = match[1].toLowerCase();
    const scope = keyword === 'constant' ? 'constant' : keyword === 'variable' ? 'variable' : 'signal';
    const kind = scope === 'constant' ? vscode.SymbolKind.Constant : scope === 'variable' ? vscode.SymbolKind.Variable : vscode.SymbolKind.Field;
    for (const name of match[3].matchAll(/[a-z]\w*/gi)) {
      add(name[0], scope, kind, match.index! + match[1].length + match[2].length + name.index!);
    }
  }
  return declarations.sort((a, b) => a.offset - b.offset);
}

export function wordAt(document: vscode.TextDocument, position: vscode.Position): string | undefined {
  const range = document.getWordRangeAtPosition(position, /[a-zA-Z_$][\w$]*/);
  return range ? document.getText(range) : undefined;
}
