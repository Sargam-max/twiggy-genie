import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { config } from '../config.ts';

export function geminiModel() {
  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_GENERATIVE_AI_API_KEY;
  if (!apiKey) throw new Error('Missing API key: set GEMINI_API_KEY');
  return createGoogleGenerativeAI({ apiKey })(config.geminiModel);
}
