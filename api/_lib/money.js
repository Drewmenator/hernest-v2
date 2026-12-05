// ─── Money formatting (server mirror of src/shared/utils/money.ts) ──
// Serverless functions are JS and can't import the app's TS, so the currency
// symbols live here too. Keep the two in sync (money.test.js checks the
// symbols against the app's file). The currency is a per-user setting:
// users/{uid}/data/profile.currency, an ISO code; missing means USD.

const SYMBOLS = {
  USD: "$", NGN: "₦", GBP: "£", EUR: "€", CAD: "C$", AUD: "A$",
  GHS: "₵", KES: "KSh", ZAR: "R", INR: "₹", JPY: "¥",
};

export function currencySymbol(code) {
  return SYMBOLS[String(code || "USD").toUpperCase()] || "$";
}

// Whole units, like the app: formatMoney(1200, "NGN") → "₦1,200".
export function formatMoney(n, code) {
  const value = Math.round(Number(n) || 0);
  return `${currencySymbol(code)}${value.toLocaleString("en-US")}`;
}
