// 보고서 한 장 인포그래픽: 그림용 글 정리, HTML(이스케이프·외부 주소 없음·CSP), 브라우저 찾기,
// 그림 찍기(가짜 브라우저로 실패·권한 낮춰 다시 뜬 경우·시간 초과), Windows 에서는 실제 Edge 로 한 번 그려 본다.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PAGE, findBrowser, finishedPng, infographicHtml, screenshot, sheetOf } from '../src/monitor/report/infographic.mjs';
import { buildModel, infographicOf } from '../src/monitor/report/model.mjs';
import { REPORT_SCHEMA, WRITE_SYSTEM } from '../src/monitor/report/research.mjs';

const RAW = {
  title: '가나다전지 협력사 랜섬웨어 감염 [1]',
  headline: '협력사가 랜섬웨어에 감염돼 생산이 멈췄습니다[2]. 우리도 원격 접속 경로를 점검해야 합니다.',
  risk: { level: '긴급', reason: '같은 협력사' },
  summary: ['요약'],
  overview: { who: '가나다전지 협력사입니다. 공격 조직은 모릅니다.', when: '2026-12-07', where: '', what: '랜섬웨어 감염', how: '원격 접속 계정 탈취(추정)', why: '' },
  timeline: [
    { date: '2026-12-05 03:10', event: '원격 접속 계정이 탈취됐습니다. 그 뒤 내부로 퍼졌습니다.', sources: [1] },
    { date: '2026-12-07', event: '생산 라인이 멈췄습니다.', sources: [1] },
    { date: '2026-12-08 09:00', event: '출발 기사가 게재됐습니다.', sources: [1] },
  ],
  analysis: [],
  relevance: { level: '높음', points: ['같은 협력사와 원격 접속을 씁니다. 감염이 넘어올 수 있습니다.', '부품 공급이 늦어질 수 있습니다.'] },
  actions: [
    { term: '즉시', title: '협력사 원격 접속 계정 차단', detail: '', owner: '보안관제' },
    { term: '즉시', title: '<b>탐지 규칙</b> 추가 & 점검', detail: '', owner: '' },
    { term: '즉시', title: '임직원 공지', detail: '', owner: '정보보호팀' },
    { term: '즉시', title: '백업 확인', detail: '', owner: 'IT 운영' },
    { term: '중장기', title: '협력사 보안 평가 강화', detail: '', owner: '정보보호팀' },
  ],
  checklist: [],
  unknowns: ['처음 침입한 경로'],
};
const META = { createdAt: Date.parse('2026-12-09T01:00:00Z'), article: { title: '가나다전지 협력사 랜섬웨어', outlet: '가상일보', url: 'https://news.example.com/1', published: Date.parse('2026-12-08T23:00:00Z') }, rule: '동종업계 보안 이슈', level: 'urgent', modelName: 'Claude Opus 5.5', searches: 6, fetches: 4 };
const SOURCES = [{ n: 1, title: '출발', outlet: '가상일보', date: '2026-12-09', url: 'https://news.example.com/1' }];
const model = (raw = RAW) => buildModel(raw, { sources: SOURCES, meta: META });

test('작성 형식: 그림용 짧은 글 칸(infographic)이 맨 뒤에 있고, 지시문이 길이·출처 번호 없음·새 사실 금지를 알린다', () => {
  const keys = Object.keys(REPORT_SCHEMA.properties);
  assert.equal(keys.at(-1), 'infographic', '본문을 다 쓴 뒤 줄여 쓰게 맨 뒤');
  assert.deepEqual(Object.keys(REPORT_SCHEMA.properties.infographic.properties), ['figures', 'facts', 'flow', 'impact', 'open']);
  assert.deepEqual(Object.keys(REPORT_SCHEMA.properties.infographic.properties.facts.properties), ['who', 'when', 'where', 'what', 'how', 'why']);
  assert.match(WRITE_SYSTEM, /infographic: .*새 사실은 더하지 않으며, 출처 번호는 붙이지 않습니다/);
  assert.match(WRITE_SYSTEM, /figures: .*확인한 출처에 있는 수치만/);
  assert.match(WRITE_SYSTEM, /보고서 글에 작성 방법이나 도구\(AI·Claude·모델 이름/, '보고서 글에 작성 도구를 적지 않게(1.4.0)');
});

test('그림에 작성 도구(Claude·모델 이름)를 적지 않는다(1.4.0) — 머리 정보에 모델 이름이 있어도', () => {
  const html = infographicHtml(model(), { fonts: false });
  assert.ok(!/Claude|Opus|조사·작성/.test(html), html.match(/<footer>[\s\S]*?<\/footer>/)?.[0]);
  assert.ok(html.includes('근거와 출처 번호는 함께 만든 Word·PowerPoint·HTML 보고서에 있습니다.'));
});

test('그림용 글 정리: 출처 번호·한자 제거, 수치는 숫자가 든 것만 4개까지, 흐름 5단계·영향 3개·확인 안 된 점 2개', () => {
  const g = infographicOf({
    figures: [{ value: '606만 명[3]', label: '유출 회원' }, { value: '많음', label: '숫자 없음' }, { value: '1', label: '' }, ...Array.from({ length: 5 }, (_, i) => ({ value: `${i}건`, label: `항목${i}` }))],
    facts: { who: '공격자 [1][2]', when: '12-07', where: '', what: '유출 漢字', how: 'x'.repeat(90), why: '' },
    flow: Array.from({ length: 7 }, (_, i) => ({ date: `12-0${i}`, text: i === 2 ? '' : `단계 ${i} [4]` })),
    impact: ['영향 하나 [1]', '영향 하나', '영향 둘', '영향 셋', '영향 넷'],
    open: ['하나', '둘', '셋'],
  });
  assert.deepEqual(g.figures.map((f) => f.value), ['606만 명', '0건', '1건', '2건']);
  assert.equal(g.facts.who, '공격자');
  assert.equal(g.facts.what, '유출', '한자는 지운다');
  assert.ok([...g.facts.how].length <= 40 && g.facts.how.endsWith('…'));
  assert.deepEqual(g.flow.map((s) => s.text), ['단계 0', '단계 1', '단계 3', '단계 4', '단계 5']);
  assert.deepEqual(g.impact, ['영향 하나', '영향 둘', '영향 셋'], '같은 글은 한 번');
  assert.deepEqual(g.open, ['하나', '둘']);
  assert.deepEqual(infographicOf(undefined), { figures: [], facts: { who: '', when: '', where: '', what: '', how: '', why: '' }, flow: [], impact: [], open: [] });
});

test('그림 내용: 그림용 글을 먼저, 없는 칸(옛 보고서)은 본문에서 첫 문장으로 줄이고 출발 기사 줄은 흐름에서 뺀다, 대응은 시기별 3개 + 나머지 수', () => {
  const old = sheetOf(model());
  assert.deepEqual(old.figures, []);
  assert.equal(old.facts[0].text, '가나다전지 협력사입니다.', '누가: 첫 문장');
  assert.equal(old.facts[2].text, '', '모르는 칸은 비움(그림에서 확인되지 않음)');
  assert.deepEqual(old.flow, [{ date: '12-05 03:10', text: '원격 접속 계정이 탈취됐습니다.' }, { date: '12-07', text: '생산 라인이 멈췄습니다.' }]);
  assert.deepEqual(old.impact, ['같은 협력사와 원격 접속을 씁니다.', '부품 공급이 늦어질 수 있습니다.']);
  assert.deepEqual(old.open, ['처음 침입한 경로']);
  assert.deepEqual(old.actions.map((a) => [a.term, a.items.length, a.more]), [['즉시', 3, 1], ['단기', 0, 0], ['중장기', 1, 0]]);
  const own = sheetOf(model({ ...RAW, infographic: { figures: [{ value: '3개 공장', label: '멈춘 공장' }], facts: { who: '협력사', when: '', where: '', what: '', how: '', why: '' }, flow: [{ date: '12-07', text: '감염' }], impact: ['원격 접속 경로 공유'], open: [] } }));
  assert.deepEqual(own.figures, [{ value: '3개 공장', label: '멈춘 공장' }]);
  assert.equal(own.facts[0].text, '협력사');
  assert.equal(own.facts[1].text, '2026-12-07', '그림용 글이 빈 칸은 본문에서');
  assert.deepEqual(own.flow, [{ date: '12-07', text: '감염' }]);
  assert.deepEqual(own.impact, ['원격 접속 경로 공유']);
  assert.deepEqual(own.open, ['처음 침입한 경로'], '그림용 글이 비면 본문의 확인되지 않은 내용');
});

test('인포그래픽 HTML: 글은 이스케이프, 외부 주소·외부 스크립트 없음, 맞춤 스크립트는 CSP 해시로만, 제목의 출처 번호는 뺌, 회사 양식이면 회사 색·로고', () => {
  const html = infographicHtml(model(), { fonts: false });
  assert.ok(html.includes('<h1 class="clamp3">가나다전지 협력사 랜섬웨어 감염</h1>'), '제목의 [1] 은 뺀다');
  assert.ok(html.includes('생산이 멈췄습니다. 우리도'), '머리글의 [2] 도 뺀다');
  assert.ok(html.includes('&lt;b&gt;탐지 규칙&lt;/b&gt; 추가 &amp; 점검'), '대응 제목 이스케이프');
  assert.ok(!html.includes('<b>탐지'));
  assert.ok(html.includes('외 1건은 보고서 참고'));
  assert.ok(html.includes('동종업계 보안 이슈 · 모니터 긴급 알림'));
  assert.ok(html.includes('2026-12-09 10:00 작성'));
  assert.ok(html.includes('가상일보, 2026-12-09'), '출발 기사 매체·날짜(한국 시각)');
  assert.ok(!/(?:src|href)\s*=\s*["']?(?:https?:|\/\/|file:)/i.test(html) && !/url\(\s*["']?(?:https?:|\/\/|file:)/i.test(html), '외부 주소를 읽지 않는다');
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.equal(scripts.length, 1);
  const hash = createHash('sha256').update(scripts[0]).digest('base64');
  const csp = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
  assert.ok(csp.includes(`script-src 'sha256-${hash}'`) && csp.includes("default-src 'none'") && csp.includes('font-src data:') && csp.includes('img-src data:'), csp);
  assert.ok(html.includes('#223947') && !html.includes('#004098'), '기본은 보고서 남색');
  assert.ok(!html.includes('<img'), '로고가 없으면 그림 태그 없음');
  const company = infographicHtml(model(), { fonts: false, company: true, logo: { data: Buffer.from('PNGDATA') } });
  assert.ok(company.includes('#004098') && company.includes('#008CD6'), '회사 양식 색');
  assert.ok(company.includes(`<img src="data:image/png;base64,${Buffer.from('PNGDATA').toString('base64')}" alt="">`));
  // 글꼴은 데이터 주소로 넣는다(파일이 있을 때)
  const withFonts = infographicHtml(model());
  assert.ok(/@font-face\{font-family:'IBM Plex Sans KR';font-weight:700;[^}]*url\(data:font\/woff2;base64,/.test(withFonts));
});

test('그림을 찍을 브라우저 찾기: Edge(32·64비트·사용자 설치) 먼저, 없으면 Chrome, 둘 다 없으면 빈 값', () => {
  const env = { 'ProgramFiles(x86)': 'C:\\PF86', ProgramFiles: 'C:\\PF', LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' };
  const has = (...ps) => (p) => ps.includes(p);
  assert.equal(findBrowser(env, has(join('C:\\PF', 'Microsoft', 'Edge', 'Application', 'msedge.exe'), join('C:\\PF', 'Google', 'Chrome', 'Application', 'chrome.exe'))), join('C:\\PF', 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
  assert.equal(findBrowser(env, has(join('C:\\PF', 'Google', 'Chrome', 'Application', 'chrome.exe'))), join('C:\\PF', 'Google', 'Chrome', 'Application', 'chrome.exe'));
  assert.equal(findBrowser(env, () => false), '');
  assert.equal(findBrowser({}, () => true), '', '환경 변수가 없으면 찾지 않는다');
});

// ---- 가짜 브라우저로 그림 찍기

const W = 4;
const H = 6;
function png(w = W * 2, h = H * 2) {
  const ihdr = Buffer.alloc(25);
  ihdr.writeUInt32BE(13, 0);
  ihdr.write('IHDR', 4, 'latin1');
  ihdr.writeUInt32BE(w, 8);
  ihdr.writeUInt32BE(h, 12);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), ihdr, Buffer.alloc(30), Buffer.from('0000000049454e44ae426082', 'hex')]);
}

/** 가짜 브라우저: 인자에서 --screenshot 경로를 읽어 delay 뒤 PNG 를 쓰고(write=false 면 안 씀), exitAfter 뒤 끝난다 */
function fakeBrowser({ write = true, image = png(), delay = 20, exitAfter = 10, code = 0, throwCode = '' } = {}) {
  const runs = [];
  const fn = (exe, args, opts) => {
    if (throwCode) throw Object.assign(new Error(`spawn ${throwCode}`), { code: throwCode });
    const out = args.find((a) => a.startsWith('--screenshot=')).slice('--screenshot='.length);
    const child = new EventEmitter();
    child.killed = false;
    child.kill = () => {
      child.killed = true;
      setTimeout(() => child.emit('exit', 1), 1);
    };
    runs.push({ exe, args, opts, child, out });
    if (write) setTimeout(() => writeFileSync(out, image), delay);
    if (exitAfter >= 0) setTimeout(() => !child.killed && child.emit('exit', code), exitAfter);
    return child;
  };
  return { fn, runs };
}

const shot = (o) => screenshot('<p>x</p>', { browser: 'C:\\edge\\msedge.exe', width: W, height: H, scale: 2, pollMs: 5, ...o });

test('그림 찍기: 화면 없는 브라우저·임시 프로필·정해진 크기, 먼저 끝나도(권한 낮춰 다시 뜬 경우) 그림이 다 써질 때까지 기다리고, 작업 폴더는 지운다', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'sb-ig-'));
  try {
    const b = fakeBrowser({ delay: 60, exitAfter: 5 }); // 처음 프로세스는 바로 끝나고 그림은 뒤에 생김
    const out = await shot({ spawnFn: b.fn, tmp });
    assert.ok(out.equals(png()));
    const { args, opts } = b.runs[0];
    for (const a of ['--headless', '--no-first-run', '--do-not-de-elevate', `--window-size=${W},${H}`, '--force-device-scale-factor=2', '--hide-scrollbars']) assert.ok(args.includes(a), a);
    assert.ok(args.some((a) => a.startsWith('--user-data-dir=') && a.includes('news-monitor-ig-')), '임시 프로필');
    assert.ok(args.at(-1).startsWith('file:///') && args.at(-1).endsWith('/infographic.html'));
    for (const bad of ['--remote-debugging-port', '--remote-debugging-pipe', '--disable-extensions', '--no-sandbox']) assert.ok(!args.some((a) => a.startsWith(bad)), `${bad} 는 쓰지 않는다`);
    assert.equal(opts.windowsHide, true);
    assert.deepEqual(readdirSync(tmp), [], '작업 폴더를 지운다');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('그림 찍기 실패: 실행이 막힘(EPERM)·0 아닌 종료·크기 다름·시간 초과·취소·브라우저 없음은 알맞은 오류, 오래 걸리면 브라우저를 끝낸다', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'sb-ig-'));
  try {
    await assert.rejects(shot({ spawnFn: fakeBrowser({ throwCode: 'EPERM' }).fn, tmp }), (e) => e.code === 'image-blocked' && /EPERM/.test(e.message) && /보안 프로그램/.test(e.hint));
    await assert.rejects(shot({ spawnFn: fakeBrowser({ write: false, code: 1 }).fn, tmp }), (e) => e.code === 'image-failed' && /종료 코드 1/.test(e.message));
    await assert.rejects(shot({ spawnFn: fakeBrowser({ write: false, code: 0 }).fn, tmp, afterExitMs: 60 }), (e) => e.code === 'image-failed' && /남기지 않고/.test(e.message), '0 으로 끝나고 그림도 다시 뜬 브라우저도 없으면 오래 기다리지 않는다');
    await assert.rejects(shot({ spawnFn: fakeBrowser({ image: png(100, 100) }).fn, tmp }), (e) => e.code === 'image-size');
    const hang = fakeBrowser({ write: false, exitAfter: -1 });
    await assert.rejects(shot({ spawnFn: hang.fn, tmp, timeoutMs: 80 }), (e) => e.code === 'image-timeout');
    assert.equal(hang.runs[0].child.killed, true, '멈춘 브라우저는 끝낸다');
    const ctrl = new AbortController();
    const slow = fakeBrowser({ write: false, exitAfter: -1 });
    const p = shot({ spawnFn: slow.fn, tmp, signal: ctrl.signal });
    setTimeout(() => ctrl.abort(), 30);
    await assert.rejects(p, (e) => e.code === 'canceled');
    assert.equal(slow.runs[0].child.killed, true);
    await assert.rejects(screenshot('<p>x</p>', { browser: '', tmp }), (e) => e.code === 'no-browser');
    // 다 써지지 않은 PNG(끝 표시 없음)는 아직 기다린다
    const part = join(tmp, 'part.png');
    writeFileSync(part, png().subarray(0, 40));
    assert.equal(finishedPng(part), null);
    writeFileSync(part, png());
    assert.ok(finishedPng(part));
    rmSync(part);
    assert.deepEqual(readdirSync(tmp), [], '실패해도 작업 폴더를 지운다');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('실제 Edge 로 그리기(Windows): A4 세로 한 장 1920×2716 PNG', { skip: process.platform !== 'win32' || !findBrowser() ? '이 PC 에 Edge·Chrome 이 없음(Windows 전용 시험)' : false }, async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'sb-ig-'));
  try {
    const out = await screenshot(infographicHtml(model()), { tmp });
    assert.equal(out.readUInt32BE(16), PAGE.width * PAGE.scale);
    assert.equal(out.readUInt32BE(20), PAGE.height * PAGE.scale);
    assert.ok(out.length > 50000, `글과 그림이 있는 크기: ${out.length}`);
    assert.ok(finishedPng(join(tmp, '..', 'no-such.png')) === null);
  } finally {
    rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
});
