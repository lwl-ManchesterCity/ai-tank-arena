import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import type { ViteDevServer } from 'vite';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
};

export function createHttpServer(vite?: ViteDevServer) {
  const root = resolve(process.cwd(), 'dist');
  return createServer(async (request: IncomingMessage, response: ServerResponse) => {
    try {
      if (vite) {
        await vite.middlewares(request, response);
        return;
      }
      const pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname);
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
