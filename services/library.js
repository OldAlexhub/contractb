// Keeps the template library in step with docs/serviceagreement and docs/schedulea.
// Drop a PDF in, and it is read, versioned and ready to use a moment later.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import chokidar from 'chokidar';
import Template from '../model/Template.js';
import { parseTemplate } from './templateParser.js';
import { renderPages } from './pageImages.js';
import { announce } from './bus.js';

export const DOCS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'docs');
export const BRANCHES = ['serviceagreement', 'schedulea'];

const LIVE = { $in: ['ready', 'needs_review'] };
const statusFor = (t) => (t.warnings.length ? 'needs_review' : 'ready');

async function ingest(file) {
  const branch = path.basename(path.dirname(file));
  const filename = path.basename(file);
  if (!BRANCHES.includes(branch) || !/\.pdf$/i.test(filename)) return;

  const buffer = await fs.readFile(file);
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');

  const same = await Template.findOne({ branch, sha256, filename });
  if (same) {
    if (['archived', 'superseded'].includes(same.status)) {
      await Template.updateMany({ branch, filename, status: LIVE }, { status: 'superseded' });
      same.status = statusFor(same);
      await same.save();
      announce('templates', { id: same.id, event: 'restored', branch });
    }
    return;
  }

  const parsed = await parseTemplate(buffer, filename, branch);

  // Same content under a new name is a rename, not a new document.
  const renamed = await Template.findOne({ branch, sha256, status: 'archived' });
  if (renamed) {
    const { division, variant, year, agreementType } = parsed;
    Object.assign(renamed, { filename, division, variant, year, agreementType, status: statusFor(parsed) });
    await renamed.save();
    announce('templates', { id: renamed.id, event: 'renamed', branch });
    return;
  }

  const last = await Template.findOne({ branch, filename }).sort({ version: -1 });
  await Template.updateMany({ branch, filename, status: LIVE }, { status: 'superseded' });
  const t = await Template.create({
    ...parsed, branch, filename, sha256, file: buffer,
    version: (last?.version || 0) + 1,
    status: statusFor(parsed),
  });
  console.log(`  + ${branch}/${filename} (v${t.version}, ${t.fields.length} fields)`);
  announce('templates', { id: t.id, event: last ? 'new_version' : 'added', branch });
  renderPages(sha256, buffer).catch((e) => console.error(`Could not draw pages for ${filename}:`, e.message));
}

async function removed(file) {
  const branch = path.basename(path.dirname(file));
  const filename = path.basename(file);
  const r = await Template.updateMany({ branch, filename, status: LIVE }, { status: 'archived' });
  if (r.modifiedCount) announce('templates', { event: 'archived', branch });
}

// One file at a time keeps version numbers and renames in order.
let queue = Promise.resolve();
function enqueue(job, file) {
  queue = queue.then(() => job(file)).catch((e) => {
    console.error(`Could not read ${path.basename(file)}:`, e.message);
    announce('templates', { event: 'failed', filename: path.basename(file), message: e.message });
  });
  return queue;
}

export async function startLibrary() {
  for (const b of BRANCHES) await fs.mkdir(path.join(DOCS_DIR, b), { recursive: true });

  // Files deleted while the server was off.
  for (const t of await Template.find({ status: LIVE }).select('branch filename')) {
    const file = path.join(DOCS_DIR, t.branch, t.filename);
    const there = await fs.access(file).then(() => true, () => false);
    if (!there) await removed(file);
  }

  const watcher = chokidar.watch(BRANCHES.map((b) => path.join(DOCS_DIR, b)), {
    depth: 0,
    awaitWriteFinish: { stabilityThreshold: 600, pollInterval: 150 },
  });
  watcher
    .on('add', (f) => enqueue(ingest, f))
    .on('change', (f) => enqueue(ingest, f))
    .on('unlink', (f) => enqueue(removed, f));
  return watcher;
}
