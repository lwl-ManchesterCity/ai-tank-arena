import { WebSocketServer, type WebSocket } from 'ws';
import { createServer as createViteServer } from 'vite';
import type { ClientCommand } from '../shared/types';
import { Arena } from './arena';
import { createHttpServer } from './http';

const host = process.env.HOST ?? '127.0.0.1';
const port = Number(process.env.PORT ?? 5177);
const production = process.env.NODE_ENV === 'production';
const arena = new Arena();
const vite = production ? undefined : await createViteServer({ server: { middlewareMode: true }, appType: 'spa' });
const server = createHttpServer(vite);
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 16 * 1024 });

wss.on('connection', (socket: WebSocket) => {
  const client = { send: (message: unknown) => { if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message)); } };
  void arena.attach(client);
  socket.on('message', (data) => {
    try {
      const command = JSON.parse(data.toString()) as ClientCommand;
      if (!command || typeof command.type !== 'string') throw new Error('Invalid command');
      void arena.command(command).catch((error) => client.send({ type: 'error', message: String(error) }));
    } catch {
      client.send({ type: 'error', message: 'Invalid JSON command' });
    }
  });
  socket.on('close', () => arena.detach(client));
  socket.on('error', () => arena.detach(client));
});

server.listen(port, host, () => {
  console.log(`Tank arena: http://${host}:${port} (${production ? 'production' : 'development'})`);
});

function shutdown(): void {
  arena.close();
  wss.clients.forEach((client) => client.close());
  wss.close();
  server.close();
  void vite?.close();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
