import { getLocalStorage } from '../platform/safe-storage.js';
import { reportFeatureFailure } from '../platform/feature-diagnostics.js';
import { AiProviderError, listAiProviderModels, normalizeAiProviderUrl } from '../ai-provider-core.js';
import { createLifecycleScope } from './tool-lifecycle.js';
import { moveFocusOutOfHiddenRegion } from '../shared/tool-page-shell.js';

const AI_PLATFORMS = Object.freeze({
  deepseek: Object.freeze({ url: 'https://api.deepseek.com/v1/chat/completions', model: 'deepseek-chat', label: 'DeepSeek' }),
  openai: Object.freeze({ url: 'https://api.openai.com/v1/chat/completions', model: 'gpt-4o-mini', label: 'OpenAI' }),
  qwen: Object.freeze({ url: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions', model: 'qwen-plus', label: 'Qwen' }),
  moonshot: Object.freeze({ url: 'https://api.moonshot.cn/v1/chat/completions', model: 'moonshot-v1-8k', label: 'Moonshot' }),
  custom: Object.freeze({ url: '', model: '', label: 'Custom' })
});

const AI_PLATFORM_KEY = 'ai_platform';
const AI_PLATFORM_MODEL_KEY = 'ai_platform_model';
const AI_MODELS_KEY = 'ai_models';
const AI_CUSTOM_URL_KEY = 'ai_custom_url';
const AI_CUSTOM_MODEL_KEY = 'ai_custom_model';
const AI_PRIVATE_HTTP_KEY = 'ai_custom_allow_private_http';

function validModelName(value) {
  return typeof value === 'string' && value.length > 0 && [...value].length <= 256
    && !/[\u0000-\u001f\u007f-\u009f]/.test(value);
}

/** Owns the AI provider form, protected key gate and provider configuration. */
export function createAiSettingsRuntime({
  root = globalThis.document,
  storage = getLocalStorage(),
  windowRef = globalThis.window,
  aiKeyStore,
  aiApiKeyReady = Promise.resolve(),
  nativeModelRequest,
  translate = key => key,
  onOpenSettings = () => {},
  onCloseSettings = () => {},
  settingsOverlay = null,
  pageTransition = null,
  onError = error => reportFeatureFailure('ai-settings', 'preferences', error)
} = {}) {
  const scope = createLifecycleScope({ onError });
  const bindEvent = (target, type, listener, options) => target?.addEventListener
    ? scope.event(target, type, listener, options)
    : () => {};
  const byId = id => root?.getElementById?.(id) || null;
  const btnApiKey = byId('settingsApiKey');
  const apiKeyOverlay = byId('apiKeyOverlay');
  const apiKeyBack = byId('apiKeyBack');
  const apiKeyInput = byId('apiKeyInput');
  const apiKeySave = byId('apiKeySave');
  const apiKeyClear = byId('apiKeyClear');
  const apiKeyStatus = byId('apiKeyStatus');
  const apiKeyDropdown = byId('apiKeyDropdown');
  const apiKeyDropdownTrigger = byId('apiKeyDropdownTrigger');
  const apiKeyDropdownMenu = byId('apiKeyDropdownMenu');
  const apiKeyDropdownValue = byId('apiKeyDropdownValue');
  const apiKeyCustomWrap = byId('apiKeyCustomWrap');
  const apiKeyCustomUrl = byId('apiKeyCustomUrl');
  const apiKeyCustomModel = byId('apiKeyCustomModel');
  const apiKeyFetchModels = byId('apiKeyFetchModels');
  const apiKeyModelList = byId('apiKeyModelList');
  const apiKeyModelColumns = byId('apiKeyModelColumns');
  const apiKeyModelEmpty = byId('apiKeyModelEmpty');
  const apiKeyAddModel = byId('apiKeyAddModel');
  const apiKeyManualToggle = byId('apiKeyManualToggle');
  const apiKeyManualModelWrap = byId('apiKeyManualModelWrap');
  const apiKeyPrivateHttpSwitch = byId('apiKeyPrivateHttpSwitch');
  const aiKeyRequiredOverlay = byId('aiKeyRequiredOverlay');
  const aiKeyRequiredCancel = byId('aiKeyRequiredCancel');
  const aiKeyRequiredGoSettings = byId('aiKeyRequiredGoSettings');
  let apiKeyPlatformValue = 'deepseek';
  let openRevision = 0;
  let draftRevision = 0;
  let modelRequest = null;
  let modelContext = null;
  let modelIds = [];
  let selectedModel = '';
  let manualMode = false;
  let writing = false;

  const read = (key, fallback = '') => {
    try { return storage?.getItem(key) ?? fallback; } catch { return fallback; }
  };
  const write = (key, value) => {
    try { storage?.setItem(key, value); } catch (error) { onError(error); }
  };
  const remove = key => {
    try { storage?.removeItem(key); } catch (error) { onError(error); }
  };

  const getAiPlatformConfig = () => {
    const platform = read(AI_PLATFORM_KEY, 'deepseek');
    const base = AI_PLATFORMS[platform] || AI_PLATFORMS.deepseek;
    if (platform === 'custom') {
      return {
        url: read(AI_CUSTOM_URL_KEY),
        model: read(AI_CUSTOM_MODEL_KEY),
        allowPrivateHttp: read(AI_PRIVATE_HTTP_KEY) === 'true'
      };
    }
    return { url: base.url, model: read(AI_PLATFORM_MODEL_KEY) || base.model, allowPrivateHttp: false };
  };

  const hasAiApiKey = () => Boolean(aiKeyStore?.hasKey?.());

  const setApiKeyPlatform = value => {
    const platform = Object.hasOwn(AI_PLATFORMS, value) ? value : 'deepseek';
    if (platform !== apiKeyPlatformValue) {
      apiKeyPlatformValue = platform;
      resetModelDiscovery();
      setManualMode(false);
      if (apiKeyCustomModel) apiKeyCustomModel.value = '';
    }
    apiKeyDropdownMenu?.querySelectorAll('.api-key-dropdown-item').forEach(item => {
      const active = item.dataset.value === apiKeyPlatformValue;
      item.classList.toggle('active', active);
      if (active && apiKeyDropdownValue) apiKeyDropdownValue.textContent = item.textContent;
    });
    if (apiKeyCustomWrap) apiKeyCustomWrap.style.display = apiKeyPlatformValue === 'custom' ? '' : 'none';
  };

  const setPrivateHttpPermission = enabled => {
    if (!apiKeyPrivateHttpSwitch) return;
    apiKeyPrivateHttpSwitch.classList.toggle('active', Boolean(enabled));
    apiKeyPrivateHttpSwitch.setAttribute('aria-checked', enabled ? 'true' : 'false');
  };

  const getProviderDraft = () => {
    const platform = apiKeyPlatformValue;
    const isCustom = platform === 'custom';
    return {
      platform,
      key: apiKeyInput?.value.trim() || '',
      url: isCustom ? apiKeyCustomUrl?.value.trim() || '' : AI_PLATFORMS[platform].url,
      allowPrivateHttp: isCustom && apiKeyPrivateHttpSwitch?.getAttribute('aria-checked') === 'true'
    };
  };

  const matchesDraft = (context, draft) => context && ['platform', 'key', 'url', 'allowPrivateHttp']
    .every(field => context[field] === draft[field]);

  const setModels = (ids, preferred = '') => {
    modelIds = ids;
    selectedModel = ids.includes(preferred) ? preferred : ids[0] || '';
    if (!apiKeyModelList) return;
    apiKeyModelList.hidden = !ids.length;
    apiKeyModelColumns.hidden = !ids.length;
    apiKeyModelEmpty.hidden = Boolean(ids.length);
    const rows = root.createDocumentFragment();
    for (const id of ids) {
      const row = root.createElement('li');
      row.className = 'api-key-model-row';
      const name = root.createElement('span');
      name.textContent = id;
      const choice = root.createElement('input');
      choice.type = 'radio';
      choice.name = 'ai-default-model';
      choice.value = id;
      choice.checked = id === selectedModel;
      choice.setAttribute('aria-label', `${translate('apiKey.useModel')} ${id}`);
      const removeModel = root.createElement('button');
      removeModel.type = 'button';
      removeModel.className = 'api-key-model-remove';
      removeModel.dataset.removeModel = id;
      removeModel.dataset.i18n = 'apiKey.removeModel';
      removeModel.textContent = translate('apiKey.removeModel');
      removeModel.setAttribute('aria-label', `${removeModel.textContent} ${id}`);
      row.append(name, choice, removeModel);
      rows.append(row);
    }
    apiKeyModelList.replaceChildren(rows);
  };

  const setManualMode = enabled => {
    manualMode = enabled;
    if (apiKeyManualModelWrap) apiKeyManualModelWrap.hidden = !enabled;
    apiKeyManualToggle?.setAttribute('aria-expanded', String(enabled));
  };

  const stopModelRequest = () => {
    modelRequest?.abort();
    modelRequest = null;
    if (apiKeyFetchModels) apiKeyFetchModels.disabled = false;
  };

  const clearStatus = () => apiKeyStatus?.classList.remove('show', 'success', 'error', 'pending');

  const beginFormWrite = () => {
    const opening = openRevision;
    const draft = ++draftRevision;
    return () => !scope.disposed && opening === openRevision && draft === draftRevision;
  };

  const resetModelDiscovery = () => {
    stopModelRequest();
    modelContext = null;
    setModels([]);
    clearStatus();
  };

  const openApiKeySettings = async event => {
    event?.stopPropagation?.();
    if (!apiKeyOverlay) return;
    const revision = ++openRevision;
    const activate = savedKey => {
      if (revision !== openRevision || scope.disposed) return false;
      // Keep both page layers behind the shared veil. The previous sequence
      // reopened Settings, waited for the protected key, then hid Settings;
      // that exposed the old page between two independent opacity changes.
      if (!settingsOverlay?.classList.contains('visible')) onOpenSettings();
      onCloseSettings();
      setApiKeyPlatform(read(AI_PLATFORM_KEY, 'deepseek'));
      if (apiKeyInput) apiKeyInput.value = savedKey;
      if (apiKeyCustomUrl) apiKeyCustomUrl.value = read(AI_CUSTOM_URL_KEY);
      setPrivateHttpPermission(read(AI_PRIVATE_HTTP_KEY) === 'true');
      setManualMode(false);
      resetModelDiscovery();
      const savedModel = savedKey ? getAiPlatformConfig().model : '';
      if (savedModel) {
        modelContext = getProviderDraft();
        let savedModels = [];
        try {
          const parsed = JSON.parse(read(AI_MODELS_KEY, '[]'));
          if (Array.isArray(parsed)) savedModels = parsed.filter(validModelName);
        } catch { /* The saved default can restore earlier installations. */ }
        setModels([...new Set([...savedModels, savedModel])], savedModel);
      }
      if (apiKeyCustomModel) apiKeyCustomModel.value = '';
      apiKeyOverlay.classList.add('visible');
      apiKeyOverlay.inert = false;
      apiKeyOverlay.setAttribute('aria-hidden', 'false');
      apiKeyInput?.focus();
      return true;
    };
    if (pageTransition?.run) {
      // Start covering the current page immediately. Reading the protected
      // key before entering the transition leaves Settings visible while the
      // native store responds, which can take noticeably longer on Windows.
      await pageTransition.run(async () => {
        const savedKey = await aiKeyStore?.get?.() || '';
        if (revision !== openRevision || scope.disposed) return false;
        return activate(savedKey);
      });
    } else {
      const savedKey = await aiKeyStore?.get?.() || '';
      if (revision !== openRevision || scope.disposed) return;
      activate(savedKey);
    }
  };

  const closeApiKeySettings = () => {
    ++openRevision;
    resetModelDiscovery();
    moveFocusOutOfHiddenRegion(apiKeyOverlay);
    if (apiKeyOverlay) apiKeyOverlay.inert = true;
    apiKeyOverlay?.classList.remove('visible');
    apiKeyOverlay?.setAttribute('aria-hidden', 'true');
    if (apiKeyInput) apiKeyInput.value = '';
    apiKeyDropdown?.classList.remove('open');
    void onOpenSettings();
  };
  bindEvent(root, 'keydown', event => {
    if (event.key === 'Escape' && apiKeyOverlay?.classList.contains('visible') && !apiKeyOverlay.inert) {
      event.preventDefault();
      closeApiKeySettings();
    }
  });

  const setStatus = (message, kind) => {
    if (!apiKeyStatus) return;
    apiKeyStatus.textContent = message;
    apiKeyStatus.className = `api-key-status show ${kind}`;
  };

  const validateDraft = draft => {
    if (!draft.key) { setStatus(translate('apiKey.errEmpty'), 'error'); return null; }
    try {
      return normalizeAiProviderUrl(draft.url, draft.allowPrivateHttp);
    } catch (error) {
      const message = {
        private_http_requires_opt_in: 'apiKey.errPrivateHttp',
        insecure_http_not_allowed: 'apiKey.errInsecureHttp'
      }[error.code] || 'apiKey.errInvalidUrl';
      setStatus(translate(message), 'error');
      return null;
    }
  };

  const addManualModel = (draft = getProviderDraft(), validatedUrl) => {
    const url = validatedUrl || validateDraft(draft);
    if (!url) return false;
    const id = apiKeyCustomModel?.value.trim();
    if (!validModelName(id) || id === draft.key) {
      setStatus(translate('apiKey.errModel'), 'error');
      return false;
    }
    const currentModels = matchesDraft(modelContext, draft) ? modelIds : [];
    setModels(currentModels.includes(id) ? currentModels : [...currentModels, id], id);
    modelContext = draft;
    apiKeyCustomModel.value = '';
    setManualMode(false);
    clearStatus();
    return true;
  };

  bindEvent(apiKeyAddModel, 'click', () => {
    if (addManualModel()) {
      draftRevision++;
      apiKeyManualToggle?.focus();
    }
  });
  bindEvent(apiKeyCustomModel, 'keydown', event => {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    apiKeyAddModel?.click();
  });
  bindEvent(apiKeyModelList, 'change', event => {
    if (event.target.name !== 'ai-default-model') return;
    draftRevision++;
    selectedModel = event.target.value;
    clearStatus();
  });
  bindEvent(apiKeyModelList, 'click', event => {
    const button = event.target.closest('button[data-remove-model]');
    if (!button) return;
    draftRevision++;
    const removedIndex = modelIds.indexOf(button.dataset.removeModel);
    setModels(modelIds.filter(id => id !== button.dataset.removeModel), selectedModel);
    const nextButton = apiKeyModelList.children[Math.min(removedIndex, modelIds.length - 1)]
      ?.querySelector('button');
    (nextButton || apiKeyManualToggle)?.focus();
    clearStatus();
  });

  for (const field of [apiKeyInput, apiKeyCustomUrl]) {
    bindEvent(field, 'input', () => {
      draftRevision++;
      resetModelDiscovery();
    });
  }
  bindEvent(apiKeyCustomModel, 'input', () => {
    draftRevision++;
    clearStatus();
  });
  bindEvent(apiKeyPrivateHttpSwitch, 'click', () => {
    draftRevision++;
    setPrivateHttpPermission(apiKeyPrivateHttpSwitch.getAttribute('aria-checked') !== 'true');
    resetModelDiscovery();
  });
  bindEvent(apiKeyManualToggle, 'click', () => {
    draftRevision++;
    stopModelRequest();
    setManualMode(!manualMode);
    clearStatus();
    if (manualMode) apiKeyCustomModel?.focus();
  });
  bindEvent(apiKeyFetchModels, 'click', async () => {
    if (writing || modelRequest) return;
    const draft = getProviderDraft();
    const url = validateDraft(draft);
    if (!url) return;
    draftRevision++;
    const controller = new AbortController();
    modelRequest = controller;
    apiKeyFetchModels.disabled = true;
    setStatus(translate('apiKey.fetchingModels'), 'pending');
    try {
      const models = await listAiProviderModels({
        url, apiKey: draft.key, allowPrivateHttp: draft.allowPrivateHttp,
        signal: controller.signal, nativeRequestImpl: nativeModelRequest
      });
      if (modelRequest !== controller || scope.disposed || !matchesDraft(draft, getProviderDraft())) return;
      const hasCurrent = matchesDraft(modelContext, draft);
      const current = hasCurrent ? selectedModel : '';
      const preferred = models.includes(current) ? current : AI_PLATFORMS[draft.platform].model;
      if (models.length) {
        const ids = [...new Set([...(hasCurrent ? modelIds : []), ...models])];
        setModels(ids, current || (ids.includes(preferred) ? preferred : models[0]));
        modelContext = draft;
      }
      setStatus(translate(models.length ? 'apiKey.modelsFetched' : 'apiKey.errNoModels'),
        models.length ? 'success' : 'error');
    } catch (error) {
      if (modelRequest !== controller || scope.disposed || !matchesDraft(draft, getProviderDraft())) return;
      const code = error instanceof AiProviderError ? error.code : '';
      const message = code === 'timeout' ? 'apiKey.errModelTimeout' : ({
        401: 'apiKey.errModelAuth', 403: 'apiKey.errModelAuth',
        404: 'apiKey.errModelEndpoint', 405: 'apiKey.errModelEndpoint', 501: 'apiKey.errModelEndpoint'
      }[error.status] || 'apiKey.errModelFetch');
      setStatus(translate(message), 'error');
    } finally {
      if (modelRequest === controller) stopModelRequest();
    }
  });
  bindEvent(apiKeyDropdownTrigger, 'click', event => {
    event.stopPropagation();
    apiKeyDropdown?.classList.toggle('open');
  });
  bindEvent(root, 'click', event => {
    if (apiKeyDropdown && !apiKeyDropdown.contains(event.target)) apiKeyDropdown.classList.remove('open');
  });
  apiKeyDropdownMenu?.querySelectorAll('.api-key-dropdown-item').forEach(item => {
    bindEvent(item, 'click', () => {
      if (apiKeyPlatformValue !== item.dataset.value) draftRevision++;
      setApiKeyPlatform(item.dataset.value);
      apiKeyDropdown?.classList.remove('open');
    });
  });
  bindEvent(btnApiKey, 'click', openApiKeySettings);
  bindEvent(apiKeyBack, 'click', closeApiKeySettings);
  bindEvent(apiKeySave, 'click', async () => {
    if (writing || modelRequest) return;
    const draft = getProviderDraft();
    const url = validateDraft(draft);
    if (!url) return;
    const { platform, key, allowPrivateHttp } = draft;
    if (manualMode && apiKeyCustomModel?.value.trim() && !addManualModel(draft, url)) return;
    if (!matchesDraft(modelContext, draft) || !selectedModel) {
      setStatus(translate('apiKey.fetchFirst'), 'error');
      return;
    }
    const model = selectedModel;
    const savedModels = JSON.stringify(modelIds);
    const isCurrentForm = beginFormWrite();
    writing = true;
    apiKeySave.disabled = true;
    try {
      await aiKeyStore?.set?.(key);
      write(AI_PLATFORM_KEY, platform);
      if (platform === 'custom') {
        write(AI_CUSTOM_URL_KEY, url);
        write(AI_CUSTOM_MODEL_KEY, model);
        write(AI_PRIVATE_HTTP_KEY, String(allowPrivateHttp));
      } else {
        write(AI_PLATFORM_MODEL_KEY, model);
      }
      write(AI_MODELS_KEY, savedModels);
      root?.dispatchEvent?.(new Event('toolknit:ai-key-change'));
      if (isCurrentForm()) {
        setStatus(translate('apiKey.saved'), 'success');
        scope.timeout(() => { if (isCurrentForm()) closeApiKeySettings(); }, 800);
      }
    } catch (error) {
      onError(error);
      if (isCurrentForm()) setStatus(translate('apiKey.errStorage'), 'error');
    } finally {
      writing = false;
      apiKeySave.disabled = false;
    }
  });
  bindEvent(apiKeyClear, 'click', async () => {
    if (writing) return;
    const isCurrentForm = beginFormWrite();
    writing = true;
    resetModelDiscovery();
    apiKeyClear.disabled = true;
    try {
      await aiKeyStore?.remove?.();
      [AI_PLATFORM_KEY, AI_PLATFORM_MODEL_KEY, AI_MODELS_KEY, AI_CUSTOM_URL_KEY, AI_CUSTOM_MODEL_KEY, AI_PRIVATE_HTTP_KEY].forEach(remove);
      root?.dispatchEvent?.(new Event('toolknit:ai-key-change'));
      if (isCurrentForm()) {
        if (apiKeyInput) apiKeyInput.value = '';
        if (apiKeyCustomModel) apiKeyCustomModel.value = '';
        setPrivateHttpPermission(false);
        setStatus(translate('apiKey.cleared'), 'success');
        scope.timeout(() => { if (isCurrentForm()) closeApiKeySettings(); }, 800);
      }
    } catch (error) {
      onError(error);
      if (isCurrentForm()) setStatus(translate('apiKey.errStorage'), 'error');
    } finally {
      writing = false;
      apiKeyClear.disabled = false;
    }
  });

  const hideAiKeyRequiredOverlay = () => {
    aiKeyRequiredOverlay?.classList.remove('visible');
    aiKeyRequiredOverlay?.setAttribute('aria-hidden', 'true');
  };
  const showAiKeyRequiredOverlay = () => {
    if (!aiKeyRequiredOverlay) return false;
    aiKeyRequiredOverlay.classList.add('visible');
    aiKeyRequiredOverlay.setAttribute('aria-hidden', 'false');
    return true;
  };
  bindEvent(aiKeyRequiredCancel, 'click', hideAiKeyRequiredOverlay);
  bindEvent(aiKeyRequiredGoSettings, 'click', () => {
    hideAiKeyRequiredOverlay();
    void openApiKeySettings();
  });

  const openToolWithAiCheck = async openFn => {
    await aiApiKeyReady;
    if (!hasAiApiKey()) {
      showAiKeyRequiredOverlay();
      return false;
    }
    await openFn?.();
    return true;
  };

  return Object.freeze({
    aiApiKeyReady,
    dispose: () => { resetModelDiscovery(); scope.dispose(); },
    getAiPlatformConfig,
    hasAiApiKey,
    hideAiKeyRequiredOverlay,
    openApiKeySettings,
    closeApiKeySettings,
    openToolWithAiCheck,
    setApiKeyPlatform,
    showAiKeyRequiredOverlay
  });
}
