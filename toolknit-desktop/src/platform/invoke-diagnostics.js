const CODE = /^[a-z][a-z0-9-]{1,32}:[a-z][a-z0-9-]{1,55}$/;
const STRUCTURED_CODE = /^[A-Z][A-Z0-9_]{1,39}$/;

function failureCode(failure) {
  if (typeof failure === 'string' && CODE.test(failure)) return failure;
  if (typeof failure?.code === 'string' && STRUCTURED_CODE.test(failure.code)) return failure.code;
  return 'unclassified';
}

export function diagnoseInvoke(invoke, isDesktop) {
  function report(operation, outcome, failures) {
    const codes = [...new Set(failures.map(failureCode))]
      .filter(code => code !== 'CANCELLED' && !code.endsWith(':cancelled'))
      .slice(0, 20);
    if (codes.length) {
      void Promise.resolve().then(() => invoke('record_tool_failure', { operation, outcome, codes })).catch(() => {});
    }
  }

  return async function invokeWithDiagnostics(command, args, options) {
    if (!isDesktop() || command.startsWith('plugin:') || command === 'record_tool_failure') {
      return invoke(command, args, options);
    }
    try {
      const result = await invoke(command, args, options);
      const failures = Array.isArray(result?.files)
        ? result.files.filter(file => file?.status === 'failed').map(file => file.error)
        : [];
      if (Array.isArray(result?.errors)) failures.push(...result.errors);
      if (failures.length || result?.fail_count > 0) {
        report(command, 'batch-failed', failures.length ? failures : [null]);
      }
      return result;
    } catch (error) {
      report(command, 'rejected', [error]);
      throw error;
    }
  };
}
