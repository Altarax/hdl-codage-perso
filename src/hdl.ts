import * as vscode from 'vscode';
import { maskVhdl as maskCommentsAndStrings } from './vhdlSyntax';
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

export function collectDeclarations(source: string): HdlDeclaration[] {
  const clean = maskCommentsAndStrings(source);
  const declarations: HdlDeclaration[] = [];
  const seen = new Set<string>();
  const add = (name: string, scope: NamingScope, kind: vscode.SymbolKind, offset: number, endOffset = offset + name.length) => {
    const key = `${offset}:${name}`;
    if (!name || seen.has(key)) return;
    seen.add(key);
    declarations.push({ name, scope, kind, offset, endOffset });
  };
  let lineOffset = 0;
  for (const line of clean.split(/(?<=\n)/)) {
    const content = line.replace(/[\r\n]+$/, '');
    const base = content.search(/\S/);
    if (base >= 0) {
      const trimmed = content.slice(base);
      const pos = lineOffset + base;
      let match = /^(entity|architecture|package(?:\s+body)?|context|configuration)\s+([a-z][\w]*)\b/i.exec(trimmed);
      if (match) {
        const kind = match[1].toLowerCase().startsWith('architecture') ? vscode.SymbolKind.Module : vscode.SymbolKind.Interface;
        add(match[2], 'designUnit', kind, pos + match[0].lastIndexOf(match[2]));
      }
      match = /^(type|subtype)\s+([a-z][\w]*)\b/i.exec(trimmed);
      if (match) add(match[2], 'type', vscode.SymbolKind.Struct, pos + match[0].lastIndexOf(match[2]));
      match = /^(function|procedure)\s+(?:"([^"]+)"|([a-z][\w]*))/i.exec(trimmed);
      if (match) {
        const name = match[2] ?? match[3];
        add(name, 'function', vscode.SymbolKind.Function, pos + match[0].lastIndexOf(name));
      }
      match = /^(signal|constant|variable|shared\s+variable|file)\s+([^:;]+)\s*:/i.exec(trimmed);
      if (match) {
        const scope = match[1].toLowerCase().includes('constant') ? 'constant' : match[1].toLowerCase().includes('variable') ? 'variable' : 'signal';
        const kind = scope === 'constant' ? vscode.SymbolKind.Constant : scope === 'variable' ? vscode.SymbolKind.Variable : vscode.SymbolKind.Field;
        for (const nameMatch of match[2].matchAll(/[a-z][\w]*/gi)) {
          add(nameMatch[0], scope, kind, pos + match[0].indexOf(match[2]) + (nameMatch.index ?? 0));
        }
      }
      match = /^([a-z][\w]*)\s*:\s*(in|out|inout|buffer|linkage)\b/i.exec(trimmed);
      if (match) add(match[1], 'port', vscode.SymbolKind.Field, pos);
    }
    lineOffset += line.length;
  }
  return declarations.sort((a, b) => a.offset - b.offset);
}

export function wordAt(document: vscode.TextDocument, position: vscode.Position): string | undefined {
  const range = document.getWordRangeAtPosition(position, /[a-zA-Z_$][\w$]*/);
  return range ? document.getText(range) : undefined;
}
