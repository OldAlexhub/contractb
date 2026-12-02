// The Big Star side: prepare, follow, countersign, export.
import crypto from 'node:crypto';
import Contract, { nextContractNumber } from '../model/Contract.js';
import { BadRequest, applyAnswers, autofill, cleanMark, isMark, requireComplete, shapeData, today } from '../services/answers.js';
import { changed, clientIp, countersignLocked, docName, draftDocument, execute, isService, log, refreshStatus, sendPdf } from '../services/contracts.js';

const need = (v, msg) => { const s = String(v || '').trim(); if (!s) throw new BadRequest(msg); return s.slice(0, 160); };

async function load(req) {
  const c = await Contract.findById(req.params.id).select('+token');
  if (!c) { const e = new Error('That contract was not found.'); e.status = 404; throw e; }
  return c;
}

export async function listContracts(req, res) {
  const rows = await Contract.find()
    .select('number status contractor effectiveDate updatedAt createdAt documents._id documents.branch documents.division documents.variant documents.location documents.status documents.contractor.signedAt documents.completedAt')
    .sort({ updatedAt: -1 }).lean();
  res.json(rows);
}

export async function getContract(req, res) {
  res.json(await load(req));
}

export async function createContract(req, res) {
  const { contractor = {}, effectiveDate, serviceAgreement, schedule } = req.body;
  const email = need(contractor.email, 'Enter the contractor email.');
  if (!/^\S+@\S+\.\S+$/.test(email)) throw new BadRequest('That email address does not look right.');
  const base = {
    contractor: {
      company: need(contractor.company, 'Enter the contractor legal name.'),
      signerName: need(contractor.signerName, 'Enter the name of the person signing.'),
      title: String(contractor.title || '').trim().slice(0, 80), email, phone: String(contractor.phone || '').trim().slice(0, 40),
    },
    effectiveDate: /^\d{4}-\d{2}-\d{2}$/.test(effectiveDate || '') ? effectiveDate : today(),
  };
  // Either document can go out alone. With both, the service agreement is signed before the Schedule A that depends on it.
  if (!serviceAgreement && !schedule) throw new BadRequest('Choose a service agreement, a Schedule A, or both.');
  const documents = [];
  if (serviceAgreement) documents.push(await draftDocument(base, serviceAgreement.templateId, serviceAgreement.values, 'serviceagreement'));
  if (schedule) documents.push(await draftDocument(base, schedule.templateId, schedule.values, 'schedulea'));
  const contract = new Contract({ ...base, documents, number: await nextContractNumber(), token: crypto.randomBytes(24).toString('base64url') });
  log(contract, 'Big Star', 'created', `Prepared ${documents.map(docName).join(' and ')}`, req);
  await contract.save();
  changed(contract, 'created');
  res.status(201).json(contract);
}

/** A contractor with a signed service agreement can take on another division. */
export async function addSchedule(req, res) {
  const c = await load(req);
  if (c.status === 'voided') throw new BadRequest('This contract was voided.');
  const doc = await draftDocument(c, req.body.templateId, req.body.values, 'schedulea');
  c.documents.push(doc);
  log(c, 'Big Star', 'schedule_added', `Added ${docName(doc)}`, req);
  refreshStatus(c);
  await c.save();
  changed(c, 'schedule_added');
  res.status(201).json(c);
}

/** Terms stay editable until the contractor signs that document. */
export async function updateTerms(req, res) {
  const c = await load(req);
  const doc = c.documents.id(req.params.docId);
  if (!doc) throw new BadRequest('That document is not part of this contract.');
  if (doc.status !== 'awaiting_contractor' || c.status === 'voided') throw new BadRequest('The contractor has already signed this document, so its terms are fixed.');
  applyAnswers(doc, 'staff', req.body.values);
  requireComplete(doc, 'staff');
  doc.data = shapeData(doc);
  doc.markModified('data');
  log(c, 'Big Star', 'terms_changed', `Changed terms on ${docName(doc)}`, req);
  await c.save();
  changed(c, 'terms_changed');
  res.json(c);
}

export async function countersign(req, res) {
  const c = await load(req);
  const doc = c.documents.id(req.params.docId);
  if (!doc || c.status === 'voided' || doc.status !== 'awaiting_countersign') throw new BadRequest('This document is not waiting for a Big Star signature.');
  if (countersignLocked(c, doc)) throw new BadRequest('Countersign the service agreement first.');

  const { signer = {}, values, placed = [], signature, initials } = req.body;
  const name = need(signer.name, 'Enter your name.');
  const title = String(signer.title || '').trim().slice(0, 80);
  applyAnswers(doc, 'countersigner', values);
  autofill(doc, c, 'countersigner', { name, title, date: today() });

  const now = new Date();
  const marks = doc.fields.filter((f) => f.fillBy === 'countersigner' && isMark(f) && placed.includes(f.id));
  for (const f of marks) doc.values[f.id] = now.toISOString();
  doc.markModified('values');
  requireComplete(doc, 'countersigner');

  doc.countersigner = {
    name, title, signedAt: now, ip: clientIp(req), userAgent: req.get('user-agent'),
    signature: marks.some((f) => f.type === 'signature') ? cleanMark(signature, 'signature') : undefined,
    initials: marks.some((f) => f.type === 'initials') ? cleanMark(initials, 'initials') : undefined,
  };
  await execute(c, doc);
  doc.markModified('data');
  log(c, name, 'countersigned', `${doc.countersigner.signature ? 'Countersigned' : 'Approved'} ${docName(doc)}`, req);
  refreshStatus(c);
  if (c.status === 'completed') log(c, 'System', 'completed', 'All documents are complete');
  await c.save();
  changed(c, 'countersigned');
  res.json(c);
}

export async function voidContract(req, res) {
  const c = await load(req);
  if (c.status === 'completed') throw new BadRequest('A completed contract cannot be voided here.');
  c.status = 'voided';
  log(c, 'Big Star', 'voided', String(req.body.reason || '').slice(0, 200) || 'Voided', req);
  await c.save();
  changed(c, 'voided');
  res.json(c);
}

export async function contractPdf(req, res) {
  await sendPdf(res, await load(req), req.params.docId);
}

const csvCell = (v) => {
  let s = v === undefined || v === null ? '' : v instanceof Date ? v.toISOString() : typeof v === 'object' ? JSON.stringify(v) : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // keeps spreadsheets from running it as a formula
  return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
};

/** One row per document with every captured term in its own column. */
export async function exportCsv(req, res) {
  const contracts = await Contract.find().sort({ number: 1 }).lean();
  const rows = contracts.flatMap((c) => c.documents.map((d) => {
    const { signed, incentives = [], rates = {}, published_rates = {}, ...terms } = d.data || {};
    const row = {
      contract: c.number, contract_status: c.status, company: c.contractor.company, signer: c.contractor.signerName, signer_title: c.contractor.title,
      email: c.contractor.email, phone: c.contractor.phone, effective_date: c.effectiveDate,
      document: isService(d) ? 'Service Agreement' : 'Schedule A', division: d.division, location: d.location, variant: d.variant, document_status: d.status,
      contractor_signed_at: d.contractor?.signedAt, countersigned_by: d.countersigner?.name, completed_at: d.completedAt,
    };
    for (const [k, v] of Object.entries({ ...published_rates, ...rates })) row[`rate: ${k}`] = v;
    for (const [k, v] of Object.entries(terms)) if (!(k in row) && !/^signe(r|d)_|^contractor_name|^effective_date/.test(k)) row[k] = v;
    incentives.forEach((x, i) => {
      row[`incentive ${i + 1}`] = [x.number && `#${x.number}`, x.days?.join(' '), x.start && `${x.start}-${x.end}`, x.start_2 && `${x.start_2}-${x.end_2}`].filter(Boolean).join(', ');
    });
    return row;
  }));
  const cols = [...new Set(rows.flatMap(Object.keys))];
  const csv = [cols, ...rows.map((r) => cols.map((c) => r[c]))].map((r) => r.map(csvCell).join(',')).join('\r\n');
  res.type('text/csv').set('Content-Disposition', `attachment; filename="bigstar-contracts-${today()}.csv"`).send(`﻿${csv}`);
}
