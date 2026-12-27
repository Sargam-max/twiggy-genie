/**
 * Deterministic reading of chat messages. What it extracts is enforced by the commerce layer,
 * so a limit the user states holds even if the model forgets it.
 */
import type { Allergen, Restrictions } from '../commerce/types.ts';

const WORDS: [string, Allergen[]][] = [
  ['tree[ -]?nuts?|cashews?|almonds?|kaju|badam', ['tree_nut']],
  ['peanuts?|ground[ -]?nuts?|moongfali|mungfali', ['peanut']],
  ['nuts?', ['peanut', 'tree_nut']],
  ['dairy|milk|lactose|doodh', ['dairy']],
  ['gluten|wheat', ['gluten']],
  ['soya?', ['soy']],
  ['eggs?|anda|ande', ['egg']],
  ['shell[ -]?fish|prawns?|shrimps?|crabs?|seafood', ['shellfish']],
];
const ANY = WORDS.map(([w]) => w).join('|');
const LIST = `(?:${ANY})\\b(?:\\s*(?:,|and|or|&|aur|\\+)\\s*(?:no\\s+)?(?:${ANY})\\b)*`;
const BEFORE = new RegExp(`\\b(?:no|without|avoid|allergic to|allergy to|intolerant to|can'?t (?:eat|have)|cannot (?:eat|have)|bina)\\s+(?:any\\s+)?(${LIST})`, 'gi');
const AFTER = new RegExp(`\\b(${LIST})(?:[ -]free\\b|\\s+(?:allergy|allergic|intolerance|intolerant|nahi+n?|mat)\\b|\\s+se\\s+allergy)`, 'gi');

function allergensIn(text: string): Allergen[] {
  const found = new Set<Allergen>();
  for (const re of [BEFORE, AFTER]) {
    for (const m of text.matchAll(re)) {
      let rest = m[1];
      for (const [word, ids] of WORDS) {
        const one = new RegExp(`\\b(?:${word})\\b`, 'gi');
        if (one.test(rest)) ids.forEach((a) => found.add(a));
        rest = rest.replace(one, ' ');
      }
    }
  }
  return [...found];
}

export function parseRestrictions(message: string): Restrictions {
  const text = message.toLowerCase().replace(/’/g, "'").replace(/(\d),(\d{3})\b/g, '$1$2');
  const out: Restrictions = {};
  const allergens = allergensIn(text);
  if (allergens.length) out.allergens = allergens;

  const self = text.match(/\b(?:i am|i'm|im|we are|we're|main|hum)\s+(?:a\s+)?(?:strict(?:ly)?\s+)?(?:pure[ -]?)?(vegetarian|veg|jain|eggetarian)\b/)?.[1];
  if (self === 'jain' || /\bjain\s+(food|lunch|dinner|breakfast|meal|snack|only|khana|thali)\b/.test(text)) out.diet = 'jain';
  else if (self === 'eggetarian') out.diet = 'eggetarian';
  else if (self || /\b(vegetarian|pure[ -]?veg)\b/.test(text)) out.diet = 'veg';

  const notUnit = '(?!\\d)(?!\\s*(?:min|mins|minute|minutes|km|star|calories|kcal|people|persons?)\\b)';
  const budget =
    text.match(new RegExp(`(?:under|below|less than|within|max(?:imum)?|up ?to|budget(?: of| is)?)\\s*(?:of\\s*)?(?:₹|rs\\.?|inr)?\\s*(\\d{2,6})${notUnit}`))?.[1] ??
    text.match(/(?:₹|rs\.?\s*)?(\d{2,6})\s*(?:rs\.?|rupees|rupaye)?\s*(?:ke andar|ke under|se kam|tak\b|or less)/)?.[1];
  if (budget) out.max_total = Number(budget);

  const eta = text.match(/(?:in|within|under|before)\s+(\d{1,3})\s*(?:min|mins|minutes)\b/)?.[1]
    ?? text.match(/(\d{1,3})\s*(?:min|mins|minute|minutes)\s*(?:mein|me\b|ke andar)/)?.[1];
  if (eta) out.max_eta_minutes = Number(eta);
  return out;
}

/** Newer limits replace older numbers (the user may raise a budget); diet and allergens only accumulate. */
export function updateRestrictions(current: Restrictions, said: Restrictions): Restrictions {
  const out: Restrictions = { ...current, ...said };
  if (current.diet === 'jain') out.diet = 'jain';
  else if (current.diet === 'veg' && said.diet === 'eggetarian') out.diet = 'veg';
  const allergens = [...new Set([...(current.allergens ?? []), ...(said.allergens ?? [])])];
  if (allergens.length) out.allergens = allergens;
  return out;
}

const normalize = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{M}\s']/gu, ' ').replace(/\s+/g, ' ').trim();
const FILLER = 'yes|yep|yeah|yup|y|ya|ok|okay|sure|confirm|confirmed|proceed|go|ahead|for|it|please|pls|plz|place|the|my|order|do|now|and|haan|haa|han|ha|ji|kar|karo|kardo|dijiye|de|theek|thik|hai|bilkul|chalo|हाँ|हां|जी|कर|दो';
const ONLY_FILLER = new RegExp(`^(?:(?:${FILLER})(?: |$))+$`, 'u');
const CLEAR_YES = /(^| )(yes|yep|yeah|yup|y|ya|confirm|confirmed|proceed|sure|haan|haa|han|ha|हाँ|हां)( |$)|go ahead|place (it|the order|my order|order)|order it|kar ?do|कर दो/u;

/** A message that is nothing but a yes. "yes but remove the coke" is not one. */
export function isYes(message: string) {
  const s = normalize(message);
  return !/[?]/.test(message) && ONLY_FILLER.test(s) && CLEAR_YES.test(s);
}
export const isNo = (message: string) =>
  /^(no|nope|nah|nahi|nahin|cancel|stop|don't|dont|not now|mat karo|नहीं)( (thanks|thank you|it|that|the order|please|karo|don't|place it))*$/u.test(normalize(message));

/**
 * Purely vague requests with an empty cart: handled in code so small models never
 * waste tool calls or guess a dish when they should ask one clarifying question.
 */
const VAGUE_EMPTY_CART =
  /^(?:(?:please|pls|just|can you|could you|get me|order|order me|i want|give me|bring me|show me|send me)\s+)*(?:something(?:\s+(?:nice|good|tasty|yummy|delicious|random|special))?|anything(?:\s+(?:nice|good|tasty))?|surprise me|you decide|you pick|whatever|kuch\s+(?:bhi|accha|achha|badiya|badhiya)|make it (?:two|three|four|2|3|4|double)|double it|same(?:\s+again)?|the same|one more|add one more|another one)(?:\s+please)?$/u;

export const isAmbiguous = (message: string) => VAGUE_EMPTY_CART.test(normalize(message));
