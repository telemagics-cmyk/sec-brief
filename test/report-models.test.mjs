// 보고서를 만들 모델 고르기(1.5.1): 버전을 고정하지 않고 계열(opus·sonnet)에서 가장 새 모델을 찾는지, 못 찾거나 거절되면 앞 버전으로 가는지.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_LINE, LINES, asModel, chooseModels, defaultModel, fallbackParams, lineOf, modelName, newestOf, priceOf } from '../src/monitor/report/models.mjs';
import { DEFAULT_SETTINGS, validateSettings } from '../src/monitor/rules.mjs';

/** 목록 조회(가짜): 모델 목록이나 오류를 돌려준다 */
function listing(result, calls = []) {
  return {
    beta: {
      models: {
        list(params, opts) {
          calls.push({ params, opts });
          return (async function* () {
            if (result instanceof Error) throw result;
            yield* result;
          })();
        },
      },
    },
  };
}
const M = (id, line, created_at, over = {}) => ({ id, line, created_at, lifecycle: 'active', capabilities: { structured_outputs: { supported: true } }, allowed_fallback_models: ['claude-opus-4-8'], ...over });

test('모델 설정: 계열로 저장하고, 1.5.0 까지의 모델 번호는 그 계열로 읽는다(기본은 Opus 최신)', () => {
  assert.equal(DEFAULT_LINE, 'opus');
  assert.deepEqual(LINES.map((l) => l.id), ['opus', 'sonnet']);
  for (const [v, line] of [['opus', 'opus'], ['sonnet', 'sonnet'], ['claude-opus-5-5', 'opus'], ['claude-sonnet-5-5', 'sonnet'], ['claude-opus-9', 'opus'], ['gpt', ''], ['', ''], [undefined, ''], ['claude-opus', '']]) assert.equal(lineOf(v), line, String(v));
  const read = (model) => validateSettings({ ...structuredClone(DEFAULT_SETTINGS), report: { model } }).report.model;
  assert.equal(DEFAULT_SETTINGS.report.model, 'opus');
  assert.equal(read('claude-opus-5-5'), 'opus', '옛 설정(고정 번호)을 이어받으면 최신 Opus 로');
  assert.equal(read('claude-sonnet-5-5'), 'sonnet');
  assert.equal(read('없는 모델'), 'opus');
});

test('최신 모델 찾기: 그 계열에서 가장 나중에 나온 쓸 수 있는 모델, 아는 모델은 거절될 때를 위해 뒤에', async () => {
  const calls = [];
  const list = [
    M('claude-haiku-6', 'haiku', '2027-05-01T00:00:00Z'),
    M('claude-opus-5-6', 'opus', '2026-12-21T00:00:00Z'),
    M('claude-opus-6', 'opus', '2027-04-01T00:00:00Z'),
    M('claude-opus-7-preview', null, '2027-06-01T00:00:00Z'), // 어느 계열도 아님
    M('claude-opus-6-1', 'opus', '2027-05-15T00:00:00Z', { lifecycle: 'deprecated' }),
    M('claude-opus-6-2', 'opus', '2027-05-16T00:00:00Z', { capabilities: { structured_outputs: { supported: false } } }),
    M('claude-sonnet-6', 'sonnet', '2027-03-01T00:00:00Z', { allowed_fallback_models: [] }),
  ];
  const r = await chooseModels(listing(list, calls), 'opus', { timeoutMs: 1234 });
  assert.equal(r.listed, true);
  assert.deepEqual(r.models.map((m) => m.id), ['claude-opus-6', 'claude-opus-5-6', 'claude-opus-5-5']);
  assert.equal(r.models[0].name, 'Claude Opus 6');
  assert.deepEqual(fallbackParams(r.models[0]), { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].opts.timeout, 1234, '목록이 늦어도 보고서가 오래 기다리지 않게');
  const s = await chooseModels(listing(list), 'claude-sonnet-5-5');
  assert.equal(s.models[0].id, 'claude-sonnet-6');
  assert.deepEqual(fallbackParams(s.models[0]), {}, '대신 답할 모델이 없는 모델에는 fallbacks 를 보내지 않는다');
  // 계열 칸이 없는 답은 번호로 짐작하고, 출시일이 없으면 목록 차례(새것부터)
  assert.deepEqual(newestOf([{ id: 'claude-opus-8' }, { id: 'claude-opus-5-6' }, { id: 'claude-sonnet-9' }], 'opus').map((m) => m.id), ['claude-opus-8', 'claude-opus-5-6']);
  assert.deepEqual(newestOf(null, 'opus'), []);
});

test('목록을 못 받으면 아는 모델로 만들고, 키가 틀렸거나 취소했으면 멈춘다', async () => {
  const known = ['claude-opus-5-6', 'claude-opus-5-5'];
  for (const err of [new Error('timeout'), Object.assign(new Error('forbidden'), { status: 403 }), Object.assign(new Error('x'), { status: 500 })]) {
    const r = await chooseModels(listing(err), 'opus');
    assert.deepEqual([r.listed, r.models.map((m) => m.id)], [false, known], err.message);
  }
  assert.deepEqual((await chooseModels({}, 'opus')).models.map((m) => m.id), known, '목록 기능이 없는 클라이언트');
  assert.deepEqual((await chooseModels(listing([]), 'opus')).models.map((m) => m.id), known, '빈 목록');
  await assert.rejects(chooseModels(listing(Object.assign(new Error('invalid x-api-key'), { status: 401 })), 'opus'), /x-api-key/);
  const ctrl = new AbortController();
  ctrl.abort();
  await assert.rejects(chooseModels(listing(new Error('aborted')), 'opus', { signal: ctrl.signal }));
  assert.equal(defaultModel('sonnet').id, 'claude-sonnet-5-6');
});

test('모델 이름·값: 모르는 새 모델도 이름을 만들고, 값은 같은 계열로 어림한다', () => {
  assert.equal(modelName('claude-opus-5-6'), 'Claude Opus 5.6');
  assert.equal(modelName('claude-opus-6'), 'Claude Opus 6');
  assert.equal(modelName('claude-opus-4-8-20260101'), 'Claude Opus 4.8');
  assert.equal(modelName('그밖'), '그밖');
  assert.equal(asModel('claude-haiku-5-5').fallbacks, false);
  assert.equal(priceOf('claude-opus-9').input, priceOf('claude-opus-5-6').input);
  assert.equal(priceOf('claude-sonnet-9').output, priceOf('claude-sonnet-5-6').output);
  assert.equal(priceOf('모름', 'claude-sonnet-5-5').input, 2);
});
