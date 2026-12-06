export const PROVIDER_NAME_PATTERNS = Object.freeze([
  { name: "BlindPay", pattern: /blind\s?pay/i },
  { name: "Dakota", pattern: /(?<!\b(?:north|south)\s)dakota/i },
  { name: "Due Network", pattern: /\bDue Network\b|due\.network/ },
  { name: "Due Network", pattern: /\bdue network\b/i, englishOnly: true },
  {
    name: "provider-prefixed identifier",
    pattern: /\b(?:due|dakota|blindpay|align)_[a-z0-9_]+/i,
  },
  { name: "AlignLabs", pattern: /\balign\s?labs\b/i },
  { name: "OneMoney", pattern: /\bonemoney\b|\b1money\b/i },
  { name: "OneMoney", pattern: /\bOne Money\b/ },
  { name: "DFNS", pattern: /\bdfns\b/i },
  { name: "Fireblocks", pattern: /fireblocks/i },
  { name: "Banxa", pattern: /banxa/i },
  { name: "Wert", pattern: /wertio|\bwert\.io\b|\bwert_/i },
  { name: "Wert", pattern: /\bwert\b/i, englishOnly: true },
  { name: "Veem", pattern: /\bveem\b/i },
  { name: "BVNK", pattern: /\bbvnk\b/i },
  { name: "NEAR Intents", pattern: /\bnear\s+intents\b/i },
]);

export function findProviderNames(text, { english = true } = {}) {
  const value = String(text);
  const names = new Set();
  for (const { name, pattern, englishOnly } of PROVIDER_NAME_PATTERNS) {
    if (englishOnly && !english) continue;
    if (pattern.test(value)) names.add(name);
  }
  return [...names];
}
