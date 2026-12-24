// 보고서 조사·작성(Claude API): 실제 API·뉴스는 쓰지 않고 가짜 클라이언트·가짜 출처로 흐름과 안전장치를 본다.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as sdk from '@anthropic-ai/sdk';
import { EXTRA_CATEGORY } from '../src/monitor/report/coverage.mjs';
import { KINDS, RELEVANCE_LEVELS, RISK_LEVELS, TERMS } from '../src/monitor/report/model.mjs';
import { asModel, modelName } from '../src/monitor/report/models.mjs';
import {
  REPORT_SCHEMA,
  ReportError,
  collectSeen,
  josa,
  echoContent,
  errorText,
  explainError,
  hasProfile,
  messageCost,
  modelRejected,
  notesOf,
  parseJsonContent,
  parseSources,
  relatedNews,
  relatedQueries,
  research,
  titleWords,
  tokensOf,
  urlKey,
  verifySources,
} from '../src/monitor/report/research.mjs';
import { DEFAULT_SETTINGS, validateSettings } from '../src/monitor/rules.mjs';

/** 시험용 설정: 회사 'OO회사', 동종업계 '가나다전지/GND Battery' */
function settings() {
  const s = validateSettings(structuredClone(DEFAULT_SETTINGS));
  for (const r of s.rules) {
    if (r.id === 'company' || r.id === 'company-news') r.terms = ['OO회사/OO Corp'];
    if (r.id === 'peers') r.terms = ['가나다전지/GND Battery'];
  }
  return s;
}

const ALERT = {
  id: 'a1',
  rule: 'peers',
  ruleName: '동종업계 보안 이슈',
  level: 'high',
  matched: ['가나다전지', '랜섬웨어'],
  title: '[단독] 가나다전지, 랜섬웨어 공격으로 생산 일부 차질',
  url: 'https://news.example.com/a/1?utm_source=rss',
  outlet: '보안뉴스',
  lang: 'ko',
  snippet: '가나다전지 공장 생산 관리 시스템이 랜섬웨어에 감염됐다.',
  published: Date.parse('2026-12-07T01:10:00Z'),
  others: [{ outlet: '데일리시큐', url: 'https://daily.example.com/n/77', title: '가나다전지 랜섬웨어 피해' }],
};

test('보고서 형식(구조화 출력): 모든 칸 필수·모르는 칸 금지, 단계 값은 보고서 모델과 같다', () => {
  const walk = (node, path) => {
    if (node.type === 'object') {
      assert.equal(node.additionalProperties, false, `${path}: additionalProperties`);
      assert.deepEqual([...node.required].sort(), Object.keys(node.properties).sort(), `${path}: required`);
      for (const [k, v] of Object.entries(node.properties)) walk(v, `${path}.${k}`);
    } else if (node.type === 'array') walk(node.items, `${path}[]`);
    for (const bad of ['minLength', 'maxLength', 'minimum', 'maximum', 'maxItems']) assert.equal(node[bad], undefined, `${path}: ${bad} 는 지원되지 않음`);
  };
  walk(REPORT_SCHEMA, '$');
  assert.deepEqual(REPORT_SCHEMA.properties.kind.enum, KINDS);
  assert.deepEqual(REPORT_SCHEMA.properties.risk.properties.level.enum, RISK_LEVELS);
  assert.deepEqual(REPORT_SCHEMA.properties.relevance.properties.level.enum, RELEVANCE_LEVELS);
  assert.deepEqual(REPORT_SCHEMA.properties.actions.items.properties.term.enum, TERMS);
  assert.ok(!JSON.stringify(REPORT_SCHEMA).includes('reasoning'), "'reasoning' 칸은 두지 않는다(거절될 수 있음)");
});

test('관련 보도 검색어: 회사 이름 규칙은 맞은 이름 + 해킹사고 말, 제목 낱말(말머리·조사 빼고), 영어 기사는 영어로', () => {
  assert.deepEqual(titleWords(ALERT.title), ['가나다전지', '랜섬웨어', '공격', '생산']);
  assert.deepEqual(titleWords('CVE-2026-12345 exploited in VPN appliances'), ['CVE-2026-12345', 'exploited', 'VPN', 'appliances']);
  const qs = relatedQueries(ALERT, settings());
  assert.equal(qs.length, 2);
  assert.match(qs[0].q, /^가나다전지 \(해킹 OR 유출 OR 랜섬웨어/);
  assert.equal(qs[1].q, '가나다전지 랜섬웨어 공격 생산');
  for (const q of qs) {
    assert.ok(q.url.startsWith('https://news.google.com/rss/search?q='));
    assert.ok(decodeURIComponent(q.url).includes(' when:7d'), '최근 7일');
    assert.match(q.url, /hl=ko&gl=KR&ceid=KR:ko$/);
  }
  const en = relatedQueries({ ...ALERT, lang: 'en', title: 'GND Battery hit by ransomware attack', matched: ['가나다전지', 'ransomware'] }, settings());
  assert.match(en[0].q, /^가나다전지 \(hack OR breach/);
  assert.match(en[0].url, /hl=en-US&gl=US&ceid=US:en$/);
  const inc = relatedQueries({ ...ALERT, rule: 'incident', matched: ['해킹'], title: '라마몰 회원 정보 유출 해킹 확인' }, settings());
  assert.match(inc[0].q, /^라마몰 \(/, '해킹사고 규칙은 제목의 주어');
  // 'Google 뉴스 검색으로도 찾기'를 꺼 둔 규칙의 이름은 관련 보도 검색어로 보내지 않는다(기사에 없는 첫 이름이 나가지 않게)
  const off = settings();
  const peers = off.rules.find((r) => r.id === 'peers');
  peers.terms = ['프로젝트오로라/AUR'];
  peers.search = false;
  const a2 = { ...ALERT, title: 'AUR 협력사 랜섬웨어 감염 확인', matched: ['프로젝트오로라', '랜섬웨어'] };
  assert.ok(relatedQueries(a2, off).every((q) => !q.q.includes('프로젝트오로라')), '검색을 꺼 둔 규칙의 이름');
  peers.search = true; // 켜 두면 모니터가 평소에도 그 이름으로 검색한다
  assert.match(relatedQueries(a2, off)[0].q, /^프로젝트오로라 \(/);
});

test('관련 보도: 알림에 있는 보도·같은 제목은 빼고, 비슷한 기사만, 검색 하나가 실패해도 계속', async () => {
  let call = 0;
  const getFeed = async (src) => {
    assert.equal(src.kind, 'aggregator');
    call++;
    if (call === 2) throw new Error('timeout');
    const d = new Date('2026-12-07T03:00:00Z');
    return [
      { title: '가나다전지 랜섬웨어 공격으로 생산 일부 차질 - 보안뉴스', link: 'https://news.example.com/a/1?utm_medium=x', source: '보안뉴스', published: d },
      { title: '가나다전지 랜섬웨어 피해 - 데일리시큐', link: 'https://daily.example.com/n/77', source: '데일리시큐', published: d },
      { title: '가나다전지, 랜섬웨어 감염 뒤 생산 재개 - 전자신문', link: 'https://etnews.example.com/1', source: '전자신문', published: d },
      { title: '가나다전지, 랜섬웨어 감염 뒤 생산 재개 - 전자신문', link: 'https://news.google.com/rss/articles/xyz', source: '전자신문', published: d },
      { title: '오늘의 날씨 맑음 - 날씨뉴스', link: 'https://weather.example.com/1', source: '날씨뉴스', published: d },
    ];
  };
  const r = await relatedNews(ALERT, settings(), { getFeed });
  assert.equal(r.failed, 1);
  assert.deepEqual(r.items.map((x) => [x.outlet, x.url]), [['전자신문', 'https://etnews.example.com/1']], '알림 기사·함께 보도·같은 제목·관련 없는 기사 제외');
});

test('출처 확인: 실제로 받은 주소만, 받은 제목 먼저, 같은 주소 두 번호는 하나로, 1번은 출발 기사', () => {
  const seen = new Map();
  seen.set(urlKey(ALERT.url), { url: ALERT.url, title: ALERT.title, outlet: '보안뉴스', date: '2026-12-07' });
  seen.set(urlKey('https://daily.example.com/n/77'), { url: 'https://daily.example.com/n/77', title: '가나다전지 랜섬웨어 피해', outlet: '데일리시큐', date: '' });
  collectSeen(
    [
      { type: 'server_tool_use', id: 's1', name: 'web_search', input: { query: '가나다전지 랜섬웨어' } },
      { type: 'web_search_tool_result', tool_use_id: 's1', content: [{ type: 'web_search_result', url: 'https://www.vendor.example.com/advisory/2026-01', title: 'VPN 보안 공지', encrypted_content: 'x', page_age: null }] },
      { type: 'server_tool_use', id: 'f1', name: 'web_fetch', input: { url: 'https://kisa.example.kr/notice/9' } },
      { type: 'web_fetch_tool_result', tool_use_id: 'f1', content: { type: 'web_fetch_result', url: 'https://kisa.example.kr/notice/9', content: { type: 'document', source: { type: 'text', media_type: 'text/plain', data: '...' }, title: 'KISA 보안 공지' }, retrieved_at: null } },
      { type: 'web_fetch_tool_result', tool_use_id: 'f2', content: { type: 'web_fetch_tool_result_error', error_code: 'url_not_accessible' } },
      { type: 'text', text: '공지에 따르면', citations: [{ type: 'web_search_result_location', url: 'https://cited.example.org/x', title: '인용 문서', cited_text: '...', encrypted_index: 'e' }] },
    ],
    seen,
  );
  assert.equal(seen.size, 5, '검색 결과·읽은 페이지·인용 주소(실패한 읽기는 없음)');
  const notes = [
    '## 사건 요약',
    '가나다전지가 감염됐다 [1][2].',
    '## 출처',
    `[1] 가나다전지 랜섬웨어 | 보안뉴스 | 2026-12-07 | https://news.example.com/a/1`,
    '[2] 다른 매체 보도 | 데일리시큐 | 2026-12-07 | https://daily.example.com/n/77',
    '- [3] [VPN 공지](https://vendor.example.com/advisory/2026-01) | 제조사 | 2026-11-20 | https://vendor.example.com/advisory/2026-01',
    '[4] 지어낸 주소 | 어딘가 | 2026-12-01 | https://made-up.example.net/fake',
    '[5] 같은 공지 | 제조사 | 2026-11-20 | https://vendor.example.com/advisory/2026-01?utm_source=x',
    '[6] KISA 공지 | KISA | 2026-12-07 | https://kisa.example.kr/notice/9.',
    '[7] 주소 없는 출처 | 어딘가 | 2026-12-01',
  ].join('\n');
  const parsed = parseSources(notes);
  assert.equal(parsed.length, 7);
  assert.equal(parsed[5].url, 'https://kisa.example.kr/notice/9', '끝의 마침표는 주소가 아님');
  const { sources, unverified, alias } = verifySources(parsed, seen, ALERT);
  assert.deepEqual(sources.map((s) => s.n), [1, 2, 3, 6]);
  assert.equal(sources[0].url, ALERT.url, '1번 = 출발 기사(받은 주소 그대로)');
  assert.equal(sources[2].title, 'VPN 보안 공지', '검색 결과의 제목 먼저');
  assert.equal(sources[2].url, 'https://www.vendor.example.com/advisory/2026-01', '모델이 쓴 글이 아니라 받은 주소');
  assert.equal(sources[2].date, '2026-11-20');
  assert.equal(sources[3].title, 'KISA 보안 공지');
  assert.deepEqual(unverified, [4, 7]);
  assert.deepEqual([...alias], [[5, 3]]);

  // 모델의 1번이 다른 확인된 문서면 그대로 두고 출발 기사는 뒤 번호로
  const other = verifySources(parseSources('## 출처\n[1] KISA | KISA | 2026-12-07 | https://kisa.example.kr/notice/9\n[2] 공지 | x | - | https://vendor.example.com/advisory/2026-01'), seen, ALERT);
  assert.deepEqual(other.sources.map((s) => [s.n, s.title]), [[1, 'KISA 보안 공지'], [2, 'VPN 보안 공지'], [3, ALERT.title]]);
  // 출처 칸이 없으면 출발 기사만
  assert.deepEqual(verifySources(parseSources('## 사건 요약\n내용'), seen, ALERT).sources.map((s) => s.n), [1]);
  // 모델의 1번이 다른 문서이고 확인하지 못한 번호·본문에만 쓴 번호가 있으면, 출발 기사는 그 어느 번호와도 겹치지 않게
  const clash = verifySources(
    parseSources('## 출처\n[1] KISA | KISA | 2026-12-07 | https://kisa.example.kr/notice/9\n[2] 공지 | x | - | https://vendor.example.com/advisory/2026-01\n[3] 유출 게시 | 텔레그램 | - | https://t.example/leak'),
    seen,
    ALERT,
    [1, 2, 3, 5],
  );
  assert.deepEqual(clash.sources.map((s) => s.n), [1, 2, 6]);
  assert.equal(clash.sources[2].url, ALERT.url);
  assert.deepEqual(clash.unverified, [3], '확인하지 못한 3번이 출발 기사 번호가 되지 않음');

  // 주소 안의 괄호는 주소의 일부, 짝이 안 맞는 닫는 괄호·문장 부호만 뗀다
  const paren = parseSources(
    [
      '## 출처',
      '[1] 문서 | MS | - | https://learn.example.com/windows/aa363858(v=vs.85)',
      '[2] 위키 | w | - | (https://wiki.example.org/wiki/Locky_(ransomware)).',
      '[3] 링크 | x | - | [공지](https://vendor.example.com/a)',
    ].join('\n'),
  );
  assert.deepEqual(paren.map((p) => p.url), ['https://learn.example.com/windows/aa363858(v=vs.85)', 'https://wiki.example.org/wiki/Locky_(ransomware)', 'https://vendor.example.com/a']);
});

test('조사 메모 모으기: 도구 호출을 사이에 둔 글은 문단을 나눠 첫 제목을 잃지 않고, 인용으로 나뉜 글은 그대로 잇는다', () => {
  const turns = [
    {
      content: [
        { type: 'text', text: '먼저 원문을 확인하겠습니다.' },
        { type: 'server_tool_use', id: 's1', name: 'web_search', input: {} },
        { type: 'web_search_tool_result', tool_use_id: 's1', content: [] },
        { type: 'text', text: '## 사건 요약\n가나다전지 감염 ' },
        { type: 'text', text: '확인 [1].', citations: [] },
        { type: 'text', text: '\n## 확인된 사실\n- 사실' },
      ],
    },
  ];
  assert.equal(notesOf(turns), '## 사건 요약\n가나다전지 감염 확인 [1].\n## 확인된 사실\n- 사실');
});

test('멈춘 차례 이어 보내기: 다른 모델로 넘어간 표시 앞의 생각·짝 없는 도구 호출만 빼고 순서 그대로', () => {
  const plain = [{ type: 'text', text: 'a' }, { type: 'server_tool_use', id: 's1', name: 'web_search', input: {} }];
  assert.equal(echoContent(plain), plain, '표시가 없으면 그대로');
  const content = [
    { type: 'thinking', thinking: '', signature: 'x' },
    { type: 'server_tool_use', id: 's1', name: 'web_search', input: {} },
    { type: 'web_search_tool_result', tool_use_id: 's1', content: [] },
    { type: 'server_tool_use', id: 's2', name: 'web_fetch', input: {} },
    { type: 'text', text: '부분' },
    { type: 'fallback', from: { model: 'claude-opus-5-5' }, to: { model: 'claude-opus-4-8' } },
    { type: 'thinking', thinking: '', signature: 'y' },
    { type: 'text', text: '이어서' },
  ];
  assert.deepEqual(echoContent(content).map((b) => b.type + (b.id ? `:${b.id}` : '')), ['server_tool_use:s1', 'web_search_tool_result', 'text', 'fallback', 'thinking', 'text']);
  assert.deepEqual(parseJsonContent([{ type: 'text', text: '{"a":' }, { type: 'fallback' }, { type: 'text', text: '{"a":1}' }]), { a: 1 }, '이어 쓴 글이 안 읽히면 표시 뒤의 글로');
  assert.deepEqual(parseJsonContent([{ type: 'text', text: '{"a":' }, { type: 'text', text: '2}' }]), { a: 2 });
});

test('값 계산: 모델별 가격, 캐시 쓰기·읽기, 대신 답한 모델은 그 가격, 웹 검색 1회 1센트', () => {
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≈ ${b}`);
  near(messageCost({ model: 'claude-opus-5-5', usage: { input_tokens: 1e6, output_tokens: 1e6 } }, 'claude-opus-5-5'), 24);
  near(messageCost({ model: 'claude-sonnet-5-5', usage: { input_tokens: 1e6, output_tokens: 0, cache_read_input_tokens: 1e6, cache_creation: { ephemeral_5m_input_tokens: 1e6, ephemeral_1h_input_tokens: 0 } } }, 'claude-sonnet-5-5'), 2 + 0.1 + 2.5);
  near(messageCost({ model: 'claude-opus-5-5', usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 1e6, server_tool_use: { web_search_requests: 6, web_fetch_requests: 3 } } }, 'claude-opus-5-5'), 5 + 0.06);
  const fb = {
    model: 'claude-opus-4-8',
    usage: {
      input_tokens: 1e6,
      output_tokens: 0,
      iterations: [
        { type: 'message', model: 'claude-opus-5-5', input_tokens: 1e6, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
        { type: 'fallback_message', model: 'claude-opus-4-8', input_tokens: 1e6, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      ],
    },
  };
  near(messageCost(fb, 'claude-opus-5-5'), 4 + 5);
  // 대신 답할 수 있는 다른 모델도 그 모델 값으로(Opus 5: 5/25·캐시 읽기 0.5, Sonnet 5: 캐시 읽기 0.2)
  const via = (model) => ({ model, usage: { iterations: [{ type: 'fallback_message', model, input_tokens: 1e6, output_tokens: 1e6, cache_read_input_tokens: 1e6, cache_creation_input_tokens: 0 }] } });
  near(messageCost(via('claude-opus-5'), 'claude-opus-5-5'), 5 + 25 + 0.5);
  near(messageCost(via('claude-sonnet-5'), 'claude-sonnet-5-5'), 2 + 10 + 0.2);
  assert.equal(modelName('claude-sonnet-5'), 'Claude Sonnet 5');
  assert.equal(modelName('claude-opus-5'), 'Claude Opus 5');
  // 단계별 토큰 수: 값 계산과 같은 규칙(시도가 여럿이면 시도마다, 캐시 쓰기는 합계 칸이 없으면 5분·1시간을 더함)
  assert.deepEqual(tokensOf([fb, { usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 30, cache_creation: { ephemeral_5m_input_tokens: 40, ephemeral_1h_input_tokens: 2 } } }, {}]), { input: 2e6 + 10, output: 20, cacheRead: 30, cacheWrite: 42 });
});

test('취소: 관련 보도 검색을 기다리는 중에도 바로 멈춘다', async () => {
  const ctrl = new AbortController();
  const client = { beta: { messages: { stream: () => assert.fail('취소했으면 Claude 를 부르지 않는다') } } };
  const t0 = Date.now();
  setTimeout(() => ctrl.abort(), 30);
  await assert.rejects(research(ALERT, { client, settings: settings(), signal: ctrl.signal, getFeed: () => new Promise(() => {}) }), (e) => e.code === 'canceled');
  assert.ok(Date.now() - t0 < 1000, `${Date.now() - t0}ms`);
});

test('오류 문구: SDK 오류 종류별 한국어, 키처럼 보이는 값은 가림', () => {
  const H = new Headers();
  const e = (status, message) => explainError(sdk.APIError.generate(status, { type: 'error', error: { type: 'x', message } }, message, H), sdk);
  assert.equal(e(401, 'invalid x-api-key').code, 'auth');
  assert.equal(e(403, 'denied').code, 'permission');
  assert.equal(e(404, 'model not found').code, 'model');
  assert.equal(e(429, 'rate').code, 'rate');
  assert.equal(e(400, 'Your credit balance is too low to access the Anthropic API.').code, 'credit');
  assert.equal(e(529, 'Overloaded').code, 'overloaded');
  const bad = e(400, 'bad thing sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ012345 req_0123456789abcdef');
  assert.equal(bad.code, 'request');
  assert.ok(!bad.message.includes('sk-ant-api03-ABC'), bad.message);
  assert.equal(explainError(new sdk.APIUserAbortError(), sdk).code, 'canceled');
  assert.equal(explainError(new sdk.APIConnectionError({ message: 'fetch failed' }), sdk).code, 'network');
  assert.equal(explainError(new Error('Could not resolve authentication method. Expected one of apiKey'), sdk).code, 'no-key');
  const own = new ReportError('그대로', 'x');
  assert.equal(explainError(own, sdk), own);
  // 이 프로그램이 만든 오류(키 보관의 'blocked' 등)는 할 일 안내까지 그대로
  const blocked = explainError(Object.assign(new Error('보안 프로그램이 막았습니다'), { code: 'blocked', hint: '예외를 요청하세요' }), sdk);
  assert.equal(blocked.code, 'blocked');
  assert.equal(errorText(blocked), '보안 프로그램이 막았습니다. 예외를 요청하세요');
  // Node 오류 코드(EPERM 등)만 있고 안내가 없으면 예전처럼 'error'
  assert.equal(explainError(Object.assign(new Error('spawn EPERM'), { code: 'EPERM' }), sdk).code, 'error');
});

test('로그인 프로필 찾기: SDK 와 같은 위치(파일 있는지만 본다)', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'sb-prof-'));
  try {
    const env = { ANTHROPIC_CONFIG_DIR: dir };
    assert.equal(hasProfile(env, 'win32'), false);
    mkdirSync(join(dir, 'configs'));
    writeFileSync(join(dir, 'configs', 'default.json'), '{}');
    assert.equal(hasProfile(env, 'win32'), true);
    writeFileSync(join(dir, 'active_config'), 'work\n');
    assert.equal(hasProfile(env, 'win32'), false, 'active_config 가 다른 프로필을 가리킴');
    assert.equal(hasProfile({ ...env, ANTHROPIC_PROFILE: 'default' }, 'win32'), true);
    assert.equal(hasProfile({ ...env, ANTHROPIC_PROFILE: '../x' }, 'win32'), false);
    assert.equal(hasProfile({ APPDATA: dir }, 'win32'), false, 'APPDATA 아래 Anthropic 폴더');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------------ 전체 흐름(가짜 클라이언트)

const REPORT = {
  kind: '침해사고',
  title: '가나다전지 랜섬웨어 감염',
  headline: '동종업계 제조사가 랜섬웨어에 감염됐습니다.',
  risk: { level: '높음', reason: '같은 VPN 장비를 씁니다.' },
  summary: [{ label: '피해', text: '생산 관리 시스템 일부가 멈췄습니다 [1].' }],
  facts: [{ category: '침입 경로와 수법', items: [{ text: 'VPN 취약점으로 들어온 것으로 추정됩니다.', sources: [3, 9], memo: [1] }] }],
  timeline: [{ date: '2026-12-06 23:10', event: '감염 확인', sources: [1, 3], memo: [] }],
  relevance: { level: '높음', points: ['같은 VPN 장비'] },
  actions: [{ term: '즉시', title: 'VPN 패치 확인', why: '같은 장비의 취약점이 쓰였습니다.', target: 'VPN 장비', steps: ['버전을 확인합니다.', '패치합니다.'], done: '모두 권고 버전이다', owner: '네트워크 담당' }],
  unknowns: ['유출 여부'],
  infographic: { figures: [], facts: { who: '', when: '', where: '', what: '', how: '', why: '' }, flow: [], impact: [], open: [] },
};

/** 가짜 Anthropic 클라이언트: 차례대로 정해 둔 응답을 스트림처럼 돌려준다 */
function fakeClient(responses) {
  const calls = [];
  const client = {
    beta: {
      messages: {
        stream(params, opts) {
          const i = calls.length;
          calls.push({ params: structuredClone(params), opts });
          const handlers = {};
          return {
            on(ev, fn) {
              handlers[ev] = fn;
              return this;
            },
            async finalMessage() {
              if (opts?.signal?.aborted) throw new sdk.APIUserAbortError();
              const r = typeof responses[i] === 'function' ? await responses[i](params, opts) : responses[i];
              if (r instanceof Error) throw r;
              for (const b of r.content) {
                if (b.type === 'text') handlers.text?.(b.text, b.text);
                handlers.contentBlock?.(b);
              }
              return { model: params.model, container: null, usage: { input_tokens: 100, output_tokens: 50 }, ...r };
            },
          };
        },
      },
    },
  };
  return { client, calls };
}

const ORG = '우리는 XYZ 제조사입니다. 원격 접속은 SSL VPN, 생산망은 분리.';

function scripted() {
  const notes = [
    '먼저 원문을 확인하겠습니다.',
  ];
  return [
    {
      stop_reason: 'pause_turn',
      container: { id: 'cntr_1', expires_at: '', skills: null },
      usage: { input_tokens: 1000, output_tokens: 200, server_tool_use: { web_search_requests: 1, web_fetch_requests: 0 } },
      content: [
        { type: 'text', text: notes[0] },
        { type: 'server_tool_use', id: 's1', name: 'web_search', input: { query: '가나다전지 랜섬웨어 VPN' } },
        { type: 'web_search_tool_result', tool_use_id: 's1', content: [{ type: 'web_search_result', url: 'https://vendor.example.com/advisory/1', title: 'VPN 보안 공지', encrypted_content: 'e', page_age: 'November 20, 2026' }] },
      ],
    },
    {
      stop_reason: 'end_turn',
      usage: { input_tokens: 500, output_tokens: 800, cache_read_input_tokens: 1000, server_tool_use: { web_search_requests: 0, web_fetch_requests: 1 } },
      content: [
        { type: 'server_tool_use', id: 'f1', name: 'web_fetch', input: { url: 'https://kisa.example.kr/n/1' } },
        { type: 'web_fetch_tool_result', tool_use_id: 'f1', content: { type: 'web_fetch_result', url: 'https://kisa.example.kr/n/1', content: { type: 'document', source: { type: 'text', media_type: 'text/plain', data: '…' }, title: 'KISA 공지' }, retrieved_at: null } },
        {
          type: 'text',
          text: [
            '## 사건 요약',
            '가나다전지가 랜섬웨어에 감염됐다 [1]. 제조사 공지 [3], 같은 공지 [5].',
            '## 확인된 사실',
            '- VPN 장비의 취약점으로 들어온 것으로 추정됩니다 [3].',
            '- 생산 라인 14개가 이틀 동안 멈췄습니다 [1].',
            '- 고객 정보 9만 건이 올라왔다는 글이 있습니다 [9].',
            '## 확인되지 않은 내용',
            '유출 주장 [9]',
            '## 출처',
            `[1] 출발 기사 | 보안뉴스 | 2026-12-07 | ${ALERT.url}`,
            '[3] VPN 공지 | 제조사 | 2026-11-20 | https://vendor.example.com/advisory/1',
            '[5] VPN 공지(다른 번호) | 제조사 | 2026-11-20 | https://vendor.example.com/advisory/1#top',
            '[8] KISA | KISA | 2026-12-07 | https://kisa.example.kr/n/1',
            '[9] 다크웹 게시글 | ? | 2026-12-07 | https://darkweb.example.onion/post',
          ].join('\n'),
        },
      ],
    },
    { stop_reason: 'end_turn', usage: { input_tokens: 3000, output_tokens: 2000 }, content: [{ type: 'text', text: JSON.stringify(REPORT) }] },
  ];
}

test('조사·작성 흐름: 멈추면 받은 내용·컨테이너로 이어 가고, 조직 설명·감지 규칙은 작성 단계에만, 출처는 확인한 것만', async () => {
  // 가짜 시계: 응답 하나를 받을 때마다 정해 둔 만큼 흐른다(단계별 시간 기록 확인용)
  let clockMs = 1_000_000;
  const spent = [5000, 7000, 3000];
  const { client, calls } = fakeClient(scripted().map((r, i) => () => {
    clockMs += spent[i];
    return r;
  }));
  const progress = [];
  const out = await research(ALERT, {
    client,
    sdk,
    settings: settings(),
    model: 'claude-opus-5-5',
    org: ORG,
    getFeed: async () => [],
    onProgress: (p) => progress.push(p),
    now: Date.parse('2026-12-07T05:00:00Z'),
    clock: () => clockMs,
  });
  assert.equal(calls.length, 3, '조사(이어 가기 1번)와 작성만 — 1.2.0 부터 교차 점검 요청은 없다');
  const [p1, p2, p3] = calls.map((c) => c.params);
  // 1단계: 웹 도구·효율·대신 답할 모델·캐시
  assert.deepEqual(p1.tools.map((t) => t.type), ['web_search_20260318', 'web_fetch_20260318']);
  assert.equal(p1.tools[0].max_uses, 6);
  assert.deepEqual(p1.tools[0].user_location, { type: 'approximate', country: 'KR', timezone: 'Asia/Seoul' });
  assert.equal(p1.output_config.effort, 'medium');
  assert.equal(p1.thinking, undefined, 'Opus 5.5 는 thinking 을 보내지 않는다(늘 적응형)');
  assert.deepEqual(p1.betas, ['server-side-fallback-2026-07-01']);
  assert.equal(p1.fallbacks, 'default');
  assert.deepEqual(p1.cache_control, { type: 'ephemeral' });
  assert.equal(p1.container, undefined);
  assert.match(p1.messages[0].content, /\[2\] 가나다전지 랜섬웨어 피해 \| 데일리시큐/, '알림에 모인 보도는 번호를 붙여 준다');
  assert.match(p1.messages[0].content, /오늘: 2026-12-07/);
  for (const p of [p1, p2]) {
    const all = JSON.stringify(p);
    assert.ok(!all.includes('XYZ 제조사'), '웹 도구를 쓰는 단계(조사)에는 조직 설명을 보내지 않는다');
    assert.ok(!all.includes('동종업계 보안 이슈'), '감지 규칙 이름도 보내지 않는다');
  }
  // 이어 가기: 받은 내용을 그대로 assistant 로 붙이고, 컨테이너 번호를 넘긴다(추가 user 메시지 없음)
  assert.equal(p2.messages.length, 2);
  assert.equal(p2.messages[1].role, 'assistant');
  assert.deepEqual(p2.messages[1].content, scripted()[0].content);
  assert.equal(p2.container, 'cntr_1');
  // 2단계: 도구 없음, 구조화 출력, 조직 설명·확인한 출처·감지 규칙
  assert.equal(p3.tools, undefined);
  assert.equal(p3.output_config.effort, 'high');
  assert.equal(p3.output_config.format.type, 'json_schema');
  const input = p3.messages[0].content;
  assert.ok(input.includes(ORG));
  assert.ok(input.includes('모니터 규칙: 동종업계 보안 이슈'));
  assert.ok(input.includes('[3] VPN 보안 공지 | 제조사 | 2026-11-20 | https://vendor.example.com/advisory/1'));
  assert.ok(!input.includes('darkweb.example.onion'), '받지 않은 주소는 작성 단계에 넘기지 않는다');
  assert.match(input, /확인하지 못한 출처 번호: \[9\]/);
  assert.ok(input.includes('같은 공지 [3]'), '같은 주소의 다른 번호(5)는 앞 번호(3)로');
  assert.ok(!/^## 출처/m.test(input), '모델이 적은 출처 목록은 빼고 확인한 목록만');
  assert.ok(input.includes('- {F1} VPN 장비의') && input.includes('- {F2} 생산 라인 14개'), '확인된 사실마다 번호를 붙여 넘긴다');
  assert.ok(!input.includes('먼저 원문을 확인하겠습니다'), '메모 앞의 혼잣말은 뺀다');
  // 결과: 확인한 출처만(받지 않은 9번은 빼고, 같은 주소의 5번은 3번으로 합침)
  // 침해사고인데 보고서가 빠뜨린 사실(생산 라인 14개)은 메모의 문장으로 덧붙인다. 확인하지 못한 출처(9번)뿐인 사실은 덧붙이지 않는다
  assert.deepEqual(out.report, { ...REPORT, facts: [...REPORT.facts, { category: EXTRA_CATEGORY, items: [{ text: '생산 라인 14개가 이틀 동안 멈췄습니다.', sources: [1], memo: [2] }] }] });
  assert.deepEqual(out.stats.facts, { memo: 3, added: 1 });
  assert.equal(out.stats.model, 'claude-opus-5-5');
  assert.equal(out.stats.skipped, undefined);
  assert.deepEqual(out.sources.map((s) => [s.n, s.title]), [[1, ALERT.title], [3, 'VPN 보안 공지'], [8, 'KISA 공지']]);
  assert.deepEqual(out.unverified, [9]);
  assert.equal(out.stats.searches, 1);
  assert.equal(out.stats.fetches, 1);
  assert.equal(out.stats.resumes, 1);
  assert.equal(out.stats.related, 1);
  for (const gone of ['check', 'draft', 'checkMemo']) assert.equal(out[gone], undefined, `교차 점검 결과(${gone})는 없다`);
  assert.equal(out.stats.check, undefined);
  // 단계별 걸린 시간·토큰 수·값: 이어 간 조사는 두 응답을 더하고, 글이 나오기 시작한 때도 남긴다
  assert.deepEqual(out.stats.stages, {
    related: { ms: 0 },
    research: { ms: 12000, input: 1500, output: 1000, cacheRead: 1000, cacheWrite: 0, costUsd: 0.036, turns: 2 },
    write: { ms: 3000, input: 3000, output: 2000, cacheRead: 0, cacheWrite: 0, costUsd: 0.052, firstTextMs: 3000 },
  });
  assert.equal(out.stats.ms, 15000);
  assert.ok(Math.abs(out.stats.costUsd - (0.036 + 0.052)) <= 0.001, `전체 비용 = 조사 + 작성: ${out.stats.costUsd}`);
  assert.deepEqual([...new Set(progress.map((p) => p.stage))], ['related', 'research', 'write']);
  assert.ok(progress.some((p) => p.detail === '검색: 가나다전지 랜섬웨어 VPN'));
  assert.ok(progress.some((p) => p.detail === '읽기: kisa.example.kr'));
});

test('조사·작성 실패: 거절·길이 상한·JSON 아님·멈춤이 계속됨·취소는 알맞은 오류로', async () => {
  const base = { client: null, sdk, settings: settings(), org: ORG, getFeed: async () => [] };
  const run = (responses, extra = {}) => research(ALERT, { ...base, client: fakeClient(responses).client, ...extra });
  const s = scripted();
  await assert.rejects(run([{ stop_reason: 'refusal', stop_details: { category: 'cyber' }, content: [] }]), (e) => e.code === 'refusal' && /cyber/.test(e.message) && e.message.includes('조사를 거절했습니다'));
  await assert.rejects(run([s[1], { stop_reason: 'refusal', content: [] }]), (e) => e.code === 'refusal' && e.message.includes('보고서 작성을 거절했습니다'));
  // 은/는·이/가 고르기(받침 있으면 앞의 것)
  assert.deepEqual([josa('조사', '이', '가'), josa('보고서 작성', '을', '를'), josa('Claude', '을', '를')], ['가', '을', '를']);
  await assert.rejects(run([s[1], { stop_reason: 'max_tokens', content: [{ type: 'text', text: '{"title":' }] }]), (e) => e.code === 'too-long');
  await assert.rejects(run([s[1], { stop_reason: 'end_turn', content: [{ type: 'text', text: '보고서입니다' }] }]), (e) => e.code === 'format');
  await assert.rejects(run(Array.from({ length: 6 }, () => s[0])), (e) => e.code === 'too-long' && /이어 가기/.test(e.message));
  await assert.rejects(run([{ stop_reason: 'end_turn', content: [] }]), (e) => e.code === 'empty');
  const ctrl = new AbortController();
  ctrl.abort();
  await assert.rejects(run(s, { signal: ctrl.signal }), (e) => e.code === 'canceled');
  const ctrl2 = new AbortController();
  await assert.rejects(
    run([
      async () => {
        ctrl2.abort();
        throw new sdk.APIUserAbortError();
      },
    ], { signal: ctrl2.signal }),
    (e) => e.code === 'canceled',
  );
  await assert.rejects(run([sdk.APIError.generate(401, { error: { message: 'invalid x-api-key' } }, 'invalid x-api-key', new Headers())]), (e) => e.code === 'auth');
  // Haiku 처럼 대신 답할 모델이 없는 모델에는 fallbacks 를 보내지 않는다
  const { client, calls } = fakeClient(scripted().slice(1));
  await research(ALERT, { ...base, client, model: 'claude-haiku-5-5' });
  assert.equal(calls[0].params.fallbacks, undefined);
  assert.equal(calls[0].params.betas, undefined);
});

test('최신 모델이 거절되면 바로 앞 버전으로 이어서 만든다. 키·잔액·한도 오류는 그대로 알린다', async () => {
  const base = { sdk, settings: settings(), org: ORG, getFeed: async () => [], models: [asModel('claude-opus-9'), asModel('claude-opus-5-6'), asModel('claude-opus-5-5')] };
  const err = (status, message) => sdk.APIError.generate(status, { error: { message } }, message, new Headers());
  const [, done, report] = scripted();
  // 조사 첫 요청이 거절됨(데이터 보관 조건 등) → 다음 모델. 작성에서 또 거절되면 그다음 모델
  const names = [];
  const a = fakeClient([err(400, 'This model requires 30-day data retention'), done, err(404, 'model not found'), report]);
  const out = await research(ALERT, { ...base, client: a.client, onProgress: (p) => p.modelName && names.push(p.modelName) });
  assert.deepEqual(a.calls.map((c) => c.params.model), ['claude-opus-9', 'claude-opus-5-6', 'claude-opus-5-6', 'claude-opus-5-5']);
  assert.equal(out.stats.model, 'claude-opus-5-5');
  assert.equal(out.stats.modelName, 'Claude Opus 5.5');
  assert.equal(out.stats.researchModel, 'claude-opus-5-6');
  assert.deepEqual(out.stats.skipped.map((x) => x.name), ['Claude Opus 9', 'Claude Opus 5.6']);
  assert.match(out.stats.skipped[0].reason, /30-day data retention/);
  assert.deepEqual(names, ['Claude Opus 5.6', 'Claude Opus 5.5']);
  // 마지막 모델까지 거절되면 그 오류
  await assert.rejects(research(ALERT, { ...base, client: fakeClient([err(403, 'no'), err(403, 'no'), err(403, 'no')]).client }), (e) => e.code === 'permission');
  // 모델을 바꿔도 소용없는 오류는 바로 알린다
  for (const [status, msg, code] of [[401, 'invalid x-api-key', 'auth'], [429, 'rate', 'rate'], [400, 'Your credit balance is too low to access the Anthropic API.', 'credit']]) {
    const c = fakeClient([err(status, msg)]);
    await assert.rejects(research(ALERT, { ...base, client: c.client }), (e) => e.code === code);
    assert.equal(c.calls.length, 1, code);
  }
  assert.equal(modelRejected(err(529, 'Overloaded')), false);
});

test('작성 결과가 끝내 형식에 맞지 않으면(schema_enforcement_failed) 한 번만 다시 받고, 제도·정책 기사에는 빠진 사실을 덧붙이지 않는다', async () => {
  const base = { sdk, settings: settings(), org: ORG, getFeed: async () => [], models: [asModel('claude-opus-5-6')] };
  const [, done, report] = scripted();
  const broken = { stop_reason: 'schema_enforcement_failed', usage: { input_tokens: 1000, output_tokens: 1000 }, content: [] };
  const policy = { ...report, content: [{ type: 'text', text: JSON.stringify({ ...REPORT, kind: '제도·정책' }) }] };
  const a = fakeClient([done, broken, policy]);
  const out = await research(ALERT, { ...base, client: a.client });
  assert.equal(a.calls.length, 3);
  assert.equal(out.stats.facts.added, 0);
  assert.equal(out.stats.stages.write.output, 3000, '버린 답의 토큰도 센다');
  await assert.rejects(research(ALERT, { ...base, client: fakeClient([done, broken, broken]).client }), (e) => e.code === 'format');
});
