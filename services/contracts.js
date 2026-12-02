// Rules shared by the Big Star side and the contractor side.
import Contract from '../model/Contract.js';
import Template from '../model/Template.js';
import { BadRequest, applyAnswers, autofill, requireComplete, shapeData } from './answers.js';
import { buildPdf } from './signedPdf.js';
import { announce } from './bus.js';

export const isService = (d) => d.branch === 'serviceagreement';

/** When a contract has a service agreement, it is first: nothing else opens until it is signed. */
export const contractorLocked = (contract, doc) =>
  !isService(doc) && contract.documents.some((d) => isService(d) && !d.contractor?.signedAt);
export const countersignLocked = (contract, doc) =>
  !isService(doc) && contract.documents.some((d) => isService(d) && d.status !== 'completed');

export const clientIp = (req) => (req.ip || '').replace(/^::ffff:/, '').replace(/^::1$/, '127.0.0.1');

export function log(contract, actor, type, detail, req) {
  contract.events.push({ actor, type, detail, ip: req ? clientIp(req) : undefined });
}

export const docName = (d) => (isService(d) ? `Service Agreement (${d.variant})` : `Schedule A, Division ${d.division} (${d.variant})`);

export function refreshStatus(contract) {
  if (contract.status === 'voided') return;
  const s = contract.documents.map((d) => d.status);
  contract.status = s.includes('awaiting_contractor') ? 'awaiting_contractor'
    : s.includes('awaiting_countersign') ? 'awaiting_countersign' : 'completed';
}

/** Copies a template into a contract together with the terms Big Star fills in. */
export async function draftDocument(contract, templateId, values, branch) {
  const t = await Template.findById(templateId).lean();
  if (!t || t.branch !== branch) throw new BadRequest(branch === 'schedulea' ? 'Choose a Schedule A.' : 'Choose a service agreement.');
  if (t.status !== 'ready') throw new BadRequest(`${t.filename} is not ready to use. Open it in the library and check it first.`);
  const doc = {
    branch, template: t._id, templateVersion: t.version, filename: t.filename, variant: t.variant, division: t.division,
    location: t.location, client: t.client, year: t.year, agreementType: t.agreementType, rates: t.rates, sourceSha256: t.sha256,
    pageCount: t.pageCount, pageSizes: t.pageSizes, sections: t.sections, fields: t.fields, values: {}, data: {},
    markModified() {},
  };
  autofill(doc, contract, 'staff');
  applyAnswers(doc, 'staff', values);
  requireComplete(doc, 'staff');
  doc.data = shapeData(doc);
  delete doc.markModified;
  return doc;
}

/** Final copy: stamped, hashed and stored with the contract. */
export async function execute(contract, doc) {
  const t = await Template.findById(doc.template).select('+file');
  doc.status = 'completed';
  doc.completedAt = new Date();
  doc.data = shapeData(doc);
  const { bytes, sha256 } = await buildPdf(t.file, doc, contract, { record: true });
  doc.executedPdf = bytes;
  doc.executedSha256 = sha256;
}

export async function sendPdf(res, contract, docId) {
  const doc = contract.documents.id(docId);
  if (!doc) throw new BadRequest('That document is not part of this contract.');
  let bytes;
  if (doc.status === 'completed') {
    const full = await Contract.findById(contract._id).select('+documents.executedPdf');
    bytes = full.documents.id(docId).executedPdf;
  }
  if (!bytes) {
    const t = await Template.findById(doc.template).select('+file');
    ({ bytes } = await buildPdf(t.file, doc, contract, { record: Boolean(doc.contractor?.signedAt) }));
  }
  const name = `${contract.number} ${isService(doc) ? 'Service Agreement' : `DIV${doc.division} Schedule A`} ${contract.contractor.company}.pdf`.replace(/[^\w .&-]/g, '');
  res.type('pdf').set('Content-Disposition', `inline; filename="${name}"`).set('Cache-Control', 'no-store').send(Buffer.from(bytes));
}

export const changed = (contract, event) => announce('contracts', { id: String(contract._id), number: contract.number, company: contract.contractor.company, event });
