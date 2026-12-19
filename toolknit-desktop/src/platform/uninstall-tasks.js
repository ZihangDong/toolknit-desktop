export const activeTaskRows = center => center.list().filter(row => ['queued', 'running', 'cancelling'].includes(row.state));

export function activeLocalWork(window) {
  const work = [];
  window.dispatchEvent(new CustomEvent('toolknit:uninstall-local-work', { detail: work }));
  return work;
}

export function installUninstallTaskHandler({ window, invoke, Channel, center }) {
  let handling = false;
  window.addEventListener('toolknit:prepare-uninstall', async ({ detail }) => {
    if (handling) return;
    handling = true;
    const wasInert = window.document.body.inert;
    window.document.body.inert = true;
    const complete = outcome => invoke('complete_uninstall_tasks', { outcome });
    const tasks = () => activeTaskRows(center);
    const delay = () => new Promise(resolve => setTimeout(resolve, 250));
    try {
      const initial = tasks();
      let { quiet, recording, converting, recordingFileWork } = detail;
      const localWork = () => activeLocalWork(window);
      const work = localWork();
      const labels = initial.map(row => row.label);
      if (recording) labels.unshift('屏幕录制 / Screen recording');
      if (recordingFileWork) labels.unshift('录屏导出或恢复 / Recording export or recovery');
      labels.unshift(...work.map(item => item.label));
      if (converting && !initial.length) labels.push('文件转换或转写 / Conversion or transcription');
      const reply = new Channel();
      const decision = new Promise(resolve => { reply.onmessage = resolve; });
      await invoke('uninstall_task_choice', { labels, quiet, canStop: recording || converting || work.some(item => item.stop) || initial.some(row => row.canCancel), reply });
      const choice = await decision;
      // Waiting leaves existing task controls available, including manual stop.
      if (choice === 'wait') window.document.body.inert = wasInert;
      if (choice === 'cancel' || choice === 'blocked') {
        await complete(choice);
        return;
      }
      if (choice === 'stop') {
        for (const item of work) await item.stop?.();
        if (recording) await complete('stop-recording');
        // Cancel queued rows first so releasing the native worker cannot
        // start another queued conversion during shutdown.
        const ordered = [...initial].sort((a, b) => Number(b.state === 'queued') - Number(a.state === 'queued'));
        for (const row of ordered) if (row.canCancel && !await center.cancel(row.id)
          && tasks().some(active => active.id === row.id && active.canCancel)) {
          await complete('blocked');
          return;
        }
        if (converting && !initial.some(row => row.canCancel && row.state !== 'queued')) await complete('stop-conversion');
      }
      for (;;) {
        [recording, converting, recordingFileWork] = await invoke('uninstall_task_status');
        if (!recording && !converting && !recordingFileWork && localWork().length === 0 && tasks().length === 0) break;
        await delay();
      }
      center.flush();
      window.document.body.inert = true;
      await complete('ready');
    } catch {
      await complete('blocked').catch(() => {});
    } finally {
      window.document.body.inert = wasInert;
      handling = false;
    }
  });
}
