import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import mongoose from 'mongoose';

// MongoDB cannot keep its files on an exFAT drive (D: is one), so the local
// database lives in the user profile rather than next to the project.
const DATA_DIR = process.env.LOCAL_MONGO_DIR
  || path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share'), 'BigStarContracts');
const LOCAL_PORT = 27027;
const LOCAL_URL = `mongodb://127.0.0.1:${LOCAL_PORT}/bigstar_contracts`;

const listening = (port) =>
  new Promise((resolve) => {
    const s = net.connect({ port, host: '127.0.0.1' });
    s.once('connect', () => { s.destroy(); resolve(true); });
    s.once('error', () => resolve(false));
  });

let local = null;
let closing = false;

// A real mongod that keeps its files in DATA_DIR/db, so nothing is lost between restarts.
async function startLocalMongo() {
  if (await listening(LOCAL_PORT)) return; // still running from a previous nodemon cycle
  const { MongoMemoryServer } = await import('mongodb-memory-server-core');
  const dbPath = path.join(DATA_DIR, 'db');
  fs.mkdirSync(dbPath, { recursive: true });
  local = await MongoMemoryServer.create({
    instance: { port: LOCAL_PORT, ip: '127.0.0.1', dbPath, storageEngine: 'wiredTiger' },
    binary: { version: '7.0.14', downloadDir: path.join(DATA_DIR, 'mongodb-binaries') },
  });
}

// Two copies of the server can share one local database. If the copy that started it
// stops, the other one starts it again and the connection picks up where it was.
function keepLocalMongoRunning() {
  let busy = false;
  mongoose.connection.on('disconnected', async () => {
    if (busy || closing) return;
    busy = true;
    while (!closing) {
      try { await startLocalMongo(); break; } catch { await new Promise((r) => setTimeout(r, 1000)); }
    }
    busy = false;
    if (!closing) console.log('The local database stopped and was started again.');
  });
}

export async function connectDb() {
  const url = process.env.MONGO_URL?.trim() || LOCAL_URL;
  const isLocal = new RegExp(`^mongodb://(127\\.0\\.0\\.1|localhost):${LOCAL_PORT}(/|$)`).test(url);
  if (isLocal) await startLocalMongo();
  const named = /^mongodb(\+srv)?:\/\/[^/]+\/[^?]+/.test(url);
  if (isLocal) keepLocalMongoRunning();
  await mongoose.connect(url, named ? {} : { dbName: 'bigstar_contracts' });
  return { isLocal, host: mongoose.connection.host, name: mongoose.connection.name };
}

export async function closeDb() {
  closing = true;
  await mongoose.disconnect();
  if (local) await local.stop({ doCleanup: false, force: false });
}
