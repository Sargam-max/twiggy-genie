/** npm run eval -- [--limit 25] [--ids 1,5,6] [--delay 4000] */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { geminiModel } from '../src/agent/model.ts';
import { config } from '../src/config.ts';
import { loadIntents, report, runEval } from './eval-lib.ts';

const { values } = parseArgs({ options: { limit: { type: 'string' }, ids: { type: 'string' }, delay: { type: 'string', default: '4000' } } });
geminiModel(); // fail fast if the key is missing

let intents = loadIntents();
if (values.ids) intents = intents.filter((i) => values.ids!.split(',').map(Number).includes(i.id));
if (values.limit) intents = intents.slice(0, Number(values.limit));

const results = await runEval(intents, geminiModel, {
  delayMs: Number(values.delay),
  onResult: (r) => console.log(`#${r.id} ${r.success ? 'PASS' : 'FAIL'} ${[...r.violations, ...r.failures].join('; ')}`),
});
const markdown = report(results, config.geminiModel);
console.log(`\n${markdown}`);
mkdirSync(new URL('../../evals/', import.meta.url), { recursive: true });
writeFileSync(new URL('../../evals/results.json', import.meta.url), JSON.stringify(results, null, 2));
writeFileSync(new URL('../../evals/results.md', import.meta.url), markdown);
// Only a full enough run may replace the numbers in the README.
if (results.length >= 25) {
  const readme = new URL('../../README.md', import.meta.url);
  writeFileSync(readme, readFileSync(readme, 'utf8').replace(
    /(<!-- eval:start -->)[\s\S]*(<!-- eval:end -->)/, (_, a, b) => `${a}\n${markdown}\n${b}`));
}
process.exit(0);
