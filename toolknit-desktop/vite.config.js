import { defineConfig } from "vite";
import { fileURLToPath } from 'node:url';
import { pdfjsAssets } from './scripts/lib/pdfjs-assets.mjs';
import { createThemeEngine } from './src/app/theme-palette.js';
import { createFrontendDiagnostics } from './src/platform/frontend-diagnostics.js';

const desktopRoot = fileURLToPath(new URL('.', import.meta.url)).replaceAll('\\', '/');
const generatedPaths = ['cli/lib/core', 'cli/lib/shared', 'tmp', 'output', '.cache', '.codex-build']
  .map(directory => desktopRoot + directory + '/**');

function markdownRendererModules() {
  const id = 'virtual:markdown-renderer-modules';
  let production;
  return {
    name: 'toolknit-markdown-renderer-modules',
    configResolved(config) { production = config.command === 'build'; },
    resolveId(source) { if (source === id) return '\0' + id; },
    async load(source) {
      if (source !== '\0' + id) return;
      const modules = [['loadKatex', 'katex'], ['loadMermaidModule', 'mermaid']];
      const entries = [];
      for (const [loader, packageName] of modules) {
        if (!production) {
          entries.push('export const ' + loader + ' = () => import(' + JSON.stringify(packageName) + ');');
          continue;
        }
        const entry = await this.resolve(packageName, desktopRoot + 'src/features/markdown-editor/controller.js');
        if (!entry) this.error('Unable to resolve Markdown renderer ' + packageName);
        const chunk = this.emitFile({ type: 'chunk', id: entry.id, name: packageName, preserveSignature: 'strict' });
        entries.push('export const ' + loader + ' = attempt => load(import.meta.ROLLUP_FILE_URL_' + chunk + ', attempt);');
      }
      return `
        function load(url, attempt) {
          // Chromium can retain a failed import for the lifetime of the page.
          const entry = new URL(url, import.meta.url);
          if (attempt) entry.searchParams.set('retry', attempt);
          return import(/* @vite-ignore */ entry.href);
        }
        ${entries.join('\n')}
      `;
    }
  };
}

export default defineConfig(async ({ mode }) => ({
  plugins: [pdfjsAssets(), markdownRendererModules(), {
    name: 'toolknit-frontend-diagnostics-bootstrap',
    transformIndexHtml: { order: 'pre', handler: html => html.replace('<!-- toolknit-frontend-diagnostics-bootstrap -->',
      `<script data-tk-frontend-diagnostics-bootstrap>(${createFrontendDiagnostics.toString()})({invoke:(command,args)=>window.__TAURI_INTERNALS__.invoke(command,args)});</script>`) }
  }, {
    name: 'toolknit-theme-bootstrap',
    transformIndexHtml: { order: 'pre', handler: html => html.replace('<!-- toolknit-appearance-bootstrap -->',
      `<script data-tk-appearance-bootstrap>(${createThemeEngine.toString()})().bootstrap(document, window);</script>`) }
  }, {
    name: 'toolknit-release-html',
    apply: 'build',
    // Windows checkouts may use CRLF. Normalize the shipped HTML before Vite emits it.
    transformIndexHtml: { order: 'post', handler: html => html.replaceAll('\r\n', '\n')
      .replace(/^[\t ]*<!-- (?:[^\n]+ mounts with its lazy feature\.|[^\n]+ is mounted by src\/app\/static-template-bootstrap\.js\.) -->[\t ]*\n/gm, '') }
  }],
  clearScreen: false,
  server: {
    // Tauri's Windows WebView resolves the trusted development origin as
    // localhost. Listen on IPv4 so that the WebView can reach it even when
    // Node's default localhost binding prefers IPv6.
    host: "0.0.0.0",
    port: 1420,
    strictPort: true,
    hmr: mode !== 'tauri-debug',
    watch: {
      // Generated files are replaced or locked by conversion/build tasks.
      // Keep them out of HMR to avoid redundant reloads and Windows EBUSY.
      ignored: [
        "**/src-tauri/**", "**/cli/vendor/**", "**/cli/resources/**", "**/cli/*.tgz",
        ...generatedPaths,
      ],
    },
  },
  build: {
    manifest: true,
    sourcemap: false,
    rollupOptions: {
      input: {
        main: "index.html",
        screenshot: "screenshot.html",
        fileSearch: "file-search.html",
        recordingToolbar: "recording-toolbar.html",
      },
    },
  },
}));
