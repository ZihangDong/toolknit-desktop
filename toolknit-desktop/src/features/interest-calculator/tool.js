import '../../styles/components/calculator-form.css';
import { createLifecycleScope } from '../../app/tool-lifecycle.js';
import { applyTranslations, onLangChange, t } from '../../i18n.js';
import { calculateInterest, formatInterestMoney, validateInterestInput } from './core.js';
import { createInterestCsv } from './report.js';
import { createInterestExporter } from './exporter.js';
import { tauriCorePromise } from '../../platform/tauri-runtime.js';
import './interest-calculator.css';

export function initInterestCalculatorTool({
  overlay,
  isTauri = false,
  getOutputDir,
  notify = () => {},
  initStandardToolPlasma = () => null,
  disposeStandardToolPlasma = instance => instance
} = {}) {
  if (!overlay) throw new Error('interest-calculator:missing-overlay');
  const lifecycle = createLifecycleScope();
  const q = selector => overlay.querySelector(selector);
  const back = q('#interestCalcBack');
  const background = q('#interestCalcBg');
  const modeTabs = q('#interestCalcModeTabs');
  const frequencyTabs = q('#interestCalcFreqTabs');
  const calculateButton = q('#interestCalcBtn');
  const resultEmpty = q('#interestCalcResultEmpty');
  const resultContent = q('#interestCalcResultContent');
  const scheduleBody = q('#interestCalcScheduleBody');
  const principalField = q('#interestCalcPrincipalField');
  const recurringField = q('#interestCalcRegularField');
  const frequencyField = q('#interestCalcFreqField');
  const errorMessage = q('#interestCalcError');
  const errorHome = errorMessage?.parentElement;
  const assumptions = q('#interestCalcAssumptions');
  const emptyMessage = q('#interestCalcEmptyMessage');
  const periodHeading = q('#interestCalcPeriodHeading');
  const pager = q('#interestCalcPager');
  const pageStatus = q('#interestCalcPageStatus');
  const exportButton = q('#interestCalcExport');
  const exportStatus = q('#interestCalcExportStatus');
  const fieldIds = { principal: 'interestCalcPrincipal', regularAmount: 'interestCalcRegularAmount', annualRate: 'interestCalcRate', termYears: 'interestCalcTerm' };
  let mode = 'simple';
  let frequency = 'yearly';
  let plasma = null;
  let lastResult = null;
  let lastError = null;
  let emptyKey = 'emptyPrompt';
  let lastParameters = null;
  let pageIndex = 0;
  let renderedSchedule = null;
  let renderedPage = -1;
  let exporting = false;
  let scheduleScrollFrame = null;
  let exportKey = '';
  let exportPath = '';
  const PAGE_SIZE = 50;
  const objectUrls = new Set();
  lifecycle.use(() => { for (const url of objectUrls) URL.revokeObjectURL(url); objectUrls.clear(); });
  lifecycle.use(() => { if (scheduleScrollFrame !== null) cancelAnimationFrame(scheduleScrollFrame); });

  const input = id => q(`#${id}`);

  function syncSelection() {
    for (const [group, key, value] of [[modeTabs, 'mode', mode], [frequencyTabs, 'freq', frequency]]) {
      group?.querySelectorAll('.mortgage-calc-method-tab').forEach(tab => {
        const selected = tab.dataset[key] === value;
        tab.classList.toggle('active', selected);
        tab.setAttribute('aria-pressed', String(selected));
      });
    }
  }

  function renderSchedule(schedule) {
    if (!scheduleBody) return;
    const pages = Math.max(1, Math.ceil(schedule.length / PAGE_SIZE));
    pageIndex = Math.min(pageIndex, pages - 1);
    if (pager) pager.hidden = schedule.length <= PAGE_SIZE;
    if (pageStatus) pageStatus.textContent = t('home.interestCalc.pageStatus', { start: pageIndex * PAGE_SIZE + 1, end: Math.min((pageIndex + 1) * PAGE_SIZE, schedule.length), total: schedule.length });
    for (const button of pager?.querySelectorAll('button') || []) {
      button.disabled = ['first', 'previous'].includes(button.dataset.page) ? pageIndex === 0 : pageIndex === pages - 1;
    }
    if (renderedSchedule === schedule && renderedPage === pageIndex) return;
    renderedSchedule = schedule;
    renderedPage = pageIndex;
    const fragment = document.createDocumentFragment();
    for (const row of schedule.slice(pageIndex * PAGE_SIZE, (pageIndex + 1) * PAGE_SIZE)) {
      const element = document.createElement('div');
      element.className = 'mortgage-calc-schedule-row';
      for (const value of [row.period, formatInterestMoney(row.invested), formatInterestMoney(row.interest), formatInterestMoney(row.balance)]) {
        const span = document.createElement('span');
        span.textContent = String(value);
        element.append(span);
      }
      fragment.append(element);
    }
    scheduleBody.replaceChildren(fragment);
    if (scheduleScrollFrame !== null) cancelAnimationFrame(scheduleScrollFrame);
    scheduleScrollFrame = requestAnimationFrame(() => { scheduleScrollFrame = null; scheduleBody.scrollTop = 0; });
  }

  function showEmpty(stale = false) {
    if (scheduleScrollFrame !== null) { cancelAnimationFrame(scheduleScrollFrame); scheduleScrollFrame = null; }
    if (resultEmpty) resultEmpty.style.display = '';
    if (resultContent) resultContent.style.display = 'none';
    lastResult = null;
    lastParameters = null;
    pageIndex = 0;
    renderedSchedule = null;
    renderedPage = -1;
    if (exportButton) exportButton.disabled = true;
    if (pager) pager.hidden = true;
    exportKey = '';
    exportPath = '';
    if (exportStatus) exportStatus.textContent = '';
    emptyKey = stale ? 'parametersChanged' : 'emptyPrompt';
    if (emptyMessage) emptyMessage.textContent = t(`home.interestCalc.${emptyKey}`);
    scheduleBody?.replaceChildren();
  }

  function setError(issue = null, focus = false) {
    lastError = issue;
    for (const [field, id] of Object.entries(fieldIds)) {
      const element = input(id);
      if (issue?.field === field) element?.setAttribute('aria-invalid', 'true');
      else element?.removeAttribute('aria-invalid');
    }
    if (errorMessage) {
      const destination = issue?.field ? input(fieldIds[issue.field])?.closest('.mortgage-calc-field') : errorHome;
      if (destination && errorMessage.parentElement !== destination) destination.append(errorMessage);
      errorMessage.hidden = !issue;
      errorMessage.textContent = issue ? t(`home.interestCalc.${issue.code}`) : '';
    }
    if (focus && issue?.field) {
      input(fieldIds[issue.field])?.focus();
      errorMessage?.scrollIntoView({ block: 'nearest' });
    }
  }

  function invalidateResult() {
    const stale = Boolean(lastResult) || emptyKey === 'parametersChanged';
    setError();
    showEmpty(stale);
  }

  function syncCopy() {
    if (assumptions) assumptions.textContent = t(`home.interestCalc.${mode}Assumptions`);
    if (periodHeading) periodHeading.textContent = t(`home.interestCalc.${mode === 'recurring' || (mode === 'compound' && frequency === 'monthly') ? 'monthPeriod' : 'yearPeriod'}`);
    if (emptyMessage) emptyMessage.textContent = t(`home.interestCalc.${emptyKey}`);
    setError(lastError);
    if (exportButton) exportButton.textContent = t(`home.interestCalc.${exporting ? 'exporting' : 'exportCsv'}`);
    if (exportStatus) exportStatus.textContent = exportKey ? t(`home.interestCalc.${exportKey}`, { path: exportPath }) : '';
  }

  function renderResult(result = lastResult) {
    if (!result) return;
    if (exportButton) exportButton.disabled = exporting;
    resultEmpty && (resultEmpty.style.display = 'none');
    resultContent && (resultContent.style.display = '');
    const totalValue = q('#interestCalcTotalValue');
    const totalTag = q('#interestCalcTotalTag');
    const interestValue = q('#interestCalcInterestValue');
    const interestTag = q('#interestCalcInterestTag');
    const investedValue = q('#interestCalcInvestedValue');
    const investedTag = q('#interestCalcInvestedTag');
    const returnValue = q('#interestCalcReturnRateValue');
    const returnTag = q('#interestCalcReturnTag');
    if (totalValue) totalValue.textContent = formatInterestMoney(result.totalAmount);
    if (totalTag) totalTag.textContent = t('home.interestCalc.totalAmount');
    if (interestValue) interestValue.textContent = formatInterestMoney(result.totalInterest);
    if (interestTag) interestTag.textContent = t('home.interestCalc.totalInterest');
    if (investedValue) investedValue.textContent = formatInterestMoney(result.totalInvested);
    if (investedTag) investedTag.textContent = t('home.interestCalc.totalInvested');
    const returnRate = result.totalInvested > 0 ? (result.totalInterest / result.totalInvested * 100).toFixed(1) : '0';
    if (returnValue) returnValue.textContent = `${returnRate}%`;
    for (const element of [totalValue, interestValue, investedValue, returnValue]) {
      element?.style.setProperty('--interest-value-length', String(element.textContent.length));
    }
    if (returnTag) returnTag.textContent = formatInterestMoney(result.totalInterest);
    renderSchedule(result.schedule);
  }

  function updateModeFields() {
    if (mode === 'recurring') {
      if (principalField) principalField.style.display = 'none';
      if (recurringField) recurringField.style.display = '';
      if (frequencyField) frequencyField.style.display = 'none';
    } else if (mode === 'compound') {
      if (principalField) principalField.style.display = '';
      if (recurringField) recurringField.style.display = 'none';
      if (frequencyField) frequencyField.style.display = '';
    } else {
      if (principalField) principalField.style.display = '';
      if (recurringField) recurringField.style.display = 'none';
      if (frequencyField) frequencyField.style.display = 'none';
    }
    syncCopy();
  }

  function calculate() {
    const parameters = {
      principal: input('interestCalcPrincipal')?.value,
      regularAmount: input('interestCalcRegularAmount')?.value,
      annualRate: input('interestCalcRate')?.value,
      termYears: input('interestCalcTerm')?.value,
      mode,
      frequency
    };
    const issue = validateInterestInput(parameters);
    const result = issue ? null : calculateInterest(parameters);
    if (!result) {
      showEmpty();
      setError(issue || { code: 'resultTooLarge' }, true);
      return;
    }
    setError();
    lastResult = result;
    lastParameters = { ...parameters };
    pageIndex = 0;
    exportKey = '';
    exportPath = '';
    syncCopy();
    renderResult(result);
  }

  async function exportResult() {
    if (!lastResult || !lastParameters || exporting) return;
    const token = lifecycle.token();
    const snapshot = lastResult;
    exporting = true;
    exportButton.disabled = true;
    exportKey = '';
    syncCopy();
    try {
      const save = createInterestExporter({ isTauri, getOutputDir, getInvoke: async () => (await tauriCorePromise).invoke,
        assertActive: () => { if (!lifecycle.isCurrent(token)) throw new Error('inactive-export'); },
        download: (blob, name) => {
          const url = URL.createObjectURL(blob);
          objectUrls.add(url);
          const anchor = document.createElement('a');
          anchor.href = url; anchor.download = name; anchor.click();
          lifecycle.timeout(() => { URL.revokeObjectURL(url); objectUrls.delete(url); }, 2000);
        }
      });
      const savedPath = await save(createInterestCsv({ parameters: lastParameters, result: snapshot, translate: t }));
      if (lifecycle.isCurrent(token) && lastResult === snapshot) {
        exportPath = savedPath || '';
        exportKey = savedPath ? 'exportSaved' : 'exportDownloaded';
      }
    } catch {
      if (lifecycle.isCurrent(token) && lastResult === snapshot) {
        exportKey = 'exportFailed';
        notify(t('home.interestCalc.exportFailed'));
      }
    } finally {
      exporting = false;
      if (!lifecycle.disposed) { exportButton.disabled = !lastResult; syncCopy(); }
    }
  }

  function open() {
    lifecycle.invalidate();
    applyTranslations(overlay);
    overlay.classList.add('visible');
    overlay.setAttribute('aria-hidden', 'false');
    if (background && !plasma) plasma = initStandardToolPlasma(background);
    mode = 'simple';
    frequency = 'yearly';
    syncSelection();
    updateModeFields();
    const defaults = [['interestCalcPrincipal', '10000'], ['interestCalcRegularAmount', '1000'], ['interestCalcRate', '5'], ['interestCalcTerm', '10']];
    for (const [id, value] of defaults) {
      const element = input(id);
      if (element && !element.value.trim()) element.value = value;
    }
    showEmpty();
    setError();
  }

  function close() {
    lifecycle.invalidate();
    if (scheduleScrollFrame !== null) { cancelAnimationFrame(scheduleScrollFrame); scheduleScrollFrame = null; }
    overlay.classList.remove('visible');
    overlay.setAttribute('aria-hidden', 'true');
    plasma = disposeStandardToolPlasma(plasma);
  }

  lifecycle.event(back, 'click', close);
  lifecycle.event(modeTabs, 'click', event => {
    const tab = event.target.closest('.mortgage-calc-method-tab');
    if (!tab || !modeTabs.contains(tab)) return;
    if (mode === tab.dataset.mode) return;
    mode = tab.dataset.mode || 'simple';
    syncSelection();
    updateModeFields();
    invalidateResult();
  });
  lifecycle.event(frequencyTabs, 'click', event => {
    const tab = event.target.closest('.mortgage-calc-method-tab');
    if (!tab || !frequencyTabs.contains(tab)) return;
    if (frequency === tab.dataset.freq) return;
    frequency = tab.dataset.freq || 'yearly';
    syncSelection();
    syncCopy();
    invalidateResult();
  });
  lifecycle.event(calculateButton, 'click', calculate);
  lifecycle.event(exportButton, 'click', exportResult);
  lifecycle.event(pager, 'click', event => {
    const button = event.target.closest('button[data-page]');
    if (!button || !pager.contains(button) || button.disabled || !lastResult) return;
    const lastPage = Math.ceil(lastResult.schedule.length / PAGE_SIZE) - 1;
    pageIndex = { first: 0, previous: Math.max(0, pageIndex - 1), next: Math.min(lastPage, pageIndex + 1), last: lastPage }[button.dataset.page] ?? pageIndex;
    renderSchedule(lastResult.schedule);
  });
  for (const id of ['interestCalcPrincipal', 'interestCalcRegularAmount', 'interestCalcRate', 'interestCalcTerm']) {
    lifecycle.event(input(id), 'input', invalidateResult);
    lifecycle.event(input(id), 'keydown', event => {
      if (event.key === 'Enter') { event.preventDefault(); calculate(); }
    });
  }
  lifecycle.use(onLangChange(() => { syncCopy(); renderResult(); }));

  return {
    open,
    close,
    dispose() {
      close();
      lifecycle.dispose();
    }
  };
}
