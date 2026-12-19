/** Collect actual font bodies, including imports emitted outside assets/fonts. */
export function trackBrowserFonts(page) {
  const rows = new Map();
  const isFont = request => request.resourceType() === 'font'
    || /\.(?:woff2?|otf|ttf|eot)$/i.test(new URL(request.url()).pathname);
  page.on('request', request => {
    if (!isFont(request)) return;
    let finish;
    const done = new Promise(resolve => { finish = resolve; });
    rows.set(request, { request, url: request.url(), done, finish });
  });
  page.on('response', response => {
    const row = rows.get(response.request());
    if (!row) return;
    void response.body().then(body => row.finish({ bytes: body.byteLength, status: response.status() }), error => row.finish({ error: String(error) }));
  });
  page.on('requestfailed', request => rows.get(request)?.finish({ bytes: 0, failed: true }));
  return async function measureBefore(readyMs) {
    const origin = await page.evaluate(() => performance.timeOrigin);
    const requested = [...rows.values()].filter(row => {
      const start = row.request.timing().startTime;
      if (!Number.isFinite(start)) throw new Error('Missing font request timestamp');
      return start <= origin + readyMs;
    });
    const unique = new Map();
    for (const row of requested) {
      let timer;
      const response = await Promise.race([row.done, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Font response did not finish: ' + row.url)), 15000); })]).finally(() => clearTimeout(timer));
      if (response.error) throw new Error('Font response body unavailable: ' + response.error);
      const result = { url: row.url, startTime: row.request.timing().startTime - origin, ...response };
      if (!unique.has(row.url) || unique.get(row.url).bytes < result.bytes) unique.set(row.url, result);
    }
    return { bytes: [...unique.values()].reduce((sum, row) => sum + row.bytes, 0), resources: [...unique.values()] };
  };
}
