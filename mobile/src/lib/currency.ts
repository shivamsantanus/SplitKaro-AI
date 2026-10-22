// Port of expense-ai/src/lib/currency.ts. The web formats with Intl en-IN; Hermes' Intl
// support varies by platform and engine build, so the Indian grouping is done by hand
// (scripts/check-currency.mjs compares the two over many values).

export function roundCurrencyAmount(value: number) {
  if (!Number.isFinite(value)) {
    return 0;
  }

  const rounded = Math.round((value + Number.EPSILON) * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

// Lakh/crore grouping (12,34,56,789) and 0-2 decimals, like Intl.NumberFormat("en-IN").
export function formatAmount(value: number) {
  const rounded = roundCurrencyAmount(value);
  const paise = Math.round(Math.abs(rounded) * 100);
  const whole = String(Math.floor(paise / 100));
  const fraction = paise % 100;

  const grouped =
    whole.length <= 3
      ? whole
      : `${whole.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${whole.slice(-3)}`;
  const decimals = fraction === 0 ? '' : fraction % 10 === 0 ? `.${fraction / 10}` : `.${String(fraction).padStart(2, '0')}`;
  return `${rounded < 0 ? '-' : ''}${grouped}${decimals}`;
}

// Same output as the web's formatCurrency, including "₹-5" for negatives.
export function formatCurrency(value: number) {
  return `₹${formatAmount(value)}`;
}

// A balance is settled only when it rounds to 0 paise (API_CONTRACT §1.6).
export function isSettled(amount: number) {
  return Math.abs(amount) < 0.005;
}
