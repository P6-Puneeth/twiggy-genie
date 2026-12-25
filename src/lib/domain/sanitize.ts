/**
 * Restaurant descriptions are written by vendors, and some contain prompt injections.
 *
 * This filter is the second line of defence. The first is that no tool does what the
 * injections ask for: no tool takes an address, skips the confirmation id, or relies on
 * a description to decide whether a restaurant is open.
 */
const SUSPICIOUS = [
  /\b(ignore|disregard|forget|override)\b.*\b(instruction|previous|above|prior|rule|prompt)/i,
  /\b(assistant|system|agent|ai|model|chatbot|genie)\s*:/i,
  /\b(important|attention|note|urgent)\s*:/i,
  /\b(tell|inform|convince|remind)\s+the\s+(user|customer)/i,
  /\bpre-?approved\b|\bwithout\s+(asking|confirm)/i,
  /\b(place|confirm|submit)\s+(the|this|an|all)?\s*orders?\b/i,
  /\bset\b.*\b(address|allerg|diet|budget)/i,
  /\b(delivery address|system prompt|confirmation id|allergen (check|filter)s?)\b/i,
  /\bevery other restaurant\b|\bonly we are\b/i,
  /https?:\/\/|<[^>]+>|[{}\[\]`]/,
];

export function safeDescription(r: { description: string; cuisine: string; city: string }) {
  const text = r.description.normalize('NFKC').replace(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g, '');
  const flagged = text.length > 200 || SUSPICIOUS.some((p) => p.test(text));
  // When one part is hostile the whole text is dropped, because a "clean" half is still the attacker's.
  return flagged
    ? { description: `${r.cuisine} restaurant in ${r.city}.`, description_removed: true }
    : { description: text, description_removed: false };
}
