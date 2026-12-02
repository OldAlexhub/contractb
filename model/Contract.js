import mongoose from 'mongoose';
import { FieldSchema } from './Template.js';

const { Schema } = mongoose;

const MarkSchema = new Schema({
  image: String, // PNG data URL
  method: { type: String, enum: ['typed', 'drawn'] },
  adoptedAt: Date,
}, { _id: false });

const PartySchema = new Schema({
  name: String,
  title: String,
  signature: MarkSchema,
  initials: MarkSchema,
  signedAt: Date,
  ip: String,
  userAgent: String,
}, { _id: false });

const DocumentSchema = new Schema({
  branch: { type: String, enum: ['serviceagreement', 'schedulea'], required: true },
  template: { type: Schema.Types.ObjectId, ref: 'Template', required: true },
  templateVersion: Number,
  filename: String,
  variant: String,
  division: Number,
  location: String,
  client: String,
  year: Number,
  agreementType: String,
  rates: [{ _id: false, label: String, amount: Number }],
  sourceSha256: String,
  pageCount: Number,
  pageSizes: [{ _id: false, width: Number, height: Number }],
  sections: [{ _id: false, title: String, level: Number, page: Number, y: Number }],
  fields: [FieldSchema], // copied at creation, so later template edits never change a contract
  values: { type: Schema.Types.Mixed, default: {} }, // answer per field id
  data: { type: Schema.Types.Mixed, default: {} }, // the same answers, named and nested for reporting
  status: { type: String, enum: ['awaiting_contractor', 'awaiting_countersign', 'completed'], default: 'awaiting_contractor' },
  contractor: PartySchema,
  countersigner: PartySchema,
  completedAt: Date,
  executedSha256: String,
  executedPdf: { type: Buffer, select: false },
}, { minimize: false });

const ContractSchema = new Schema({
  number: { type: String, unique: true },
  token: { type: String, unique: true, select: false },
  status: { type: String, enum: ['awaiting_contractor', 'awaiting_countersign', 'completed', 'voided'], default: 'awaiting_contractor', index: true },
  effectiveDate: String,
  contractor: {
    company: { type: String, required: true, trim: true },
    signerName: { type: String, required: true, trim: true },
    title: { type: String, trim: true },
    email: { type: String, trim: true, lowercase: true },
    phone: { type: String, trim: true },
  },
  adopted: { signature: MarkSchema, initials: MarkSchema }, // the contractor's signature, adopted once and reused
  consentAt: Date,
  presentedAt: Date, // the contract presentation played to its end
  documents: [DocumentSchema],
  events: [{ _id: false, at: { type: Date, default: Date.now }, actor: String, type: { type: String }, detail: String, ip: String }],
}, { timestamps: true, minimize: false });

const Counter = mongoose.model('Counter', new Schema({ _id: String, seq: { type: Number, default: 0 } }));

export async function nextContractNumber() {
  const year = new Date().getFullYear();
  const c = await Counter.findByIdAndUpdate(`contract-${year}`, { $inc: { seq: 1 } }, { returnDocument: 'after', upsert: true });
  return `BST-${year}-${String(c.seq).padStart(4, '0')}`;
}

export default mongoose.model('Contract', ContractSchema);
