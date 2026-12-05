import { parse } from 'acorn';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const FORBIDDEN = /\b(?:require|import|export|process|fetch|XMLHttpRequest|WebSocket|Function|eval|Worker|Bun|Deno)\b/;

function maskStringsAndComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\n]*/g, ' ')
    .replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g, '""');
}

export function validateSource(source: string): void {
  if (!source.trim()) throw new Error('Algorithm file is empty');
  if (FORBIDDEN.test(maskStringsAndComments(source))) {
    throw new Error('Forbidden API detected; only pure JavaScript and Math are allowed');
  }
  try {
    parse(source, { ecmaVersion: 'latest', sourceType: 'script' });
  } catch (error) {
    throw new Error(`JavaScript syntax error: ${(error as Error).message}`);
  }
}

export interface LoadedAlgorithm {
  source: string;
  filename: string;
}

export function loadAlgorithm(path: string): LoadedAlgorithm {
  const filename = resolve(path);
  const source = readFileSync(filename, 'utf8');
  validateSource(source);
  return { source, filename };
}
