import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** Preserve the original failure even when a page has crashed or held fonts. */
export async function captureBrowserFailure(browser, output, error, prefix = 'failure') {
  try {
    await mkdir(output, { recursive: true });
    const evidence = { error: error?.stack || String(error), pages: [] };
    let index = 0;
    for (const context of browser?.contexts() || []) for (const page of context.pages()) {
      const row = { url: page.url(), screenshot: `${prefix}-${index++}.png` };
      let session;
      try {
        // Unlike page.screenshot(), CDP does not wait for deliberately held
        // fonts. This also captures a startup mask before scripts respond.
        session = await context.newCDPSession(page);
        const { data } = await session.send('Page.captureScreenshot', { format: 'png' });
        await writeFile(path.join(output, row.screenshot), Buffer.from(data, 'base64'));
      } catch (captureError) { row.captureError = captureError.message; }
      finally { await session?.detach().catch(() => {}); }
      evidence.pages.push(row);
    }
    await writeFile(path.join(output, `${prefix}.json`), JSON.stringify(evidence, null, 2));
  } catch (captureError) { console.error('Could not save browser failure evidence:', captureError.message); }
}
