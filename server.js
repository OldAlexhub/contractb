import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { closeDb, connectDb } from './db/connect.js';
import api from './routes/api.js';
import { startLibrary } from './services/library.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 5000);
// There is no login yet, so by default only this computer can reach the app.
const HOST = process.env.HOST || '127.0.0.1';

const app = express();
app.disable('x-powered-by');
// Behind Caddy, the signer's own address arrives in a header. Without this, every
// signing record would show the proxy's address instead.
app.set('trust proxy', ['loopback', 'uniquelocal']);

// The screens can be hosted at another address. Only these may call the server from a browser.
// Several are separated with commas, and * stands for any subdomain.
const clients = (process.env.CLIENT_ORIGIN || 'https://*.oldalexhub.com').split(',').map((o) => o.trim()).filter(Boolean)
  .map((o) => new RegExp(`^${o.replace(/\/+$/, '').replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[a-z0-9.-]+')}$`, 'i'));
app.use('/api', (req, res, next) => {
  const origin = req.get('origin');
  res.vary('Origin');
  if (origin && clients.some((c) => c.test(origin))) {
    res.set('Access-Control-Allow-Origin', origin);
    if (req.method === 'OPTIONS') {
      return res.set({ 'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400' }).sendStatus(204);
    }
  }
  return next();
});
app.use('/api', api);

// After "npm run build" in client/, this one server hosts the whole app.
const build = path.join(here, '..', 'client', 'build');
if (fs.existsSync(build)) {
  app.use(express.static(build));
  app.get('/{*path}', (req, res) => res.sendFile(path.join(build, 'index.html')));
}

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err.status || (err.name === 'CastError' ? 404 : err.name === 'ValidationError' ? 400 : 500);
  if (status === 500) console.error(err);
  return res.status(status).json({ error: status === 500 ? 'Something went wrong on the server. Try again.' : err.message, fields: err.fields });
});

const db = await connectDb();
console.log(`Database: ${db.name} on ${db.isLocal ? 'this computer' : db.host}`);
const watcher = await startLibrary();
const server = app.listen(PORT, HOST, () => {
  console.log(`API ready on http://${HOST}:${PORT}`);
  console.log('Watching docs/serviceagreement and docs/schedulea for new PDFs');
});

let closing = false;
async function stop() {
  if (closing) return;
  closing = true;
  server.close();
  server.closeAllConnections();
  await watcher.close();
  await closeDb();
  process.exit(0);
}
for (const s of ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGUSR2']) process.on(s, stop);
