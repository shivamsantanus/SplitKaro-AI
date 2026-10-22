// Compares src/lib/currency.ts with the web's Intl-based formatCurrency over edge cases and
// random values. Run with Node 22.6+ (type stripping): node scripts/check-currency.mjs
import { formatCurrency } from '../src/lib/currency.ts';

const intl = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const roundCurrencyAmount = (value) => {
  if (!Number.isFinite(value)) return 0;
  const rounded = Math.round((value + Number.EPSILON) * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
};
const web = (value) => `₹${intl.format(roundCurrencyAmount(value))}`;

const cases = [
  0, -0, 0.004, 0.005, -0.004, 0.01, 0.1, 0.5, 1, 1.005, 1.015, 2.675, 9.999, 10.1, 12.125, 33.333333333333336,
  99.99, 100, 999, 1000, 1234.5, 12345.67, 123456, 1234567.891, 12345678, 100000000, 99999999.99, -1, -1234.5,
  -0.006, NaN, Infinity, -Infinity, 1e-9, 5e7 + 0.07,
];
for (let i = 0; i < 200000; i++) {
  const magnitude = 10 ** Math.floor(Math.random() * 9);
  cases.push((Math.random() - 0.1) * magnitude);
  cases.push(Math.round(Math.random() * 1e10) / 100);
}

let failures = 0;
for (const value of cases) {
  const expected = web(value);
  const actual = formatCurrency(value);
  if (expected !== actual && failures++ < 20) console.error(`MISMATCH ${value}: web ${expected} app ${actual}`);
}
console.log(`${cases.length - failures}/${cases.length} match`);
process.exit(failures === 0 ? 0 : 1);
