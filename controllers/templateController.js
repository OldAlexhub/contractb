import fs from 'node:fs/promises';
import path from 'node:path';
import Template from '../model/Template.js';
import { BRANCHES, DOCS_DIR } from '../services/library.js';
import { parseTemplate } from '../services/templateParser.js';
import { BadRequest } from '../services/answers.js';
import { announce } from '../services/bus.js';

const notFound = (res) => res.status(404).json({ error: 'That document is no longer in the library.' });

export async function listTemplates(req, res) {
  const live = await Template.find({ status: { $in: ['ready', 'needs_review'] } })
    .select('-sections -pageSizes').sort({ branch: -1, division: 1, year: -1, variant: 1, createdAt: -1 }).lean();
  res.json(live);
}

export async function getTemplate(req, res) {
  const t = await Template.findById(req.params.id).lean();
  if (!t) return notFound(res);
  return res.json(t);
}

export async function getTemplateFile(req, res) {
  const t = await Template.findById(req.params.id).select('+file filename');
  if (!t) return notFound(res);
  res.type('pdf').set('Content-Disposition', `inline; filename="${encodeURIComponent(t.filename)}"`);
  return res.send(t.file);
}

/** Saves an uploaded PDF into the matching docs folder. The folder watcher does the rest. */
export async function uploadTemplate(req, res) {
  const branch = String(req.query.branch || '');
  if (!BRANCHES.includes(branch)) throw new BadRequest('Choose Service agreements or Schedule A.');
  const name = path.basename(String(req.query.filename || '').replaceAll('\\', '/')).replace(/[<>:"|?*\x00-\x1f]/g, '').trim();
  if (!/\.pdf$/i.test(name) || name.length > 180) throw new BadRequest('Only PDF files can be added.');
  if (!Buffer.isBuffer(req.body) || req.body.subarray(0, 1024).indexOf('%PDF-') === -1) throw new BadRequest(`${name} is not a readable PDF.`);
  const replaced = await fs.access(path.join(DOCS_DIR, branch, name)).then(() => true, () => false);
  await fs.writeFile(path.join(DOCS_DIR, branch, name), req.body);
  res.status(201).json({ filename: name, branch, replaced });
}

const EDITABLE = ['division', 'variant', 'year', 'agreementType', 'location', 'client'];

export async function updateTemplate(req, res) {
  const t = await Template.findById(req.params.id);
  if (!t) return notFound(res);
  for (const k of EDITABLE) if (k in req.body) t[k] = req.body[k] === '' ? undefined : req.body[k];

  if (Array.isArray(req.body.fields)) {
    const ids = new Set();
    for (const f of req.body.fields) {
      const inside = [f.x, f.y, f.w, f.h].every((n) => Number.isFinite(n) && n >= 0 && n <= 1);
      if (!inside || !(f.page >= 1 && f.page <= t.pageCount)) throw new BadRequest(`${f.label || 'A field'} is off the page.`);
      if (!/^f\d{1,4}$/.test(f.id) || ids.has(f.id)) throw new BadRequest('Two fields share the same id. Reload and try again.');
      if (!/^[a-z0-9_]+(\.[a-z0-9_]+){0,2}$/.test(f.key)) throw new BadRequest(`${f.label}: the data name can use small letters, numbers and underscores.`);
      ids.add(f.id);
    }
    t.fields = req.body.fields;
  }
  if (req.body.markReady) {
    if (t.branch === 'schedulea' && !t.division) throw new BadRequest('Enter the division number first.');
    if (!t.fields.some((f) => f.type === 'signature' && f.fillBy === 'contractor')) throw new BadRequest('Add a contractor signature field first.');
    t.warnings = [];
    if (t.status === 'needs_review') t.status = 'ready';
  }
  await t.save();
  announce('templates', { id: t.id, event: 'updated' });
  res.json(t);
}

/** Reads the PDF again from scratch, replacing any manual field changes. */
export async function redetectTemplate(req, res) {
  const t = await Template.findById(req.params.id).select('+file');
  if (!t) return notFound(res);
  const parsed = await parseTemplate(t.file, t.filename, t.branch);
  Object.assign(t, parsed, { status: ['ready', 'needs_review'].includes(t.status) ? (parsed.warnings.length ? 'needs_review' : 'ready') : t.status });
  await t.save();
  announce('templates', { id: t.id, event: 'updated' });
  const out = t.toObject();
  delete out.file;
  delete out.text;
  res.json(out);
}
