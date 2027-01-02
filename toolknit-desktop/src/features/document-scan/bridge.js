import { tauriCorePromise } from '../../platform/tauri-runtime.js';
import { exportBytes } from './media.js';

export function createBridge(native) {
  async function invoke(command, args, options) {
    return (await tauriCorePromise).invoke(command, args, options);
  }
  return {
    native,
    discover: () => invoke('scan_discover'),
    connect: id => invoke('scan_connect', { id }),
    cancel: job => invoke('scan_cancel', { job }),
    folder: () => invoke('scan_folder'),
    conflicts: (folder, names) => native ? invoke('scan_conflicts', { folder, names }) : [],
    open: (path, folder) => invoke(folder ? 'open_path' : 'scan_open', { path }),
    async scan(job, id, settings, receive) {
      const { Channel } = await tauriCorePromise;
      const pages = new Channel();
      let finish, error, chain = Promise.resolve();
      const done = new Promise(resolve => { finish = resolve; });
      pages.onmessage = bytes => {
        if (bytes.byteLength < 32) {
          finish(new TextDecoder().decode(bytes));
          return;
        }
        chain = chain.then(() => {
          if (!error) return receive(new Blob([bytes], { type: 'image/bmp' }));
        }).catch(reason => {
          error = reason;
          return invoke('scan_cancel', { job }).catch(() => {});
        });
      };
      await invoke('scan_start', { job, id, settings, pages });
      let timer;
      try {
        const status = await Promise.race([done, new Promise(resolve => {
          timer = setTimeout(() => resolve('driver'), 30000);
        })]);
        await chain;
        if (error) throw error;
        if (status !== 'ok') throw new Error(status);
      } finally { clearTimeout(timer); }
    },
    async save(item, folder, overwrite) {
      const bytes = await exportBytes(item);
      if (native) {
        const header = new TextEncoder().encode(JSON.stringify({ folder, name: item.name, overwrite }));
        if (header.length > 6000) throw new Error('name');
        return invoke('scan_write', bytes, { headers: { 'x-toolknit-output': btoa(String.fromCharCode(...header)) } });
      }
      const link = document.createElement('a');
      link.download = item.name;
      link.href = URL.createObjectURL(new Blob([bytes]));
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
      return item.name;
    }
  };
}
