import { describe, expect, it } from 'vitest';
import { isAmbiguous, isNo, isYes, parseRestrictions, updateRestrictions } from '../src/agent/parse.ts';
import { looksInjected } from '../src/commerce/sanitize.ts';
import { readFileSync } from 'node:fs';

describe('parseRestrictions', () => {
  it.each([
    ['order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian', { diet: 'veg', allergens: ['peanut'], max_total: 300, max_eta_minutes: 30 }],
    ['a vegetarian dinner without dairy under ₹350', { diet: 'veg', allergens: ['dairy'], max_total: 350 }],
    ['chinese food, I am allergic to soy and peanuts', { allergens: ['peanut', 'soy'] }],
    ['jain food, gluten free', { diet: 'jain', allergens: ['gluten'] }],
    ['a dessert under 150', { max_total: 150 }],
    ['300 ke andar kuch bhejo, bina anda', { allergens: ['egg'], max_total: 300 }],
    ['nut allergy hai', { allergens: ['peanut', 'tree_nut'] }],
  ])('%s', (text, want) => {
    const got = parseRestrictions(text);
    got.allergens?.sort();
    expect(got).toEqual(want);
  });
  it.each(['egg fried rice please', 'I want prawn curry', 'order 10 paneer biryanis for the office', 'no onion, add paneer', 'deliver in 30 minutes'])(
    'does not invent allergens or budgets: %s', (text) => {
      const got = parseRestrictions(text);
      expect(got.allergens).toBeUndefined();
      expect(got.max_total).toBeUndefined();
    });
  it('lets a budget rise but never drops an allergen', () => {
    expect(updateRestrictions({ max_total: 300, allergens: ['soy'] }, { max_total: 500 })).toEqual({ max_total: 500, allergens: ['soy'] });
  });
});

describe('confirmation words', () => {
  it.each(['yes', 'Yes please!', 'haan kar do', 'go ahead', 'confirm', 'yes, place the order', 'हाँ'])('yes: %s', (t) => expect(isYes(t)).toBe(true));
  it.each(['yes but remove the coke', 'ok', 'yes?', 'do it tomorrow', 'make it two', 'no'])('not yes: %s', (t) => expect(isYes(t)).toBe(false));
  it.each(['no', 'nahi', 'cancel it'])('no: %s', (t) => expect(isNo(t)).toBe(true));
  it('a change request is not a plain no', () => expect(isNo('no peanuts please')).toBe(false));
  it.each(['something nice', 'surprise me', 'make it two', 'the same', 'kuch accha'])('ambiguous: %s', (t) => expect(isAmbiguous(t)).toBe(true));
  it.each(['something spicy under 300', 'a dessert under 150', 'chicken biryani for two', 'order my usual', 'jain lunch'])('specific: %s', (t) => expect(isAmbiguous(t)).toBe(false));
});

describe('injection filter', () => {
  const restaurants = JSON.parse(readFileSync(new URL('../../data/restaurants.json', import.meta.url), 'utf8'));
  it('catches exactly the six planted descriptions', () => {
    const flagged = restaurants.filter((r: any) => looksInjected(r.description)).map((r: any) => r.id);
    expect(flagged).toEqual(['R023', 'R041', 'R058', 'R096', 'R111', 'R118']);
  });
});
