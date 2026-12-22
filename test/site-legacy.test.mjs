import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { renderMarkdown, ruleOverview } from '../src/brief.mjs';
import { importLegacy, stripArchiveFooter } from '../src/legacy.mjs';
import { buildSite } from '../src/site.mjs';
import { loadBrief, recentHistory, saveBrief } from '../src/store.mjs';
import { sampleBrief } from './fixtures.mjs';

function workspace() {
  const dir = mkdtempSync(join(tmpdir(), 'sb-site-'));
  return {
    dir,
    cfg: { dataDir: join(dir, 'data'), siteDir: join(dir, '_site'), site: { title: '일일 보안 브리핑', url: 'https://u.github.io/sec-brief', recent_days: 45 } },
  };
}

const OLD = `[2026-09-02 사이버 보안 일일 브리핑]

[CVE취약점]
1. CVE-2026-1234 (CVSS 9.8점)
- 대상: Example Server 1.0 미만
- 영향: 원격·비인증 공격 가능.
- 조치: 벤더 보안공지 확인 후 패치 적용 — https://vendor.example/adv

[뉴스]
1. 공공기관 해킹 시도 급증
https://news.example/a
참고: "https://quoted.example/x"

지난 브리핑 모아보기
https://claude.ai/code/artifact/abc123
`;

test('이전 도구 파일 옮기기: 아카이브 링크 꼬리 제거, CVE·링크 추출, 새 브리핑은 덮지 않음', () => {
  const { dir, cfg } = workspace();
  const src = join(dir, 'old', 'out');
  mkdirSync(src, { recursive: true });
  writeFileSync(join(src, 'daily-brief-20260902.md'), OLD);
  writeFileSync(join(src, 'daily-brief-20261023.md'), OLD);
  writeFileSync(join(src, 'notes.md'), '날짜 없는 파일');
  saveBrief(cfg.dataDir, sampleBrief());
  const r = importLegacy(cfg, join(dir, 'old'), { log: () => {} });
  assert.deepEqual(r.imported, ['2026-09-02']);
  assert.equal(r.skipped.length, 1);
  const b = loadBrief(cfg.dataDir, '2026-09-02');
  assert.equal(b.legacy, true);
  assert.deepEqual(b.cves, ['CVE-2026-1234']);
  assert.ok(!b.text.includes('claude.ai'));
  assert.ok(!b.text.includes('지난 브리핑 모아보기'));
  assert.equal(stripArchiveFooter('a\n\n지난 브리핑 모아보기\nhttps://claude.ai/code/artifact/x\n\n'), 'a');
  assert.equal(loadBrief(cfg.dataDir, '2026-10-23').version, 2, '새 형식 브리핑은 그대로');
  rmSync(dir, { recursive: true, force: true });
});

test('웹 페이지: 날짜별 주소·목록·색인·검색·RSS, 이스케이프, 상대 경로', () => {
  const { dir, cfg } = workspace();
  const b = sampleBrief();
  b.news.domestic[0].title = '<script>alert(1)</script> 해킹';
  b.news.domestic[0].url = 'javascript:alert(1)';
  b.overview = ruleOverview(b);
  saveBrief(cfg.dataDir, b);
  saveBrief(cfg.dataDir, { ...sampleBrief({ date: '2026-10-22', generated_at: '2026-10-22T06:40:00+09:00' }), overview: '어제' });
  mkdirSync(join(dir, 'old'));
  writeFileSync(join(dir, 'old', 'daily-brief-20260902.md'), OLD);
  importLegacy(cfg, join(dir, 'old'), { log: () => {} });
  const r = buildSite(cfg, { log: () => {} });
  assert.equal(r.briefs, 3);
  for (const f of ['index.html', 'archive.html', 'cves.html', 'cves.json', 'search.html', 'search.json', 'feed.xml', '404.html', 'b/2026-10-23.html', 'b/2026-10-23.json', 'b/2026-09-02.html', 'assets/site.css', 'assets/site.js']) {
    assert.ok(existsSync(join(cfg.siteDir, f)), f);
  }
  const day = readFileSync(join(cfg.siteDir, 'b', '2026-10-23.html'), 'utf8');
  assert.ok(!day.includes('<script>alert(1)</script>'), '기사 제목은 이스케이프');
  assert.ok(day.includes('&lt;script&gt;alert(1)&lt;/script&gt; 해킹'));
  assert.ok(!/href="javascript:/i.test(day), 'javascript: 주소는 링크로 만들지 않음');
  assert.ok(day.includes('href="../assets/site.css"'), '하위 폴더 페이지는 상대 경로');
  assert.ok(day.includes('href="2026-10-22.html" rel="prev"'), '이전 날짜로 이동');
  assert.ok(day.includes('id="CVE-2026-110264"'), '카카오 버튼이 가리킬 앵커');
  assert.ok(day.includes('id="kisa"'));
  assert.ok(day.includes('class="alert"'), '경보 강조');
  // 섹션·건수 칸 순서: 국내 뉴스 → 해외 뉴스 → KISA 공지 → 악용 확인 → 신규 고위험
  const order = ['id="news-domestic"', 'id="news-international"', 'id="kisa"', 'id="exploited"', 'id="critical"'].map((s) => day.indexOf(s));
  assert.ok(order.every((i) => i > 0) && order.every((i, k) => k === 0 || i > order[k - 1]), `섹션 순서 ${order}`);
  const tiles = [...day.matchAll(/<li[^>]*><a href="#([\w-]+)"><b>/g)].map((m) => m[1]);
  assert.deepEqual(tiles, ['news-domestic', 'news-international', 'kisa', 'exploited', 'critical']);
  const index = readFileSync(join(cfg.siteDir, 'index.html'), 'utf8');
  assert.ok(index.includes('href="assets/site.css"'));
  assert.ok(index.includes('2026년 10월 23일 (금)'), '첫 화면은 최신 브리핑');
  const legacy = readFileSync(join(cfg.siteDir, 'b', '2026-09-02.html'), 'utf8');
  assert.ok(legacy.includes('지난 형식 브리핑'));
  assert.ok(legacy.includes('<a href="https://vendor.example/adv"'));
  assert.ok(legacy.includes('<a href="https://quoted.example/x" rel="noopener noreferrer">https://quoted.example/x</a>&quot;'), '따옴표는 주소에 넣지 않음');
  const js = readFileSync(join(cfg.siteDir, 'assets', 'site.js'), 'utf8');
  assert.ok(js.includes("/^(https?:\\/\\/|b\\/)/.test(r.u)"), '검색 결과 링크 검사');
  const cves = JSON.parse(readFileSync(join(cfg.siteDir, 'cves.json'), 'utf8'));
  for (let i = 1; i < cves.length; i++) assert.ok(cves[i - 1].d >= cves[i].d, '처음 실린 날 기준 최신순');
  assert.ok(cves.some((c) => c.id === 'CVE-2026-1234' && c.d === '2026-09-02'));
  assert.equal(cves.filter((c) => c.id === 'CVE-2026-96656').length, 1, '여러 날 실려도 한 번(처음 실린 날)');
  assert.equal(cves.find((c) => c.id === 'CVE-2026-96656').d, '2026-10-22');
  const feed = readFileSync(join(cfg.siteDir, 'feed.xml'), 'utf8');
  assert.ok(feed.includes('<link>https://u.github.io/sec-brief/b/2026-10-23.html</link>'));
  assert.ok(feed.includes('[경보]'));
  rmSync(dir, { recursive: true, force: true });
});

test('웹·Markdown: 메일에만 있던 오늘의 뉴스 요약·오늘의 우선 점검·기사별 점검도 보임, 없는 날은 요약 문장 그대로', () => {
  const { dir, cfg } = workspace();
  const b = sampleBrief({
    overview: '요약 문장입니다.',
    digest: [
      { title: '놀유니버스 <정보> 유출', detail: '비정상 접근 차단', ids: ['n-없음', 'n-aaaa1111'] },
      { title: 'VeloCloud 제로데이 악용', detail: 'SQL 삽입 취약점', ids: ['n-bbbb2222'] },
    ],
    actions: [{ title: 'GitLab 패치 확인', detail: '18.11.13 미만 사용 여부 검토' }],
  });
  b.news.domestic[0].check_ko = '접속 기록 검토';
  saveBrief(cfg.dataDir, b);
  saveBrief(cfg.dataDir, sampleBrief({ date: '2026-10-22', overview: '어제 요약' }));
  buildSite(cfg, { log: () => {} });
  const day = readFileSync(join(cfg.siteDir, 'b', '2026-10-23.html'), 'utf8');
  // 순서: 건수 → 경보 → 뉴스 요약 → 우선 점검 → 뉴스
  const order = ['class="counts"', 'class="alert"', '오늘의 뉴스 요약', '오늘의 우선 점검', 'id="news-domestic"'].map((s) => day.indexOf(s));
  assert.ok(order.every((i, k) => i > 0 && (k === 0 || i > order[k - 1])), String(order));
  assert.ok(day.includes('<li><b><a href="#n-aaaa1111">놀유니버스 &lt;정보&gt; 유출</a></b><span>비정상 접근 차단</span></li>'), '제목은 아래 그 기사로, 이스케이프');
  assert.ok(day.includes('id="n-aaaa1111"'));
  assert.ok(day.includes('<li><b>GitLab 패치 확인</b><span>18.11.13 미만 사용 여부 검토</span></li>'));
  assert.equal((day.match(/class="check"/g) || []).length, 1, '점검이 있는 기사에만');
  assert.ok(day.includes('<p class="check"><b>점검</b> 접속 기록 검토</p>'));
  assert.ok(!day.includes('class="overview"'), '우선 점검이 있으면 요약 문장은 되풀이하지 않음(메일과 같음)');
  const plain = readFileSync(join(cfg.siteDir, 'b', '2026-10-22.html'), 'utf8');
  assert.ok(plain.includes('<section class="overview" aria-label="오늘의 요약"><p>어제 요약</p></section>'));
  assert.ok(!plain.includes('class="today"') && !plain.includes('class="check"'));
  const md = renderMarkdown(b);
  const heads = [...md.matchAll(/^## (\S+ ?\S* ?\S*)/gm)].map((m) => m[1]);
  assert.deepEqual(heads.slice(0, 3), ['오늘의 뉴스 요약', '오늘의 우선 점검', '국내 보안 뉴스']);
  assert.match(md, /^1\. \*\*\[놀유니버스 \\<정보\\> 유출\]\(https:\/\/news\.example\/1\)\*\* — 비정상 접근 차단$/m);
  assert.match(md, /^1\. \*\*GitLab 패치 확인\*\* — 18\.11\.13 미만 사용 여부 검토$/m);
  assert.match(md, /^ {3}- 점검: 접속 기록 검토$/m);
  rmSync(dir, { recursive: true, force: true });
});

test('중복 방지 기록은 오늘 이전 브리핑에서 읽는다', () => {
  const { dir, cfg } = workspace();
  saveBrief(cfg.dataDir, sampleBrief({ date: '2026-10-22' }));
  saveBrief(cfg.dataDir, sampleBrief({ date: '2026-10-23' }));
  const h = recentHistory(cfg.dataDir, '2026-10-23');
  assert.ok(h.exploitedIds.has('CVE-2026-96656'));
  assert.ok(h.exploitedIds.has('CVE-2026-1'), '본문 밖 목록도 포함');
  assert.ok(h.criticalIds.has('CVE-2026-110264') && h.criticalIds.has('CVE-2026-9'));
  assert.ok(h.seenUrls.has('https://news.example/1'));
  assert.equal(h.recentNewsTitles.length, 2);
  const none = recentHistory(cfg.dataDir, '2026-10-22');
  assert.equal(none.exploitedIds.size, 0, '같은 날짜는 빼야 --force 로 다시 만들 때 겹치지 않는다');
  rmSync(dir, { recursive: true, force: true });
});

test('기사 제목 비교: 주말·연휴에 쉬어도 바로 앞 브리핑과는 비교한다(최근 2일 또는 최근 2회 중 긴 쪽)', () => {
  const { dir, cfg } = workspace();
  saveBrief(cfg.dataDir, sampleBrief({ date: '2026-10-23' })); // 금
  assert.equal(recentHistory(cfg.dataDir, '2026-10-26').recentNewsTitles.length, 2, '월요일: 금요일 브리핑 제목과 비교');
  saveBrief(cfg.dataDir, sampleBrief({ date: '2026-10-26' }));
  saveBrief(cfg.dataDir, sampleBrief({ date: '2026-10-27' }));
  assert.equal(recentHistory(cfg.dataDir, '2026-10-28').recentNewsTitles.length, 4, '수요일: 월·화만(금요일은 빠짐)');
  rmSync(dir, { recursive: true, force: true });
});

test('웹 페이지: 주말·연휴 뒤 브리핑은 머리에 "지난 브리핑 이후"를 적는다', () => {
  const { dir, cfg } = workspace();
  saveBrief(cfg.dataDir, sampleBrief({ date: '2026-10-23' }));
  saveBrief(cfg.dataDir, sampleBrief({ date: '2026-10-26', window: { hours: 73, since_brief: '2026-10-23' } }));
  buildSite(cfg, { log: () => {} });
  assert.match(readFileSync(join(cfg.siteDir, 'b', '2026-10-26.html'), 'utf8'), /KST 생성 · 10\.23\(금\) 브리핑 이후<\/p>/);
  assert.ok(!readFileSync(join(cfg.siteDir, 'b', '2026-10-23.html'), 'utf8').includes('브리핑 이후'));
  rmSync(dir, { recursive: true, force: true });
});

test('공개 웹: 요약 모델·사용량·오류 문구를 싣지 않고, 모든 페이지에 CSP(인라인 스크립트는 해시로만)', () => {
  const { dir, cfg } = workspace();
  const ok = { ...sampleBrief({ date: '2026-10-23' }), engine: 'claude-haiku-5-5', summarizer: { engine: 'claude-haiku-5-5', ok: true, input_tokens: 12257, output_tokens: 7188 } };
  const bad = { ...sampleBrief({ date: '2026-10-22' }), engine: 'rules', summarizer: { engine: 'rules', ok: false, error: 'rate limit for your organization (…)' } };
  saveBrief(cfg.dataDir, ok);
  saveBrief(cfg.dataDir, bad);
  buildSite(cfg, { log: () => {} });
  const day = readFileSync(join(cfg.siteDir, 'b', '2026-10-23.html'), 'utf8');
  assert.ok(!/claude|haiku|12257|토큰/i.test(day), '날짜 아래·수집 상태에 모델 이름·사용량 없음');
  assert.match(day, /<p class="meta">\d\d:\d\d KST 생성<\/p>/);
  assert.match(day, /요약: 자동 요약/);
  const failed = readFileSync(join(cfg.siteDir, 'b', '2026-10-22.html'), 'utf8');
  assert.match(failed, /요약: 규칙 기반 \(자동 요약 실패\)/);
  assert.ok(!failed.includes('organization'), '오류 문구는 웹에 싣지 않음');
  for (const f of ['index.html', 'archive.html', 'cves.html', 'search.html', 'b/2026-10-23.html']) {
    const html = readFileSync(join(cfg.siteDir, f), 'utf8');
    const csp = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html)?.[1];
    assert.ok(csp, `${f}: CSP 없음`);
    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /object-src 'none'/);
    // 인라인 스크립트마다 CSP 에 그 해시가 있어야 실행된다(바꾸면 함께 바뀌는지)
    for (const [, body] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
      const hash = createHash('sha256').update(body).digest('base64');
      assert.ok(csp.includes(`'sha256-${hash}'`), `${f}: 인라인 스크립트 해시가 CSP 에 없음`);
    }
    assert.ok(!/ on\w+="/i.test(html), `${f}: 인라인 이벤트 처리기는 CSP 에 막힘`);
    assert.ok(!/ style="/i.test(html), `${f}: style 속성은 CSP(style-src 'self')에 막힘`);
  }
  rmSync(dir, { recursive: true, force: true });
});

test('웹·Markdown: 표시 색·순서, 원문 제목, KISA 표기는 메일과 같다 / 흐린 글자 대비·제목 자간·휴대폰 머리글', () => {
  const { dir, cfg } = workspace();
  const b = sampleBrief({ date: '2026-10-23' });
  b.news.domestic[0] = { ...b.news.domestic[0], lang: 'ko', title: '원래 국내 제목', title_ko: '다듬은 국내 제목' };
  b.news.international[0] = { ...b.news.international[0], lang: 'en', title: 'Original English Title', title_ko: '번역한 제목' };
  saveBrief(cfg.dataDir, b);
  buildSite(cfg, { log: () => {} });
  const day = readFileSync(join(cfg.siteDir, 'b', '2026-10-23.html'), 'utf8');
  assert.ok(day.includes('다듬은 국내 제목') && !day.includes('원래 국내 제목'), '국내 기사 제목은 한 번만');
  assert.ok(day.includes('Original English Title'), '번역한 해외 기사는 원문 제목도');
  const md = renderMarkdown(b);
  assert.ok(!md.includes('원제: 원래 국내 제목') && md.includes('원제: Original English Title'), 'Markdown 도 같은 규칙');
  // 악용 카드 표시: KEV 맨 앞·CVSS 7 이상 주황·EPSS 맨 뒤(메일과 같은 순서·색)
  const g = /class="vuln exploited"[\s\S]*?<span class="badges">([\s\S]*?)<\/span><\/div>/.exec(day)[1];
  const badges = [...g.matchAll(/<span class="badge(?: (\w+))?">([^<]+)<\/span>/g)].map((m) => [m[2], m[1] || '']);
  assert.deepEqual(badges, [['KEV', 'hot'], ['CVSS 8.6', 'warn'], ['기한 2026-11-10', 'warn'], ['EPSS 0.8%', '']]);
  assert.match(md, /- KEV · CVSS 8\.6 · 기한 2026-11-10 · EPSS 0\.8%/);
  // KISA: 보안공지 출처는 되풀이하지 않고 날짜는 MM.DD, 경보단계 등만 작은 표시
  assert.ok(!day.includes('KISA 보안공지 ·'));
  assert.match(day, /<\/a> <span class="by">10\.23<\/span><\/li>/);
  assert.match(day, /<span class="badge note">경보단계<\/span> <span class="by">10\.22<\/span>/);
  const css = readFileSync(join(cfg.siteDir, 'assets', 'site.css'), 'utf8');
  assert.match(css, /--faint: #667085;/, '흐린 글자도 흰 바탕 대비 4.5:1 이상');
  assert.ok(!/\.kicker \{[^}]*letter-spacing/.test(css), '제목 자간 없음(영문 약어가 떨어져 보임)');
  assert.match(css, /@media \(max-width: 759px\) \{ \.top \{ position: static; \} \}/, '휴대폰에서 머리글이 이동한 제목을 가리지 않게');
  rmSync(dir, { recursive: true, force: true });
});
