import * as vscode from 'vscode';
import { HdlLanguage, languageForDocument } from './hdl';

function diagnostic(line: number, start: number, end: number, message: string, code: string): vscode.Diagnostic {
  const item = new vscode.Diagnostic(new vscode.Range(line, start, line, Math.max(start + 1, end)), message, vscode.DiagnosticSeverity.Warning);
  item.code = code;
  item.source = 'HDL Codage Perso';
  return item;
}

/** Basic editor hygiene only; personal naming and compliance rules are intentionally deferred. */
export function lintDocument(document: vscode.TextDocument): vscode.Diagnostic[] {
  if (!languageForDocument(document)) return [];
  const config = vscode.workspace.getConfiguration('hdlCodagePerso', document.uri);
  const maxLineLength = config.get<number>('maxLineLength', 0);
  const checkTrailing = config.get<boolean>('checkTrailingWhitespace', false);
  const indentation = config.get<'any' | 'spaces' | 'tabs'>('indentation', 'any');
  if (maxLineLength <= 0 && !checkTrailing && indentation === 'any') return [];
  const output: vscode.Diagnostic[] = [];

  for (let lineNumber = 0; lineNumber < document.lineCount; lineNumber++) {
    const text = document.lineAt(lineNumber).text;
    if (checkTrailing && /\s+$/.test(text)) {
      const start = text.search(/\s+$/);
      output.push(diagnostic(lineNumber, start, text.length, 'Espaces superflus en fin de ligne.', 'HDL001'));
    }
    if (maxLineLength > 0 && text.length > maxLineLength) {
      output.push(diagnostic(lineNumber, maxLineLength, text.length, `Ligne longue (${text.length} caractères; limite réglée à ${maxLineLength}).`, 'HDL002'));
    }
    const indent = /^\s*/.exec(text)?.[0] ?? '';
    if (indentation === 'spaces' && indent.includes('\t')) {
      output.push(diagnostic(lineNumber, 0, indent.length, 'Utiliser des espaces pour l’indentation.', 'HDL003'));
    } else if (indentation === 'tabs' && indent.includes(' ')) {
      output.push(diagnostic(lineNumber, 0, indent.length, 'Utiliser des tabulations pour l’indentation.', 'HDL003'));
    }
  }
  return output;
}

export function isHdlLanguage(language: HdlLanguage | undefined): boolean {
  return language !== undefined;
}
