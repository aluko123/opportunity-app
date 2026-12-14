// Library entry (used by local-runner). The Azure Functions host loads src/functions/*.ts instead (package.json "main").
export { mapLead, type LeadMapping } from './lead/mapLead.js';
export { processLead, leadStatusFor, type ProcessLeadOptions, type ProcessLeadResult } from './lead/processLead.js';
