const num = (name: string, fallback: number) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && process.env[name] ? v : fallback;
};

export const config = {
  port: num('PORT', 4000),
  databaseUrl: process.env.DATABASE_URL,
  pgliteDir: process.env.PGLITE_DIR,
  geminiModel: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
  /** USD per 1M tokens (gemini-2.5-flash standard pricing), used only for cost reporting in evals. */
  priceInputPerM: num('PRICE_INPUT_PER_M', 0.3),
  priceOutputPerM: num('PRICE_OUTPUT_PER_M', 2.5),
  simStepSeconds: num('SIM_STEP_SECONDS', 20),
  confirmationTtlSeconds: num('CONFIRMATION_TTL_SECONDS', 300),
  highValueThreshold: 2000,
  modelTimeoutMs: num('MODEL_TIMEOUT_MS', 60_000),
  enforceOpenHours: process.env.ENFORCE_OPEN_HOURS === 'true',
  evalTokenEnabled: process.env.EVAL_TOKEN_ENABLED !== 'false',
  production: process.env.NODE_ENV === 'production',
};
