// Claude 호출을 진짜 SDK 로: 이 PC 의 가짜 서버가 스트리밍(SSE)으로 답한다(바깥으로 나가지 않음, 비용 없음).
// 상한을 올리며 스트리밍으로 바꾼 길(src/summarize.mjs callClaude)이 SDK 와 실제로 맞물리는지, 도중에 끊긴 응답을 알아채는지 본다
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import Anthropic from '@anthropic-ai/sdk';
import { callClaude } from '../src/summarize.mjs';
import { sampleBrief } from './fixtures.mjs';

const seen = [];
let mode = 'ok';
let server;
let client;

const ev = (type, data) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
const head = ev('message_start', { message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 25, output_tokens: 1 } } });
const block = (index, content_block, deltas) => [ev('content_block_start', { index, content_block }), ...deltas.map((delta) => ev('content_block_delta', { index, delta })), ev('content_block_stop', { index })].join('');
const thinking = block(0, { type: 'thinking', thinking: '', signature: '' }, [{ type: 'thinking_delta', thinking: '기사를 고르는 중' }, { type: 'signature_delta', signature: 'c2ln' }]);
const text = (parts) => block(1, { type: 'text', text: '' }, parts.map((t) => ({ type: 'text_delta', text: t })));
const tail = (stop_reason) => ev('message_delta', { delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: 321 } }) + ev('message_stop', {});

before(async () => {
  server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      seen.push({ url: req.url, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
      if (mode === 'busy') {
        res.writeHead(529, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(head + thinking);
      if (mode === 'ok') res.end(text(['{"overview":"요', '약입니다.","news":[]}']) + tail('end_turn'));
      if (mode === 'cut') res.end(text(['{"overview":"요']) + tail('max_tokens'));
      if (mode === 'drop') setTimeout(() => res.destroy(), 20); // 연결이 끊김
      if (mode === 'error') res.end(ev('error', { error: { type: 'overloaded_error', message: 'Overloaded' } }));
      // mode === 'stall': 아무것도 더 보내지 않음
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  client = new Anthropic({ apiKey: 'test-only', baseURL: `http://127.0.0.1:${server.address().port}`, maxRetries: 0 });
});
after(() => {
  server.closeAllConnections();
  server.close();
});

const b = sampleBrief();
const draft = { date: b.date, exploited: b.exploited, critical: b.critical, advisories: b.advisories, news: b.news, newsCandidates: [...b.news.domestic, ...b.news.international], overview: '' };
const call = (m, extra = {}) => {
  mode = m;
  return callClaude(draft, { model: 'claude-haiku-5-5', effort: 'medium', domesticLimit: 5, internationalLimit: 5, client, ...extra });
};

test('스트리밍 응답을 끝까지 받아 JSON 으로: 생각 뒤의 글만, 사용량은 마지막 값', async () => {
  const r = await call('ok');
  assert.deepEqual(r.out, { overview: '요약입니다.', news: [] });
  assert.equal(r.model, 'claude-haiku-5-5');
  assert.equal(r.usage.output_tokens, 321);
  assert.equal(seen[0].url, '/v1/messages');
  assert.equal(seen[0].body.stream, true);
  assert.equal(seen[0].body.max_tokens, 64000);
  assert.equal(seen[0].body.output_config.format.type, 'json_schema');
});

test('잘림·도중에 끊김·도중 오류·붐빔·멈춤은 한 번 더 부를 만한 실패', async () => {
  const cases = [
    ['cut', /상한에서 잘림/],
    ['drop', /./],
    ['error', /./],
    ['busy', /API 오류 529/],
    ['stall', /안에 끝나지 않음/, { timeoutMs: 150 }],
  ];
  for (const [m, re, extra] of cases) {
    const err = await call(m, extra).then(() => null, (e) => e);
    assert.ok(err, `${m}: 실패해야 함`);
    assert.match(err.message, re, m);
    assert.equal(err.retryable, true, `${m}: ${err.message}`);
  }
});
