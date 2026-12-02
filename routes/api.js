import { Router, json, raw } from 'express';
import * as templates from '../controllers/templateController.js';
import * as contracts from '../controllers/contractController.js';
import * as sign from '../controllers/signController.js';
import { servePage } from '../services/pageImages.js';
import { streamChanges } from '../services/bus.js';

const api = Router();

// Library
api.post('/templates/upload', raw({ type: 'application/pdf', limit: '40mb' }), templates.uploadTemplate);
api.use(json({ limit: '4mb' }));
api.get('/templates', templates.listTemplates);
api.get('/templates/:id', templates.getTemplate);
api.get('/templates/:id/file', templates.getTemplateFile);
api.patch('/templates/:id', templates.updateTemplate);
api.post('/templates/:id/redetect', templates.redetectTemplate);
api.get('/pages/:sha/:n', servePage);

// Contracts (Big Star)
api.get('/contracts', contracts.listContracts);
api.get('/contracts/export.csv', contracts.exportCsv);
api.post('/contracts', contracts.createContract);
api.get('/contracts/:id', contracts.getContract);
api.post('/contracts/:id/schedules', contracts.addSchedule);
api.post('/contracts/:id/void', contracts.voidContract);
api.patch('/contracts/:id/documents/:docId', contracts.updateTerms);
api.post('/contracts/:id/documents/:docId/countersign', contracts.countersign);
api.get('/contracts/:id/documents/:docId/pdf', contracts.contractPdf);

// Signing (contractor, by private link)
api.get('/sign/:token', sign.openLink);
api.put('/sign/:token/details', sign.confirmDetails);
api.put('/sign/:token/presentation', sign.presentationDone);
api.put('/sign/:token/adopt', sign.adopt);
api.patch('/sign/:token/documents/:docId', sign.saveProgress);
api.post('/sign/:token/documents/:docId/sign', sign.signDocument);
api.get('/sign/:token/documents/:docId/pdf', sign.signerPdf);

api.get('/events', streamChanges);

api.use((req, res) => res.status(404).json({ error: 'Not found.' }));

export default api;
