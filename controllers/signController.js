// The contractor side. Everything here is reached with the private link and nothing else.
import Contract from '../model/Contract.js';
import { BadRequest, autofill, cleanMark, cleanValue, isMark, requireComplete, shapeData, today } from '../services/answers.js';
import { changed, clientIp, contractorLocked, docName, log, refreshStatus, sendPdf } from '../services/contracts.js';

async function load(req) {
  const c = await Contract.findOne({ token: String(req.params.token) });
  if (!c) { const e = new Error('This signing link is not valid. Ask Big Star for a new one.'); e.status = 404; throw e; }
  if (c.status === 'voided') { const e = new Error('This contract was withdrawn by Big Star.'); e.status = 410; throw e; }
  return c;
}

/** Only what the contractor needs to read and sign. */
function view(c) {
  return {
    number: c.number, status: c.status, effectiveDate: c.effectiveDate, contractor: c.contractor, adopted: c.adopted, consentAt: c.consentAt, presentedAt: c.presentedAt,
    documents: c.documents.map((d) => {
      const { template, data, executedSha256, contractor, countersigner, ...rest } = d.toObject();
      const party = (p) => p && { name: p.name, title: p.title, signature: p.signature, initials: p.initials, signedAt: p.signedAt };
      return { ...rest, contractor: party(contractor), countersigner: party(countersigner), locked: contractorLocked(c, d) };
    }),
  };
}

export async function openLink(req, res) {
  const c = await load(req);
  if (!c.events.some((e) => e.type === 'opened')) {
    log(c, c.contractor.signerName, 'opened', 'Opened the signing link', req);
    await c.save();
    changed(c, 'opened');
  }
  res.json(view(c));
}

/** Confirms who is signing and records agreement to sign electronically. */
export async function confirmDetails(req, res) {
  const c = await load(req);
  const { signerName, title, email, phone, consent } = req.body;
  if (!consent && !c.consentAt) throw new BadRequest('Agree to sign electronically to continue.');
  if (c.documents.some((d) => d.contractor?.signedAt) && signerName?.trim() !== c.contractor.signerName) throw new BadRequest('The signer cannot change after a document is signed.');
  if (!signerName?.trim()) throw new BadRequest('Enter your full name.');
  if (!/^\S+@\S+\.\S+$/.test(email || '')) throw new BadRequest('Enter a valid email address.');
  Object.assign(c.contractor, {
    signerName: signerName.trim().slice(0, 120), title: String(title || '').trim().slice(0, 80),
    email: email.trim(), phone: String(phone || '').trim().slice(0, 40),
  });
  if (!c.consentAt) { c.consentAt = new Date(); log(c, c.contractor.signerName, 'consented', 'Agreed to sign electronically', req); }
  await c.save();
  changed(c, 'details');
  res.json(view(c));
}

const PRESENTATION = {
  played: 'Watched the contract presentation to the end',
  skipped: 'Went on before the contract presentation ended',
  failed: 'The contract presentation did not load',
};

/** Keeps a record of how the presentation before the service agreement went. */
export async function presentationDone(req, res) {
  const c = await load(req);
  const how = Object.hasOwn(PRESENTATION, req.body.how) ? req.body.how : 'skipped';
  if (!c.presentedAt) {
    if (how === 'played') c.presentedAt = new Date();
    if (!c.events.some((e) => e.type === `presentation_${how}`)) log(c, c.contractor.signerName, `presentation_${how}`, PRESENTATION[how], req);
    await c.save();
    changed(c, 'presentation');
  }
  res.json(view(c));
}

export async function adopt(req, res) {
  const c = await load(req);
  c.adopted = { signature: cleanMark(req.body.signature, 'signature'), initials: cleanMark(req.body.initials, 'initials') };
  log(c, c.contractor.signerName, 'adopted', `Adopted a ${c.adopted.signature.method} signature and initials`, req);
  await c.save();
  changed(c, 'adopted');
  res.json(view(c));
}

/** Saves one tap or one answer at a time, so nothing is lost if the phone locks. */
export async function saveProgress(req, res) {
  const c = await load(req);
  const doc = c.documents.id(req.params.docId);
  if (!doc || doc.status !== 'awaiting_contractor') throw new BadRequest('This document is already signed.');
  if (contractorLocked(c, doc)) throw new BadRequest('Sign the service agreement first.');
  const $set = {};
  const $unset = {};
  for (const [id, raw] of Object.entries(req.body.values || {})) {
    const f = doc.fields.find((x) => x.id === id && x.fillBy === 'contractor');
    if (!f) continue;
    if (isMark(f) && raw && !c.adopted?.[f.type]?.image) throw new BadRequest(`Add your ${f.type} first.`);
    const v = isMark(f) ? (raw ? new Date().toISOString() : null) : cleanValue(f, raw);
    const path = `documents.$.values.${id}`;
    if (v === null) $unset[path] = ''; else $set[path] = v;
  }
  const update = { ...(Object.keys($set).length && { $set }), ...(Object.keys($unset).length && { $unset }) };
  if (Object.keys(update).length) {
    await Contract.updateOne({ _id: c._id, documents: { $elemMatch: { _id: doc._id, status: 'awaiting_contractor' } } }, update);
  }
  res.json({ saved: true });
}

export async function signDocument(req, res) {
  const c = await load(req);
  const doc = c.documents.id(req.params.docId);
  if (!doc || doc.status !== 'awaiting_contractor') throw new BadRequest('This document is already signed.');
  if (!c.consentAt) throw new BadRequest('Agree to sign electronically first.');
  if (contractorLocked(c, doc)) throw new BadRequest('Sign the service agreement first.');

  autofill(doc, c, 'contractor', { date: today() });
  requireComplete(doc, 'contractor');
  const used = (type) => doc.fields.some((f) => f.fillBy === 'contractor' && f.type === type && doc.values[f.id]);
  doc.contractor = {
    name: c.contractor.signerName, title: c.contractor.title, signedAt: new Date(), ip: clientIp(req), userAgent: req.get('user-agent'),
    signature: used('signature') ? c.adopted.signature : undefined,
    initials: used('initials') ? c.adopted.initials : undefined,
  };
  doc.status = 'awaiting_countersign';
  doc.data = shapeData(doc);
  doc.markModified('data');
  log(c, c.contractor.signerName, 'signed', `Signed ${docName(doc)}`, req);
  refreshStatus(c);
  await c.save();
  changed(c, 'signed');
  res.json(view(c));
}

export async function signerPdf(req, res) {
  await sendPdf(res, await load(req), req.params.docId);
}
