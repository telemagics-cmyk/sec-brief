import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildKakaoTemplate, kakaoText, renderMarkdown, ruleOverview } from '../src/brief.mjs';
import { applySummary, buildInput, callClaude, coverageOf, dotDates, SCHEMA, subjectKeys, systemPrompt } from '../src/summarize.mjs';
import { charLength } from '../src/util.mjs';
import { sampleBrief } from './fixtures.mjs';

test('카카오 리스트형: 2~3건, 제목·설명 40자 이하, 앞말·뒷말 보존, 버튼 2개', () => {
  const b = sampleBrief();
  b.overview = ruleOverview(b);
  const t = buildKakaoTemplate(b, { siteUrl: 'https://u.github.io/sec-brief', template: 'list' });
  assert.equal(t.object_type, 'list');
  assert.ok(t.contents.length >= 2 && t.contents.length <= 3);
  assert.ok(charLength(t.header_title) <= 200);
  for (const c of t.contents) {
    assert.ok(charLength(c.title) <= 40, c.title);
    assert.ok(charLength(c.description) <= 40, c.description);
    assert.match(c.link.web_url, /^https:\/\/u\.github\.io\/sec-brief\/b\/2026-10-23\.html#/);
  }
  // 경보가 있는 날: 경보 → 국내 → 해외 (카드는 3장까지라 취약점 카드는 빠짐)
  assert.deepEqual(t.contents.map((c) => c.title.slice(0, 4)), ['[경보]', '[국내]', '[해외]']);
  assert.equal(t.buttons.length, 2);
  assert.equal(t.buttons[1].link.web_url, 'https://u.github.io/sec-brief/archive.html');
});

test('카카오 카드 순서: 경보가 없으면 국내 → 해외 → 악용, 해외는 한국어 제목이 있으면 그것을 쓴다', () => {
  const b = sampleBrief();
  b.advisories = b.advisories.filter((a) => !a.alert);
  b.news.international[0].title_ko = 'Arista VeloCloud 제로데이 공격 악용';
  const t = buildKakaoTemplate(b, { siteUrl: 'https://u.github.io/sec-brief', template: 'list' });
  assert.deepEqual(t.contents.map((c) => c.title.slice(0, 4)), ['[국내]', '[해외]', '[악용]']);
  assert.equal(t.contents[1].title, '[해외] Arista VeloCloud 제로데이 공격 악용');
  assert.match(t.contents[2].title, /^\[악용\] .* 외 2건$/);
  const text = kakaoText(b);
  const order = ['■ 국내', '■ 해외', '■ 악용', '■ 고위험', '■ KISA'].map((k) => text.indexOf(k)).filter((i) => i >= 0);
  assert.deepEqual(order, [...order].sort((x, y) => x - y), text);
});

test('카카오 텍스트형: 200자 이하, 주요 건이 2건 미만이면 텍스트형으로 바뀜', () => {
  const b = sampleBrief();
  const text = kakaoText(b);
  assert.ok(charLength(text) <= 200, String(charLength(text)));
  assert.match(text, /^\[10\.23\(금\) 보안 브리핑\]/);
  const empty = sampleBrief({ exploited: [], exploited_more: [], critical: [], advisories: [], news: { domestic: [], international: [] } });
  const t = buildKakaoTemplate(empty, { siteUrl: '', template: 'list' });
  assert.equal(t.object_type, 'text');
  assert.ok(t.link, '텍스트형도 link 객체는 있어야 한다');
});

test('규칙 기반 요약과 Markdown', () => {
  const b = sampleBrief();
  b.overview = ruleOverview(b);
  assert.match(b.overview, /새 취약점: 실제 악용 3건\(Media Server\) · CVSS 9\.0 이상 69건\./);
  assert.ok(!b.overview.includes('경보'), '경보는 따로 강조하므로 요약에 넣지 않는다');
  const md = renderMarkdown(b, { siteUrl: 'https://u.github.io/sec-brief' });
  assert.match(md, /^# 2026-10-23 \(금\) 보안 브리핑/);
  assert.match(md, /^생성 2026-10-23 06:41 KST · \[웹에서 보기\]/m, '요약 엔진 이름은 싣지 않음');
  assert.ok(!/요약 (rules|규칙|claude)/i.test(md));
  assert.match(md, /\*\*경보\*\* \[사이버위기 경보 단계/);
  assert.match(md, /## 악용 확인 취약점 \(CISA KEV 신규 3건\)/);
  assert.match(md, /수집: 1\/2곳 정상 · 실패: NVD\(시간 초과\)/);
  const heads = [...md.matchAll(/^## (\S+ ?\S*)/gm)].map((m) => m[1]);
  assert.deepEqual(heads, ['국내 보안', '해외 보안', 'KISA 공지', '악용 확인', '신규 고위험'], 'Markdown 섹션 순서');
  assert.ok(b.overview.indexOf('주요 뉴스') < b.overview.indexOf('새 취약점'), '요약도 뉴스부터');
});

function draftFrom(b) {
  return {
    date: b.date,
    exploited: b.exploited.map((v) => ({ ...v, ko: { ...v.ko } })),
    critical: b.critical.map((g) => ({ ...g, ko: { ...g.ko } })),
    advisories: b.advisories,
    news: { domestic: [...b.news.domestic], international: [...b.news.international] },
    newsCandidates: [...b.news.domestic, ...b.news.international],
    overview: '',
  };
}

test('Claude 응답 반영: 모르는 ID·지어낸 CVE 는 버리고 나머지는 반영', () => {
  const d = draftFrom(sampleBrief());
  const out = {
    overview: 'GitLab CE/EE 를 먼저 패치하세요.',
    news: [
      { id: 'n-bbbb2222', region: 'international', title_ko: 'Arista VeloCloud 제로데이 악용', summary_ko: 'SQL 삽입 취약점이 실제 공격에 쓰임.', check: '해당 장비 사용·외부 노출 여부 확인' },
      { id: 'n-zzzz', region: 'domestic', title_ko: '없는 기사', summary_ko: '-' },
      { id: 'n-aaaa1111', region: 'domestic', title_ko: '놀유니버스 임직원 정보 유출', summary_ko: 'CVE-2099-0001 악용 확인', check: 'CVE-2099-0002 패치 확인' },
    ],
    vulns: [
      { id: 'CVE-2026-110264', title_ko: 'GitLab 원격 코드 실행', target: 'GitLab CE/EE 18.11.13 미만', impact: '원격·비인증', action: '18.11.13 이상으로 업데이트' },
      { id: 'CVE-2026-96656', title_ko: 'Plex', target: 't', impact: 'CVE-2030-1111 연계', action: 'a' },
      { id: 'CVE-0000-0000', title_ko: 'x', target: 'x', impact: 'x', action: 'x' },
    ],
    actions: [
      { title: 'GitLab 패치 확인', detail: '18.11.13 미만 사용 여부 검토' },
      { title: '지어낸 항목', detail: 'CVE-2099-0003 확인' },
      { title: 'GitLab 패치 확인', detail: '같은 일' },
      { title: 'Plex Media Server 업데이트 확인', detail: 'CISA 기한 전 적용 여부 점검' },
      { title: '원격 접속 장비 점검', detail: '경보 상향에 따른 외부 노출 확인' },
      { title: '넷째는 버림', detail: '3개까지' },
    ],
  };
  const r = applySummary(d, out, { domesticLimit: 5, internationalLimit: 5 });
  assert.equal(d.overview, 'GitLab CE/EE 를 먼저 패치하세요.');
  assert.deepEqual(d.news.international.map((n) => n.title_ko), ['Arista VeloCloud 제로데이 악용']);
  assert.equal(d.news.domestic[0].title_ko, '놀유니버스 임직원 정보 유출');
  assert.equal(d.news.domestic[0].summary_ko, undefined, '지어낸 CVE 가 든 요약은 버림');
  assert.equal(d.critical[0].ko.title, 'GitLab 원격 코드 실행');
  assert.equal(d.exploited[0].ko.title, 'Plex Media Server 파일 이름·경로 외부 제어 취약점', '지어낸 CVE 가 든 항목은 규칙 문안 유지');
  assert.ok(r.rejected.includes('news:n-zzzz') && r.rejected.includes('vuln:CVE-0000-0000') && r.rejected.includes('vuln:CVE-2026-96656'));
  // 확인 포인트: 지어낸 CVE 가 든 것은 버림
  assert.equal(d.news.international[0].check_ko, '해당 장비 사용·외부 노출 여부 확인');
  assert.equal(d.news.domestic[0].check_ko, undefined);
  // 오늘 먼저 확인할 일: 지어낸 CVE·같은 제목은 버리고 앞에서부터 3개
  assert.deepEqual(d.actions.map((x) => x.title), ['GitLab 패치 확인', 'Plex Media Server 업데이트 확인', '원격 접속 장비 점검']);
  assert.equal(d.actions[0].detail, '18.11.13 미만 사용 여부 검토');
  assert.equal(r.applied.actions, 3);
  assert.ok(r.rejected.includes('action'));
});

test('Claude 응답 반영 — 오늘의 뉴스 요약: 메일에 실린 기사에 근거한 항목만, 지어낸 CVE·같은 제목은 버리고 3개까지', () => {
  const d = draftFrom(sampleBrief());
  const news = [
    { id: 'n-aaaa1111', title_ko: '놀유니버스 임직원 정보 유출', summary_ko: '비정상 접근 차단', check: '접속 기록 검토' },
    { id: 'n-bbbb2222', title_ko: 'Arista VeloCloud 제로데이 악용', summary_ko: 'SQL 삽입 실제 공격', check: '장비 노출 확인' },
  ];
  const digest = [
    { title: '  놀유니버스  임직원 정보 유출 ', detail: '시스템 취약점으로 비정상 접근, 접근 차단 조치', ids: ['n-aaaa1111'] },
    { title: '지어낸 번호', detail: 'CVE-2099-0004 악용', ids: ['n-bbbb2222'] },
    { title: '메일에 없는 기사', detail: '근거가 실린 기사가 아님', ids: ['n-zzzz'] },
    { title: '근거 없음', detail: 'ids 비움', ids: [] },
    { title: '놀유니버스 임직원 정보 유출', detail: '같은 제목은 한 번', ids: ['n-aaaa1111'] },
    { title: 'VeloCloud 제로데이 악용', detail: 'SQL 삽입 취약점이 실제 공격에 쓰임', ids: ['n-zzzz', 'n-bbbb2222', 'n-bbbb2222'] },
  ];
  const r = applySummary(d, { overview: '', actions: [], vulns: [], news, digest }, { domesticLimit: 5, internationalLimit: 5 });
  assert.deepEqual(d.digest, [
    { title: '놀유니버스 임직원 정보 유출', detail: '시스템 취약점으로 비정상 접근, 접근 차단 조치', ids: ['n-aaaa1111'] },
    { title: 'VeloCloud 제로데이 악용', detail: 'SQL 삽입 취약점이 실제 공격에 쓰임', ids: ['n-bbbb2222'] },
  ], '실린 기사 id 만 남기고 겹친 id 는 한 번');
  assert.equal(r.applied.digest, 2);
  assert.equal(r.rejected.filter((x) => x === 'digest').length, 3);
  // 앞에서부터 3개(예비로 받은 4·5번째는 쓰지 않음), 긴 글은 자름
  const d2 = draftFrom(sampleBrief());
  const many = Array.from({ length: 5 }, (_, i) => ({ title: `소식 ${i}`, detail: '가'.repeat(150), ids: ['n-aaaa1111'] }));
  const r2 = applySummary(d2, { overview: '', actions: [], vulns: [], news, digest: many }, { domesticLimit: 5, internationalLimit: 5 });
  assert.deepEqual(d2.digest.map((x) => x.title), ['소식 0', '소식 1', '소식 2']);
  assert.ok(!r2.rejected.some((x) => x.startsWith('digest')), '쓰지 않은 예비는 버린 것으로 세지 않음');
  assert.ok(d2.digest.every((x) => x.detail.length <= 100 && x.detail.endsWith('…')));
  // 없거나 모두 버린 날은 digest 를 만들지 않음(메일에 칸 없음)
  const d3 = draftFrom(sampleBrief());
  const r3 = applySummary(d3, { overview: '', actions: [], vulns: [], news }, { domesticLimit: 5, internationalLimit: 5 });
  assert.equal(d3.digest, undefined);
  assert.equal(r3.applied.digest, 0);
});

test('오늘의 뉴스 요약은 우선 점검과 겹치지 않게: 같은 영문 이름·CVE 번호가 든 항목은 버리고 예비 항목으로 3개를 채움', () => {
  const d = draftFrom(sampleBrief());
  const news = [
    { id: 'n-aaaa1111', title_ko: '놀유니버스 임직원 정보 유출', summary_ko: '비정상 접근 차단', check: '접속 기록 검토' },
    { id: 'n-bbbb2222', title_ko: 'Arista VeloCloud 제로데이 악용', summary_ko: 'SQL 삽입 실제 공격', check: '장비 노출 확인' },
  ];
  const actions = [
    { title: 'Exchange OWA 노출 점검', detail: 'OWA 외부 공개 여부와 수신 메일 이상 흔적 확인' },
    { title: 'SSO·원격접속 로그 점검', detail: 'VDI·원격 접속 계정의 비정상 로그인 이력 우선 검토' },
    { title: 'GitLab 패치 확인', detail: 'CVE-2026-110264 영향 버전 사용 여부 검토' },
  ];
  const digest = [
    { title: 'Exchange 제로데이 실제 악용', detail: '조작된 메일로 메일 열람·대리 발송', ids: ['n-bbbb2222'] },
    { title: '놀유니버스 임직원 정보 유출', detail: '계열사 VDI 침해 의심, CISA KEV 와 무관', ids: ['n-aaaa1111'] },
    { title: 'GitLab 취약점 악용 정황', detail: 'CVE-2026-110264 공격 시도 보고', ids: ['n-bbbb2222'] },
    { title: 'VeloCloud 제로데이 악용', detail: 'SQL 삽입 취약점이 실제 공격에 쓰임', ids: ['n-bbbb2222'] },
    { title: '예비 항목', detail: '세 번째 자리를 채움', ids: ['n-aaaa1111'] },
  ];
  const r = applySummary(d, { overview: '', actions, vulns: [], news, digest }, { domesticLimit: 5, internationalLimit: 5 });
  assert.deepEqual(d.actions.map((x) => x.title), actions.map((x) => x.title), '우선 점검은 그대로');
  assert.deepEqual(d.digest.map((x) => x.title), ['놀유니버스 임직원 정보 유출', 'VeloCloud 제로데이 악용', '예비 항목'], '흔한 약어(VDI·CISA·KEV)만 같은 것은 겹침이 아님');
  assert.deepEqual(r.rejected.filter((x) => x.startsWith('digest')), ['digest-overlap', 'digest-overlap']);
  assert.equal(r.applied.digest, 3);
  // 우선 점검을 반영하지 못한 날(모두 버림)은 비교할 것이 없음
  const d2 = draftFrom(sampleBrief());
  applySummary(d2, { overview: '', actions: [{ title: 'Exchange 점검', detail: 'CVE-2099-0001 확인' }], vulns: [], news, digest }, { domesticLimit: 5, internationalLimit: 5 });
  assert.equal(d2.actions, undefined);
  assert.equal(d2.digest[0].title, 'Exchange 제로데이 실제 악용');
});

test('겹침을 볼 이름: 영문 낱말 3자 이상·CVE 번호(소문자), 흔한 기술·기관 약어와 두 글자 이름은 빼고', () => {
  assert.deepEqual([...subjectKeys('Exchange OWA 노출 점검')], ['exchange', 'owa']);
  assert.deepEqual([...subjectKeys('계열사 VDI 침해 의심, GPU 드라이버 — CISA KEV 등재, API 관리')], []);
  assert.deepEqual([...subjectKeys('LG CNS·NHN클라우드, Azure API 관리·PingIDM 결함')], ['cns', 'nhn', 'azure', 'pingidm']);
  assert.deepEqual([...subjectKeys('CVE-2026-139934 악용, Node.js 22.1 이하')], ['cve-2026-139934', 'node.js']);
  assert.deepEqual([...subjectKeys('')], []);
});

test('구조화 출력 스키마: 모든 객체는 additionalProperties false·속성 모두 required, 지원하지 않는 제한(개수·길이) 없음', () => {
  const walk = (s, path) => {
    for (const k of ['minItems', 'maxItems', 'minLength', 'maxLength', 'pattern', 'minimum', 'maximum']) assert.ok(!(k in s), `${path}: ${k}`);
    if (s.type === 'object') {
      assert.equal(s.additionalProperties, false, path);
      assert.deepEqual([...s.required].sort(), Object.keys(s.properties).sort(), path);
      for (const [k, v] of Object.entries(s.properties)) walk(v, `${path}.${k}`);
    } else if (s.type === 'array') walk(s.items, `${path}[]`);
    else assert.equal(s.type, 'string', path);
  };
  walk(SCHEMA, '$');
  // 속성 순서대로 쓰므로 뉴스 요약은 기사를 고른 뒤
  const keys = Object.keys(SCHEMA.properties);
  assert.ok(keys.indexOf('news') < keys.indexOf('digest'), keys.join(','));
  assert.deepEqual(Object.keys(SCHEMA.properties.digest.items.properties), ['title', 'detail', 'ids']);
});

test('Claude 입력 자료: 기사·취약점만 담고 길이를 줄인다', () => {
  const d = draftFrom(sampleBrief());
  const input = buildInput(d, { newsCandidates: 1 });
  assert.equal(input.news.length, 1);
  assert.equal(input.vulns.length, 2);
  assert.deepEqual(Object.keys(input).sort(), ['date', 'kisa_advisories', 'news', 'vulns']);
  assert.ok(!('products' in input.vulns[1]), '제품이 하나면 넣지 않음');
  d.critical[0].products = ['Fortinet FortiOS', 'Fortinet FortiWeb'];
  assert.deepEqual(buildInput(d).vulns[1].products, ['Fortinet FortiOS', 'Fortinet FortiWeb']);
});

test('Claude 입력 자료: 지난 브리핑에서 이미 알린 소식(오늘의 뉴스 요약, 없던 날은 위쪽 기사 제목)을 함께', () => {
  const d = draftFrom(sampleBrief());
  d.prev = { date: '2026-10-22', digest: [{ title: 'OO사 랜섬웨어 감염', detail: '생산 설비 일부 중단', ids: ['n-1'] }], news: { domestic: [], international: [] } };
  assert.deepEqual(buildInput(d).previous_brief, { date: '2026-10-22', news: ['OO사 랜섬웨어 감염 — 생산 설비 일부 중단'] });
  // 요약이 없던 날: 실린 기사 가운데 중요한 순서 위 6건의 제목(한국어 제목이 있으면 그것)
  const b = sampleBrief();
  b.news.international[0].title_ko = 'Arista VeloCloud 제로데이 악용';
  d.prev = { ...b, news: { ...b.news, order: ['n-bbbb2222', 'n-aaaa1111'] } };
  assert.deepEqual(buildInput(d).previous_brief.news.map((x) => x.slice(0, 8)), ['Arista V', '놀유니버스, 시']);
  // 처음이거나 옛 형식이면 넣지 않음
  for (const prev of [null, { date: '2026-10-22', legacy: true, text: 'x' }, { date: '2026-10-22', news: { domestic: [], international: [] } }]) {
    assert.ok(!('previous_brief' in buildInput({ ...d, prev })));
  }
  const p = systemPrompt({ domesticLimit: 5, internationalLimit: 5 });
  assert.match(p, /previous_brief 는 지난 브리핑에 이미 실은 소식입니다\. 같은 사건은 오늘 새로 밝혀진 사실/);
  assert.match(p, /날짜는 월\.일 두 자리씩 쓰세요/);
});

test('오늘의 뉴스 요약: 지난 브리핑과 거의 같은 소식은 미루고 다른 소식으로 채움, 모자랄 때만 다시 씀', () => {
  const news = [
    { id: 'n-aaaa1111', title_ko: '놀유니버스 임직원 정보 유출', summary_ko: '비정상 접근 차단', check: '접속 기록 검토' },
    { id: 'n-bbbb2222', title_ko: 'Arista VeloCloud 제로데이 악용', summary_ko: 'SQL 삽입 실제 공격', check: '장비 노출 확인' },
  ];
  const x = (title, detail, id = 'n-aaaa1111') => ({ title, detail, ids: [id] });
  const prev = { date: '2026-10-22', digest: [x('가나다전지 협력사 해킹', '설계 도면 유출 정황, 수사 착수'), x('OO대 학생 정보 유출', '학번·연락처 3만명 조사 중')] };
  const digest = [
    x('가나다전지 협력사 해킹 수사', '설계 도면 유출 정황, 경찰 수사 착수'),
    x('놀유니버스 임직원 정보 유출', '시스템 취약점으로 비정상 접근'),
    x('VeloCloud 제로데이 악용', 'SQL 삽입 취약점이 실제 공격에 쓰임', 'n-bbbb2222'),
    x('은행 앱 접속 장애', '디도스 공격 여부 조사 중'),
  ];
  const d = { ...draftFrom(sampleBrief()), prev };
  const r = applySummary(d, { overview: '', actions: [], vulns: [], news, digest }, { domesticLimit: 5, internationalLimit: 5 });
  assert.deepEqual(d.digest.map((y) => y.title), ['놀유니버스 임직원 정보 유출', 'VeloCloud 제로데이 악용', '은행 앱 접속 장애']);
  assert.ok(r.rejected.includes('digest-repeat'));
  // 다른 소식이 모자라면 빈자리에는 쓴다(맨 뒤)
  const d2 = { ...draftFrom(sampleBrief()), prev };
  const r2 = applySummary(d2, { overview: '', actions: [], vulns: [], news, digest: digest.slice(0, 3) }, { domesticLimit: 5, internationalLimit: 5 });
  assert.deepEqual(d2.digest.map((y) => y.title), ['놀유니버스 임직원 정보 유출', 'VeloCloud 제로데이 악용', '가나다전지 협력사 해킹 수사']);
  assert.ok(!r2.rejected.includes('digest-repeat'));
});

test('오늘의 뉴스 요약: 글이 비슷해도 다른 회사의 사고·늘어난 피해·새로 밝혀진 사실은 되풀이로 보지 않는다', () => {
  const news = [{ id: 'n-aaaa1111', title_ko: '제목', summary_ko: '요약', check: '확인' }];
  const x = (title, detail) => ({ title, detail, ids: ['n-aaaa1111'] });
  const others = [x('보안 솔루션 서버 점검 권고', '업데이트 서버 접근 통제 강화'), x('피싱 메일 급증', '세금 환급 사칭 문구 확산'), x('클라우드 설정 오류 공개', '저장소 접근 권한 점검 필요')];
  const first = (before, item) => {
    const d = { ...draftFrom(sampleBrief()), prev: { date: '2026-10-22', digest: [before] } };
    applySummary(d, { overview: '', actions: [], vulns: [], news, digest: [item, ...others] }, { domesticLimit: 5, internationalLimit: 5 });
    return d.digest[0].title;
  };
  const cases = [
    [x('가나카드 개인정보 유출', '고객 10만명 이름·연락처 유출, 경찰 수사 착수'), x('다라카드 개인정보 유출', '고객 10만명 이름·연락처 유출, 경찰 수사 착수'), true, '다른 회사'],
    [x('OO우체국 해킹', '우편물 접수 정보 등 11만여 명 개인정보 유출, 피해 확대 가능성'), x('OO우체국 해킹', '우편물 접수 정보 등 73만여 명 개인정보 유출, 피해 확대'), true, '늘어난 피해'],
    [x('가나다전지 해킹으로 공장 가동 중단', '랜섬웨어 추정 공격 후 사흘 만에 13곳 재가동, 생산 복구 진행'), x('가나다전지 사이버 공격', '국내외 전 생산시설 가동 전면 중단, 경찰 정식 수사 전환'), true, '새로 밝혀진 사실'],
    [x('OO공항보안 ERP 서버 랜섬웨어 감염', '위탁 클라우드 ERP 감염, 전·현직 임직원 개인정보 유출 가능성'), x('OO공항보안 ERP 서버 랜섬웨어', '위탁 ERP 애플리케이션 서버 감염, 개인정보 유출 가능성 제기'), false, '되풀이'],
  ];
  for (const [before, item, kept, why] of cases) assert.equal(first(before, item) === item.title, kept, why);
});

test('날짜 표기: 모델이 섞어 쓴 2026-12-21·12/12·12-20 을 월.일로 — 버전·비율·먼 날짜·CVE 번호는 그대로', () => {
  const cases = [
    ['KEV 등재 8건, 기한 2026-12-21 내 적용 확인', '2026-12-21', 'KEV 등재 8건, 기한 12.21 내 적용 확인'],
    ['기한 12/12·12/23 대상 자산 대조', '2026-12-10', '기한 12.12·12.23 대상 자산 대조'],
    ['Drupal 패치, 12-20 기한 점검', '2026-12-18', 'Drupal 패치, 12.20 기한 점검'],
    ['2027-01-05까지 조치', '2026-12-22', '01.05까지 조치'],
    ['CE/EE 18.11.13 미만, 24/7 관제', '2026-12-18', 'CE/EE 18.11.13 미만, 24/7 관제'],
    ['2026.3.21046 이상으로 업데이트', '2026-12-18', '2026.3.21046 이상으로 업데이트'],
    ['2021-12-10 공개된 Log4Shell', '2026-12-22', '2021-12-10 공개된 Log4Shell'],
    ['Android 보안 패치 수준 2026-12-05 적용', '2026-12-22', 'Android 보안 패치 수준 2026-12-05 적용'],
    ['CVE-2026-12-3 기한 12/31', '2026-12-22', 'CVE-2026-12-3 기한 12.31'],
    ['버전 10.12-13 기한 확인', '2026-12-16', '버전 10.12-13 기한 확인'],
    ['KEV 등재, 11-26 기한 전 적용 (기한 12/9)', '2026-11-24', 'KEV 등재, 11.26 기한 전 적용 (기한 12.09)'],
    ['12/29까지 패치 적용', '2026-12-22', '12.29까지 패치 적용'],
    ['2026-12-22 ~ 12-29까지 점검', '2026-12-22', '12.22 ~ 12.29까지 점검'],
    ['패치 2026-12-29까지 적용', '2026-12-22', '패치 12.29까지 적용'],
    // 날짜처럼 생긴 버전·점수·주소·파일 이름은 기한을 말하는 글에서도 그대로
    ['Windows 10/11 보안 업데이트를 12.29까지 적용', '2026-12-22', 'Windows 10/11 보안 업데이트를 12.29까지 적용'],
    ['Tomcat 10/11 서버 목록 확인, 기한 12/29', '2026-12-22', 'Tomcat 10/11 서버 목록 확인, 기한 12.29'],
    ['CVSS 10/10 취약점, CISA 기한 1/5까지', '2026-12-22', 'CVSS 10/10 취약점, CISA 기한 01.05까지'],
    ['PostgreSQL 12-16까지 영향', '2026-12-14', 'PostgreSQL 12-16까지 영향'],
    ['버전 10-12까지 영향, 12월 10-12일까지 조치', '2026-10-01', '버전 10-12까지 영향, 12월 10-12일까지 조치'],
    ['Android 보안 패치 2026-12-05 이상 적용', '2026-12-22', 'Android 보안 패치 2026-12-05 이상 적용'],
    ['Tiki 2026-12-01 이하 버전', '2026-12-22', 'Tiki 2026-12-01 이하 버전'],
    ['https://example.com/2026/12/22/a 와 https://example.com/2026-12-08 참고', '2026-12-22', 'https://example.com/2026/12/22/a 와 https://example.com/2026-12-08 참고'],
    ['backup_2026-12-22.zip 과 2026-12-22.zip 확인', '2026-12-22', 'backup_2026-12-22.zip 과 2026-12-22.zip 확인'],
  ];
  for (const [s, date, want] of cases) assert.equal(dotDates(s, date), want, s);
  const d = { ...draftFrom(sampleBrief({ date: '2026-12-22' })) };
  applySummary(d, { overview: 'KEV 기한 2026-12-28 안에 적용하세요.', actions: [{ title: 'Plex 업데이트 확인', detail: '기한 12/28 전 적용' }], vulns: [], news: [], digest: [] }, { domesticLimit: 5, internationalLimit: 5 });
  assert.equal(d.overview, 'KEV 기한 12.28 안에 적용하세요.');
  assert.equal(d.actions[0].detail, '기한 12.28 전 적용');
});

test('Claude 호출: 스트리밍으로 받고(상한 64000), 잘림·끊김·붐빔은 다시 부를 만한 실패로 표시', async () => {
  class APIError extends Error {
    constructor(message, status) {
      super(message);
      this.status = status;
    }
  }
  const kinds = {};
  for (const k of ['AuthenticationError', 'PermissionDeniedError', 'NotFoundError', 'RateLimitError', 'BadRequestError']) kinds[k] = class extends APIError {};
  const sdk = Object.assign(class {}, { APIError, ...kinds });
  const asked = [];
  const clientOf = (reply) => {
    const stream = (kind) => (params, opts) => {
      asked.push({ kind, params, opts });
      return { finalMessage: async () => reply(opts) };
    };
    return { messages: { stream: stream('messages') }, beta: { messages: { stream: stream('beta') } } };
  };
  const base = { model: 'claude-haiku-5-5', effort: 'medium', domesticLimit: 5, internationalLimit: 5, sdk };
  const d = draftFrom(sampleBrief());
  const msg = (text, extra = {}) => ({ stop_reason: 'end_turn', model: 'claude-haiku-5-5', usage: { input_tokens: 10, output_tokens: 20 }, content: [{ type: 'thinking', thinking: '…' }, { type: 'text', text }], ...extra });

  const ok = await callClaude(d, { ...base, client: clientOf(() => msg('{"overview":"요약"}')) });
  assert.deepEqual(ok, { out: { overview: '요약' }, usage: { input_tokens: 10, output_tokens: 20 }, model: 'claude-haiku-5-5' });
  assert.equal(asked[0].kind, 'messages');
  assert.equal(asked[0].params.max_tokens, 64000);
  assert.equal(asked[0].params.output_config.effort, 'medium');
  assert.ok(asked[0].opts.signal, '끝나야 하는 시간을 따로 잰다');
  // 대체 모델을 쓰는 모델은 beta 쪽도 스트리밍으로
  await callClaude(d, { ...base, model: 'claude-opus-5-6', client: clientOf(() => msg('{}')) });
  assert.equal(asked[1].kind, 'beta');
  assert.equal(asked[1].params.fallbacks, 'default');

  const fails = async (reply, re, retryable, opts = {}) => {
    const err = await callClaude(d, { ...base, ...opts, client: clientOf(reply) }).then(() => null, (e) => e);
    assert.ok(err, String(re));
    assert.match(err.message, re);
    assert.equal(Boolean(err.retryable), retryable, err.message);
    return err;
  };
  const boom = (E, status) => () => {
    throw new E('x', status);
  };
  // 다 받고도 쓰지 못한 응답은 쓴 토큰을 함께 알린다
  assert.deepEqual((await fails(() => msg('{"over', { stop_reason: 'max_tokens' }), /상한에서 잘림/, true)).usage, { input_tokens: 10, output_tokens: 20 });
  assert.deepEqual((await fails(() => msg('그냥 글'), /JSON 이 아님/, true)).usage, { input_tokens: 10, output_tokens: 20 });
  await fails(boom(kinds.RateLimitError, 429), /요청 한도 초과/, true);
  await fails(boom(APIError, 529), /API 오류 529/, true);
  await fails(() => { throw new TypeError('terminated'); }, /terminated/, true);
  await fails(({ signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))), /안에 끝나지 않음/, true, { timeoutMs: 20 });
  await fails(() => msg('', { stop_reason: 'refusal', stop_details: { category: 'cyber' } }), /거절함\(cyber\)/, false);
  await fails(boom(kinds.AuthenticationError, 401), /인증 실패/, false);
  await fails(boom(kinds.BadRequestError, 400), /요청 오류/, false);
  await fails(boom(kinds.NotFoundError, 404), /모델을 찾지 못함/, false);
});

test('Claude 응답의 뉴스 배치: 국내·해외는 언론사(언어)로 — 국내 언론이 쓴 해외 사건 기사도 국내, 위 10건 중 국내가 많으면 통합 7:3', () => {
  const b = sampleBrief();
  const ko = (i) => ({ ...b.news.domestic[0], id: `k${i}`, url: `https://k.example/${i}`, title: `국내 기사 ${i}` });
  const en = (i) => ({ ...b.news.international[0], id: `e${i}`, url: `https://e.example/${i}`, title: `Foreign ${i}` });
  const candidates = [...Array.from({ length: 9 }, (_, i) => ko(i)), ...Array.from({ length: 5 }, (_, i) => en(i))];
  const outOf = (order) => ({ overview: '', actions: [], vulns: [], news: order.map((id) => ({ id, region: 'international', title_ko: `제목 ${id}`, summary_ko: '요약', check: '확인' })) });
  // 모델이 모두 international 로 줘도(예전 스키마) 한국어 기사는 국내. 국내 언론은 7건까지만 받는다
  const d = draftFrom(b);
  d.newsCandidates = candidates;
  const r = applySummary(d, outOf(['k0', 'e0', 'k1', 'k2', 'k3', 'e1', 'k4', 'k5', 'k6', 'k7', 'e2', 'e3', 'k8']), { domesticLimit: 5, internationalLimit: 5 });
  assert.equal(d.news.merged, true);
  assert.deepEqual(d.news.order, ['k0', 'e0', 'k1', 'k2', 'k3', 'e1', 'k4', 'k5', 'k6', 'e2']);
  assert.deepEqual([d.news.domestic.length, d.news.international.length], [7, 3]);
  assert.equal(d.news.domestic[0].region, 'domestic');
  assert.equal(r.applied.news, 10);
  // 국내 언론이 많지 않은 날: 국내 5 | 해외 5
  const d2 = draftFrom(b);
  d2.newsCandidates = candidates;
  applySummary(d2, outOf(['e0', 'k0', 'e1', 'k1', 'e2', 'k2', 'e3', 'k3', 'e4', 'k4', 'k5']), { domesticLimit: 5, internationalLimit: 5 });
  assert.equal(d2.news.merged, false);
  assert.deepEqual(d2.news.domestic.map((n) => n.id), ['k0', 'k1', 'k2', 'k3', 'k4']);
  assert.deepEqual(d2.news.international.map((n) => n.id), ['e0', 'e1', 'e2', 'e3', 'e4']);
});

// 2026-12-04: 모델이 기사 1건·취약점 설명 0건만 답함(출력이 평소의 1/3) → 메일에 기사 1건
test('Claude 응답이 모자라면: 모자람 판정(다시 요청할지), 남은 기사 자리는 규칙 기반 순위로 채움', () => {
  const b = sampleBrief();
  const ko = (i) => ({ ...b.news.domestic[0], id: `k${i}`, url: `https://k.example/${i}`, title: `국내 기사 ${i}`, lang: 'ko' });
  const en = (i) => ({ ...b.news.international[0], id: `e${i}`, url: `https://e.example/${i}`, title: `Foreign ${i}`, lang: 'en' });
  // 규칙 기반 순위(점수 순): k0 e0 k1 e1 …
  const candidates = Array.from({ length: 6 }, (_, i) => [ko(i), en(i)]).flat();
  const limits = { domesticLimit: 5, internationalLimit: 5 };
  const vulnAll = (d) => [...d.exploited, ...d.critical].map((v) => ({ id: v.id, title_ko: '제목', target: '대상', impact: '영향', action: '조치' }));
  const news = (ids) => ids.map((id) => ({ id, title_ko: `제목 ${id}`, summary_ko: '요약', check: '확인' }));

  const d = draftFrom(b);
  d.newsCandidates = candidates;
  // 모자람 판정: 기사가 기대(10건)의 70% 미만이거나 취약점 설명이 하나라도 빠지면 short
  assert.equal(coverageOf(d, { news: news(['k3']), vulns: [] }, limits).short, true, '오늘처럼 1건·0건');
  assert.deepEqual(coverageOf(d, { news: news(['k0', 'e0', 'k1', 'e1', 'k2', 'e2', 'k3']), vulns: vulnAll(d) }, limits), { news: 7, vulns: 2, expectedNews: 10, expectedVulns: 2, short: false });
  assert.equal(coverageOf(d, { news: news(['k0', 'e0', 'k1', 'e1', 'k2', 'e2', 'k3', 'e3', 'k4']), vulns: vulnAll(d).slice(1) }, limits).short, true, '취약점 하나 빠짐');
  assert.equal(coverageOf(d, { news: news(['x1', 'x2', 'k0']), vulns: vulnAll(d) }, limits).news, 1, '후보에 없는 ID 는 세지 않음');
  assert.equal(coverageOf({ ...d, newsCandidates: candidates.slice(0, 4) }, { news: news(['k0', 'e0', 'k1']), vulns: vulnAll(d) }, limits).short, false, '후보가 4건뿐이면 3건으로 충분');

  // 채움: 모델이 고른 k3 이 맨 앞(번역 제목), 나머지는 규칙 기반 순위대로 원래 제목 — 10건(국내 5 | 해외 5)
  const r = applySummary(d, { overview: '', actions: [], vulns: [], news: news(['k3']) }, limits);
  assert.deepEqual(r.applied.news, 1);
  assert.equal(r.applied.filled, 9);
  assert.deepEqual(d.news.domestic.map((n) => n.id), ['k3', 'k0', 'k1', 'k2', 'k4']);
  assert.deepEqual(d.news.international.map((n) => n.id), ['e0', 'e1', 'e2', 'e3', 'e4']);
  assert.equal(d.news.domestic[0].title_ko, '제목 k3');
  assert.equal(d.news.domestic[1].title_ko, undefined, '채운 기사는 번역 없이 원래 제목');
  // 다 고른 날은 채우지 않음
  const d2 = draftFrom(b);
  d2.newsCandidates = candidates;
  const r2 = applySummary(d2, { overview: '', actions: [], vulns: [], news: news(['k0', 'e0', 'k1', 'e1', 'k2', 'e2', 'k3', 'e3', 'k4', 'e4']) }, limits);
  assert.equal(r2.applied.filled, undefined);
  // 하나도 못 고르면 규칙 기반 선택 그대로(채움 없음)
  const d3 = draftFrom(b);
  d3.newsCandidates = candidates;
  const before = d3.news;
  assert.equal(applySummary(d3, { overview: '', actions: [], vulns: [], news: [] }, limits).applied.news, 0);
  assert.equal(d3.news, before);
});

test('Claude 지시문: 고를 기사 수를 정확히(후보가 모자랄 때만 적게), 취약점은 빠짐없이', () => {
  const p = systemPrompt({ domesticLimit: 5, internationalLimit: 5 });
  assert.match(p, /국내 언론 기사 7건과 해외 언론 기사 5건을 고르고\(조건에 맞는 후보가 그보다 적을 때만 적게\)/);
  assert.ok(!/최대 \d+건/.test(p), '상한만 말하지 않음');
  assert.match(p, /vulns 의 모든 항목에 대해\(입력 vulns 의 항목 수만큼 빠짐없이\)/);
  // 오늘의 뉴스 요약: 고른 기사로, 해킹·침해·유출 중심, 메일엔 3개(예비 포함 5개 받음), 우선 점검과 겹치지 않게, 근거 기사 id
  assert.match(p, /6\. digest: 메일 첫머리의 '오늘의 뉴스 요약'입니다\(5번 actions 의 '오늘의 우선 점검' 바로 위에 놓입니다\)\. 1번에서 고른 기사로\n {3}해킹·침해사고·정보 유출·랜섬웨어 같은/);
  assert.match(p, /중요한 순서로 5개 항목에 요약하세요\. 메일에는 앞의 3개만 싣고,\n {3}4·5번째는 앞의 항목을 쓸 수 없을 때 대신 씁니다/);
  assert.match(p, /actions 와 내용이 겹치지 않게 하세요\. actions 에서 다룬 취약점·제품·사건은 digest 에 쓰지 말고 다른 소식으로 채우세요\./);
  assert.match(p, /ids 는 그 항목의 근거가 된 기사의 id 입니다\(1번에서 고른 기사의 id 만\)/);
  // 속성 순서: actions 를 먼저 쓰고 digest 는 그 뒤(겹치지 않게 쓰려면 우선 점검이 먼저 나와야 함)
  const keys = Object.keys(SCHEMA.properties);
  assert.ok(keys.indexOf('actions') < keys.indexOf('digest'), keys.join(','));
});
