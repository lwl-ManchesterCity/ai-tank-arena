import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import type { ViteDevServer } from 'vite';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
};

function loadRecentHistory(limit = 15): Array<{ file: string; savedAt: number; result: unknown }> {
  const dir = resolve(process.cwd(), 'results');
  if (!existsSync(dir)) return [];
  const files = readdirSync(dir)
    .filter((name) => name.startsWith('live-') && name.endsWith('.json'))
    .map((name) => ({ name, mtime: statSync(resolve(dir, name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, limit);
  const items: Array<{ file: string; savedAt: number; result: unknown }> = [];
  for (const entry of files) {
    try {
      const parsed = JSON.parse(readFileSync(resolve(dir, entry.name), 'utf8'));
      if (parsed && typeof parsed === 'object' && Array.isArray(parsed.botIds) && parsed.stats) {
        items.push({ file: entry.name, savedAt: Math.round(entry.mtime), result: parsed });
      }
    } catch {
      // Skip unreadable or partial files.
    }
  }
  return items;
}

export function createHttpServer(vite?: ViteDevServer) {
  const root = resolve(process.cwd(), 'dist');
  return createServer(async (request: IncomingMessage, response: ServerResponse) => {
    try {
      const pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname);
      if (pathname === '/api/history' && request.method === 'GET') {
        response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        response.end(JSON.stringify({ items: loadRecentHistory() }));
        return;
      }
      if (vite) {
        await vite.middlewares(request, response);
        return;
      }
      let filename = resolve(root, `.${pathname}`);
      if (filename !== root && !filename.startsWith(root + sep)) {
        response.writeHead(403).end('Forbidden');
        return;
      }
      if (!existsSync(filename) || statSync(filename).isDirectory()) filename = resolve(root, 'index.html');
      if (!existsSync(filename)) {
        response.writeHead(503).end('Run npm run build first');
        return;
      }
      response.writeHead(200, { 'Content-Type': MIME[extname(filename)] ?? 'application/octet-stream' });
      createReadStream(filename).pipe(response);
    } catch (error) {
      response.writeHead(500).end(String(error));
    }
  });
}
