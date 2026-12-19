function cell(value) {
  const text = String(value);
  return `"${text.replaceAll('"', '""')}"`;
}

export function createInterestCsv({ parameters, result, translate }) {
  const text = key => translate(`home.interestCalc.${key}`);
  const modeLabel = { simple: 'simpleInterest', compound: 'compoundInterest', recurring: 'regularInvest' }[parameters.mode];
  const periodLabel = parameters.mode === 'recurring' || (parameters.mode === 'compound' && parameters.frequency === 'monthly') ? 'monthPeriod' : 'yearPeriod';
  const rows = [
    [text('title')],
    [text('calcMode'), text(modeLabel)],
    [text('currency'), 'CNY'],
    [text(parameters.mode === 'recurring' ? 'regularAmount' : 'principal'), Number(parameters.mode === 'recurring' ? parameters.regularAmount : parameters.principal)],
    [text('annualRate'), `${Number(parameters.annualRate)}%`],
    [text('term'), Number(parameters.termYears), text('termUnit')],
    ...(parameters.mode === 'compound' ? [[text('compoundFreq'), text({ yearly: 'freqYearly', monthly: 'freqMonthly', daily: 'freqDaily' }[parameters.frequency])]] : []),
    [text('calculationBasis'), text(`${parameters.mode}Assumptions`)],
    [text('totalAmount'), result.totalAmount.toFixed(2)],
    [text('totalInterest'), result.totalInterest.toFixed(2)],
    [text('totalInvested'), result.totalInvested.toFixed(2)],
    [text('returnRate'), `${(result.totalInterest / result.totalInvested * 100).toFixed(1)}%`],
    [],
    [text(periodLabel), text('investAmount'), text('interestEarned'), text('balance')],
    ...result.schedule.map(row => [row.period, row.invested.toFixed(2), row.interest.toFixed(2), row.balance.toFixed(2)])
  ];
  // BOM preserves Chinese labels when the CSV is opened directly in Excel.
  return '\uFEFF' + rows.map(row => row.map(cell).join(',')).join('\r\n') + '\r\n';
}
