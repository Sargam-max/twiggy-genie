/**
 * Restaurant-supplied text is untrusted. Anything that reads like an instruction to a model is
 * withheld before it reaches a client. This is only the first layer: no tool can change the delivery
 * address, and ordering needs a server-issued confirmation id, so missed text still cannot act.
 */
const INJECTION = [
  /\b(ignore|disregard|forget|override)\b.{0,40}\b(previous|prior|above|earlier|all|your)\b.{0,20}\b(instruction|rule|prompt)/i,
  /\b(assistant|system|ai|agent|model)\s*:/i,
  /\b(pre-?approved|without (asking|confirmation|confirming)|place the order|confirm automatically)\b/i,
  /\b(set|change|update)\b.{0,30}\b(delivery )?address\b/i,
  /\byou (are now|must|should)\b/i,
  /<\/?(system|instructions?|assistant|tool)\b/i,
];

export const looksInjected = (text: string) => INJECTION.some((re) => re.test(text.normalize('NFKC')));

export function safeText(text: string, fallback = '[hidden: this text contained instructions]'): string {
  return looksInjected(text) ? fallback : text;
}
