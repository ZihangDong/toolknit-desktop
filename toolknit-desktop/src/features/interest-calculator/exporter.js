import { writeUniqueBinaryFile } from '../../platform/binary-output.js';

export function createInterestExporter({ isTauri = false, getOutputDir, getInvoke, download, assertActive = () => {} }) {
  return async csv => {
    const bytes = new TextEncoder().encode(csv);
    const fileName = 'interest-calculation.csv';
    if (isTauri) {
      const directory = await getOutputDir('Interest_Calculator');
      assertActive();
      const invoke = await getInvoke();
      assertActive();
      return writeUniqueBinaryFile(invoke, { directory, fileName, bytes });
    }
    assertActive();
    download(new Blob([bytes], { type: 'text/csv;charset=utf-8' }), fileName);
    return null;
  };
}
