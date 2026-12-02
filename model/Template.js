import mongoose from 'mongoose';

const { Schema } = mongoose;

/** One blank on the page. x, y, w and h are fractions of the page, measured from the top left. */
export const FieldSchema = new Schema({
  id: { type: String, required: true },
  key: { type: String, required: true }, // where the answer lands in the saved data, e.g. incentives.1.days
  label: { type: String, required: true },
  type: { type: String, enum: ['text', 'number', 'money', 'date', 'time', 'days', 'signature', 'initials'], default: 'text' },
  fillBy: { type: String, enum: ['staff', 'contractor', 'countersigner'], default: 'staff' },
  required: { type: Boolean, default: true },
  group: String,
  source: String, // filled automatically, e.g. contractor.company
  unit: String,
  page: { type: Number, required: true },
  x: Number,
  y: Number,
  w: Number,
  h: Number,
  slots: { type: [{ _id: false, x: Number, w: Number }], default: undefined },
}, { _id: false });

const TemplateSchema = new Schema({
  branch: { type: String, enum: ['serviceagreement', 'schedulea'], required: true, index: true },
  filename: { type: String, required: true },
  sha256: { type: String, required: true, index: true },
  version: { type: Number, default: 1 },
  // ready: usable. needs_review: something could not be read.
  // archived: the file was removed. superseded: a newer file took its place.
  status: { type: String, enum: ['ready', 'needs_review', 'archived', 'superseded'], default: 'ready', index: true },
  warnings: [String],
  division: Number,
  variant: String,
  year: Number,
  agreementType: { type: String, enum: ['STANDARD', 'TUI'], default: 'STANDARD' },
  location: String,
  client: String,
  rates: [{ _id: false, label: String, amount: Number }],
  tiers: [{ _id: false, range: String, payment: String }],
  sections: [{ _id: false, title: String, level: Number, page: Number, y: Number }],
  pageCount: Number,
  pageSizes: [{ _id: false, width: Number, height: Number }],
  fields: [FieldSchema],
  text: { type: [String], select: false },
  file: { type: Buffer, select: false }, // the exact PDF, so a contract keeps the version it was signed on
}, { timestamps: true });

TemplateSchema.index({ branch: 1, filename: 1, version: -1 });

export default mongoose.model('Template', TemplateSchema);
