// Page pictures for the on-screen reader. Rendered once per file and kept in server/public/pages.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCanvas } from '@napi-rs/canvas';
import { openPdf } from './pdfGlyphs.js';
import Template from '../model/Template.js';

const PAGES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'pages');
const SCALE = 2.2;
const exists = (p) => fs.access(p).then(() => true, () => false);
const running = new Map();

const pageFile = (sha, n) => path.join(PAGES_DIR, sha, `${n}.webp`);

async function renderAll(sha, buffer) {
  const doc = await openPdf(buffer);
  await fs.mkdir(path.join(PAGES_DIR, sha), { recursive: true });
  for (let n = 1; n <= doc.numPages; n++) {
    if (await exists(pageFile(sha, n))) continue;
    const page = await doc.getPage(n);
    const viewport = page.getViewport({ scale: SCALE });
    const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
    await page.render({ canvas, canvasContext: canvas.getContext('2d'), viewport, background: '#ffffff' }).promise;
    const tmp = `${pageFile(sha, n)}.tmp`;
    await fs.writeFile(tmp, await canvas.encode('webp', 82));
    await fs.rename(tmp, pageFile(sha, n));
    page.cleanup();
  }
  await doc.loadingTask.destroy();
}

export function renderPages(sha, buffer) {
  if (!running.has(sha)) running.set(sha, renderAll(sha, buffer).finally(() => running.delete(sha)));
  return running.get(sha);
}

export async function servePage(req, res) {
  const { sha } = req.params;
  const n = Number(req.params.n);
  if (!/^[a-f0-9]{64}$/.test(sha) || !Number.isInteger(n) || n < 1) return res.sendStatus(404);
  const file = pageFile(sha, n);
  if (!(await exists(file))) {
    const t = await Template.findOne({ sha256: sha }).select('+file pageCount');
    if (!t || n > t.pageCount) return res.sendStatus(404);
    await renderPages(sha, t.file);
  }
  res.set('Cache-Control', 'public, max-age=31536000, immutable');
  return res.type('webp').send(await fs.readFile(file));
}
