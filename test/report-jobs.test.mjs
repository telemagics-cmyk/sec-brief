// 보고서 일감·키 보관·화면 서버: 가짜 조사(research)·가짜 암호화·가짜 탐색기로 흐름을 본다(실제 API·PowerShell 은 쓰지 않음,
// Windows 에서는 실제 DPAPI 왕복도 한 번 본다).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { test } from 'node:test';
import { TEMPLATE_FILE, createReportJobs, durationText, safeFileName, stagesText } from '../src/monitor/report/jobs.mjs';
import { PS_SCRIPTS, dpapi, keyStore, launchError, validKey } from '../src/monitor/report/keystore.mjs';
import { buildModel } from '../src/monitor/report/model.mjs';
import { buildPptx } from '../src/monitor/report/pptx.mjs';
import { ReportError } from '../src/monitor/report/research.mjs';
import { exportTemplate, parseTemplate } from '../src/monitor/report/template.mjs';
import { unzip } from '../src/monitor/report/zip.mjs';
import { DEFAULT_SETTINGS, validateSettings } from '../src/monitor/rules.mjs';
import { startServer } from '../src/monitor/server.mjs';

const KEY = `sk-ant-api03-${'Ab1_'.repeat(20)}xyZ9`;
/** 시험용 암호화: 뒤집어 base64(실제 키가 파일에 그대로 남지 않는지만 본다) */
const fakeCrypto = {
  protect: async (s) => Buffer.from([...s].reverse().join('')).toString('base64'),
  unprotect: async (b) => [...Buffer.from(b, 'base64').toString()].reverse().join(''),
};

function alert(id, over = {}) {
  return {
    id,
    rule: 'peers',
    ruleName: '동종업계 보안 이슈',
    level: 'high',
    matched: ['가나다전지', '랜섬웨어'],
    title: `가나다전지 랜섬웨어 감염 ${id}`,
    url: `https://news.example.com/${id}`,
    outlet: '보안뉴스',
    lang: 'ko',
    snippet: '',
    published: Date.parse('2026-12-07T01:00:00Z'),
    others: [],
    ...over,
  };
}

const RAW = {
  title: '가나다전지 랜섬웨어: <대응> & "점검"',
  headline: '동종업계 제조사가 랜섬웨어에 감염됐습니다.',
  risk: { level: '높음', reason: '같은 VPN 장비' },
  summary: ['요점 하나 [1]'],
  overview: { who: '가나다전지', when: '2026-12-06', where: '', what: '랜섬웨어', how: '', why: '' },
  timeline: [{ date: '2026-12-06', event: '감염', sources: [1] }],
  analysis: [{ heading: '수법', points: [{ text: 'VPN 취약점 추정', sources: [1], confirmed: false }] }],
  relevance: { level: '중간', points: ['같은 장비'] },
  actions: [{ term: '즉시', title: '패치 확인', detail: 'VPN 버전 확인', owner: '' }],
  checklist: ['패치했는가'],
  unknowns: [],
};

function fakeResearch({ gate } = {}) {
  const calls = [];
  const fn = async (a, o) => {
    calls.push({ alert: a, o });
    o.onProgress({ stage: 'research', searches: 2, fetches: 1, detail: '검색: 가나다전지' });
    if (gate) await gate(o.signal, a);
    if (o.signal.aborted) throw new ReportError('취소했습니다', 'canceled');
    return {
      report: RAW,
      notes: '## 사건 요약\n감염 [1]\n확인 못 한 주소 https://unverified.example.net/a?b=1). 공유 폴더 \\\\files\\share 와 search-ms:query=x\n## 출처\n[1] 출발 | 보안뉴스 | 2026-12-07 | ' + a.url,
      sources: [{ n: 1, title: a.title, outlet: a.outlet, date: '2026-12-07', url: a.url }],
      unverified: [4],
      stats: { related: 2, relatedFailed: 0, searches: 2, fetches: 1, resumes: 0, costUsd: 0.734, model: o.model, modelName: 'Claude Opus 5.5', servedBy: 'claude-opus-4-8' },
    };
  };
  return { fn, calls };
}

const waitFor = async (cond, ms = 5000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('기다리다 시간 초과');
    await new Promise((r) => setTimeout(r, 10));
  }
};

function setup({ research, env = {}, profile = false, alerts = [alert('a1')], settingsOver = {}, log = () => {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'sb-rep-'));
  const keystore = keyStore(dir, { crypto: fakeCrypto });
  const settings = validateSettings({ ...structuredClone(DEFAULT_SETTINGS), report: { model: 'claude-sonnet-5-5', org: '우리 조직: XYZ 제조', author: '정보보호팀' }, ...settingsOver });
  const opened = [];
  const clients = [];
  class FakeAnthropic {
    constructor(o) {
      clients.push(o);
    }
  }
  const jobs = createReportJobs({
    dir,
    getSettings: () => settings,
    findAlert: (id) => alerts.find((a) => a.id === id),
    keystore,
    env,
    profileExists: () => profile,
    loadSdk: async () => ({ default: FakeAnthropic }),
    research: research.fn,
    open: (target, opts = {}) => (opened.push([target, Boolean(opts.select)]), true),
    log,
    throttleMs: 5,
  });
  return { dir, keystore, jobs, opened, clients, settings, alerts };
}

test('키 보관: 키 모양 검사, 파일에는 암호화된 값과 끝 4자리만, 풀기·지우기', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-key-'));
  try {
    const ks = keyStore(dir, { crypto: fakeCrypto });
    assert.deepEqual(ks.info(), { stored: false });
    assert.equal(await ks.load(), null);
    for (const bad of ['', 'abc', 'sk-ant-짧음', `sk-ant-${'a'.repeat(10)}`, `${KEY} `.repeat(2), `sk-ant-${'a'.repeat(301)}`, 'sk-ant-api03-<script>aaaaaaaaaaaaaaaa']) {
      await assert.rejects(ks.save(bad), (e) => e.code === 'invalid', JSON.stringify(bad));
    }
    assert.ok(validKey(KEY));
    const info = await ks.save(`  ${KEY}\n`);
    assert.equal(info.hint, KEY.slice(-4));
    const file = readFileSync(join(dir, 'api-key.json'), 'utf8');
    assert.ok(!file.includes(KEY) && !file.includes(KEY.slice(7, 30)), '파일에 키가 그대로 없다');
    assert.deepEqual(Object.keys(JSON.parse(file)).sort(), ['blob', 'hint', 'savedAt', 'version']);
    assert.equal(ks.info().stored, true);
    assert.equal(await ks.load(), KEY);
    ks.remove();
    assert.equal(ks.info().stored, false);
    // Windows 가 아니면 DPAPI 로는 저장하지 않는다(환경 변수 안내)
    await assert.rejects(keyStore(dir, { platform: 'linux' }).save(KEY), (e) => e.code === 'platform');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// 보안 프로그램이 PowerShell 의 DPAPI 암호화 실행을 막는 PC 가 있다(실행 단계에서 spawn EPERM).
// 그런 PC 에서는 실제 DPAPI 시험을 할 수 없으니 까닭을 밝히고 건너뛴다(막힌 경우의 안내는 아래 시험이 본다).
const BLOCKED_SKIP = '이 PC 의 보안 프로그램이 PowerShell DPAPI 암호화 실행을 막아 실제 DPAPI 시험을 건너뜀';

test('키 보관: 보안 프로그램이 PowerShell 실행을 막으면(spawn EPERM) 원인과 할 일을 알린다(화면 서버·보고서 일감까지)', async () => {
  const eperm = Object.assign(new Error('spawn EPERM'), { code: 'EPERM', syscall: 'spawn' });
  for (const code of ['EPERM', 'EACCES']) {
    const e = launchError(Object.assign(new Error(`spawn ${code}`), { code }));
    assert.equal(e.code, 'blocked');
    assert.match(e.message, /보안 프로그램/);
    assert.match(e.hint, /ANTHROPIC_API_KEY/);
  }
  const other = Object.assign(new Error('spawn powershell.exe ENOENT'), { code: 'ENOENT' });
  assert.equal(launchError(other), other, '다른 오류는 그대로');
  // 저장(암호화)이 막힌 PC: 화면에는 원인과 할 일
  const dir = mkdtempSync(join(tmpdir(), 'sb-blocked-'));
  const blockedProtect = { protect: async () => Promise.reject(launchError(eperm)), unprotect: fakeCrypto.unprotect };
  const ks = keyStore(dir, { crypto: blockedProtect });
  await assert.rejects(ks.save(KEY), (e) => e.code === 'blocked');
  const monitor = { state: { alerts: [], sources: [], lastCheck: 0 }, running: false, check: async () => {}, markRead: () => {} };
  const s = validateSettings(structuredClone(DEFAULT_SETTINGS));
  const srv = await startServer({ monitor, dir, cfg: {}, getSettings: () => s, setSettings: () => {}, schedule: () => ({ nextCheck: 0 }), reports: null, keystore: ks, port: 0 });
  try {
    const r = await raw(srv.port, { method: 'POST', path: '/api/api-key', headers: { 'content-type': 'application/json', 'x-monitor-token': srv.token }, body: JSON.stringify({ key: KEY }) });
    assert.equal(r.status, 400);
    const body = JSON.parse(r.body);
    assert.equal(body.error, 'blocked');
    assert.match(body.message, /보안 프로그램.*ANTHROPIC_API_KEY/);
    assert.ok(!r.body.includes(KEY.slice(0, 20)), '응답에 키가 없다');
  } finally {
    srv.server.close();
    rmSync(dir, { recursive: true, force: true });
  }
  // 저장된 키를 푸는 쪽이 막힌 PC: 보고서 일감의 오류에도 할 일이 보인다
  const research = fakeResearch();
  const t = setup({ research });
  try {
    await t.keystore.save(KEY);
    t.keystore.load = async () => Promise.reject(launchError(eperm));
    t.jobs.start('a1');
    await waitFor(() => t.jobs.view().jobs[0]?.status === 'error');
    const job = t.jobs.view().jobs[0];
    assert.equal(job.errorCode, 'blocked');
    assert.match(job.error, /보안 프로그램.*ANTHROPIC_API_KEY/);
    assert.equal(research.calls.length, 0, '키를 못 풀면 Claude 를 부르지 않는다');
  } finally {
    rmSync(t.dir, { recursive: true, force: true });
  }
});

test('키 보관(Windows 실제 DPAPI): 저장한 것을 같은 사용자가 풀 수 있다', { skip: process.platform !== 'win32' }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-dpapi-'));
  try {
    const ks = keyStore(dir);
    await ks.save(KEY);
    const blob = JSON.parse(readFileSync(join(dir, 'api-key.json'), 'utf8')).blob;
    assert.ok(blob.length > 100 && !blob.includes('sk-ant'));
    assert.equal(await ks.load(), KEY);
    // 풀 수 없는 값은 PowerShell 이 켜진 뒤 DPAPI 가 거절해야 한다(실행이 막힌 것과 구별)
    const bad = await dpapi.unprotect(Buffer.from('not a dpapi blob').toString('base64')).then(() => null, (e) => e);
    if (bad?.code === 'blocked') throw bad;
    assert.ok(bad && /DPAPI/.test(bad.message), String(bad?.message));
  } catch (e) {
    if (e.code === 'blocked') return t.skip(BLOCKED_SKIP);
    throw e;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('키 보관(Windows): PowerShell 기록(Transcription)이 켜져 있어도 키는 기록 파일에 남지 않는다', { skip: process.platform !== 'win32' }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-dpapi-t-'));
  const runPs = (script, input) =>
    new Promise((done, fail) => {
      let c;
      try {
        c = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      } catch (err) {
        fail(launchError(err));
        return;
      }
      let out = '';
      c.on('error', (err) => fail(launchError(err)));
      c.stdin.on('error', () => {});
      c.stdout.on('data', (d) => (out += d));
      c.on('close', (code) => done({ code, out: out.trim() }));
      c.stdin.end(input);
    });
  try {
    // 그룹 정책의 '기록 켜기' 대신 같은 세션에서 Start-Transcript 로 흉내 낸다
    const steps = [['protect', PS_SCRIPTS.protect, () => KEY], ['unprotect', PS_SCRIPTS.unprotect, () => dpapi.protect(KEY)]];
    for (const [name, script, inputOf] of steps) {
      const tpath = join(dir, `${name}.txt`);
      let r;
      try {
        r = await runPs(`Start-Transcript -Path '${tpath}' | Out-Null; ${script}; Stop-Transcript | Out-Null`, await inputOf());
      } catch (e) {
        if (e.code === 'blocked') return t.skip(BLOCKED_SKIP);
        throw e;
      }
      assert.equal(r.code, 0, name);
      if (name === 'unprotect') assert.equal(r.out, KEY);
      const text = readFileSync(tpath, 'utf8');
      assert.ok(text.length > 100, `${name}: 기록 파일이 만들어져야 시험이 뜻이 있다`);
      assert.ok(!text.includes(KEY) && !text.includes(KEY.slice(14, 40)), `${name}: 기록 파일에 키가 남음`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('보고서 일감: 키가 없으면 시작 안 함, 만들면 Word·PowerPoint·메모·내용과 목록, 파일 열기는 목록에 있는 것만', async () => {
  const research = fakeResearch();
  const t = setup({ research });
  try {
    assert.equal(t.jobs.view().credential.source, 'none');
    assert.throws(() => t.jobs.start('a1'), (e) => e.code === 'no-key');
    assert.throws(() => t.jobs.start('없는-알림'), (e) => e.code === 'not-found');
    await t.keystore.save(KEY);
    assert.deepEqual(t.jobs.view().credential, { source: 'stored', hint: KEY.slice(-4) });
    const { id } = t.jobs.start('a1');
    await waitFor(() => t.jobs.view().jobs[0].status === 'done');
    const v = t.jobs.view();
    const job = v.jobs.find((j) => j.id === id);
    assert.equal(job.costUsd, 0.734);
    assert.equal(t.clients[0].apiKey, KEY, '저장한 키로 클라이언트를 만든다');
    const call = research.calls[0];
    assert.equal(call.o.model, 'claude-sonnet-5-5', '설정의 모델');
    assert.equal(call.o.org, '우리 조직: XYZ 제조');
    assert.equal(v.reports.length, 1);
    const r = v.reports[0];
    assert.equal(r.alertId, 'a1');
    assert.equal(r.risk, '높음');
    assert.match(r.id, /^\d{4}-\d{2}-\d{2}_\d{4}_[0-9a-f]{8}$/);
    assert.match(r.modelName, /일부 Claude Opus 4\.8/, '대신 답한 모델을 밝힌다');
    const folder = join(t.jobs.root, r.id);
    const files = readdirSync(folder).sort();
    assert.deepEqual(files, [r.docx, r.pptx, 'report.json', '조사메모.txt'].sort());
    assert.ok(!/[<>:"/\\|?*]/.test(r.docx), `파일 이름에 쓸 수 없는 글자 없음: ${r.docx}`);
    const memo = readFileSync(join(folder, '조사메모.txt'), 'utf8');
    assert.match(memo, /확인하지 못해 보고서에서 뺀 출처 번호: \[4\]/);
    // 조사 메모는 글 파일: 확인한 출처 주소만 그대로, 나머지 주소·공유 폴더·위험한 형식은 눌러도 열리지 않게
    assert.ok(memo.includes('| https://news.example.com/a1'), '확인한 출처(출발 기사)는 그대로');
    assert.ok(memo.includes('hxxps://unverified.example.net/a?b=1). 공유'), '확인 못 한 주소는 hxxps, 뒤 문장부호는 그대로');
    assert.ok(!memo.includes('https://unverified.example.net'));
    assert.ok(memo.includes('[\\\\]files\\share'), '공유 폴더 경로');
    assert.ok(memo.includes('search-ms[:]query=x'), '위험한 형식');
    const saved = JSON.parse(readFileSync(join(folder, 'report.json'), 'utf8'));
    assert.deepEqual(saved.report, RAW);
    assert.ok(!JSON.stringify(saved).includes(KEY));
    assert.equal(JSON.parse(readFileSync(join(t.jobs.root, 'index.json'), 'utf8')).reports[0].id, r.id);
    // 열기
    assert.equal(t.jobs.open(r.id, 'docx'), true);
    assert.equal(t.jobs.open(r.id, 'folder'), true);
    assert.deepEqual(t.opened, [[join(folder, r.docx), false], [join(folder, r.docx), true]]);
    assert.throws(() => t.jobs.open(r.id, 'exe'), (e) => e.code === 'kind');
    assert.throws(() => t.jobs.open('..', 'docx'), (e) => e.code === 'not-found');
    assert.throws(() => t.jobs.open(`${r.id}/../..`, 'docx'), (e) => e.code === 'not-found');
    for (const [target] of t.opened) assert.ok(resolve(target).startsWith(resolve(t.jobs.root) + sep));
    // 다시 켜도(새 일감 관리자) 목록이 남아 있다
    const again = createReportJobs({ dir: t.dir, getSettings: () => t.settings, findAlert: () => null, keystore: t.keystore, env: {}, profileExists: () => false, research: research.fn, log: () => {} });
    assert.equal(again.view().reports[0].id, r.id);
  } finally {
    rmSync(t.dir, { recursive: true, force: true });
  }
});

/** 교차 점검까지 마친 조사 결과(가짜) */
function checkedResearch() {
  const base = fakeResearch();
  const fn = async (a, o) => {
    const out = await base.fn(a, o);
    o.onProgress({ stage: 'verify', searches: 1, fetches: 2, detail: '검색: 2차 공지' });
    return {
      ...out,
      report: { ...RAW, headline: '고친 핵심 한 줄' },
      draft: RAW,
      check: { status: 'done', verdict: '일부 고침', summary: '날짜를 원문대로 고쳤습니다.', fixes: [{ where: '경과 1', before: '12월 5일', after: '12월 6일', reason: '공지 원문', sources: [1] }], unverifiable: [], dropped: [], added: 0 },
      checkMemo: '## 점검 범위\n날짜\n## 고칠 곳\n- 경과 1: 12월 5일 → 12월 6일 https://unverified.example.net/c',
      stats: {
        ...out.stats,
        costUsd: 1.2,
        ms: 881000,
        stages: {
          related: { ms: 4000 },
          research: { ms: 192000, input: 30000, output: 4000, cacheRead: 20000, cacheWrite: 9000, turns: 2 },
          write: { ms: 65000, input: 12000, output: 6000, cacheRead: 0, cacheWrite: 0, firstTextMs: 20000 },
          verify: { ms: 540000, input: 90000, output: 30000, cacheRead: 60000, cacheWrite: 15000, turns: 1 },
          apply: { ms: 80000, input: 14000, output: 7000, cacheRead: 0, cacheWrite: 0, firstTextMs: 35000, stop: 'end_turn' },
        },
        check: { model: 'claude-sonnet-5-5', modelName: 'Claude Sonnet 5.5', effort: 'max', applyEffort: 'medium', searches: 1, fetches: 2, costUsd: 0.466, servedBy: '' },
      },
    };
  };
  return { fn, calls: base.calls };
}

const titleShape = (xml) => xml.match(/<p:sp><p:nvSpPr><p:cNvPr id="2" name="제목"\/>[\s\S]*?<\/p:sp>/)[0];

test('보고서 일감: 교차 점검 메모·결과를 남기고, 등록한 회사 양식(정리본)이 있으면 그 양식으로, 읽을 수 없으면 기본 모양으로', async () => {
  const logs = [];
  const t = setup({ research: checkedResearch(), alerts: [alert('a1'), alert('a2')], log: (s) => logs.push(s) });
  try {
    await t.keystore.save(KEY);
    // 시험용 양식(내장 모양 PPTX 를 양식으로 읽어 정리본으로 저장 — 회사 양식은 저장소에 두지 않는다)
    const sample = buildPptx(buildModel(RAW, { sources: [], meta: {} }), { now: 0 });
    const tpl = join(t.dir, ...TEMPLATE_FILE);
    mkdirSync(join(tpl, '..'), { recursive: true });
    writeFileSync(tpl, exportTemplate(parseTemplate(sample)));

    t.jobs.start('a1');
    await waitFor(() => t.jobs.view().jobs[0]?.status === 'done');
    const r = t.jobs.view().reports[0];
    assert.equal(r.check, '일부 고침', '목록에 점검 판정');
    const folder = join(t.jobs.root, r.id);
    assert.deepEqual(readdirSync(folder).sort(), [r.docx, r.pptx, 'report.json', '조사메모.txt', '교차점검메모.txt'].sort());
    const memo = readFileSync(join(folder, '교차점검메모.txt'), 'utf8');
    // 생각 수준은 실제로 쓴 값(사실 확인 최대·반영 보통), 걸린 시간은 점검 두 단계
    assert.ok(memo.includes('- 점검: Claude Sonnet 5.5 · 사실 확인 생각 수준 최대 · 반영 보통 · 웹 검색 1회 · 읽은 웹 페이지 2개 · 대략 비용 $0.47'), memo.slice(0, 400));
    assert.ok(memo.includes('- 걸린 시간: 사실 확인 9분 · 점검 반영 1분 20초\n'));
    assert.ok(memo.includes('- 결과: 일부 고침 — 고친 곳 1건'));
    assert.ok(memo.includes('hxxps://unverified.example.net/c') && !memo.includes('https://unverified.example.net/c'), '확인한 출처가 아닌 주소는 열리지 않게');
    const notes = readFileSync(join(folder, '조사메모.txt'), 'utf8');
    assert.ok(notes.includes('- 교차 점검: 일부 고침 — 고친 곳 1건 (기록은 교차점검메모.txt)'));
    assert.ok(notes.includes('- 걸린 시간: 관련 보도 4초 · 조사 3분 12초 · 작성 1분 5초 · 사실 확인 9분 · 점검 반영 1분 20초 · 모두 14분 41초\n'));
    assert.ok(logs.includes('  걸린 시간: 관련 보도 4초 · 조사 3분 12초 · 작성 1분 5초 · 사실 확인 9분 · 점검 반영 1분 20초 · 모두 14분 41초'), logs.join('\n'));
    const saved = JSON.parse(readFileSync(join(folder, 'report.json'), 'utf8'));
    assert.equal(saved.version, 2);
    assert.equal(saved.report.headline, '고친 핵심 한 줄');
    assert.deepEqual(saved.draft, RAW, '교차 점검 전 초안도 남긴다');
    assert.equal(saved.check.verdict, '일부 고침');
    assert.equal(saved.stats.stages.apply.output, 7000, '단계별 시간·토큰은 report.json 에 남는다');
    assert.equal(saved.stats.check.applyEffort, 'medium');
    assert.equal(t.jobs.view().checkMode, '사실 확인 생각 수준 최대, 반영 보통', '화면에 보일 점검 방식(지금 설정)');
    const docx = unzip(readFileSync(join(folder, r.docx)))['word/document.xml'].toString('utf8');
    assert.ok(docx.includes('Claude Sonnet 5.5 · 사실 확인 생각 수준 최대 · 반영 보통 · 고친 곳 1건'), 'Word 의 점검 요약에도 실제로 쓴 생각 수준');
    const pptx = unzip(readFileSync(join(folder, r.pptx)));
    const slide2 = pptx['ppt/slides/slide2.xml'].toString('utf8');
    assert.ok(titleShape(slide2).includes('typeface="+mj-ea"') && !titleShape(slide2).includes('<a:solidFill>'), '양식 모양: 본문 제목은 양식의 제목 글꼴·글자색');
    assert.ok(Object.keys(pptx).some((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n) && pptx[n].toString('utf8').includes('교차 점검 결과')));
    assert.deepEqual(logs.filter((l) => l.startsWith('!')), []);

    // 양식 파일이 망가지면 기록을 남기고 기본 모양으로 만든다(보고서는 만든다)
    writeFileSync(tpl, 'PK 망가진 양식');
    t.jobs.start('a2');
    await waitFor(() => t.jobs.view().jobs.filter((j) => j.status === 'done').length === 2);
    const r2 = t.jobs.view().reports[0];
    const slide2b = unzip(readFileSync(join(t.jobs.root, r2.id, r2.pptx)))['ppt/slides/slide2.xml'].toString('utf8');
    assert.ok(titleShape(slide2b).includes('typeface="+mn-ea"') && titleShape(slide2b).includes('<a:solidFill>'), '기본 모양');
    assert.ok(logs.some((l) => l.startsWith('! 등록한 보고서 양식을 읽지 못해 기본 모양으로 만듭니다')), logs.join('\n'));
  } finally {
    rmSync(t.dir, { recursive: true, force: true });
  }
});

test('보고서 일감: 한 번에 하나씩·같은 알림은 하나만·최대 5건, 취소(기다리는 것·진행 중인 것), 실패는 문구와 함께', async () => {
  const releases = [];
  const research = fakeResearch({
    gate: (signal) =>
      new Promise((res, rej) => {
        releases.push(res);
        signal.addEventListener('abort', () => rej(new ReportError('취소했습니다', 'canceled')));
      }),
  });
  const alerts = Array.from({ length: 7 }, (_, i) => alert(`a${i}`));
  const t = setup({ research, alerts, env: { ANTHROPIC_API_KEY: 'x' } });
  try {
    assert.equal(t.jobs.view().credential.source, 'env');
    const first = t.jobs.start('a0');
    assert.deepEqual(t.jobs.start('a0'), { id: first.id, existing: true }, '같은 알림은 진행 중인 일감');
    for (let i = 1; i < 5; i++) t.jobs.start(`a${i}`);
    assert.throws(() => t.jobs.start('a5'), (e) => e.code === 'busy');
    await waitFor(() => releases.length === 1);
    let v = t.jobs.view();
    assert.deepEqual(v.jobs.map((j) => j.status), ['running', 'queued', 'queued', 'queued', 'queued'], '한 번에 하나');
    assert.deepEqual(v.jobs.slice(1).map((j) => j.position), [1, 2, 3, 4]);
    assert.equal(v.jobs[0].searches, 2);
    assert.equal(v.jobs[0].detail, '검색: 가나다전지');
    assert.deepEqual(t.clients, [undefined], '환경 변수·로그인은 SDK 가 찾게 둔다(인자 없이 만듦)');
    assert.equal(t.jobs.cancel(v.jobs[2].id), true, '기다리는 일감 취소');
    assert.equal(t.jobs.cancel(v.jobs[0].id), true, '진행 중인 일감 취소');
    await waitFor(() => releases.length === 2);
    v = t.jobs.view();
    assert.deepEqual(v.jobs.map((j) => j.status), ['canceled', 'running', 'canceled', 'queued', 'queued']);
    assert.equal(v.jobs[0].error, '');
    releases[1]();
    await waitFor(() => releases.length === 3);
    assert.equal(t.jobs.view().jobs[1].status, 'done');
    t.jobs.stopAll();
    await waitFor(() => t.jobs.view().jobs.every((j) => j.status !== 'running' && j.status !== 'queued'));
  } finally {
    rmSync(t.dir, { recursive: true, force: true });
  }
  // 실패: 조사에서 난 오류는 문구로, 키 문제는 errorCode 로
  const failing = { fn: async () => { throw new ReportError('Claude API 크레딧이 부족합니다', 'credit'); } };
  const t2 = setup({ research: failing, profile: true });
  try {
    assert.equal(t2.jobs.view().credential.source, 'profile');
    t2.jobs.start('a1');
    await waitFor(() => t2.jobs.view().jobs[0].status === 'error');
    const j = t2.jobs.view().jobs[0];
    assert.equal(j.errorCode, 'credit');
    assert.match(j.error, /크레딧/);
    assert.equal(t2.jobs.view().reports.length, 0);
  } finally {
    rmSync(t2.dir, { recursive: true, force: true });
  }
});

test('걸린 시간 글: 초·분·시간, 단계 기록이 없거나 빠진 단계는 건너뜀', () => {
  assert.deepEqual([0, 499, 45000, 60000, 185000, 3600000, 3725000, NaN].map(durationText), ['0초', '0초', '45초', '1분', '3분 5초', '1시간', '1시간 2분', '0초']);
  assert.equal(stagesText({ research: { ms: 192000 }, apply: { ms: 80000 }, write: {} }), '조사 3분 12초 · 점검 반영 1분 20초');
  assert.equal(stagesText(undefined), '');
  assert.equal(stagesText({ verify: { ms: 1000 } }, ['apply']), '');
});

test('파일 이름: 쓸 수 없는 글자·예약 이름·길이', () => {
  assert.equal(safeFileName('a<b>:c"d/e\\f|g?h*'), 'a b c d e f g h');
  assert.equal(safeFileName('CON'), '_CON');
  assert.equal(safeFileName('lpt1.txt'), '_lpt1.txt');
  assert.equal(safeFileName('...'), '보안 이슈');
  assert.equal(safeFileName(`\u{202E}거꾸로\u{200B}숨김`), '거꾸로 숨김');
  assert.equal([...safeFileName('가'.repeat(100))].length, 40);
});

function raw(port, { method = 'GET', path = '/', headers = {}, body } = {}) {
  return new Promise((res, rej) => {
    const req = request({ host: '127.0.0.1', port, method, path, headers: { host: `127.0.0.1:${port}`, ...headers } }, (r) => {
      let data = '';
      r.on('data', (c) => (data += c));
      r.on('end', () => res({ status: r.statusCode, body: data }));
    });
    req.on('error', rej);
    if (body) req.write(body);
    req.end();
  });
}

test('화면 서버: 보고서·키 요청은 토큰이 있어야, 키는 응답에 다시 싣지 않고, 상태에 보고서 정보', async () => {
  const research = fakeResearch();
  const t = setup({ research });
  const monitor = { state: { alerts: t.alerts, sources: [], lastCheck: 0 }, running: false, check: async () => {}, markRead: () => {} };
  let s = t.settings;
  const srv = await startServer({ monitor, dir: t.dir, cfg: {}, getSettings: () => s, setSettings: (x) => (s = x), schedule: () => ({ nextCheck: 0 }), reports: t.jobs, keystore: t.keystore, port: 0 });
  const post = (path, body, token = srv.token) => raw(srv.port, { method: 'POST', path, headers: { 'content-type': 'application/json', ...(token ? { 'x-monitor-token': token } : {}) }, body: JSON.stringify(body) });
  const getState = async () => JSON.parse((await raw(srv.port, { path: '/api/state', headers: { 'x-monitor-token': srv.token } })).body);
  try {
    assert.equal((await raw(srv.port, { path: '/api/state' })).status, 403, '열쇠 없이는 조직 설명·보고서 목록도 못 읽음');
    let state = await getState();
    assert.equal(state.report.credential.source, 'none');
    assert.deepEqual(state.report.models.map((m) => m.id), ['claude-opus-5-5', 'claude-sonnet-5-5']);
    assert.equal(state.settings.report.org, '우리 조직: XYZ 제조');
    assert.equal((await post('/api/report', { id: 'a1' }, null)).status, 403, '토큰 없음');
    assert.equal((await post('/api/api-key', { key: KEY }, null)).status, 403);
    const noKey = await post('/api/report', { id: 'a1' });
    assert.equal(noKey.status, 400);
    assert.equal(JSON.parse(noKey.body).error, 'no-key');
    const bad = await post('/api/api-key', { key: 'sk-ant-나쁜키' });
    assert.equal(bad.status, 400);
    assert.match(JSON.parse(bad.body).message, /sk-ant-/);
    const saved = await post('/api/api-key', { key: KEY });
    assert.equal(saved.status, 200);
    assert.ok(!saved.body.includes(KEY.slice(0, 20)), '응답에 키가 없다');
    assert.equal(JSON.parse(saved.body).hint, KEY.slice(-4));
    state = await getState();
    assert.ok(!JSON.stringify(state).includes(KEY.slice(0, 20)), '상태에도 키가 없다');
    const started = await post('/api/report', { id: 'a1' });
    assert.equal(started.status, 202);
    await waitFor(() => t.jobs.view().reports.length === 1);
    state = await getState();
    const rid = state.report.reports[0].id;
    assert.equal((await post('/api/report-open', { id: rid, kind: 'pptx' })).status, 200);
    assert.equal((await post('/api/report-open', { id: 'nope', kind: 'pptx' })).status, 404);
    assert.equal((await post('/api/report-open', { id: rid, kind: 'bat' })).status, 400);
    assert.equal((await post('/api/report', { id: 'gone' })).status, 404);
    // 설정 저장: 보고서 칸도 검사해서 저장
    const next = { ...s, report: { model: 'claude-opus-5-5', org: `가\r\n\r\n\r\n나${'다'.repeat(2000)}`, author: '보안\n관제' } };
    assert.equal((await post('/api/settings', next)).status, 200);
    assert.equal(s.report.org.length, 1500);
    assert.ok(s.report.org.startsWith('가\n\n나'));
    assert.equal(s.report.author, '보안 관제');
    assert.equal((await post('/api/api-key-delete', {})).status, 200);
    assert.equal(t.keystore.info().stored, false);
    assert.ok(existsSync(join(t.jobs.root, 'index.json')));
  } finally {
    srv.server.close();
    rmSync(t.dir, { recursive: true, force: true });
  }
});
