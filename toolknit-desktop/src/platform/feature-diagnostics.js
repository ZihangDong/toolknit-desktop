import { reportFrontendFailure } from './frontend-diagnostics.js';

const PRODUCT_CODE = /^[a-z][a-z0-9-]{1,32}:[a-z][a-z0-9_-]{1,55}(?::[a-z0-9_-]{1,32}){0,3}$/;
const STRUCTURED_CODE = /^[A-Z][A-Z0-9_]{1,39}$/;
// Fixed application-owned AiProviderError codes; arbitrary lowercase prose is never accepted.
const AI_PROVIDER_CODES = new Set(['timeout', 'network_error', 'native_transport_unavailable',
  'private_http_requires_opt_in', 'insecure_http_not_allowed', 'provider_changed', 'invalid_config',
  'invalid_request', 'invalid_response', 'response_too_large', 'response_truncated', 'empty_response', 'http_error']);
const safeToken = (value, limit) => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(value)
  ? value.slice(0, limit) : 'unknown';

/** Replace feature console(error) calls without serializing exception text. */
export function reportFeatureFailure(tool, stage, error) {
  try {
    const message = typeof error === 'string' ? error : error?.message;
    if (error?.name === 'AbortError' || error?.code === 'CANCELLED' || error?.code === 'aborted'
      || message === 'cancelled' || message === 'Cancelled' || message === 'CANCELLED'
      || typeof message === 'string' && message.endsWith(':cancelled')) return;
    const code = AI_PROVIDER_CODES.has(error?.code) ? `ai-provider:${error.code}${error.code === 'http_error' && Number.isInteger(error.status) && error.status >= 100 && error.status <= 599 ? `:${error.status}` : ''}` : [error?.code, message].find(value => typeof value === 'string' && value.length <= 100
      && (/^TK-[A-Z]+-\d{3}$/.test(value) || PRODUCT_CODE.test(value)
        || value === error?.code && STRUCTURED_CODE.test(value)));
    const context = { tool: safeToken(tool, 64), stage: safeToken(stage, 32), ...(code ? { code } : {}) };
    const handled = reportFrontendFailure('operation', context);
    // HTML entry points normally install the recorder before features load.
    // Standalone browser previews still get a useful, static diagnostic line.
    if (!handled && !globalThis.window?.__TAURI_INTERNALS__) {
      console.warn(`error_id=TK-FRONTEND-009 operation=frontend stage=${context.stage} tool=${context.tool}${code ? ` code=${code}` : ''}`);
    }
  } catch { /* diagnostics must not replace the feature's recovery path */ }
}
