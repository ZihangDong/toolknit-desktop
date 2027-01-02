import { startExpandedReminders } from './features/expanded-tools/scheduler.js';
      import { createElement as createLucideElement, createIcons, icons } from './shared/icons.js';
      import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.mjs?url';
      import { initPlasma } from './plasma.js';
      import { getLang, setLang, applyTranslations, onLangChange, t } from './i18n.js';
      import { initUpdateDialog } from './update-dialog.js';
      import { compareVersions, createUpdateService, UPDATE_DOWNLOAD_PAGE } from './update-service.js';
      import { readResponseTextLimited } from './core/bounded-response.js';
      import { createLazyToolRegistry } from './app/lazy-tool-registry.js';
      import { reportFeatureFailure } from './platform/feature-diagnostics.js';
      import { openWordDocumentSession } from './app/word-document-handoff.js';
      import { initUiSoundController } from './app/ui-sound-controller.js';
      import { createAiKeyStore } from './app/ai-key-store.js';
      import { createAiSettingsRuntime } from './app/ai-settings-runtime.js';
      import { createExternalLinksRuntime } from './app/external-links-runtime.js';
      import { createAutostartRuntime } from './app/autostart-runtime.js';
      import { createRecordingModeRuntime } from './app/recording-mode-runtime.js';
      import { createLocalTranslationSettings } from './app/local-translation-runtime.js';
      import { createLocalOcrSettings } from './app/local-ocr-runtime.js';
      import { createHomeCustomToolsRuntime } from './app/home-custom-tools-runtime.js';
      import { createScreenshotContextRuntime } from './app/screenshot-context-runtime.js';
      import { createAuxiliaryToolNavigation } from './app/auxiliary-tool-navigation.js';
      import { createFileSearchContextRuntime } from './app/file-search-context-runtime.js';
      import { createHomeExplorerRuntime } from './app/home-explorer-runtime.js';
      import { APP_VERSION } from './app/release-series.js';
      import { createFontSettingsRuntime } from './app/font-settings-runtime.js';
      import { createStartupRuntime } from './app/startup-runtime.js';
      import { createReleaseAnnouncementRuntime } from './app/release-announcement-runtime.js';
      import { createWindowRuntime } from './app/window-runtime.js';
      import { createNativeUpdateClient, createUpdateRuntime, scheduleAutomaticUpdateCheck } from './app/update-runtime.js';
      import { createModalRuntime, createModalSession } from './app/modal-runtime.js';
      import { createPageTransitionRuntime } from './app/page-transition-runtime.js';
      import { createThemeRuntime } from './app/theme-runtime.js';
      import { createOutputRuntime, OUTPUT_ROOT_KEY, displayFilesystemPath } from './app/output-runtime.js';
      import {
        createDependencyHelpers,
        dependencyProgressPercent,
        downloadAmount,
        updateDependencyProgress,
        formatDependencyBytes,
        isManagedRuntime,
        normalizeLibreOfficeAvailability
      } from './app/dependency-helpers.js';
      import { createDownloadRows } from './app/dependency-rows.js';
      import {
        createBackgroundRuntime,
        CUSTOM_BACKGROUND_CHANGE_EVENT,
        CUSTOM_BACKGROUND_STORAGE_KEY
      } from './app/background-runtime.js';
      import { LAZY_TOOL_SPECS } from './features/lazy-tools.js';
      import { normalizeDesktopBytes } from './features/ppt-workflows/shared.js';
      import { currentMonitor, getCurrentWindow, LogicalSize, tauriCorePromise, tauriEventPromise, loadTauriApp } from './platform/tauri-runtime.js';
      import { formatFileSize } from './shared/file-size.js';
      import { escapeHtml } from './shared/html.js';
      import { getLegalContent } from './legal-data.js';
      import { createAiRequestRuntime } from './app/ai-request-runtime.js';
      import { extractJson } from './app/json-extractor.js';
      import { createToastManager } from './app/toast-manager.js';
      import { bindPdfCapacitySettings, refreshPdfCapacity } from './app/pdf-capacity-runtime.js';
      import { bindCaptureRecovery } from './app/capture-recovery-runtime.js';
      import { createHelpCenterRuntime } from './app/help-center-runtime.js';
      import { createSettingsNavigationRuntime } from './app/settings-navigation-runtime.js';
      import { createDeveloperSettingsRuntime } from './app/developer-settings-runtime.js';
      import { bindGlobalToolPageChrome, moveFocusOutOfHiddenRegion } from './shared/tool-page-shell.js';
      import { createHomeController } from './app/home-controller.js';
      import { createShortcutSettingsRuntime } from './app/shortcut-settings-runtime.js';
      import { matchesShortcut } from './app/shortcuts.js';
      import { createCustomBackgroundSettingsRuntime } from './app/custom-background-settings-runtime.js';
      import { TaskRunner } from '../shared/task-runtime.mjs';
      import { createQuickLauncher } from './features/workbench/launcher.js';
      import { safeStorage, getLocalStorage } from './platform/safe-storage.js';
      import { createWorkbenchBackgroundRuntime } from './app/workbench-background-runtime.js';
      // Keep custom tool menus, but preserve native editing menus in text fields.
      document.addEventListener('contextmenu', (e) => {
        if (import.meta.env.DEV) return;
        if (e.target.closest('input, textarea, select, [contenteditable="true"]')) return;
        if (e.target.closest('.audio-list-item')) return;
        if (e.target.closest('.cleanup-large-files-table tr[data-path], .cleanup-large-files-context-menu')) return;
        e.preventDefault();
      });

      const WINDOW_RESIZE_KEY = 'toolknit.window-resizable.v1';
      // Keep the native constraint low enough for compact and high-DPI laptop
      // work areas. Individual pages already switch to their compact layouts
      // before this floor, while larger screens receive their preferred size
      // from the native startup fitting below.
      const WINDOW_MIN_WIDTH = 720;
      const WINDOW_MIN_HEIGHT = 480;
      const WINDOW_ABSOLUTE_MIN_WIDTH = 480;
      const WINDOW_ABSOLUTE_MIN_HEIGHT = 360;
      const WINDOW_SAFE_MARGIN = 32;
      const isTauri = typeof window !== 'undefined' && !!window.__TAURI_INTERNALS__;
      let lazyFeatureRegistry = null;
      let customBackgroundSettingsRuntime = null;

      function syncCustomBackgroundPreviewPlayback() {
        customBackgroundSettingsRuntime?.syncPreviewPlayback?.();
      }

      async function readTextStatsDocument(file) {
        const { readTextDocument } = await import('./shared/text-document-reader.js');
        return readTextDocument(file, {
          isTauri,
          fallbackName: t('home.textStats.document'),
          onTrim: max => window.showToast?.(t('home.textStats.documentTrimmed', { max }))
        });
      }
      const isScreenPickerWindow = typeof window !== 'undefined'
        && new URLSearchParams(window.location.search).get('screen-picker') === '1';
      const appWindow = isTauri ? getCurrentWindow() : null;
      const pageTransition = createPageTransitionRuntime();
      const themeRuntime = createThemeRuntime({
        enabled: !isScreenPickerWindow,
        pageTransition
      });

      const aiKeyStore = createAiKeyStore({ isTauri, tauriCorePromise });
      const aiApiKeyReady = aiKeyStore.ready;
      const getAiApiKey = aiKeyStore.get;
      const persistAiApiKey = aiKeyStore.set;
      const removeAiApiKey = aiKeyStore.remove;
      const clearLegacyAiApiKeys = aiKeyStore.clearLegacy;

      // Global UI feedback is intentionally kept separate from tool audio
      // contexts (BPM, typing and audio clipping). It is synthesized locally,
      // so no asset download or additional permission is required.
      initUiSoundController({ isScreenPickerWindow });
      if (isScreenPickerWindow) {
        setTimeout(() => {
          import('./features/color-extractor/screen-picker.js')
            .then(({ bootstrapScreenPickerOverlay }) => bootstrapScreenPickerOverlay())
            .catch(error => reportFeatureFailure('color-extractor', 'screen-picker-bootstrap', error));
        }, 0);
      }

      const backgroundRuntime = createBackgroundRuntime({
        isTauri,
        tauriCorePromise,
        initPlasma,
        allowCustomBackground: themeRuntime.allowsCustomBackground,
        onThemeChange: themeRuntime.subscribe,
        onHomeBackgroundChanged: () => syncHomeV2Background(),
        onPreviewPlaybackSync: () => syncCustomBackgroundPreviewPlayback?.()
      });
      const syncCustomHomeBackground = backgroundRuntime.syncHome;
      const initStandardToolPlasma = backgroundRuntime.mountTool;
      const disposeStandardToolPlasma = backgroundRuntime.disposeTool;
      window.toolknitCustomBackground = {
        refresh: () => backgroundRuntime.refresh(),
        getConfig: backgroundRuntime.getConfig
      };
      window.toolknitToolBackground = {
        mount: initStandardToolPlasma,
        dispose: disposeStandardToolPlasma
      };
      window.addEventListener(CUSTOM_BACKGROUND_CHANGE_EVENT, () => {
        backgroundRuntime.refresh({ retry: true });
      });

      function readWindowResizeSetting() {
        try { return localStorage.getItem(WINDOW_RESIZE_KEY) === '1'; } catch { return false; }
      }

      function saveWindowResizeSetting(enabled) {
        try { localStorage.setItem(WINDOW_RESIZE_KEY, enabled ? '1' : '0'); } catch {}
        return Boolean(enabled);
      }

      const windowRuntime = createWindowRuntime({
        appWindow,
        isTauri,
        isScreenPickerWindow,
        tauriCorePromise,
        getTheme: themeRuntime.get,
        onThemeChange: themeRuntime.subscribe,
        translate: t,
        notify: message => window.showToast?.(message),
        refreshIcons: () => createIcons({ icons })
      });
      const {
        apply: applyWindowRadiusSetting,
        clampRadius: clampWindowRadius,
        handleControl: handleWindowControlAction,
        observeFrame: observeNativeWindowFrameState,
        pixels: windowRadiusPixels,
        read: readWindowRadiusSetting,
        repairChrome: repairNativeWindowChrome,
        save: saveWindowRadiusSetting,
        scheduleChromeRepair: scheduleNativeWindowChromeRepair,
        syncAfterLayout: syncWindowFrameAfterLayoutChange,
        syncFrame: syncWindowFrameState,
        syncRadiusAfterLayout: syncWindowRadiusAfterLayoutChange,
        initDragRegions: initNativeWindowDragRegions
      } = windowRuntime;

      applyWindowRadiusSetting();
      scheduleNativeWindowChromeRepair();
      observeNativeWindowFrameState();

      createIcons({ icons });
      applyTranslations();

      const modalRuntime = createModalRuntime();
      const {
        initA11y: initModalA11yStates,
        initOverflow: initModalOverflowTitles,
        scanOverflow: scanModalOverflowNode,
        syncA11y: syncModalA11yState,
        syncOverflowTitle: syncModalOverflowTitle
      } = modalRuntime;
      initModalA11yStates();
      initModalOverflowTitles();

      function enablePdfPageStageHorizontalWheel(stage) {
        if (!stage) return;
        stage.addEventListener('wheel', (event) => {
          if (event.ctrlKey || event.metaKey || stage.scrollWidth <= stage.clientWidth) return;
          const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY)
            ? event.deltaX
            : event.deltaY;
          if (!delta) return;

          const maxScrollLeft = stage.scrollWidth - stage.clientWidth;
          const nextScrollLeft = Math.max(0, Math.min(maxScrollLeft, stage.scrollLeft + delta));
          if (nextScrollLeft === stage.scrollLeft) return;

          event.preventDefault();
          stage.scrollLeft = nextScrollLeft;
        }, { passive: false });
      }

      document.querySelectorAll('.pdf-merge-page-stage').forEach(enablePdfPageStageHorizontalWheel);

      function stopDefaultDynamicBackground() {
      }

      function syncDefaultDynamicBackground() {
        stopDefaultDynamicBackground();
      }
      document.addEventListener('visibilitychange', syncDefaultDynamicBackground);
      window.addEventListener('pageshow', syncDefaultDynamicBackground);
      window.addEventListener('pagehide', stopDefaultDynamicBackground);
      syncDefaultDynamicBackground();

      let windowResizeQueue = Promise.resolve();
      async function adaptiveMinimumWindowSize() {
        if (!isTauri) return new LogicalSize(WINDOW_MIN_WIDTH, WINDOW_MIN_HEIGHT);
        try {
          const monitor = await currentMonitor();
          const scale = Number(monitor?.scaleFactor) || 1;
          const physicalSize = monitor?.workArea?.size;
          if (!physicalSize || scale <= 0) {
            return new LogicalSize(WINDOW_MIN_WIDTH, WINDOW_MIN_HEIGHT);
          }
          const usableWidth = Math.max(
            WINDOW_ABSOLUTE_MIN_WIDTH,
            (Number(physicalSize.width) / scale) - WINDOW_SAFE_MARGIN
          );
          const usableHeight = Math.max(
            WINDOW_ABSOLUTE_MIN_HEIGHT,
            (Number(physicalSize.height) / scale) - WINDOW_SAFE_MARGIN
          );
          return new LogicalSize(
            Math.max(WINDOW_ABSOLUTE_MIN_WIDTH, Math.min(WINDOW_MIN_WIDTH, usableWidth)),
            Math.max(WINDOW_ABSOLUTE_MIN_HEIGHT, Math.min(WINDOW_MIN_HEIGHT, usableHeight))
          );
        } catch (error) {
          console.info('operation=frontend stage=monitor-work-area outcome=fallback');
          return new LogicalSize(WINDOW_MIN_WIDTH, WINDOW_MIN_HEIGHT);
        }
      }

      function applyWindowResizeSetting(enabled = readWindowResizeSetting()) {
        const requested = Boolean(enabled);
        if (isScreenPickerWindow || !isTauri || !appWindow) return Promise.resolve(requested);

        // All native style changes share one queue. This prevents a fast
        // double-click from interleaving setResizable with unmaximize or a
        // delayed frame repair and leaving the toggle out of sync.
        windowResizeQueue = windowResizeQueue
          .catch(() => undefined)
          .then(async () => {
            await appWindow.setMinSize(await adaptiveMinimumWindowSize());
            await appWindow.setMaxSize(null);
            await repairNativeWindowChrome();

            if (!requested) {
              try {
                if (await appWindow.isMaximized()) await appWindow.unmaximize();
              } catch (error) {
                // A transient maximize-state read must not prevent the user
                // from changing the resizable setting itself.
                console.info('operation=frontend stage=window-restore outcome=fallback');
              }
            }
            await appWindow.setResizable(requested);

            const applied = await appWindow.isResizable();
            if (applied !== requested) {
              throw new Error(`Native resizable state mismatch: requested=${requested}, applied=${applied}`);
            }
            syncWindowFrameAfterLayoutChange();
            return applied;
          });
        return windowResizeQueue;
      }

      if (!isScreenPickerWindow) {
        const initialResizePreference = readWindowResizeSetting();
        void applyWindowResizeSetting(initialResizePreference).catch(error => {
          reportFeatureFailure('application', 'window-resize-preference', error);
        });
      }

      initNativeWindowDragRegions();

      const outputRuntime = createOutputRuntime({
        isTauri,
        tauriCorePromise,
        notify: message => window.showToast?.(message),
        translate: t
      });
      const configuredOutputRoot = outputRuntime.configuredRoot;
      const syncConfiguredOutputRoot = outputRuntime.syncConfiguredRoot;
      const getOutputDir = outputRuntime.getOutputDir;
      const outputParentFolder = outputRuntime.outputParentFolder;
      const displayOutputParentFolder = outputRuntime.displayOutputParentFolder;
      const openOutputFolder = outputRuntime.openFolder;
      const dependencyHelpers = createDependencyHelpers({
        translate: t,
        getLanguage: getLang,
        displayPath: displayFilesystemPath
      });
      const {
        detectedRuntimeLabel,
        dependencyStatusText,
        dependencyErrorMessage,
        dependencyInstallingDetail,
        runtimeMetadata
      } = dependencyHelpers;
      const transitionMask = document.getElementById('transitionMask');
      const appRoot = document.querySelector('.app');
      const homeController = createHomeController({
        root: document,
        transitionMask,
        appRoot,
        mainContent: document.querySelector('.main-content'),
        isTauri,
        appWindow,
        isScreenPickerWindow,
        handleWindowControlAction,
        syncCustomBackground: syncCustomHomeBackground,
        translate: t,
        onOpenTool: toolId => {
          if (!toolId || !LAZY_TOOL_SPECS[toolId]) return;
          void lazyFeatureRegistry?.open(toolId);
        }
      });
      const syncHomeV2Background = homeController.syncHomeBackground;
      const switchCategory = homeController.switchCategory;
      const launchToolFromHome = homeController.launchTool;
      homeController.bind();

      const settingsOverlay = document.getElementById('settingsOverlay');
      const settingsBtns = document.querySelectorAll('#settingsBtn, button[id$="V2Settings"]');
      const settingsBack = document.getElementById('settingsBack');
      const settingsContent = settingsOverlay?.querySelector('.settings-content');
      let helpCenterRuntime = null;

      // Language selection in settings
      const langOptionBtns = document.querySelectorAll('.settings-row.lang-options .lang-option');
      function syncLangButtons() {
        const current = getLang();
        langOptionBtns.forEach(btn => {
          btn.classList.toggle('active', btn.dataset.lang === current);
        });
      }
      langOptionBtns.forEach(btn => {
        btn.addEventListener('click', async () => {
          if (transitionMask?.classList.contains('visible') || btn.dataset.lang === getLang()) return;
          if (transitionMask) transitionMask.classList.add('visible');
          try { await setLang(btn.dataset.lang); }
          finally { transitionMask?.classList.remove('visible'); }
        });
      });
      onLangChange(syncLangButtons);
      syncLangButtons();

      const uiSoundToggle = document.getElementById('uiSoundToggle');
      const uiSoundStyleBtns = document.querySelectorAll('[data-sound-style]');
      const uiSoundPreview = document.getElementById('uiSoundPreview');

      function syncUiSoundControls(state = window.toolknitUiSound?.getState?.() || { enabled: true, style: '1' }) {
        const enabled = state.enabled !== false;
        uiSoundToggle?.classList.toggle('active', enabled);
        uiSoundToggle?.setAttribute('aria-pressed', enabled ? 'true' : 'false');
        uiSoundStyleBtns.forEach(button => {
          const active = String(button.dataset.soundStyle) === String(state.style);
          button.classList.toggle('active', active);
          button.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
        uiSoundPreview?.toggleAttribute('disabled', !enabled);
      }

      uiSoundToggle?.addEventListener('click', () => {
        const current = window.toolknitUiSound?.getState?.() || { enabled: true, style: '1' };
        const next = window.toolknitUiSound?.setEnabled?.(!current.enabled) || { ...current, enabled: !current.enabled };
        syncUiSoundControls(next);
        if (next.enabled) window.toolknitUiSound?.preview?.(next.style);
      });
      uiSoundStyleBtns.forEach(button => {
        button.addEventListener('click', () => {
          const style = String(button.dataset.soundStyle || '1');
          const next = window.toolknitUiSound?.setStyle?.(style) || { enabled: true, style };
          syncUiSoundControls(next);
          if (next.enabled) window.toolknitUiSound?.preview?.(style);
        });
      });
      uiSoundPreview?.addEventListener('click', () => {
        const state = window.toolknitUiSound?.getState?.() || { enabled: true, style: '1' };
        if (!state.enabled) return;
        window.toolknitUiSound?.preview?.(state.style);
      });
      window.addEventListener('toolknit-ui-sound-change', event => syncUiSoundControls(event.detail));
      syncUiSoundControls();

      const windowRadiusOptionBtns = document.querySelectorAll('.settings-radius-option[data-window-radius-mode]');
      const windowRadiusCustomInput = document.getElementById('windowRadiusCustomInput');
      const windowRadiusValue = document.getElementById('windowRadiusValue');
      const windowRadiusCustomWrap = document.getElementById('windowRadiusCustomWrap');
      const windowResizeToggle = document.getElementById('windowResizeToggle');
      let applyingWindowResizeSetting = false;

      function syncWindowResizeControl(enabled = readWindowResizeSetting()) {
        windowResizeToggle?.classList.toggle('active', enabled);
        windowResizeToggle?.setAttribute('aria-pressed', enabled ? 'true' : 'false');
        windowResizeToggle?.toggleAttribute('disabled', applyingWindowResizeSetting);
      }

      function syncWindowRadiusControls(setting = readWindowRadiusSetting()) {
        const radius = applyWindowRadiusSetting(setting);
        windowRadiusOptionBtns.forEach(btn => {
          btn.classList.toggle('active', btn.dataset.windowRadiusMode === setting.mode);
        });
        if (windowRadiusCustomInput) {
          windowRadiusCustomInput.value = String(clampWindowRadius(setting.custom));
          windowRadiusCustomInput.disabled = setting.mode !== 'custom';
        }
        if (windowRadiusValue) windowRadiusValue.textContent = `${radius}px`;
        windowRadiusCustomWrap?.classList.toggle('is-disabled', setting.mode !== 'custom');
      }

      windowRadiusOptionBtns.forEach(btn => {
        btn.addEventListener('click', () => {
          const current = readWindowRadiusSetting();
          const next = saveWindowRadiusSetting({
            mode: btn.dataset.windowRadiusMode || 'none',
            custom: current.custom
          });
          syncWindowRadiusControls(next);
        });
      });

      windowRadiusCustomInput?.addEventListener('input', () => {
        const next = saveWindowRadiusSetting({
          mode: 'custom',
          custom: windowRadiusCustomInput.value
        });
        windowRadiusOptionBtns.forEach(btn => {
          btn.classList.toggle('active', btn.dataset.windowRadiusMode === 'custom');
        });
        if (windowRadiusCustomInput) windowRadiusCustomInput.disabled = false;
        if (windowRadiusValue) windowRadiusValue.textContent = `${windowRadiusPixels(next)}px`;
        windowRadiusCustomWrap?.classList.remove('is-disabled');
      });

      windowRadiusCustomInput?.addEventListener('change', () => {
        syncWindowRadiusControls(readWindowRadiusSetting());
      });

      windowResizeToggle?.addEventListener('click', async () => {
        if (applyingWindowResizeSetting) return;
        const previous = readWindowResizeSetting();
        const next = !previous;
        applyingWindowResizeSetting = true;
        syncWindowResizeControl(previous);
        try {
          const applied = await applyWindowResizeSetting(next);
          saveWindowResizeSetting(applied);
          syncWindowResizeControl(applied);
        } catch (error) {
          reportFeatureFailure('application', 'window-resize-setting', error);
          syncWindowResizeControl(previous);
          window.showToast?.(getLang() === 'zh' ? '窗口拉伸设置应用失败，请重试。' : 'Failed to apply window resize setting. Please try again.');
        } finally {
          applyingWindowResizeSetting = false;
          syncWindowResizeControl(readWindowResizeSetting());
        }
      });

      syncWindowResizeControl();
      syncWindowRadiusControls();

      // Re-apply translations when language changes externally
      onLangChange(() => {
        applyTranslations();
        syncWindowRadiusControls();
      });

      async function ensureFfmpegAvailable() {
        if (!isTauri) return false;
        try {
          const { invoke } = await tauriCorePromise;
          return await invoke('check_ffmpeg');
        } catch (error) {
          reportFeatureFailure('application', 'ffmpeg-check', error);
          return false;
        }
      }

      // Storage path display + open folder
      const storagePathDisplay = document.getElementById('storagePathDisplay');
      const openStorageFolder = document.getElementById('openStorageFolder');
      const chooseStorageFolder = document.getElementById('chooseStorageFolder');
      async function refreshStoragePath() {
        if (!storagePathDisplay) return;
        if (!isTauri) { storagePathDisplay.textContent = '~/Downloads/ToolKnit'; return; }
        try {
          const { invoke } = await tauriCorePromise;
          const customRoot = await invoke('get_output_root');
          if (typeof customRoot === 'string' && customRoot.trim()) {
            localStorage.setItem(OUTPUT_ROOT_KEY, customRoot);
            storagePathDisplay.textContent = displayFilesystemPath(customRoot);
            return;
          }
          localStorage.removeItem(OUTPUT_ROOT_KEY);
          storagePathDisplay.textContent = displayFilesystemPath(await invoke('get_default_output_root'));
        } catch { storagePathDisplay.textContent = '--'; }
      }
      if (storagePathDisplay) {
        void syncConfiguredOutputRoot().then(refreshStoragePath);
      }
      chooseStorageFolder?.addEventListener('click', async () => {
        if (!isTauri) return;
        try {
          const { open } = await import('@tauri-apps/plugin-dialog');
          const selected = await open({ directory: true, multiple: false, title: '选择 ToolKnit 输出位置' });
          if (!selected || Array.isArray(selected)) return;
          const { invoke } = await tauriCorePromise;
          await invoke('set_output_root', { outputDir: selected });
          localStorage.setItem(OUTPUT_ROOT_KEY, selected);
          await refreshStoragePath();
          window.showToast?.(t('settings.storageFolderUpdated'));
        } catch (error) {
          reportFeatureFailure('application', 'output-folder-select', error);
          window.showToast?.(t('settings.storageFolderChooseFailed'));
        }
      });
      if (openStorageFolder) {
        openStorageFolder.addEventListener('click', async () => {
          if (!isTauri) return;
          try {
            const { invoke } = await tauriCorePromise;
            const customRoot = await invoke('get_output_root');
            const defaultRoot = await invoke('get_default_output_root');
            await invoke('open_path', { path: customRoot || defaultRoot });
          } catch (error) {
            reportFeatureFailure('application', 'output-folder-open', error);
            window.showToast?.(t('settings.storageFolderOpenFailed'));
          }
        });
      }

      onLangChange(() => {
        void refreshStoragePath();
      });

      // Toast is consumed by settings runtimes created below. Initialize it
      // before wiring those runtimes so the startup path never touches a
      // temporal-dead-zone binding and aborts the rest of application setup.
      const toastIconNodes = Object.freeze({
        info: icons.Info,
        success: icons.CircleCheck,
        warning: icons.TriangleAlert,
        error: icons.CircleAlert,
        close: icons.X
      });
      const toastManager = createToastManager({
        root: document,
        getLanguage: getLang,
        createIconElement: name => {
          const iconNode = toastIconNodes[name];
          return iconNode
            ? createLucideElement(iconNode, { 'aria-hidden': 'true', 'stroke-width': 2 })
            : null;
        }
      });
      const showToast = toastManager.show;
      const refreshPdfCapacitySettings = bindPdfCapacitySettings({ root: settingsOverlay, notify: showToast });
      window.showToast = showToast;
      window.alert = message => {
        try {
          showToast(message);
        } catch (error) {
          reportFeatureFailure('application', 'toast-render', error);
        }
      };

      // Custom background settings own import, preview and media cleanup.
      customBackgroundSettingsRuntime = createCustomBackgroundSettingsRuntime({
        root: document,
        windowRef: window,
        isTauri,
        tauriCorePromise,
        tauriEventPromise,
        settingsOverlay,
        storageKey: CUSTOM_BACKGROUND_STORAGE_KEY,
        changeEvent: CUSTOM_BACKGROUND_CHANGE_EVENT,
        allowCustomBackground: themeRuntime.allowsCustomBackground,
        onThemeChange: themeRuntime.subscribe,
        translate: t,
        showToast,
        onLanguageChange: onLangChange
      });
      // ===== Local interface font overrides =====
      const fontSettingsRuntime = createFontSettingsRuntime({
        root: document,
        windowRef: window,
        isTauri,
        tauriCorePromise,
        normalizeDesktopBytes,
        translate: t
      });

      // ===== Version update check =====
      const versionUpdateStatus = document.getElementById('versionUpdateStatus');
      const checkVersionUpdateBtn = document.getElementById('checkVersionUpdateBtn');
      const openAvailableUpdateBtn = document.getElementById('openAvailableUpdateBtn');
      const openReleasePageBtn = document.getElementById('openReleasePageBtn');
      const silentUpdateToggle = document.getElementById('silentUpdateToggle');
      const closeToTrayToggle = document.getElementById('closeToTrayToggle');
      const SILENT_UPDATE_KEY = 'toolknit.silent-update.v1';
      const CLOSE_TO_TRAY_KEY = 'toolknit.close-to-tray.v1';
      let silentUpdatesEnabled = false;
      let closeToTrayEnabled = true;
      try { silentUpdatesEnabled = localStorage.getItem(SILENT_UPDATE_KEY) === '1'; } catch {}
      try { closeToTrayEnabled = localStorage.getItem(CLOSE_TO_TRAY_KEY) !== '0'; } catch {}
      let automaticUpdateChecksReady = false;
      let disposeAutomaticUpdateCheck = null;
      const renderSilentUpdateToggle = () => {
        silentUpdateToggle?.setAttribute('aria-pressed', String(silentUpdatesEnabled));
      };
      const renderCloseToTrayToggle = () => {
        closeToTrayToggle?.setAttribute('aria-pressed', String(closeToTrayEnabled));
      };
      let updateDialogController = null;
      const updateRuntime = createUpdateRuntime({
        isTauri,
        fallbackVersion: APP_VERSION,
        updateService: createUpdateService(),
        compareVersions,
        translate: t,
        notify: showToast,
        statusElement: versionUpdateStatus,
        checkButton: checkVersionUpdateBtn,
        updateButton: openAvailableUpdateBtn,
        releaseButton: openReleasePageBtn,
        getDialogController: () => updateDialogController,
        openExternalUrl: url => openExternalUrl(url || UPDATE_DOWNLOAD_PAGE),
        loadAppVersion: async () => (await loadTauriApp()).getVersion()
      });
      const updateService = updateRuntime.service;
      const getLocalAppVersion = updateRuntime.getLocalAppVersion;
      const renderVersionUpdateStatus = updateRuntime.render;
      const setVersionUpdateState = updateRuntime.setState;
      const runVersionUpdateCheck = updateRuntime.runCheck;

      const updateNativeClient = createNativeUpdateClient({ isTauri: isTauri && !isScreenPickerWindow, tauriCorePromise });
      const configureSilentUpdates = async () => {
        try { await updateNativeClient?.configureSilentUpdates(silentUpdatesEnabled); }
        catch (error) { reportFeatureFailure('app-update', 'configure-silent-updates', error); }
      };
      const configureCloseToTray = async () => {
        try { await updateNativeClient?.configureCloseToTray(closeToTrayEnabled); }
        catch (error) { reportFeatureFailure('app-update', 'configure-close-to-tray', error); }
      };
      const refreshAutomaticUpdateChecks = () => {
        disposeAutomaticUpdateCheck?.();
        disposeAutomaticUpdateCheck = automaticUpdateChecksReady
          ? scheduleAutomaticUpdateCheck({
            enabled: isTauri && !isScreenPickerWindow,
            silent: silentUpdatesEnabled,
            runtime: updateRuntime,
            getDialogController: () => updateDialogController
          })
          : null;
      };
      renderSilentUpdateToggle();
      renderCloseToTrayToggle();
      void configureSilentUpdates();
      void configureCloseToTray();
      silentUpdateToggle?.addEventListener('click', () => {
        silentUpdatesEnabled = !silentUpdatesEnabled;
        try { localStorage.setItem(SILENT_UPDATE_KEY, silentUpdatesEnabled ? '1' : '0'); } catch {}
        renderSilentUpdateToggle();
        if (!silentUpdatesEnabled) updateRuntime.clearStaged();
        void configureSilentUpdates();
        refreshAutomaticUpdateChecks();
      });
      closeToTrayToggle?.addEventListener('click', () => {
        closeToTrayEnabled = !closeToTrayEnabled;
        try { localStorage.setItem(CLOSE_TO_TRAY_KEY, closeToTrayEnabled ? '1' : '0'); } catch {}
        renderCloseToTrayToggle();
        void configureCloseToTray();
      });

      checkVersionUpdateBtn?.addEventListener('click', () => void runVersionUpdateCheck());
      openAvailableUpdateBtn?.addEventListener('click', () => updateRuntime.openAvailableUpdate());
      openReleasePageBtn?.addEventListener('click', () => void updateRuntime.openReleasePage());

      void getLocalAppVersion().then(version => {
        if (updateRuntime.getState().kind === 'neutral') setVersionUpdateState('neutral', version);
      });

      onLangChange(renderVersionUpdateStatus);

      const shortcutSettings = createShortcutSettingsRuntime({
        root: document,
        isTauri,
        tauriCorePromise,
        tauriEventPromise,
        translate: t,
        showToast,
        onLanguageChange: onLangChange
      });
      let shortcutReturnFocus = null;
      let settingsReturnFocus = null;
      if (isTauri) {
        document.addEventListener('keydown', event => {
          if (event.repeat || event.target?.closest?.('input,textarea,select,[contenteditable="true"]')) return;
          const capture = matchesShortcut(event, 'captureFocused');
          if (!capture && !matchesShortcut(event, 'pickColorFocused')) return;
          event.preventDefault();
          void tauriCorePromise.then(({ invoke }) => capture
            ? invoke('quick_screenshot', { request: { action: 'start' } })
            : invoke('open_screen_color_picker'))
            .catch(() => showToast(t('settings.shortcuts.actionFailed')));
        });
      }

      // ===== Offline model manager and local transcription =====
      const MODEL_SOURCE_KEY = 'toolknit.transcription-model-source.v1';
      const offlineModelSummary = document.getElementById('offlineModelSummary');
      const manageOfflineModels = document.getElementById('manageOfflineModels');
      const transcriptionModelOverlay = document.getElementById('transcriptionModelOverlay');
      const transcriptionModelClose = document.getElementById('transcriptionModelClose');
      const transcriptionModelList = document.getElementById('transcriptionModelList');
      const transcriptionSourceOptions = document.getElementById('transcriptionSourceOptions');
      const dependencyGateOverlay = document.getElementById('dependencyGateOverlay');
      const dependencyGateTitle = document.getElementById('dependencyGateTitle');
      const dependencyGateDesc = document.getElementById('dependencyGateDesc');
      const dependencyGateList = document.getElementById('dependencyGateList');
      const dependencyGateProgress = document.getElementById('dependencyGateProgress');
      const dependencyGateProgressFill = document.getElementById('dependencyGateProgressFill');
      const dependencyGateProgressText = document.getElementById('dependencyGateProgressText');
      const dependencyGateError = document.getElementById('dependencyGateError');
      const dependencyGateCancel = document.getElementById('dependencyGateCancel');
      const dependencyGateInstall = document.getElementById('dependencyGateInstall');
      let transcriptionModels = [];
      let transcriptionModelProgress = new Map();
      let transcriptionDownloadSource = safeStorage.getItem(MODEL_SOURCE_KEY) || 'auto';
      let dependencyGateState = null;
      const gateModal = createModalSession({ root: dependencyGateOverlay, initialFocus: dependencyGateInstall,
        onClose: () => dependencyGateCancel?.click() });
      const transcriptionModal = createModalSession({ root: transcriptionModelOverlay, background: settingsOverlay,
        initialFocus: transcriptionModelClose, onClose: closeTranscriptionModelManager });
      // A settings download may still be running when a tool asks for it.
      // Reuse its native request and keep progress scoped to its owner.
      const downloads = new Map();
      const downloadRows = createDownloadRows({ translate: t, ...dependencyHelpers });
      const stopping = new Map();
      function downloadComponent(key, command, args) {
        if (downloads.has(key)) return downloads.get(key);
        const pending = tauriCorePromise.then(({ invoke }) => invoke(command, args)).then(value => {
          downloadRows.finish(key);
          return value;
        }, error => {
          downloadRows.finish(key, error);
          throw error;
        }).finally(() => {
          downloads.delete(key);
          if (key === 'ffmpeg') { ffmpegRuntimeProgress = null; renderFfmpegRuntime(); }
          else if (key === 'libreoffice') { libreOfficeRuntimeProgress = null; renderLibreOfficeRuntime(); }
          else { transcriptionModelProgress.delete(key); renderTranscriptionModels(); }
        });
        downloads.set(key, pending);
        return pending;
      }
      async function cancelComponent(component, key = component === 'model' ? 'small' : component) {
        // Native cancellation acknowledges the request before the download
        // releases its file and guard. An immediate retry must wait for that
        // release, without treating the old rejection as its own result.
        const active = component === 'matting' ? mattingDownloadPromise : downloads.get(key);
        if (!active || stopping.has(component)) return;
        const finished = active.catch(() => {});
        stopping.set(component, finished);
        void finished.then(() => { if (stopping.get(component) === finished) stopping.delete(component); });
        const { invoke } = await tauriCorePromise;
        try {
          if (component === 'matting') await invoke('cancel_matting_model_download');
          else await invoke('cancel_dependency_downloads', { component });
        } catch (error) {
          if (stopping.get(component) === finished) stopping.delete(component);
          throw error;
        }
      }
      function cancelDownloadButton(component, key) {
        const button = document.createElement('button');
        button.type = 'button'; button.className = 'settings-btn'; button.textContent = t('common.cancel');
        button.disabled = stopping.has(component);
        button.addEventListener('click', async () => {
          button.closest('.transcription-model-overlay')?.querySelector('.pdf-page-workspace-close')?.focus({ preventScroll: true });
          button.disabled = true;
          button.textContent = t('home.dependencies.cancelling');
          try { await cancelComponent(component, key); }
          catch (error) { button.disabled = false; button.textContent = t('common.cancel'); window.showToast?.(dependencyErrorMessage(error)); }
        });
        return button;
      }

      const formatTranscriptionBytes = formatDependencyBytes;

      function activeTranscriptionModel() {
        return transcriptionModels.find(model => model.current && model.installed) || null;
      }

      function updateOfflineModelSummary() {
        if (!offlineModelSummary) return;
        const current = activeTranscriptionModel();
        offlineModelSummary.textContent = current
          ? t('settings.offlineModelsCurrent', { model: current.display_name })
          : t('settings.offlineModelsEmpty');
      }

      function renderTranscriptionModels() {
        if (!transcriptionModelList) return;
        if (transcriptionModelList.contains(document.activeElement)) transcriptionModelClose?.focus({ preventScroll: true });
        transcriptionModelList.replaceChildren();
        transcriptionModels.forEach(model => {
          const row = document.createElement('div');
          row.className = 'transcription-model-row';
          const info = document.createElement('div');
          const name = document.createElement('div');
          name.className = 'transcription-model-name';
          name.textContent = model.display_name;
          const meta = document.createElement('div');
          meta.className = 'transcription-model-meta';
          meta.textContent = `${formatTranscriptionBytes(model.bytes)} ${model.id === 'small' ? `- ${t('home.transcription.recommended')}` : ''}`;
          info.append(name, meta);
          const actions = document.createElement('div');
          actions.className = 'transcription-model-actions';
          const progress = transcriptionModelProgress.get(model.id);
          row.append(info, actions);
          if (progress) {
            downloadRows.attach(model.id, 'model', row, actions, progress, cancelDownloadButton('model', model.id));
          } else if (model.installed) {
            if (model.current) {
              const current = document.createElement('span');
              current.className = 'transcription-model-current';
              current.textContent = t('home.transcription.current');
              actions.append(current);
            } else {
              const use = document.createElement('button');
              use.type = 'button'; use.className = 'settings-btn'; use.textContent = t('home.transcription.useModel');
              use.addEventListener('click', async () => {
                const { invoke } = await tauriCorePromise;
                await invoke('set_current_transcription_model', { modelId: model.id });
                await refreshTranscriptionModels();
              });
              actions.append(use);
            }
            const remove = document.createElement('button');
            remove.type = 'button'; remove.className = 'settings-btn'; remove.textContent = t('home.transcription.deleteModel');
            remove.addEventListener('click', async () => {
              const { invoke } = await tauriCorePromise;
              await invoke('delete_transcription_model', { modelId: model.id });
              await refreshTranscriptionModels();
            });
            actions.append(remove);
          } else {
            const install = document.createElement('button');
            install.type = 'button'; install.className = 'settings-btn'; install.textContent = t('home.transcription.downloadModel');
            install.disabled = transcriptionModelProgress.size > 0;
            downloadRows.showIssue(model.id, row, install);
            install.addEventListener('click', async () => {
              try {
                transcriptionModelProgress.set(model.id, { phase: 'downloading', downloaded_bytes: 0, total_bytes: model.bytes });
                renderTranscriptionModels();
                await downloadComponent(model.id, 'download_transcription_model', { modelId: model.id, source: resolvedModelDownloadSource() });
                await refreshTranscriptionModels();
              } catch (error) {
                transcriptionModelProgress.delete(model.id);
                renderTranscriptionModels();
                window.showToast?.(dependencyErrorMessage(error));
              }
            });
            actions.append(install);
          }
          transcriptionModelList.append(row);
        });
        if (window.lucide) window.lucide.createIcons();
      }

      async function refreshTranscriptionModels() {
        if (!isTauri) return;
        try {
          const { invoke } = await tauriCorePromise;
          transcriptionModels = await invoke('list_transcription_models');
          updateOfflineModelSummary();
          renderTranscriptionModels();
        } catch (error) {
          reportFeatureFailure('application', 'transcription-model-list', error);
        }
      }

      function openTranscriptionModelManager() {
        if (!transcriptionModelOverlay) return;
        transcriptionModal.open();
        void refreshTranscriptionModels();
      }

      function closeTranscriptionModelManager() {
        transcriptionModal.close();
      }

      manageOfflineModels?.addEventListener('click', openTranscriptionModelManager);
      transcriptionModelClose?.addEventListener('click', closeTranscriptionModelManager);
      transcriptionModelOverlay?.addEventListener('click', event => { if (event.target === transcriptionModelOverlay) closeTranscriptionModelManager(); });
      transcriptionSourceOptions?.querySelectorAll('[data-source]').forEach(button => {
        button.classList.toggle('active', button.dataset.source === transcriptionDownloadSource);
        button.addEventListener('click', () => {
          transcriptionDownloadSource = button.dataset.source || 'auto';
          localStorage.setItem(MODEL_SOURCE_KEY, transcriptionDownloadSource);
          transcriptionSourceOptions.querySelectorAll('[data-source]').forEach(item => item.classList.toggle('active', item === button));
        });
      });
      if (isTauri) {
        void refreshTranscriptionModels();
        (async () => {
          const { listen } = await tauriEventPromise;
          await listen('transcription-model-download-progress', event => {
            const progress = event.payload;
            if (!progress?.model_id || !downloads.has(progress.model_id)) return;
            transcriptionModelProgress.set(progress.model_id, progress);
            downloadRows.update(progress.model_id, progress);
            if (progress.model_id === 'small' && dependencyGateState?.modelKind === 'transcription') updateDependencyGateProgress('model', progress);
          });
        })().catch(error => reportFeatureFailure('application', 'transcription-progress-listener', error));
      }

      // FFmpeg is a separately managed runtime so the desktop installer remains compact.
      const FFMPEG_SOURCE_KEY = 'toolknit.ffmpeg-runtime-source.v1';
      const ffmpegRuntimeSummary = document.getElementById('ffmpegRuntimeSummary');
      const manageFfmpegRuntime = document.getElementById('manageFfmpegRuntime');
      const ffmpegRuntimeOverlay = document.getElementById('ffmpegRuntimeOverlay');
      const ffmpegRuntimeClose = document.getElementById('ffmpegRuntimeClose');
      const ffmpegModal = createModalSession({ root: ffmpegRuntimeOverlay, background: settingsOverlay,
        initialFocus: ffmpegRuntimeClose, onClose: closeFfmpegRuntimeManager });
      const ffmpegRuntimeList = document.getElementById('ffmpegRuntimeList');
      const ffmpegRuntimeSourceOptions = document.getElementById('ffmpegRuntimeSourceOptions');
      let ffmpegRuntimeStatus = null;
      let ffmpegRuntimeProgress = null;
      let ffmpegRuntimeSource = safeStorage.getItem(FFMPEG_SOURCE_KEY) || 'auto';


      function updateFfmpegRuntimeSummary() {
        if (!ffmpegRuntimeSummary) return;
        ffmpegRuntimeSummary.textContent = ffmpegRuntimeStatus?.installed
          ? detectedRuntimeLabel(ffmpegRuntimeStatus)
          : t('settings.ffmpegRuntimeEmpty');
      }

      function renderFfmpegRuntime() {
        if (!ffmpegRuntimeList) return;
        if (ffmpegRuntimeList.contains(document.activeElement)) ffmpegRuntimeClose?.focus({ preventScroll: true });
        ffmpegRuntimeList.replaceChildren();
        const row = document.createElement('div'); row.className = 'transcription-model-row';
        const info = document.createElement('div');
        const name = document.createElement('div'); name.className = 'transcription-model-name'; name.textContent = 'FFmpeg';
        const meta = document.createElement('div'); meta.className = 'transcription-model-meta';
        meta.textContent = ffmpegRuntimeStatus?.installed
          ? runtimeMetadata(ffmpegRuntimeStatus)
          : (getLang() === 'en' ? 'Required for audio and video tools' : '音频、视频工具所需的本地运行时');
        info.append(name, meta);
        const actions = document.createElement('div'); actions.className = 'transcription-model-actions';
        row.append(info, actions);
        if (ffmpegRuntimeProgress) {
          downloadRows.attach('ffmpeg', 'ffmpeg', row, actions, ffmpegRuntimeProgress, cancelDownloadButton('ffmpeg'));
        } else if (ffmpegRuntimeStatus?.installed && isManagedRuntime(ffmpegRuntimeStatus)) {
          const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'settings-btn'; remove.textContent = getLang() === 'en' ? 'Delete' : '删除';
          remove.addEventListener('click', async () => {
            try { const { invoke } = await tauriCorePromise; await invoke('delete_ffmpeg_runtime'); await refreshFfmpegRuntime(); }
            catch (error) { window.showToast?.(String(error?.message || error)); }
          });
          actions.append(remove);
        } else if (ffmpegRuntimeStatus?.installed) {
          const detected = document.createElement('span'); detected.className = 'transcription-model-current'; detected.textContent = detectedRuntimeLabel(ffmpegRuntimeStatus);
          actions.append(detected);
        } else {
          const install = document.createElement('button'); install.type = 'button'; install.className = 'settings-btn'; install.textContent = getLang() === 'en' ? 'Download' : '下载';
          downloadRows.showIssue('ffmpeg', row, install);
          install.addEventListener('click', async () => {
            try {
              ffmpegRuntimeProgress = { phase: 'downloading', downloaded_bytes: 0, total_bytes: 0 }; renderFfmpegRuntime();
              await downloadComponent('ffmpeg', 'download_ffmpeg_runtime', { source: resolvedFfmpegDownloadSource() });
              await refreshFfmpegRuntime();
            } catch (error) { ffmpegRuntimeProgress = null; renderFfmpegRuntime(); window.showToast?.(dependencyErrorMessage(error)); }
          });
          actions.append(install);
        }
        ffmpegRuntimeList.append(row);
      }

      async function refreshFfmpegRuntime() {
        if (!isTauri) return;
        try { const { invoke } = await tauriCorePromise; ffmpegRuntimeStatus = await invoke('get_ffmpeg_runtime_status'); updateFfmpegRuntimeSummary(); renderFfmpegRuntime(); }
        catch (error) { reportFeatureFailure('application', 'ffmpeg-runtime-status', error); }
      }
      function openFfmpegRuntimeManager() { ffmpegModal.open(); void refreshFfmpegRuntime(); }
      function closeFfmpegRuntimeManager() { ffmpegModal.close(); }
      manageFfmpegRuntime?.addEventListener('click', openFfmpegRuntimeManager);
      ffmpegRuntimeClose?.addEventListener('click', closeFfmpegRuntimeManager);
      ffmpegRuntimeOverlay?.addEventListener('click', event => { if (event.target === ffmpegRuntimeOverlay) closeFfmpegRuntimeManager(); });
      ffmpegRuntimeSourceOptions?.querySelectorAll('[data-source]').forEach(button => {
        button.classList.toggle('active', button.dataset.source === ffmpegRuntimeSource);
        button.addEventListener('click', () => { ffmpegRuntimeSource = button.dataset.source || 'auto'; localStorage.setItem(FFMPEG_SOURCE_KEY, ffmpegRuntimeSource); ffmpegRuntimeSourceOptions.querySelectorAll('[data-source]').forEach(item => item.classList.toggle('active', item === button)); });
      });
      if (isTauri) {
        void refreshFfmpegRuntime();
        (async () => { const { listen } = await tauriEventPromise; await listen('ffmpeg-runtime-download-progress', event => {
          if (!downloads.has('ffmpeg')) return;
          ffmpegRuntimeProgress = event.payload; downloadRows.update('ffmpeg', event.payload); updateDependencyGateProgress('ffmpeg', event.payload);
        }); })().catch(error => reportFeatureFailure('application', 'ffmpeg-progress-listener', error));
      }

      // LibreOffice is an optional, separately managed PPT rendering runtime.
      const LIBREOFFICE_SOURCE_KEY = 'toolknit.libreoffice-runtime-source.v1';
      const libreOfficeRuntimeSummary = document.getElementById('libreOfficeRuntimeSummary');
      const manageLibreOfficeRuntime = document.getElementById('manageLibreOfficeRuntime');
      const libreOfficeRuntimeOverlay = document.getElementById('libreOfficeRuntimeOverlay');
      const libreOfficeRuntimeClose = document.getElementById('libreOfficeRuntimeClose');
      const officeModal = createModalSession({ root: libreOfficeRuntimeOverlay, background: settingsOverlay,
        initialFocus: libreOfficeRuntimeClose, onClose: closeLibreOfficeRuntimeManager });
      const libreOfficeRuntimeList = document.getElementById('libreOfficeRuntimeList');
      const libreOfficeRuntimeSourceOptions = document.getElementById('libreOfficeRuntimeSourceOptions');
      let libreOfficeRuntimeStatus = null;
      let libreOfficeRuntimeProgress = null;
      let libreOfficeRuntimeSource = safeStorage.getItem(LIBREOFFICE_SOURCE_KEY) || 'auto';
      // A full status lookup probes soffice and may walk hundreds of files to
      // calculate the managed runtime size. Keep that work out of the PPT
      // page-entry path and share in-flight checks between callers.
      const LIBREOFFICE_AVAILABILITY_TTL = 30_000;
      const LIBREOFFICE_STATUS_TTL = 15_000;
      let libreOfficeRuntimeAvailable = null;
      let libreOfficeRuntimeAvailabilityAt = 0;
      let libreOfficeRuntimeAvailabilityPromise = null;
      let libreOfficeRuntimeStatusAt = 0;
      let libreOfficeRuntimeStatusPromise = null;

      function cacheLibreOfficeAvailability(available, at = Date.now()) {
        libreOfficeRuntimeAvailable = Boolean(available);
        libreOfficeRuntimeAvailabilityAt = at;
        return libreOfficeRuntimeAvailable;
      }

      async function checkLibreOfficeRuntimeAvailable({ force = false } = {}) {
        if (!isTauri) return false;
        const now = Date.now();
        if (!force && typeof libreOfficeRuntimeAvailable === 'boolean'
          && now - libreOfficeRuntimeAvailabilityAt < LIBREOFFICE_AVAILABILITY_TTL) {
          return libreOfficeRuntimeAvailable;
        }
        if (libreOfficeRuntimeAvailabilityPromise) return libreOfficeRuntimeAvailabilityPromise;
        libreOfficeRuntimeAvailabilityPromise = (async () => {
          const { invoke } = await tauriCorePromise;
          try {
            const available = normalizeLibreOfficeAvailability(await invoke('is_libreoffice_runtime_available'));
            cacheLibreOfficeAvailability(available);
            return available;
          } catch (error) {
            // Older already-installed builds do not expose the lightweight
            // command. Fall back once, then use the same short-lived cache.
            try {
              const status = await invoke('get_libreoffice_runtime_status');
              libreOfficeRuntimeStatus = status;
              libreOfficeRuntimeStatusAt = Date.now();
              updateLibreOfficeRuntimeSummary();
              renderLibreOfficeRuntime();
              return cacheLibreOfficeAvailability(Boolean(status?.installed));
            } catch (fallbackError) {
              reportFeatureFailure('application', 'office-runtime-availability', fallbackError);
              return cacheLibreOfficeAvailability(false);
            }
          }
        })().finally(() => { libreOfficeRuntimeAvailabilityPromise = null; });
        return libreOfficeRuntimeAvailabilityPromise;
      }

      function updateLibreOfficeRuntimeSummary() {
        if (!libreOfficeRuntimeSummary) return;
        libreOfficeRuntimeSummary.textContent = libreOfficeRuntimeStatus?.installed
          ? detectedRuntimeLabel(libreOfficeRuntimeStatus)
          : t('settings.libreOfficeRuntimeEmpty');
      }

      function renderLibreOfficeRuntime() {
        if (!libreOfficeRuntimeList) return;
        if (libreOfficeRuntimeList.contains(document.activeElement)) libreOfficeRuntimeClose?.focus({ preventScroll: true });
        libreOfficeRuntimeList.replaceChildren();
        const row = document.createElement('div'); row.className = 'transcription-model-row';
        const info = document.createElement('div');
        const name = document.createElement('div'); name.className = 'transcription-model-name'; name.textContent = 'LibreOffice';
        const meta = document.createElement('div'); meta.className = 'transcription-model-meta';
        meta.textContent = libreOfficeRuntimeStatus?.installed
          ? runtimeMetadata(libreOfficeRuntimeStatus)
          : (t('settings.libreOfficeRuntimeEmpty'));
        info.append(name, meta);
        const actions = document.createElement('div'); actions.className = 'transcription-model-actions';
        row.append(info, actions);
        if (libreOfficeRuntimeProgress) {
          downloadRows.attach('libreoffice', 'libreoffice', row, actions, libreOfficeRuntimeProgress, cancelDownloadButton('libreoffice'));
        } else if (libreOfficeRuntimeStatus?.installed && isManagedRuntime(libreOfficeRuntimeStatus)) {
          const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'settings-btn'; remove.textContent = getLang() === 'en' ? 'Delete' : '删除';
          remove.addEventListener('click', async () => {
            try {
              const { invoke } = await tauriCorePromise;
              await invoke('delete_libreoffice_runtime');
              libreOfficeRuntimeStatus = null;
              libreOfficeRuntimeStatusAt = 0;
              libreOfficeRuntimeAvailable = null;
              libreOfficeRuntimeAvailabilityAt = 0;
              await refreshLibreOfficeRuntime({ force: true });
            }
            catch (error) { window.showToast?.(String(error?.message || error)); }
          });
          actions.append(remove);
        } else if (libreOfficeRuntimeStatus?.installed) {
          const detected = document.createElement('span'); detected.className = 'transcription-model-current'; detected.textContent = detectedRuntimeLabel(libreOfficeRuntimeStatus);
          actions.append(detected);
        } else {
          const install = document.createElement('button'); install.type = 'button'; install.className = 'settings-btn';
          install.textContent = t(libreOfficeRuntimeStatus?.installed
            ? 'settings.downloadToolKnitOfficeRuntime' : 'settings.downloadOfficeRuntime');
          downloadRows.showIssue('libreoffice', row, install);
          install.addEventListener('click', async () => {
            try {
              libreOfficeRuntimeProgress = { phase: 'downloading', downloaded_bytes: 0, total_bytes: 0 }; renderLibreOfficeRuntime();
              const status = await downloadComponent('libreoffice', 'download_libreoffice_runtime', { source: resolvedLibreOfficeDownloadSource() });
              libreOfficeRuntimeProgress = null;
              if (status && typeof status === 'object') {
                libreOfficeRuntimeStatus = status;
                libreOfficeRuntimeStatusAt = Date.now();
                cacheLibreOfficeAvailability(Boolean(status.installed), libreOfficeRuntimeStatusAt);
              } else {
                cacheLibreOfficeAvailability(true);
              }
              updateLibreOfficeRuntimeSummary();
              renderLibreOfficeRuntime();
            } catch (error) { libreOfficeRuntimeProgress = null; renderLibreOfficeRuntime(); window.showToast?.(dependencyErrorMessage(error)); }
          });
          actions.append(install);
        }
        libreOfficeRuntimeList.append(row);
      }

      async function refreshLibreOfficeRuntime({ force = false } = {}) {
        if (!isTauri) return null;
        const now = Date.now();
        if (!force && libreOfficeRuntimeStatus && now - libreOfficeRuntimeStatusAt < LIBREOFFICE_STATUS_TTL) {
          updateLibreOfficeRuntimeSummary();
          renderLibreOfficeRuntime();
          return libreOfficeRuntimeStatus;
        }
        if (libreOfficeRuntimeStatusPromise) return libreOfficeRuntimeStatusPromise;
        libreOfficeRuntimeStatusPromise = (async () => {
          try {
            const { invoke } = await tauriCorePromise;
            const status = await invoke('get_libreoffice_runtime_status');
            libreOfficeRuntimeStatus = status;
            libreOfficeRuntimeStatusAt = Date.now();
            cacheLibreOfficeAvailability(Boolean(status?.installed), libreOfficeRuntimeStatusAt);
            updateLibreOfficeRuntimeSummary();
            renderLibreOfficeRuntime();
            return status;
          } catch (error) {
            reportFeatureFailure('application', 'office-runtime-status', error);
            return null;
          }
        })().finally(() => { libreOfficeRuntimeStatusPromise = null; });
        return libreOfficeRuntimeStatusPromise;
      }
      function openLibreOfficeRuntimeManager() { officeModal.open(); void refreshLibreOfficeRuntime({ force: true }); }
      function closeLibreOfficeRuntimeManager() { officeModal.close(); }
      manageLibreOfficeRuntime?.addEventListener('click', openLibreOfficeRuntimeManager);
      libreOfficeRuntimeClose?.addEventListener('click', closeLibreOfficeRuntimeManager);
      libreOfficeRuntimeOverlay?.addEventListener('click', event => { if (event.target === libreOfficeRuntimeOverlay) closeLibreOfficeRuntimeManager(); });
      libreOfficeRuntimeSourceOptions?.querySelectorAll('[data-source]').forEach(button => {
        button.classList.toggle('active', button.dataset.source === libreOfficeRuntimeSource);
        button.addEventListener('click', () => { libreOfficeRuntimeSource = button.dataset.source || 'auto'; localStorage.setItem(LIBREOFFICE_SOURCE_KEY, libreOfficeRuntimeSource); libreOfficeRuntimeSourceOptions.querySelectorAll('[data-source]').forEach(item => item.classList.toggle('active', item === button)); });
      });
      if (isTauri) {
        // The settings panel performs the detailed refresh on demand. Do not
        // start a recursive runtime-directory scan during app bootstrap.
        (async () => { const { listen } = await tauriEventPromise; await listen('libreoffice-runtime-download-progress', event => {
          if (!downloads.has('libreoffice')) return;
          libreOfficeRuntimeProgress = event.payload; downloadRows.update('libreoffice', event.payload); updateDependencyGateProgress('libreoffice', event.payload);
        }); })().catch(error => reportFeatureFailure('application', 'office-progress-listener', error));
      }

      function resolvedLibreOfficeDownloadSource() {
        if (libreOfficeRuntimeSource !== 'auto') return libreOfficeRuntimeSource;
        return getLang() === 'en' ? 'auto-official' : 'auto-china';
      }

      async function ensurePptRuntimeAvailable() {
        if (!isTauri) return false;
        // Export is the last user-visible gate, so refresh the cheap boolean
        // check in case the runtime was removed outside ToolKnit meanwhile.
        if (await checkLibreOfficeRuntimeAvailable({ force: true })) return true;
        const ready = await new Promise(resolve => showDependencyGate({
          needsLibreOffice: true, openFn: () => resolve(true), onDismiss: () => resolve(false)
        }));
        if (!ready) throw new Error('ppt-render:runtime-missing');
        return true;
      }

      function resolvedFfmpegDownloadSource() {
        if (ffmpegRuntimeSource !== 'auto') return ffmpegRuntimeSource;
        return getLang() === 'en' ? 'auto-official' : 'auto-china';
      }

      function resolvedModelDownloadSource() {
        if (transcriptionDownloadSource !== 'auto') return transcriptionDownloadSource;
        return getLang() === 'en' ? 'auto-official' : 'auto-china';
      }

      // Shared dependency helpers own the field mapping and progress labels.

      function renderDependencyGate() {
        const state = dependencyGateState;
        if (!state || !dependencyGateList) return;
        if (dependencyGateOverlay && state.taskSnapshot) {
          dependencyGateOverlay.dataset.taskState = state.taskSnapshot.state;
          dependencyGateOverlay.dataset.taskId = state.taskSnapshot.task_id;
        }
        const isMatting = state.modelKind === 'matting';
        const isTranscription = state.needsModel && !isMatting;
        const isPpt = state.needsLibreOffice;
        if (dependencyGateTitle) dependencyGateTitle.textContent = t(isMatting ? 'home.dependencies.mattingTitle' : (isTranscription ? 'home.dependencies.transcriptionTitle' : (isPpt ? 'home.dependencies.pptTitle' : 'home.dependencies.title')));
        if (dependencyGateDesc) dependencyGateDesc.textContent = t(isMatting ? 'home.dependencies.mattingDesc' : (isTranscription ? 'home.dependencies.transcriptionDesc' : (isPpt ? 'home.dependencies.pptDesc' : 'home.dependencies.desc')));
        const items = [];
        if (state.needsFfmpeg) items.push(['ffmpeg', 'FFmpeg', '14 MB', state.ffmpegProgress, state.ffmpegComplete]);
        if (state.needsModel) items.push(['model', state.modelLabel, state.modelSizeText, state.modelProgress, state.modelComplete]);
        if (state.needsLibreOffice) items.push(['libreoffice', 'LibreOffice', '207 MB', state.libreOfficeProgress, state.libreOfficeComplete]);
        const index = items.findIndex(([type]) => type === state.current);
        const [, name, , progress] = items[index];
        const phase = progress?.phase;
        const amount = downloadAmount(progress?.downloaded_bytes, progress?.total_bytes);
        const transferring = ['downloading', 'resuming'].includes(phase) && Boolean(amount) && progress.downloaded_bytes > 0;
        const percent = dependencyProgressPercent(progress);
        const step = items.length > 1 ? t('home.dependencies.step', { index: index + 1, count: items.length }) : '';
        let detail = t(state.transfer ? 'home.dependencies.connecting' : 'home.dependencies.checking');
        if (state.cancelling) detail = t('home.dependencies.cancelling');
        else if (phase === 'installing') detail = dependencyInstallingDetail(name, progress);
        else if (phase === 'verifying') detail = t('home.dependencies.verifyingDetail', { name });
        else if (phase === 'complete') detail = t('home.dependencies.finishing');
        else if (transferring) detail = amount;

        items.forEach(([type, label, size, itemProgress, complete], i) => {
          let row = dependencyGateList.children[i];
          if (!row) {
            row = document.createElement('div');
            row.className = 'audio-convert-success-row dependency-gate-row';
            row.append(document.createElement('span'), document.createElement('span'));
            row.firstChild.className = 'audio-convert-success-key';
            row.lastChild.className = 'audio-convert-success-value';
            dependencyGateList.append(row);
          }
          const failed = state.error && i === index;
          const active = state.downloading && i === index && !complete;
          row.firstChild.textContent = `${label} · ${size}`;
          row.lastChild.textContent = active && !itemProgress
            ? t(state.transfer ? 'home.dependencies.connecting' : 'home.dependencies.checking')
            : dependencyStatusText(type, itemProgress, complete, failed);
          row.lastChild.dataset.state = failed ? 'failed' : complete ? 'ready' : active ? 'active' : 'waiting';
        });
        while (dependencyGateList.children.length > items.length) dependencyGateList.lastChild.remove();
        dependencyGateProgress.hidden = !state.downloading;
        dependencyGateProgress.dataset.indeterminate = String(!transferring);
        const track = dependencyGateProgressFill.parentElement;
        track.setAttribute('aria-label', name);
        if (transferring) track.setAttribute('aria-valuenow', String(percent));
        else track.removeAttribute('aria-valuenow');
        track.setAttribute('aria-valuetext', detail);
        dependencyGateProgressFill.style.width = transferring ? `${percent}%` : '34%';
        dependencyGateProgressText.textContent = [step, detail].filter(Boolean).join(' · ');
        if (dependencyGateError) {
          dependencyGateError.hidden = !state.error;
          dependencyGateError.textContent = state.error || '';
        }
        if (dependencyGateCancel) dependencyGateCancel.textContent = state.cancelling ? t('home.dependencies.cancelling') : t('home.dependencies.cancel');
        if (dependencyGateInstall) {
          const busyLabel = phase === 'verifying' || phase === 'installing' ? phase : transferring ? 'downloading' : 'downloadingAll';
          const action = state.downloading ? busyLabel : state.error ? 'retry' : items.length > 1 ? 'installAll' : 'single';
          dependencyGateInstall.textContent = t('home.dependencies.' + action);
          dependencyGateInstall.disabled = state.downloading;
        }
      }

      function updateDependencyGateProgress(type, progress) {
        if (dependencyGateState?.current !== type || !dependencyGateState.transfer || dependencyGateState.cancelling) return;
        if (updateDependencyProgress(dependencyGateState, type, progress)) renderDependencyGate();
      }

      function showDependencyGate({ openFn, onDismiss, needsFfmpeg, needsModel, needsLibreOffice, modelKind, modelLabel, modelSizeText }) {
        if (dependencyGateState || !dependencyGateOverlay) { onDismiss?.(); return false; }
        dependencyGateState = {
          openFn, onDismiss,
          needsFfmpeg: Boolean(needsFfmpeg),
          needsModel: Boolean(needsModel),
          needsLibreOffice: Boolean(needsLibreOffice),
          modelKind: modelKind === 'matting' ? 'matting' : 'transcription',
          modelLabel: modelLabel || 'Whisper Small',
          modelSizeText: modelSizeText || '465 MB',
          ffmpegProgress: null,
          modelProgress: null,
          libreOfficeProgress: null,
          ffmpegComplete: !needsFfmpeg,
          modelComplete: !needsModel,
          libreOfficeComplete: !needsLibreOffice,
          current: needsFfmpeg ? 'ffmpeg' : (needsModel ? 'model' : 'libreoffice'),
          downloading: false,
          cancelling: false,
          cancelled: false,
          error: '',
          runner: null,
          taskSnapshot: null
        };
        renderDependencyGate();
        gateModal.open();
        if (window.lucide) window.lucide.createIcons();
        // A single existing transfer already has user consent. Show its
        // progress immediately. Additional downloads still need confirmation.
        const component = needsFfmpeg ? 'ffmpeg' : needsModel ? (modelKind === 'matting' ? 'matting' : 'model') : 'libreoffice';
        const pending = component === 'matting' ? mattingDownloadPromise : downloads.get(component === 'model' ? 'small' : component);
        if (pending && !stopping.has(component) && [needsFfmpeg, needsModel, needsLibreOffice].filter(Boolean).length === 1) {
          void installDependencyGateRequirements(pending);
        }
        return true;
      }

      function closeDependencyGate(state, installed = false) {
        if (dependencyGateState !== state) return;
        dependencyGateState = null;
        gateModal.close();
        delete dependencyGateOverlay.dataset.taskState;
        delete dependencyGateOverlay.dataset.taskId;
        if (!installed) state.onDismiss?.();
      }

      async function installDependencyGateRequirements(existing = null) {
        const state = dependencyGateState;
        if (!state || state.downloading || !isTauri) return;
        state.downloading = true;
        state.error = '';
        const startTransfer = (component, progress) => {
          state.transfer = component;
          updateDependencyGateProgress(state.current, progress || { phase: 'downloading', downloaded_bytes: 0 });
        };
        if (!state.ffmpegComplete) state.ffmpegProgress = null;
        if (!state.modelComplete) state.modelProgress = null;
        if (!state.libreOfficeComplete) state.libreOfficeProgress = null;
        dependencyGateCancel?.focus({ preventScroll: true });
        renderDependencyGate();
        const runner = new TaskRunner({
          tool: 'dependencies.install',
          onEvent(event) {
            if (dependencyGateState !== state) return;
            state.taskSnapshot = event;
            renderDependencyGate();
          },
          onCancel: async () => {
            try {
              if (state.transfer) await cancelComponent(state.transfer);
            } catch (error) {
              reportFeatureFailure('application', 'dependency-download-cancel', error);
            }
          }
        });
        state.runner = runner;
        try {
          const { invoke } = await tauriCorePromise;
          await runner.run(async ({ report, throwIfCancelled }) => {
            report(0, t('home.dependencies.downloadingAll'), { phase: 'prepare' });
            if (!state.ffmpegComplete) {
              state.current = 'ffmpeg'; renderDependencyGate();
              report(8, 'FFmpeg', { phase: 'ffmpeg' });
              if (stopping.has('ffmpeg')) await stopping.get('ffmpeg');
              throwIfCancelled();
              const available = !existing && await ensureFfmpegAvailable();
              throwIfCancelled();
              if (!available) {
                startTransfer('ffmpeg', ffmpegRuntimeProgress);
                await (existing || downloadComponent('ffmpeg', 'download_ffmpeg_runtime', { source: resolvedFfmpegDownloadSource() }));
                state.transfer = null;
              }
              throwIfCancelled();
              await refreshFfmpegRuntime();
              throwIfCancelled();
              if (!available && !ffmpegRuntimeStatus?.installed && !await ensureFfmpegAvailable()) throw new Error(t('home.dependencies.failedStatus'));
              throwIfCancelled();
              state.ffmpegComplete = true; state.ffmpegProgress = { phase: 'complete', downloaded_bytes: 1, total_bytes: 1 };
              report(state.needsModel ? 50 : 96, 'FFmpeg', { phase: 'ffmpeg-complete' });
            }
            if (!state.modelComplete) {
              state.current = 'model'; renderDependencyGate();
              const component = state.modelKind === 'matting' ? 'matting' : 'model';
              if (stopping.has(component)) await stopping.get(component);
              throwIfCancelled();
              if (state.modelKind === 'matting') {
                report(8, state.modelLabel, { phase: 'model' });
                throwIfCancelled();
                startTransfer('matting', mattingManagerDownloads.get('modnet'));
                await (existing || installMattingModel(mattingDownloadSource));
                state.transfer = null;
                throwIfCancelled();
                state.modelComplete = true;
                state.modelProgress = { phase: 'complete', downloaded_bytes: 1, total_bytes: 1 };
                renderDependencyGate();
                report(96, state.modelLabel, { phase: 'model-complete' });
              } else {
                report(state.needsFfmpeg ? 52 : 8, 'Whisper Small', { phase: 'model' });
                if (!existing) await refreshTranscriptionModels();
                throwIfCancelled();
                if (existing || !activeTranscriptionModel()) {
                  const small = transcriptionModels.find(model => model.id === 'small');
                  if (existing || !small?.installed) {
                    startTransfer('model', transcriptionModelProgress.get('small'));
                    await (existing || downloadComponent('small', 'download_transcription_model', { modelId: 'small', source: resolvedModelDownloadSource() }));
                    state.transfer = null;
                    throwIfCancelled();
                  }
                  await invoke('set_current_transcription_model', { modelId: 'small' });
                  throwIfCancelled();
                  await refreshTranscriptionModels();
                  throwIfCancelled();
                  if (!activeTranscriptionModel()) throw new Error(t('home.dependencies.failedStatus'));
                }
                throwIfCancelled();
                state.modelComplete = true; state.modelProgress = { phase: 'complete', downloaded_bytes: 1, total_bytes: 1 };
                report(96, 'Whisper Small', { phase: 'model-complete' });
              }
            }
            if (!state.libreOfficeComplete) {
              state.current = 'libreoffice'; renderDependencyGate();
              report(state.needsFfmpeg || state.needsModel ? 97 : 8, 'LibreOffice', { phase: 'libreoffice' });
              if (stopping.has('libreoffice')) await stopping.get('libreoffice');
              throwIfCancelled();
              const available = !existing && await checkLibreOfficeRuntimeAvailable({ force: true });
              throwIfCancelled();
              if (!available) {
                startTransfer('libreoffice', libreOfficeRuntimeProgress);
                const pptRuntime = await (existing || downloadComponent('libreoffice', 'download_libreoffice_runtime', { source: resolvedLibreOfficeDownloadSource() }));
                state.transfer = null;
                throwIfCancelled();
                if (pptRuntime && typeof pptRuntime === 'object') {
                  libreOfficeRuntimeStatus = pptRuntime;
                  libreOfficeRuntimeStatusAt = Date.now();
                  cacheLibreOfficeAvailability(Boolean(pptRuntime.installed), libreOfficeRuntimeStatusAt);
                } else {
                  await checkLibreOfficeRuntimeAvailable({ force: true });
                }
                if (!libreOfficeRuntimeAvailable) throw new Error(t('home.dependencies.failedStatus'));
              }
              throwIfCancelled();
              state.libreOfficeComplete = true;
              state.libreOfficeProgress = { phase: 'complete', downloaded_bytes: 1, total_bytes: 1 };
              libreOfficeRuntimeProgress = null;
              updateLibreOfficeRuntimeSummary();
              renderLibreOfficeRuntime();
              report(96, 'LibreOffice', { phase: 'libreoffice-complete' });
            }
            return true;
          });
        } catch (error) {
          if (dependencyGateState !== state) return;
          const message = String(error?.message || error || '');
          state.transfer = null;
          state.downloading = false;
          if (state.cancelled || error?.code === 'CANCELLED' || message.includes('dependency-download:cancelled')) {
            closeDependencyGate(state);
            return;
          }
          state.cancelling = false;
          if (state.current === 'ffmpeg') { state.ffmpegComplete = false; state.ffmpegProgress = null; }
          if (state.current === 'model') { state.modelComplete = false; state.modelProgress = null; }
          if (state.current === 'libreoffice') { state.libreOfficeComplete = false; state.libreOfficeProgress = null; }
          state.error = `${t('home.dependencies.failed')} ${dependencyErrorMessage(error)}`.trim();
          renderDependencyGate();
          dependencyGateInstall.focus({ preventScroll: true });
          return;
        }
        if (dependencyGateState !== state || state.cancelled) return;
        closeDependencyGate(state, true);
        try { await state.openFn?.(); }
        catch (error) { reportFeatureFailure('application', 'dependency-reopen', error); }
      }

      dependencyGateInstall?.addEventListener('click', () => { void installDependencyGateRequirements(); });
      dependencyGateCancel?.addEventListener('click', async () => {
        const state = dependencyGateState;
        if (!state || state.cancelling) return;
        if (!state.downloading) { closeDependencyGate(state); return; }
        state.cancelled = true;
        state.cancelling = true;
        renderDependencyGate();
        await state.runner?.cancel(t('home.dependencies.cancelling'));
        // A delayed probe may still be in flight. Its result cannot launch
        // a download after cancellation or dismiss a newer dialog.
        closeDependencyGate(state);
      });

      // The model/runtime managers stay in the settings surface and therefore
      // remain global; keep their labels synchronized even while transcription
      // itself is lazy-loaded.
      onLangChange(() => {
        updateOfflineModelSummary();
        renderTranscriptionModels();
        updateFfmpegRuntimeSummary();
        renderFfmpegRuntime();
        renderDependencyGate();
      });

      function resetSettingsChildOverlays() {
        transcriptionModal.close({ restore: false });
        ffmpegModal.close({ restore: false });
        officeModal.close({ restore: false });
        mattingModal.close({ restore: false });
        // Settings owns nested dependency dialogs; clear stale visibility before opening the parent.
        settingsOverlay?.querySelectorAll?.('[id$="Overlay"]').forEach(region => {
          if (!region.classList.contains('visible') && region.getAttribute('aria-hidden') !== 'false') return;
          moveFocusOutOfHiddenRegion(region);
          region.classList.remove('visible');
          region.setAttribute('aria-hidden', 'true');
          region.inert = true;
          region.setAttribute('inert', '');
        });
      }

      function showSettingsOverlay() {
        if (!settingsOverlay) return;
        shortcutSettings.close();
        shortcutReturnFocus = null;
        resetSettingsChildOverlays();
        document.querySelectorAll('[id$="Overlay"].visible').forEach(region => {
          if (region !== settingsOverlay) moveFocusOutOfHiddenRegion(region);
        });
        document.getElementById('helpOverlay')?.classList.remove('visible');
        document.getElementById('legalOverlay')?.classList.remove('visible');
        if (settingsContent) settingsContent.scrollTop = 0;
        settingsOverlay.style.zIndex = '50000';
        settingsOverlay.classList.add('visible');
        settingsOverlay.removeAttribute('inert');
        settingsOverlay.setAttribute('aria-hidden', 'false');
        refreshPdfCapacitySettings();
        window.requestAnimationFrame(() => {
          if (settingsOverlay.classList.contains('visible') && !shortcutSettings.isOpen()) {
            settingsBack?.focus({ preventScroll: true });
          }
        });
        syncCustomBackgroundPreviewPlayback?.();
      }

      function openSettingsOverlay() {
        const origin = document.activeElement;
        return pageTransition.run(() => {
          if (!settingsOverlay?.classList.contains('visible')) settingsReturnFocus = origin;
          showSettingsOverlay();
        });
      }

      function openShortcutSettings(feature, origin) {
        return pageTransition.run(() => {
          showSettingsOverlay();
          shortcutReturnFocus = origin;
          shortcutSettings.open(feature);
        });
      }

      function closeSettingsOverlay() {
        helpCenterRuntime?.endSettingsSession();
        return pageTransition.run(() => {
          settingsReturnFocus = null;
          resetSettingsChildOverlays();
          moveFocusOutOfHiddenRegion(settingsOverlay);
          settingsOverlay?.classList.remove('visible');
          if (settingsOverlay) settingsOverlay.style.zIndex = '';
          syncCustomBackgroundPreviewPlayback?.();
        });
      }

      async function goBackFromSettings() {
        if (shortcutSettings.isOpen() && !shortcutReturnFocus) {
          shortcutSettings.close({ restoreFocus: true });
          return;
        }
        const origin = shortcutReturnFocus || settingsReturnFocus;
        shortcutReturnFocus = null;
        await closeSettingsOverlay();
        if (origin?.isConnected && !origin.closest('[inert]')) origin.focus({ preventScroll: true });
      }

      if (settingsBtns.length && settingsOverlay) {
        settingsBtns.forEach(settingsBtn => settingsBtn.addEventListener('click', (event) => {
          event.preventDefault();
          event.stopPropagation();
          openSettingsOverlay();
        }));
      }

      if (settingsBack && settingsOverlay) {
        settingsBack.addEventListener('click', () => { void goBackFromSettings(); });
      }

      const currentNavigationPage = () => Array.from(document.querySelectorAll('[id$="Overlay"].visible, [id$="Workspace"].visible, [id$="Dialog"].visible'))
        .filter(page => !page.inert).sort((a, b) => (Number.parseInt(getComputedStyle(b).zIndex, 10) || 0) - (Number.parseInt(getComputedStyle(a).zIndex, 10) || 0))[0];
      let helpContentModule;
      function prepareDeferredPage(overlay) {
        applyTranslations(overlay);
        windowRuntime.setMaximizedState(document.documentElement.classList.contains('window-is-maximized'));
        createIcons({ icons });
      }
      helpCenterRuntime = createHelpCenterRuntime({
        root: document,
        windowRef: window,
        translate: t,
        getLanguage: getLang,
        onLangChange,
        getHelpContent: () => helpContentModule?.getHelpContent() || {},
        loadHelpContent: async () => { helpContentModule ||= await import('./help-data.js'); },
        loadHelpStyles: () => import('./styles/pages/help.css'),
        prepareHelpOverlay: prepareDeferredPage,
        getLegalContent,
        openExternalUrl: url => openExternalUrl(url),
        escapeHtml,
        settingsOverlay,
        settingsContent,
        isSettingsActive: () => currentNavigationPage() === settingsOverlay && !document.querySelector('dialog:modal'),
        pageTransition,
        syncCustomBackgroundPreviewPlayback,
        onShowSettings: showSettingsOverlay
      });
      const {
        openFeedbackOverlay,
        openHelpOverlay,
        openLegalOverlay,
        showHelpSection,
        showLegalSection
      } = helpCenterRuntime;

      const aiSettingsRuntime = createAiSettingsRuntime({
        root: document,
        storage: getLocalStorage(),
        windowRef: window,
        aiKeyStore,
        aiApiKeyReady,
        nativeModelRequest: isTauri ? async request => {
          const { invoke } = await tauriCorePromise;
          return invoke('list_ai_provider_models', request);
        } : undefined,
        translate: t,
        onOpenSettings: showSettingsOverlay,
        onCloseSettings: () => {
          helpCenterRuntime.endSettingsSession();
          moveFocusOutOfHiddenRegion(settingsOverlay);
          settingsOverlay?.classList.remove('visible');
        },
        settingsOverlay,
        pageTransition
      });
      const {
        getAiPlatformConfig,
        hasAiApiKey,
        openToolWithAiCheck,
        showAiKeyRequiredOverlay
      } = aiSettingsRuntime;

      const externalLinksRuntime = createExternalLinksRuntime({
        root: document,
        getLang,
        storage: getLocalStorage(),
        windowRef: window,
        isTauri,
        tauriCorePromise,
        readResponseTextLimited,
        translate: t,
        onOpenHelp: openHelpOverlay
      });
      const openExternalUrl = externalLinksRuntime.openExternalUrl;
      onLangChange(() => { void externalLinksRuntime.loadGithubActivity(); });
      let donationPage;
      let donationRequest = 0;
      const donationController = {
        async open({ background } = {}) {
          const request = ++donationRequest;
          const origin = currentNavigationPage();
          try {
            if (!donationPage) {
              const { createDonationController } = await import('./app/donation-controller.js');
              if (request !== donationRequest || currentNavigationPage() !== origin) return;
              donationPage = createDonationController({ openExternalUrl, isTauri, notify: showToast, prepareOverlay: prepareDeferredPage });
            }
            donationPage.open({ background: background || origin });
            void externalLinksRuntime.loadGithubActivity();
          } catch (error) {
            if (request !== donationRequest || currentNavigationPage() !== origin) return;
            reportFeatureFailure('support', 'load-page', error);
            showToast(getLang() === 'zh' ? '支持作者页面加载失败。' : 'Could not load the Support page.');
          }
        },
        close() {
          donationRequest += 1;
          donationPage?.close();
        },
        getBackground: () => donationPage?.getBackground()
      };
      window.addEventListener('pagehide', () => { donationRequest += 1; });
      createSettingsNavigationRuntime({ root: document, settingsOverlay, getActivePage: currentNavigationPage, onClose: goBackFromSettings });
      createDeveloperSettingsRuntime({ root: document, isTauri, tauriCorePromise, translate: t, onLanguageChange: onLangChange, notify: message => window.showToast?.(message) });
      const openNavigationPage = (page, overlay) => {
        overlay ||= currentNavigationPage();
        const background = overlay?.id === 'donationOverlay' ? donationController.getBackground() : overlay;
        if (overlay?.id === 'donationOverlay') donationController.close();
        return page === 'help' ? openHelpOverlay(overlay?.dataset.toolHelpSection || 'overview', background) : openFeedbackOverlay(background);
      };
      const openNavigationSettings = (overlay = currentNavigationPage()) => {
        if (overlay?.id === 'donationOverlay') {
          const background = donationController.getBackground();
          donationController.close();
          if (helpCenterRuntime.navigateToSettings(background)) return;
          return openSettingsOverlay();
        }
        if (overlay?.id === 'apiKeyOverlay') return aiSettingsRuntime.closeApiKeySettings();
        if (helpCenterRuntime.navigateToSettings(overlay)) return;
        return openSettingsOverlay();
      };
      // Tool overlays are mounted lazily and still contain both current and
      // legacy chrome attributes. Keep one capture-phase owner so every page
      // has working top actions without duplicating feature listeners.
      bindGlobalToolPageChrome({
        root: document,
        onWebsite: () => { void openExternalUrl('https://toolknit.com'); },
        onSupport: ({ overlay } = {}) => { void donationController.open({ background: overlay }); },
        onHelp: ({ overlay }) => { void openNavigationPage('help', overlay); },
        onFeedback: ({ overlay }) => { void openNavigationPage('feedback', overlay); },
        onSettings: ({ overlay } = {}) => openNavigationSettings(overlay),
        onToolBack: ({ overlay }) => lazyFeatureRegistry?.closeFromChrome(overlay) ?? false,
        onWindowAction: action => { void handleWindowControlAction(action); }
      });
      void externalLinksRuntime.loadGithubActivity();
      createAutostartRuntime({ isTauri, tauriCorePromise, tauriEventPromise, translate: t, onLanguageChange: onLangChange, notify: message => window.showToast?.(message) });
      createRecordingModeRuntime({ isTauri, translate: t, onLanguageChange: onLangChange, onOpenHelp: openHelpOverlay, notify: message => window.showToast?.(message) });
      createLocalTranslationSettings({ isTauri, translate: t, onLanguageChange: onLangChange, notify: message => window.showToast?.(message) });
      createLocalOcrSettings({ isTauri, translate: t, onLanguageChange: onLangChange, notify: message => window.showToast?.(message) });
      createHomeCustomToolsRuntime({ isTauri, tauriCorePromise, translate: t, prepareOverlay: prepareDeferredPage, notify: message => window.showToast?.(message) });
      const openAuxiliaryTool = createAuxiliaryToolNavigation({ getActivePage: currentNavigationPage, openTool: toolId => lazyFeatureRegistry?.open(toolId), closePages: {
        donationOverlay: () => donationController.close(), settingsOverlay: closeSettingsOverlay,
        helpOverlay: helpCenterRuntime.closeHelpOverlay, feedbackOverlay: helpCenterRuntime.closeFeedbackOverlay,
        legalOverlay: helpCenterRuntime.closeLegalOverlay, apiKeyOverlay: aiSettingsRuntime.closeApiKeySettings
      } });
      createScreenshotContextRuntime({ isTauri, getAiPlatformConfig, getLang, onLangChange, translate: t, onNavigate: target => {
        if (target === 'clipboard-history') return openAuxiliaryTool(target);
        if (target === 'help' || target === 'feedback') return openNavigationPage(target);
        if (target === 'support') return donationController.open({ background: currentNavigationPage() });
        if (target === 'settings') return openNavigationSettings();
      }, notify: message => window.showToast?.(message) });
      createFileSearchContextRuntime({ isTauri, getLang, onLangChange, translate: t, onNavigate: () => openAuxiliaryTool('file-search'), notify: message => window.showToast?.(message) });


      const callDeepSeek = createAiRequestRuntime({
        getApiKey: getAiApiKey,
        getConfig: getAiPlatformConfig,
        translate: t,
        isTauri
      });





      const homeExplorerRuntime = createHomeExplorerRuntime({
        root: document,
        storage: getLocalStorage(),
        translate: t,
        escapeHtml,
        createIcons: () => createIcons({ icons }),
        onLaunchTool: launchToolFromHome,
        onOpenSupport: donationController.open
      });
      const renderHomeTools = homeExplorerRuntime.renderHomeTools;
      const renderFavorites = homeExplorerRuntime.renderFavorites;
      onLangChange(() => {
        renderHomeTools({ resetPagination: true });
        renderFavorites();
      });

      // ===== Lazy feature tools (2.1) =====
      let mattingManagerRenderQueued = false;
      let mattingDownloadSource = 'auto';
      const mattingManagerDownloads = new Map();
      let mattingDownloadPromise = null;
      if (isTauri) {
        void tauriEventPromise
          .then(({ listen }) => listen('matting-model-progress', event => {
            const payload = event?.payload || {};
            if (payload.model_id && mattingDownloadPromise) {
              if (dependencyGateState?.modelKind === 'matting') updateDependencyGateProgress('model', payload);
              mattingManagerDownloads.set(payload.model_id, payload);
              downloadRows.update(payload.model_id, payload);
            }
          }))
          .catch(error => reportFeatureFailure('application', 'matting-progress-listener', error));
      }

      function queueMattingManagerRender() {
        if (mattingManagerRenderQueued) return;
        mattingManagerRenderQueued = true;
        requestAnimationFrame(() => {
          mattingManagerRenderQueued = false;
          void renderMattingModelManager();
        });
      }

      async function installMattingModel(source = 'auto') {
        if (mattingDownloadPromise) return mattingDownloadPromise;
        const operation = (async () => {
          const { invoke } = await tauriCorePromise;
          await invoke('download_matting_model', { modelId: 'modnet', source: source === 'auto' ? (getLang() === 'en' ? 'auto-official' : 'auto-china') : source });
          await invoke('set_current_matting_model', { modelId: 'modnet' });
        })();
        mattingDownloadPromise = operation;
        mattingManagerDownloads.set('modnet', { phase: 'downloading', downloaded_bytes: 0 });
        queueMattingManagerRender();
        try {
          await operation;
          downloadRows.finish('modnet');
        } catch (error) {
          downloadRows.finish('modnet', error);
          throw error;
        } finally {
          if (mattingDownloadPromise === operation) mattingDownloadPromise = null;
          mattingManagerDownloads.delete('modnet');
          document.dispatchEvent(new CustomEvent('toolknit:matting-models-changed'));
          queueMattingManagerRender();
        }
      }

      let mattingManagerOpenRequest = 0;
      const mattingModal = createModalSession({ root: document.getElementById('mattingModelOverlay'),
        initialFocus: document.getElementById('mattingModelClose'), onClose: closeMattingModelManager });

      function showMattingModelManager(request) {
        if (request !== mattingManagerOpenRequest || !settingsOverlay?.classList.contains('visible')) return;
        mattingModal.open();
        queueMattingManagerRender();
        if (window.lucide) window.lucide.createIcons();
      }

      function openMattingModelManager() {
        const request = ++mattingManagerOpenRequest;
        // This control lives inside settings. Avoid routing a nested dialog
        // through the page transition, which creates a close/reopen race.
        if (settingsOverlay?.classList.contains('visible')) {
          showMattingModelManager(request);
          return;
        }
        void openSettingsOverlay().then(() => showMattingModelManager(request));
      }

      function closeMattingModelManager() {
        mattingManagerOpenRequest += 1;
        mattingModal.close();
      }

      function wireMattingModelManager() {
        const manageButton = document.getElementById('manageMattingModelsBtn');
        manageButton?.addEventListener('click', () => openMattingModelManager());
        document.getElementById('mattingModelClose')?.addEventListener('click', () => closeMattingModelManager());
        const overlayEl = document.getElementById('mattingModelOverlay');
        overlayEl?.addEventListener('click', event => {
          if (event.target === overlayEl) closeMattingModelManager();
        });
        document.querySelectorAll('#mattingSourceOptions .audio-convert-format-option').forEach(option => {
          option.addEventListener('click', () => {
            document.querySelectorAll('#mattingSourceOptions .audio-convert-format-option').forEach(item => item.classList.remove('active'));
            option.classList.add('active');
            mattingDownloadSource = option.dataset.source || 'auto';
          });
        });
        manageButton && renderMattingModelStatus();
      }
      wireMattingModelManager();

      async function renderMattingModelStatus() {
        const status = document.getElementById('mattingModelStatus');
        if (!status || !isTauri) return;
        try {
          const { invoke } = await tauriCorePromise;
          const models = await invoke('list_matting_models');
          const current = models.find(model => model.current && model.installed);
          status.textContent = current
            ? t('settings.mattingStatusCurrent', { name: current.display_name })
            : t('settings.mattingStatusNone');
        } catch (error) {
          status.textContent = t('settings.mattingStatusNone');
        }
      }

      async function renderMattingModelManager() {
        const list = document.getElementById('mattingModelList');
        if (!list) return;
        try {
          const { invoke } = await tauriCorePromise;
          const models = await invoke('list_matting_models');
          if (list.contains(document.activeElement)) document.getElementById('mattingModelClose')?.focus({ preventScroll: true });
          list.replaceChildren();
          models.forEach(model => {
            const row = document.createElement('div');
            row.className = 'transcription-model-row';
            const info = document.createElement('div');
            const name = document.createElement('div');
            name.className = 'transcription-model-name';
            name.textContent = model.display_name;
            const meta = document.createElement('div');
            meta.className = 'transcription-model-meta';
            const progress = mattingManagerDownloads.get(model.id);
            meta.textContent = formatDependencyBytes(model.bytes);
            info.append(name, meta);
            const actions = document.createElement('div');
            actions.className = 'transcription-model-actions';
            const makeButton = (label, handler) => {
              const button = document.createElement('button');
              button.type = 'button';
              button.className = 'settings-btn';
              button.textContent = label;
              button.addEventListener('click', async () => {
                if (button.disabled) return;
                button.disabled = true;
                try {
                  await handler();
                } catch (error) {
                  reportFeatureFailure('application', 'matting-model-action', error);
                  window.showToast?.(String(error).includes('dependency-download:') ? dependencyErrorMessage(error) : t('settings.mattingActionFailed'));
                } finally {
                  button.disabled = false;
                  queueMattingManagerRender();
                }
              });
              return button;
            };
            const done = () => {
              document.dispatchEvent(new CustomEvent('toolknit:matting-models-changed'));
              void renderMattingModelManager();
            };
            row.append(info, actions);
            if (progress) {
              downloadRows.attach(model.id, 'matting', row, actions, progress, cancelDownloadButton('matting'));
            } else if (model.installed) {
              if (!model.current) {
                actions.append(makeButton(t('home.transcription.useModel'), async () => {
                  await invoke('set_current_matting_model', { modelId: model.id });
                  done();
                }));
              }
              actions.append(makeButton(t('home.transcription.deleteModel'), async () => {
                await invoke('delete_matting_model', { modelId: model.id });
                done();
              }));
            } else {
              actions.append(makeButton(t('settings.mattingDownload'), async () => {
                await installMattingModel(mattingDownloadSource);
                done();
              }));
            }
            if (!progress && !model.installed) downloadRows.showIssue(model.id, row, actions.firstElementChild);
            list.append(row);
          });
          await renderMattingModelStatus();
        } catch (error) {
          reportFeatureFailure('application', 'matting-manager-render', error);
        }
      }

      async function requestMattingModelGate(onReady) {
        if (!isTauri) return true;
        let installed = false;
        try {
          const { invoke } = await tauriCorePromise;
          const models = await invoke('list_matting_models');
          installed = Array.isArray(models) && models.some(model => model.installed);
        } catch (error) {
          reportFeatureFailure('application', 'matting-model-check', error);
        }
        if (installed) {
          return true;
        }
        showDependencyGate({
          openFn: async () => {
            try {
              const { invoke } = await tauriCorePromise;
              const models = await invoke('list_matting_models');
              if (Array.isArray(models) && models.some(model => model.installed)) await onReady?.();
            } catch (error) {
              reportFeatureFailure('application', 'matting-gate-reopen', error);
            }
          },
          needsFfmpeg: false,
          needsModel: true,
          modelKind: 'matting',
          modelLabel: 'MODNet',
          modelSizeText: '24.7 MB'
        });
        return false;
      }

      async function requestTeleprompterOfflineModel(onReady) {
        if (!isTauri) {
          window.showToast?.(t('home.teleprompter.desktopOnly'));
          return false;
        }
        await refreshTranscriptionModels();
        if (activeTranscriptionModel()) return true;
        showDependencyGate({
          openFn: async () => {
            await refreshTranscriptionModels();
            await onReady?.();
          },
          needsFfmpeg: false,
          needsModel: true,
          needsLibreOffice: false
        });
        return false;
      }

      const isAiDocEditorDemoEntry = import.meta.env.DEV
        && new URLSearchParams(window.location.search).get('ai-doc-editor-demo') === '1';
      const isAiTableDemoEntry = import.meta.env.DEV
        && new URLSearchParams(window.location.search).get('ai-table-demo') === '1';
      lazyFeatureRegistry = createLazyToolRegistry({
        specs: LAZY_TOOL_SPECS,
        root: document,
        // Lazy templates are appended after the initial Lucide document scan.
        // The registry uses this fallback immediately after mounting; feature
        // contexts still receive the same callback for post-initialization UI.
        refreshIcons: () => createIcons({ icons }),
        pageTransition,
        beforeOpen: async (toolId, retryOpen) => {
          if (toolId.startsWith('pdf-')) await refreshPdfCapacity();
          if (toolId === 'ai-polish' || toolId === 'ai-translate'
            || toolId === 'ai-doc' || toolId === 'ai-table') {
            if ((toolId === 'ai-doc' && isAiDocEditorDemoEntry)
              || (toolId === 'ai-table' && isAiTableDemoEntry)) return true;
            await aiApiKeyReady;
            if (!hasAiApiKey()) {
              showAiKeyRequiredOverlay();
              return false;
            }
          }
          if (toolId === 'transcription' && isTauri) {
            const { invoke } = await tauriCorePromise;
            const [engineReady, ffmpegReady] = await Promise.all([
              invoke('check_transcription_engine'),
              ensureFfmpegAvailable()
            ]);
            if (!engineReady) {
              window.showToast?.(t('home.transcription.engineUnavailable'));
              return false;
            }
            await refreshTranscriptionModels();
            const modelReady = Boolean(activeTranscriptionModel());
            if (!ffmpegReady || !modelReady) {
              showDependencyGate({
                openFn: retryOpen,
                needsFfmpeg: !ffmpegReady,
                needsModel: !modelReady,
                needsLibreOffice: false
              });
              return false;
            }
          }
          if ((toolId === 'teleprompter' || toolId === 'bg-removal') && isTauri) {
            // AI tools that depend on on-demand models gate at the home card:
            // no model, no tool page (dependencies install, then entry resumes).
            const ready = toolId === 'teleprompter'
              ? await requestTeleprompterOfflineModel(() => {
                  void retryOpen();
                })
              : await requestMattingModelGate(() => {
                  void retryOpen();
                });
            return ready;
          }
          if ((toolId === 'audio-extract' || toolId === 'convert' || toolId === 'audio-clip'
            || toolId === 'video-convert' || toolId === 'video-frame' || toolId === 'video-gif'
            || toolId === 'video-compress' || toolId === 'video-watermark') && isTauri) {
            const ready = await ensureFfmpegAvailable();
            if (!ready) {
              showDependencyGate({
                openFn: retryOpen,
                needsFfmpeg: true,
                needsModel: false,
                needsLibreOffice: false
              });
              return false;
            }
          }
          return true;
        },
        createContext: () => {
          // Lazy templates are appended after the initial window chrome pass.
          // Repair their drag region before the feature can receive input so
          // native dragging never swallows topbar button clicks.
          initNativeWindowDragRegions();
          return {
          refreshWindowDrag: initNativeWindowDragRegions,
          notify: (message, options) => window.showToast?.(message, options),
          isTauri,
          t,
          getLang,
          onLangChange,
          pdfWorkerUrl,
          readTextDocument: readTextStatsDocument,
          formatFileSize,
          displayFilesystemPath,
           requestOfflineModel: requestTeleprompterOfflineModel,
           requestAi: callDeepSeek,
           getAiApiKey,
           getAiPlatformConfig,
           requestAiKeyConfiguration: showAiKeyRequiredOverlay,
           extractJson,
           refreshTranscriptionModels,
           activeTranscriptionModel,
           showDependencyGate,
          refreshIcons: () => createIcons({ icons }),
          openHelp: openHelpOverlay,
          initStandardToolPlasma,
          disposeStandardToolPlasma,
          getOutputDir,
          ensureFfmpegAvailable,
          openOutputFolder,
          ensureLibreOfficeAvailable: ensurePptRuntimeAvailable,
          checkLibreOfficeAvailable: checkLibreOfficeRuntimeAvailable,
          requestLibreOfficeRuntime: openFn => showDependencyGate({ openFn, needsFfmpeg: false, needsModel: false, needsLibreOffice: true }),
          openLazyTool: toolId => lazyFeatureRegistry.open(toolId),
          openDocumentEditor: session => openWordDocumentSession(session, (toolId, options) => lazyFeatureRegistry.open(toolId, options)),
          continueToDraft: async (outline, sourceLabel) => {
            const instance = await lazyFeatureRegistry.open('ppt-draft');
            const importOutline = instance?.raw?.importOutline || instance?.importOutline;
            if (typeof importOutline !== 'function') return false;
            return Boolean(importOutline(outline, sourceLabel));
          },
          openSettings: openSettingsOverlay,
          openShortcutSettings,
          openMattingModelManager,
          openSupport: donationController.open,
          openExternalUrl,
          syncWindowFrameAfterLayoutChange,
          handleWindowAction: handleWindowControlAction
          };
        },
        onError: (error, toolId) => {
          window.showToast?.(getLang() === 'zh' ? `工具加载失败：${String(error?.message || error)}` : `Failed to load tool: ${String(error?.message || error)}`);
        }
      });
      lazyFeatureRegistry.bind();
      if (!isScreenPickerWindow && !document.documentElement.hasAttribute('data-tk-auxiliary')) {
        createQuickLauncher({ isTauri, openTool: openAuxiliaryTool, getActivePage: currentNavigationPage, notify: message => window.showToast?.(message) });
        createWorkbenchBackgroundRuntime({ isTauri });
      }
      // Keep the global screen-picker shortcut available before the color
      // feature is opened for the first time. The heavy picker UI remains
      // lazy, while the sampled payload is replayed after the feature mounts.
      if (isTauri && !isScreenPickerWindow) {
        void tauriEventPromise.then(({ listen }) => listen('screen-color-picked', event => {
          if (lazyFeatureRegistry.activeToolId === 'color-extractor') return;
          const payload = event?.payload;
          void lazyFeatureRegistry.open('color-extractor').then(() => {
            window.dispatchEvent(new CustomEvent('toolknit:screen-color-picked', { detail: payload }));
          });
        })).then(unlisten => {
          window.addEventListener('pagehide', () => unlisten?.(), { once: true });
        }).catch(error => reportFeatureFailure('color-extractor', 'screen-picker-bridge-listener', error));
      }
      if (isAiDocEditorDemoEntry) void lazyFeatureRegistry.open('ai-doc');
      if (isAiTableDemoEntry) void lazyFeatureRegistry.open('ai-table');

      updateDialogController = initUpdateDialog({
        nativeUpdater: updateNativeClient,
        openExternalUrl,
        refreshBackgroundRendering: syncHomeV2Background,
        refreshIcons: () => createIcons({ icons })
      });

      const startupRuntime = createStartupRuntime({
        fontsReady: fontSettingsRuntime.ready,
        backgroundReady: isScreenPickerWindow ? Promise.resolve() : backgroundRuntime.whenHomeReady()
      });
      const releaseAnnouncement = createReleaseAnnouncementRuntime({
        root: document.getElementById('releaseAnnouncement'),
        background: document.querySelector('.app'),
        appVersion: APP_VERSION,
        enabled: !isScreenPickerWindow && (isTauri || new URLSearchParams(location.search).get('preview') === 'release-notice')
      });
      if (isTauri && !isScreenPickerWindow) bindCaptureRecovery({
        openRecording: () => lazyFeatureRegistry.open('screen-recording'),
        showToast,
        homeReady: releaseAnnouncement.acknowledged
      });
      void startupRuntime.ready.then(async () => {
        releaseAnnouncement.openIfNeeded();
        await releaseAnnouncement.acknowledged;
        if (releaseAnnouncement.disposed) return;
        automaticUpdateChecksReady = true;
        refreshAutomaticUpdateChecks();
      });

      if (!isScreenPickerWindow) startExpandedReminders();
