import { createLifecycleScope, normalizeToolInstance } from './tool-lifecycle.js';
import { mountTrustedTemplate } from './trusted-template-runtime.js';
import { moveFocusOutOfHiddenRegion } from '../shared/tool-page-shell.js';
import { prepareToolPageChrome } from '../shared/tool-page-chrome.js';
import { reportFrontendFailure } from '../platform/frontend-diagnostics.js';

function validateSpec(toolId, spec) {
  if (!spec || typeof spec !== 'object') throw new TypeError(`Missing lazy tool spec for ${toolId}`);
  if (typeof spec.load !== 'function') throw new TypeError(`Lazy tool ${toolId} must provide load()`);
  if (spec.markup && typeof spec.markup !== 'function') throw new TypeError(`Lazy tool ${toolId} markup must be a loader`);
  if (!spec.overlayId || typeof spec.overlayId !== 'string') throw new TypeError(`Lazy tool ${toolId} must provide overlayId`);
  if (!spec.init || typeof spec.init !== 'string') throw new TypeError(`Lazy tool ${toolId} must provide init`);
}

export function validateLazyToolSpecs(specs) {
  if (!specs || typeof specs !== 'object') throw new TypeError('Lazy tool specs must be an object');
  const entries = Object.entries(specs);
  const instanceContracts = new Map();
  for (const [toolId, spec] of entries) {
    validateSpec(toolId, spec);
    const instanceKey = spec.instanceKey || toolId;
    const contract = `${spec.overlayId}:${spec.init}`;
    const previous = instanceContracts.get(instanceKey);
    if (previous && previous !== contract) {
      throw new TypeError(`Lazy tools sharing ${instanceKey} must use the same overlay and initializer`);
    }
    instanceContracts.set(instanceKey, contract);
  }
  return entries;
}

export function createLazyToolRegistry({
  specs,
  root = globalThis.document,
  view = root?.defaultView,
  createContext = () => ({}),
  refreshIcons = null,
  beforeOpen = () => true,
  onError = () => {},
  pageTransition = null
} = {}) {
  const specEntries = validateLazyToolSpecs(specs);
  const instances = new Map();
  const instanceOverlays = new WeakMap();
  const pendingLoads = new Map();
  const bindings = createLifecycleScope({ onError: error => report(error, 'lazy-tool-registry', 'close') });
  let activeInstance = null;
  let activeToolId = '';
  let requestRevision = 0;
  let bound = false;
  let disposed = false;

  function report(error, toolId, stage = 'open') {
    reportFrontendFailure(stage === 'template' || stage === 'module' ? 'module'
      : stage === 'initialize' || stage === 'icons' ? 'initialize' : stage === 'close' ? 'close' : 'open',
    { stage, tool: toolId });
    try { onError(error, toolId); } catch { /* error reporting is best effort */ }
  }

  // Lucide scans the document at call time. Lazy templates are mounted after
  // the application's initial scan, so keep the refresh at this shared
  // boundary instead of requiring every feature initializer to remember it.
  function refreshMountedIcons(context, toolId) {
    const refresh = typeof context?.refreshIcons === 'function'
      ? context.refreshIcons
      : refreshIcons;
    if (typeof refresh !== 'function') return;
    try { refresh(); } catch (error) { report(error, toolId, 'icons'); }
  }

  async function closeActive({ invalidate = true, transition = true } = {}) {
    // Invalidate at request time. A tool launched while Back is queued may
    // still be loading when the old page finally starts closing.
    if (invalidate) requestRevision += 1;
    if (transition && pageTransition?.run) {
      return pageTransition.run(() => closeActive({ invalidate: false, transition: false }), {
        animate: specs[activeToolId]?.animatePageTransition
      });
    }
    const instance = activeInstance;
    const toolId = activeToolId;
    if (!instance) return;
    // A tool may be closed by a navigation transition rather than its own
    // back button. Clear any focused descendant before it changes
    // aria-hidden/inert state so the transition remains accessibility-safe.
    moveFocusOutOfHiddenRegion(instanceOverlays.get(instance));
    try {
      if (await instance.close() === false) return false;
      if (activeInstance === instance) {
        activeInstance = null;
        activeToolId = '';
      }
    } catch (error) { report(error, toolId, 'close'); }
  }

  function closeFromChrome(overlay) {
    // Inner editors/dialogs keep their own Back action. Registered page roots
    // close once through the registry, preserving a feature's close veto.
    if (!pageTransition?.run || !activeInstance || instanceOverlays.get(activeInstance) !== overlay) return false;
    void closeActive().catch(error => report(error, activeToolId, 'close'));
    return true;
  }

  async function loadInstance(toolId, spec) {
    const instanceKey = spec.instanceKey || toolId;
    const existing = instances.get(instanceKey);
    if (existing) return existing;

    let pending = pendingLoads.get(instanceKey);
    if (!pending) {
      let stage = 'template';
      let resourceFailure;
      const loadResource = (loader, resourceStage) => Promise.resolve().then(loader).catch(error => {
        // Both requests start together; retain the failing resource's stage
        // rather than whichever stage DOM initialization happens to be in.
        resourceFailure ||= { error, stage: resourceStage };
        throw error;
      });
      pending = Promise.resolve().then(async () => {
        let overlay = root?.getElementById?.(spec.overlayId) || null;
        let mountedTemplate = false;
        const [templateModule, module] = await Promise.all([
          !overlay && spec.markup ? loadResource(spec.markup, 'template') : null,
          loadResource(spec.load, 'module')
        ]);
        if (disposed) return null;
        if (!overlay && spec.markup) {
          const markup = templateModule?.default ?? templateModule;
          mountTrustedTemplate(markup, { root, host: root?.body });
          overlay = root?.getElementById?.(spec.overlayId) || null;
          mountedTemplate = true;
        }
        if (!overlay) throw new Error(`Missing overlay ${spec.overlayId}`);
        if (mountedTemplate) refreshMountedIcons(null, toolId);
        stage = 'module';
        const initializer = module?.[spec.init];
        if (typeof initializer !== 'function') throw new Error(`Missing ${spec.init}`);
        stage = 'initialize';
        const context = await createContext({ toolId, spec, overlay });
        if (disposed) return null;
        const created = normalizeToolInstance(initializer({ ...context, overlay }), toolId);
        prepareToolPageChrome(overlay);
        instances.set(instanceKey, created);
        instanceOverlays.set(created, overlay);
        // Initializers may add or replace controls in the mounted overlay.
        // Refresh once more after initialization so every lazy entry has the
        // same icon guarantee, including tools without a feature-local call.
        refreshMountedIcons(context, toolId);
        return created;
      }).catch(error => {
        report(resourceFailure?.error ?? error, toolId, resourceFailure?.stage ?? stage);
        return null;
      }).finally(() => pendingLoads.delete(instanceKey));
      pendingLoads.set(instanceKey, pending);
    }
    return pending;
  }

  async function open(toolId, { canActivate = () => true } = {}) {
    if (disposed) return null;
    const spec = specs[toolId];
    if (!spec) return null;
    const requestId = ++requestRevision;
    try {
      const ready = await beforeOpen(toolId, () => open(toolId, { canActivate }));
      if (!ready || disposed || requestId !== requestRevision) return null;
      const instance = await loadInstance(toolId, spec);
      if (!instance || disposed || requestId !== requestRevision) return null;
      const activate = async () => {
        if (disposed || requestId !== requestRevision || !canActivate()) return null;
        if (activeInstance && activeInstance !== instance
          && await closeActive({ invalidate: false, transition: false }) === false) return null;
        if (disposed || requestId !== requestRevision) return null;
        activeInstance = instance;
        activeToolId = toolId;
        await instance.open(toolId);
        return instance;
      };
      const activated = pageTransition?.run
        ? await pageTransition.run(activate, { animate: spec.animatePageTransition })
        : await activate();
      if (activated !== instance) return null;
      if (disposed || requestId !== requestRevision) {
        // A newer navigation may already be queued while this page's reveal
        // animation finishes. Its activation owns closing the current page;
        // invalidating here would cancel that newer handoff.
        return null;
      }
      return instance;
    } catch (error) {
      report(error, toolId);
      return null;
    }
  }

  function bind() {
    if (bound || disposed) return bindings.dispose;
    if (!root?.querySelectorAll || !root?.addEventListener) {
      throw new TypeError('Lazy tool registry requires a DOM-like root to bind launchers');
    }
    bound = true;
    for (const [toolId] of specEntries) {
      const cards = root.querySelectorAll(`.audio-list-item[data-tool="${toolId}"]`);
      for (const card of cards) {
        bindings.event(card, 'click', () => { void open(toolId); });
        bindings.event(card, 'keydown', event => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          void open(toolId);
        });
      }
    }
    bindings.event(root, 'keydown', event => {
      if (event.key !== 'Escape' || !activeInstance) return;
      const instance = activeInstance;
      const revision = requestRevision;
      // Native event dispatch can flush microtasks between listeners. Defer
      // fallback closing to the next task so feature-owned Escape runs first.
      bindings.timeout(() => {
        if (event.defaultPrevented || disposed || activeInstance !== instance || requestRevision !== revision) return;
        void closeActive();
      }, 0);
    });
    if (view?.addEventListener && view?.removeEventListener) {
      bindings.event(view, 'pagehide', () => { void dispose(); }, { once: true });
    }
    return bindings.dispose;
  }

  async function dispose() {
    if (disposed) return;
    disposed = true;
    requestRevision += 1;
    await closeActive({ invalidate: false, transition: false });
    bindings.dispose();
    const ownedInstances = [...instances.entries()];
    instances.clear();
    pendingLoads.clear();
    for (const [instanceKey, instance] of ownedInstances) {
      try { await instance.dispose(); } catch (error) { report(error, instanceKey, 'close'); }
    }
  }

  return {
    bind,
    closeActive,
    closeFromChrome,
    dispose,
    open,
    get activeToolId() { return activeToolId; },
    get disposed() { return disposed; },
    get loadedInstanceCount() { return instances.size; }
  };
}
