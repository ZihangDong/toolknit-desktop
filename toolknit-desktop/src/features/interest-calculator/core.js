export function formatInterestMoney(value) {
  if (!Number.isFinite(value)) return '--';
  return value.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function readNumber(value) {
  if (typeof value === 'string' && !value.trim()) return NaN;
  return typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN;
}

const MAX_MONEY = Number.MAX_SAFE_INTEGER / 100;

export function validateInterestInput({ principal, regularAmount, annualRate, termYears, mode = 'simple', frequency = 'yearly' } = {}) {
  if (!['simple', 'compound', 'recurring'].includes(mode)) return { code: 'invalidInput' };
  if (mode === 'compound' && !['yearly', 'monthly', 'daily'].includes(frequency)) return { code: 'invalidInput' };
  const amountField = mode === 'recurring' ? 'regularAmount' : 'principal';
  const amount = readNumber(mode === 'recurring' ? regularAmount : principal);
  if (!Number.isFinite(amount) || amount <= 0 || amount > MAX_MONEY) return { field: amountField, code: 'invalidAmount' };
  const rate = readNumber(annualRate);
  if (!Number.isFinite(rate) || rate < 0 || rate > 100) return { field: 'annualRate', code: 'invalidRate' };
  const term = readNumber(termYears);
  if (!Number.isFinite(term) || term <= 0 || term > 100) return { field: 'termYears', code: 'invalidTerm' };
  if (mode === 'recurring') {
    const months = term * 12;
    if (Math.round(months) < 1 || Math.abs(months - Math.round(months)) > 1e-9) return { field: 'termYears', code: 'wholeMonths' };
  }
  return null;
}

export function calculateInterest({
  principal,
  regularAmount,
  annualRate,
  termYears,
  mode = 'simple',
  frequency = 'yearly'
} = {}) {
  if (validateInterestInput({ principal, regularAmount, annualRate, termYears, mode, frequency })) return null;
  const rate = readNumber(annualRate);
  const term = readNumber(termYears);
  const initialPrincipal = readNumber(principal);
  const recurringAmount = readNumber(regularAmount);

  const monthlyRate = rate / 100 / 12;
  const schedule = [];
  let totalAmount = 0;
  let totalInterest = 0;
  let totalInvested = 0;

  if (mode === 'simple') {
    totalInterest = initialPrincipal * (rate / 100) * term;
    totalAmount = initialPrincipal + totalInterest;
    totalInvested = initialPrincipal;
    const yearlyInterest = initialPrincipal * (rate / 100);
    for (let period = 1; period <= Math.ceil(term); period += 1) {
      const elapsed = Math.min(period, term);
      const duration = elapsed - (period - 1);
      schedule.push({
        period,
        invested: period === 1 ? initialPrincipal : 0,
        interest: yearlyInterest * duration,
        balance: initialPrincipal + (elapsed === term ? totalInterest : yearlyInterest * elapsed)
      });
    }
  } else if (mode === 'compound') {
    const periodsPerYear = frequency === 'yearly' ? 1 : frequency === 'monthly' ? 12 : 365;
    const logGrowth = Math.log1p(rate / 100 / periodsPerYear);
    const rawPeriods = term * periodsPerYear;
    const nearestPeriod = Math.round(rawPeriods);
    const totalPeriods = nearestPeriod > 0 && Math.abs(rawPeriods - nearestPeriod) <= Number.EPSILON * rawPeriods * 8 ? nearestPeriod : rawPeriods;
    // Daily compounding is reported by year. Calculate each reported interval
    // directly instead of visiting up to 36,500 individual days. Fractional
    // periods use the same power formula, without rounding the chosen term.
    const rowPeriods = frequency === 'daily' ? periodsPerYear : 1;
    let balance = initialPrincipal;
    totalInvested = initialPrincipal;
    for (let period = 1; period <= Math.ceil(totalPeriods / rowPeriods); period += 1) {
      const duration = Math.min(rowPeriods, totalPeriods - (period - 1) * rowPeriods);
      const periodInterest = balance * Math.expm1(logGrowth * duration);
      totalInterest += periodInterest;
      balance = initialPrincipal + totalInterest;
      schedule.push({ period, invested: period === 1 ? initialPrincipal : 0, interest: periodInterest, balance });
    }
    totalAmount = balance;
  } else {
    const totalMonths = Math.round(term * 12);
    let balance = 0;
    totalInvested = 0;
    for (let period = 1; period <= totalMonths; period += 1) {
      balance += recurringAmount;
      totalInvested += recurringAmount;
      const periodInterest = balance * monthlyRate;
      totalInterest += periodInterest;
      balance += periodInterest;
      schedule.push({ period, invested: recurringAmount, interest: periodInterest, balance });
    }
    totalAmount = balance;
  }

  if (![totalAmount, totalInterest, totalInvested].every(value => Number.isFinite(value) && value <= MAX_MONEY)) return null;
  return { totalAmount, totalInterest, totalInvested, schedule };
}
