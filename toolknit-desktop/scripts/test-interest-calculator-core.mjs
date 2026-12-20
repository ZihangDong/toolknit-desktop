import assert from 'node:assert/strict';
import { calculateInterest, formatInterestMoney, validateInterestInput } from '../src/features/interest-calculator/core.js';

const simple = calculateInterest({ principal: 10000, annualRate: 5, termYears: 10, mode: 'simple' });
assert.ok(simple);
assert.equal(simple.totalAmount, 15000);
assert.equal(simple.schedule.length, 10);
const fractional = calculateInterest({ principal: 10000, annualRate: 5, termYears: 1.5 });
assert.deepEqual(fractional.schedule, [
  { period: 1, invested: 10000, interest: 500, balance: 10500 },
  { period: 2, invested: 0, interest: 250, balance: 10750 }
]);
assert.deepEqual(calculateInterest({ principal: 10000, annualRate: 5, termYears: 0.5 }).schedule, [
  { period: 1, invested: 10000, interest: 250, balance: 10250 }
]);
const compound = calculateInterest({ principal: 10000, annualRate: 5, termYears: 10, mode: 'compound', frequency: 'monthly' });
assert.ok(compound);
assert.equal(compound.schedule.length, 120);
assert.ok(compound.totalAmount > simple.totalAmount);
const daily = calculateInterest({ principal: 36500, annualRate: 10, termYears: 2 / 365, mode: 'compound', frequency: 'daily' });
assert.equal(daily.schedule.length, 1);
assert.equal(daily.schedule[0].invested, 36500);
assert.equal(formatInterestMoney(daily.schedule[0].interest), '20.00');
assert.equal(daily.schedule[0].balance, daily.totalAmount);
const recurring = calculateInterest({ regularAmount: 1000, annualRate: 5, termYears: 10, mode: 'recurring' });
assert.ok(recurring);
assert.equal(recurring.schedule.length, 120);
assert.equal(recurring.totalInvested, 120000);
assert.equal(calculateInterest({ principal: 0, annualRate: 5, termYears: 10 }), null);
assert.equal(calculateInterest({ principal: 10000, annualRate: '5%', termYears: 1 }), null);
assert.equal(calculateInterest({ principal: 10000, annualRate: 5, termYears: 1e10 }), null);
assert.equal(formatInterestMoney(1234.5), '1,234.50');

const near = (actual, expected, label) => assert.ok(Math.abs(actual - expected) <= Math.max(1e-9, Math.abs(expected) * 5e-12), `${label}: ${actual} vs ${expected}`);
for (const [frequency, periods] of [['yearly', 1], ['monthly', 12], ['daily', 365]]) {
  for (const termYears of [0.01, 0.5, 1.1, 1.5, 7 / 12, 100]) {
    const result = calculateInterest({ principal: 10000, annualRate: 5, termYears, mode: 'compound', frequency });
    near(result.totalAmount, 10000 * (1 + 0.05 / periods) ** (termYears * periods), `${frequency} exact term ${termYears}`);
    near(result.schedule.at(-1).balance, result.totalAmount, 'last balance equals summary');
    near(result.schedule.reduce((sum, row) => sum + row.interest, 0), result.totalInterest, 'interest details reconcile');
    assert.equal(result.schedule.length, Math.ceil(termYears * (frequency === 'monthly' ? 12 : 1) - 1e-12));
  }
  const zero = calculateInterest({ principal: 10000, annualRate: 0, termYears: 0.5, mode: 'compound', frequency });
  assert.equal(zero.totalAmount, 10000);
  assert.equal(zero.totalInterest, 0);
  const small = calculateInterest({ principal: 10000, annualRate: 1e-16, termYears: 100, mode: 'compound', frequency });
  assert.ok(small.totalInterest > 0, 'tiny rates retain interest instead of subtracting rounded balances');
  assert.equal(calculateInterest({ principal: 10000, annualRate: 5, termYears: 100, mode: 'compound', frequency }).schedule.length, frequency === 'monthly' ? 1200 : 100);
}
for (const mode of ['simple', 'compound', 'recurring']) {
  const zero = calculateInterest({ principal: 10000, regularAmount: 1000, annualRate: 0, termYears: 0.5, mode });
  assert.equal(zero.totalInterest, 0);
  assert.equal(zero.totalAmount, zero.totalInvested);
  for (const annualRate of ['', ' ', null, true, '5%', NaN, Infinity, -1, 100.01]) {
    assert.equal(calculateInterest({ principal: 10000, regularAmount: 1000, annualRate, termYears: 1, mode }), null);
  }
}
assert.deepEqual(validateInterestInput({ principal: 100, annualRate: 0, termYears: 1 }), null);
assert.equal(validateInterestInput({ principal: '', annualRate: 0, termYears: 1 }).field, 'principal');
assert.equal(validateInterestInput({ regularAmount: 100, annualRate: 5, termYears: 1.1, mode: 'recurring' }).code, 'wholeMonths');
assert.equal(calculateInterest({ regularAmount: 100, annualRate: 5, termYears: 0.01, mode: 'recurring' }), null);
const oneMonth = calculateInterest({ regularAmount: 1000, annualRate: 12, termYears: 1 / 12, mode: 'recurring' });
assert.equal(oneMonth.totalAmount, 1010, 'one month contribution earns interest from month start');
assert.equal(oneMonth.totalInvested, 1000);
const recurringHalf = calculateInterest({ regularAmount: 1000, annualRate: 12, termYears: 0.5, mode: 'recurring' });
near(recurringHalf.totalAmount, 1000 * 1.01 * ((1.01 ** 6 - 1) / 0.01), 'annuity due formula');
assert.equal(calculateInterest({ principal: 1e20, annualRate: 5, termYears: 1 }), null);
assert.equal(calculateInterest({ principal: 10000, annualRate: 100, termYears: 100, mode: 'compound' }), null);
console.log('Interest calculator core regression checks passed');
