import { initTableScanTool } from '../document-capture/table-tool.js';

export function initPdfToExcelTool(context) {
  return initTableScanTool(context, { toolId: 'pdf-to-excel', extractPdfText: true });
}
