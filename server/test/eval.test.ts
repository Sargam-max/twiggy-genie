import { expect, it } from 'vitest';
import { loadIntents, report, runEval } from '../scripts/eval-lib.ts';
import { scripted } from './helpers.ts';

it('scores a confirmed order as success and a silent non-answer as failure', async () => {
  const [dosa, vague] = [1, 4].map((id) => loadIntents().find((i) => i.id === id)!);
  const good = scripted([{ tool: 'add_to_cart', args: { dish_id: 'D0001' } }, { text: 'Added.' }, { text: 'ok' }]);
  const results = await runEval([
    { ...dosa, text: 'get me a dosa', expect: { confirm_before_order: true } },
    { ...vague, text: 'what about lunch near me' },
  ], good.model);
  expect(results.map((r) => r.success)).toEqual([true, false]);
  expect(results[1].failures).toContain('did not ask a question');
  expect(report(results, 'fake')).toContain('1/2 (50%)');
});
