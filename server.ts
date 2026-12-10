import 'dotenv/config';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import { createBrainEngine } from './server/brainEngine.ts';
import { createBrainRouter } from './server/routes/brainRoutes.ts';
import type { CommandEnvelope } from './shared/types.ts';

async function startServer() {
  const brain = createBrainEngine();
  brain.consolidation.startScheduler(brain.config.consolidationIntervalMs);

  const app = express();
  app.use(express.json({ limit: '15mb' }));
  app.use('/api/v1', createBrainRouter(brain));

  const server = http.createServer(app);

  // Real WebSocket server attached to HTTP server on port 3000
  const wss = new WebSocketServer({ server, path: '/ws/brain' });
  const clients = new Set<{ ws: WebSocket; role: string; userId: string }>();

  wss.on('connection', (ws, req) => {
    const url = new URL(req.url ?? '/ws/brain', 'http://localhost');
    const token = url.searchParams.get('token') ?? url.searchParams.get('apiKey') ?? '';
    const ctx = brain.auth.authenticateToken(token);
    if (!ctx) {
      ws.close(4001, 'Unauthorized: valid token or apiKey query param required');
      return;
    }

    const clientEntry = { ws, role: ctx.role, userId: ctx.principalUserId };
    clients.add(clientEntry);

    ws.send(
      JSON.stringify({
        type: 'brain:connected',
        timestamp: new Date().toISOString(),
        module: ctx.moduleType,
        role: ctx.role,
      })
    );

    ws.on('message', async (raw) => {
      try {
        const msg = JSON.parse(raw.toString('utf8')) as CommandEnvelope;
        const result = await brain.commandProcessor.execute(msg, ctx.role);
        ws.send(JSON.stringify({ type: 'command:response', ...result }));
      } catch (err) {
        ws.send(
          JSON.stringify({
            type: 'command:error',
            message: err instanceof Error ? err.message : 'Invalid JSON command payload',
          })
        );
      }
    });

    ws.on('close', () => {
      clients.delete(clientEntry);
    });
  });

  brain.eventBus.on('brain_event', (event: unknown) => {
    const serialized = JSON.stringify(event);
    for (const c of clients) {
      if (c.ws.readyState === WebSocket.OPEN) {
        c.ws.send(serialized);
      }
    }
  });

  // Vite dev middleware in development or static dist in production
  const isProd = process.env.NODE_ENV === 'production' && fs.existsSync(path.resolve('dist'));
  if (isProd) {
    app.use(express.static(path.resolve('dist')));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve('dist', 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  server.listen(brain.config.port, '0.0.0.0', () => {
    console.log(`Javar AI Brain listening on http://0.0.0.0:${brain.config.port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start Javar AI Brain server:', err);
  process.exit(1);
});
