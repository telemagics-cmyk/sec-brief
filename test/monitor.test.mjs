// 보안뉴스 모니터: 알림 규칙·감시(가짜 출처)·소리 명령·화면 서버. 실제 뉴스·소리는 쓰지 않는다.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_SETTINGS, loadSettings, matchItem, migrateSettings, searchQueries, termRegex, validateSettings } from '../src/monitor/rules.mjs';
import { browserCommand } from '../src/monitor/run.mjs';
import { FONT_FILES, loadUiToken, startServer } from '../src/monitor/server.mjs';
import { BUILTIN_SOUNDS, builtinWav, playArgs, playSound, soundPath } from '../src/monitor/sound.mjs';
import { createMonitor, targetKey } from '../src/monitor/watch.mjs';

/** 시험용 설정: 회사 'OO회사', 동종업계 '가나다전지/GND Battery'·'라마바배터리' */
function settings(over = {}) {
  const s = validateSettings(structuredClone(DEFAULT_SETTINGS));
  for (const r of s.rules) {
    if (r.id === 'company') r.terms = ['OO회사/OO Corp'];
    if (r.id === 'peers') r.terms = ['가나다전지/GND Battery', '라마바배터리'];
    if (r.id === 'company-news') r.terms = ['OO회사/OO Corp'];
  }
  return validateSettings({ ...s, ...over });
}

test('모니터 낱말 맞추기: 띄어쓰기 무시, 영어는 낱말 앞에서·짧은 약어는 낱말 전체, 별칭은 첫 이름으로', () => {
  assert.ok(termRegex('사이버 공격').test('대규모 사이버공격 발생'));
  assert.ok(termRegex('사이버 공격').test('사이버 공격 받아'));
  assert.ok(termRegex('hack').test('Hackers stole data'));
  assert.ok(!termRegex('hack').test('a shack on the beach'));
  assert.ok(termRegex('XYZ').test('XYZ는 해킹 피해'));
  assert.ok(!termRegex('XYZ').test('XYZW 발표'));
  assert.ok(termRegex('a.b').test('x a.b y') && !termRegex('a.b').test('axb'), '정규식 기호는 글자 그대로');
  const s = settings();
  const hit = (title, extra = {}) => matchItem({ title, description: '', lang: 'ko', ...extra }, s).map((h) => [h.rule.id, h.matched.join(',')]);
  assert.deepEqual(hit('OO회사 랜섬웨어 공격으로 생산 차질'), [['company', 'OO회사,랜섬웨어'], ['incident', '랜섬웨어'], ['company-news', 'OO회사']], '긴급 → 주의 → 참고');
  assert.deepEqual(hit('GND Battery hit by ransomware', { lang: 'en' }), [['peers', '가나다전지,ransomware']], '별칭은 첫 이름, 영어 기사는 국내 해킹사고 아님');
  assert.deepEqual(hit('OO회사 3분기 실적 발표'), [['company-news', 'OO회사']], '회사 일반 기사');
  assert.deepEqual(hit('가나다전지 신제품 공개'), [], '동종업계는 해킹사고 말이 함께 있어야');
  assert.deepEqual(hit('보안 소식', { description: 'OO회사 협력사 서버 해킹 정황' }), [['company', 'OO회사,해킹'], ['company-news', 'OO회사']], '요약까지 보는 규칙');
  assert.deepEqual(hit('대학생 해킹대회 개최'), [], '뺄 말(해킹대회)');
  assert.deepEqual(hit('[인터뷰] 해킹 막는 법'), [], '해킹사고 규칙은 홍보·인터뷰 기사 제외(브리핑과 같은 기준)');
  assert.deepEqual(hit('기사', { description: '어느 회사 해킹' }), [], '해킹사고 규칙은 제목만');
  const off = settings();
  off.rules.find((r) => r.id === 'company').enabled = false;
  assert.equal(matchItem({ title: 'OO회사 해킹', lang: 'ko' }, off)[0].rule.id, 'incident', '꺼진 규칙은 건너뜀');
  // 이름이 없는 terms 규칙은 아무것도 맞추지 않는다(저장소 기본값 = 회사 이름 없음)
  const empty = validateSettings(structuredClone(DEFAULT_SETTINGS));
  assert.deepEqual(matchItem({ title: '어느 회사 해킹 피해', lang: 'ko' }, empty).map((h) => h.rule.id), ['incident']);
});

test('모니터 설정 검사: 범위·길이 제한, 소리는 소리 폴더의 .wav 이름만, 규칙 번호 겹침', () => {
  const s = validateSettings({
    intervalMinutes: 1,
    cooldownMinutes: 999,
    sounds: { urgent: { file: '..\\..\\evil.wav', times: 9 }, high: { file: "a'b.wav", times: 1 }, info: { file: 'Windows Ding.wav', times: 2 } },
    rules: [
      { id: 'x', name: 'A'.repeat(80), type: 'incident', level: 'boom', terms: ['a'], search: true },
      { id: 'x', name: '둘', type: 'terms', terms: 'ㄱ,ㄴ\nㄷ' },
      { id: '../bad', name: '' },
    ],
  });
  assert.equal(s.intervalMinutes, 3);
  assert.equal(s.cooldownMinutes, 240);
  assert.deepEqual(s.sounds.urgent, { file: '', times: 5 });
  assert.equal(s.sounds.high.file, '');
  assert.deepEqual(s.sounds.info, { file: 'Windows Ding.wav', times: 2 });
  assert.equal(s.rules[0].name.length, 40);
  assert.deepEqual([s.rules[0].level, s.rules[0].search, s.rules[0].incident], ['info', false, true], '해킹사고 규칙은 검색 없음');
  assert.deepEqual(s.rules[1].terms, ['ㄱ', 'ㄴ', 'ㄷ']);
  assert.deepEqual(s.rules.map((r) => r.id), ['x', 'x-2', 'rule-3']);
  assert.equal(s.rules[2].name, '규칙 3');
});

test('모니터 검색어: 별칭을 펼쳐 8개씩, 해킹사고 말을 붙이고 최근 1일', () => {
  const s = settings();
  s.rules.find((r) => r.id === 'peers').terms = Array.from({ length: 9 }, (_, i) => `회사${i}`).concat('긴 이름/Long Name');
  const q = searchQueries(s);
  assert.deepEqual(q.map((x) => x.id), ['search-company-1', 'search-peers-1', 'search-peers-2', 'search-company-news-1']);
  const dec = (u) => decodeURIComponent(new URL(u).searchParams.get('q'));
  assert.equal(dec(q[0].url), '(OO회사 OR "OO Corp") (해킹 OR 유출 OR 랜섬웨어 OR 사이버 OR 디도스 OR 악성코드 OR 침해 OR 탈취 OR 피싱) when:1d');
  assert.match(dec(q[2].url), /^\(회사8 OR "긴 이름" OR "Long Name"\) \(해킹/);
  assert.equal(dec(q[3].url), '(OO회사 OR "OO Corp") when:1d', '해킹사고 조건이 없는 규칙은 이름만');
  assert.ok(q.every((x) => x.url.startsWith('https://news.google.com/rss/search?') && x.kind === 'aggregator'));
});

/** 가짜 출처: 보안 매체 RSS 하나 + Google 뉴스 검색(규칙별) — 기사 목록을 바꿔 가며 */
function fakeFeeds() {
  const store = { feed: [], search: [] };
  const getFeed = async (src) => (src.kind === 'aggregator' ? store.search : store.feed).map((x) => ({ ...x, published: x.published ? new Date(x.published) : null }));
  return { store, getFeed };
}

test('모니터 감시: 처음 켤 때는 목록만(소리 없음), 새 기사는 알림·소리, 같은 회사 사고는 한 알림으로 묶고, 기억은 파일에', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-mon-'));
  let now = Date.parse('2026-12-07T01:00:00Z');
  const { store, getFeed } = fakeFeeds();
  const cfg = { news: { feeds: [{ id: 'f1', name: '보안매체', url: 'https://f.example/rss', lang: 'ko', kind: 'security' }] } };
  const sounds = [];
  const s = settings();
  const mk = () => createMonitor({ cfg, dir, getSettings: () => s, alarm: (lv, a) => sounds.push([lv, a.title]), getFeed, now: () => now, log: () => {} });
  const item = (i, title, ago = 1) => ({ title, link: `https://f.example/${i}`, description: '', published: now - ago * 3600e3 });
  store.feed = [item(1, '라마바배터리 공장 랜섬웨어 감염'), item(2, '오늘의 날씨'), item(3, '라마바배터리 실적', 2), item(4, '옛날 해킹 사고', 30)];
  let m = mk();
  const r1 = await m.check();
  assert.equal(r1.firstRun, true);
  assert.deepEqual(sounds, [], '처음엔 소리 없음');
  assert.deepEqual(m.state.alerts.map((a) => [a.ruleName, a.first, a.read]), [['동종업계 보안 이슈', true, true]], '최근 24시간 맞는 기사만 목록에(30시간 전 기사는 뺌)');

  // 두 번째 확인: 새 회사 사고(긴급) + 같은 동종업계 사고의 다른 언론사 보도(묶음) + 다른 사고 + 사흘 전 기사
  now += 10 * 60e3;
  store.feed.push(item(5, 'OO회사 협력사 해킹으로 정보 유출'), item(6, '라마바배터리, 해킹에 전 공장 가동 중단'), item(7, '나다라 마트 개인정보 유출'), item(8, '사흘 전 해킹', 72));
  store.search = [{ title: '라마바배터리 랜섬웨어 피해 확산 - 가신문', link: 'https://news.google.com/rss/articles/abc', description: '' }];
  const r2 = await m.check();
  assert.deepEqual(r2.added.map((a) => a.ruleName), ['우리 회사 보안 이슈', '국내 해킹사고']);
  const peer = m.state.alerts.find((a) => a.rule === 'peers');
  assert.deepEqual(peer.others.map((o) => o.outlet), ['보안매체', '가신문'], '같은 회사 사고는 앞 알림에 보도만 더함');
  assert.deepEqual(sounds, [['urgent', 'OO회사 협력사 해킹으로 정보 유출']], '소리는 한 번, 가장 급한 것');
  assert.equal(m.state.alerts.find((a) => a.rule === 'company').read, undefined, '새 알림은 읽지 않음');

  // 다른 해킹사고(주의): 이 규칙이 처음 울림 → 10분 뒤 또 다른 사고는 30분 안이라 조용히 → 간격을 0 으로 하면 울림
  now += 10 * 60e3;
  store.feed.push(item(9, '바사아 병원 랜섬웨어 감염'));
  await m.check();
  assert.deepEqual(sounds.at(-1), ['high', '바사아 병원 랜섬웨어 감염']);
  now += 10 * 60e3;
  store.feed.push(item(10, '자차카 대학 해킹 피해'));
  await m.check();
  assert.equal(sounds.length, 2, '같은 규칙(주의)은 30분에 한 번');
  assert.ok(m.state.alerts.some((a) => a.title === '자차카 대학 해킹 피해'), '소리만 쉬고 목록에는 들어감');
  s.cooldownMinutes = 0;
  now += 10 * 60e3;
  store.feed.push(item(11, '타파하 은행 디도스 공격'));
  await m.check();
  assert.deepEqual(sounds.at(-1), ['high', '타파하 은행 디도스 공격']);

  // 껐다 켜도 본 기사는 다시 알리지 않는다(기록 파일)
  m = mk();
  now += 10 * 60e3;
  const r4 = await m.check();
  assert.equal(r4.added.length, 0);
  assert.equal(r4.firstRun, false);
  const saved = JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'));
  assert.equal(Object.keys(saved.seen).length, 12, '기사 11건 + 검색 기사 1건');
  assert.equal(saved.alerts.length, 6);
  m.markRead('all');
  assert.ok(m.state.alerts.every((a) => a.read));
  // 출처 하나가 실패해도 나머지로 계속
  const bad = createMonitor({ cfg, dir, getSettings: () => s, alarm: () => {}, getFeed: async (src) => { if (src.kind === 'security') throw new Error('연결 실패'); return []; }, now: () => now, log: () => {} });
  const r5 = await bad.check();
  assert.equal(r5.ok, r5.total - 1);
  assert.match(bad.state.sources.find((x) => x.id === 'f1').error, /연결 실패/);
  rmSync(dir, { recursive: true, force: true });
});

test('모니터 묶음 열쇠: 회사 이름 + 해킹사고 규칙은 이름, 해킹사고 규칙은 제목의 주어, 회사 일반 기사는 묶지 않음', () => {
  const s = settings();
  const rule = (id) => s.rules.find((r) => r.id === id);
  assert.equal(targetKey(rule('peers'), ['가나다전지', '해킹'], 'x'), 'peers:가나다전지');
  assert.equal(targetKey(rule('incident'), ['유출'], '나다라 마트, 개인정보 유출'), 'incident:s:나다라');
  assert.equal(targetKey(rule('incident'), ['해킹'], '해킹 피해 잇따라'), '', '일반 주어(해킹)는 열쇠가 안 됨');
  assert.equal(targetKey(rule('company-news'), ['OO회사'], 'OO회사 실적'), '');
});

test('모니터 소리: 소리 폴더의 .wav 이름만, PowerShell 로 창 없이, Windows 가 아니면 내지 않음', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-snd-'));
  assert.equal(soundPath('../x.wav', dir), '');
  assert.equal(soundPath("a'b.wav", dir), '');
  assert.equal(soundPath('없음.wav', dir), '', '없는 파일');
  const args = playArgs('C:\\Windows\\Media\\Alarm01.wav', 9);
  assert.equal(args.at(-1), "$p = New-Object System.Media.SoundPlayer 'C:\\Windows\\Media\\Alarm01.wav'; $p.Load(); for ($i = 0; $i -lt 5; $i++) { $p.PlaySync() }");
  const calls = [];
  const run = (cmd, a, o) => {
    calls.push([cmd, a.at(-1), o.windowsHide]);
    return { on() {}, unref() {} };
  };
  // 실제 소리 폴더 대신 빈 폴더: 파일이 없으면 부르지 않음
  assert.equal(playSound('Alarm01.wav', 1, { dir, run, platform: 'win32' }), false);
  assert.equal(calls.length, 0);
  rmSync(dir, { recursive: true, force: true });
  const here = join(tmpdir(), `sb-snd2-${process.pid}`);
  mkdirSync(here, { recursive: true });
  writeFileSync(join(here, 'ding.wav'), 'RIFF');
  assert.equal(playSound('ding.wav', 2, { dir: here, run, platform: 'win32' }), true);
  assert.equal(calls[0][0], 'powershell.exe');
  assert.match(calls[0][1], /ding\.wav'; \$p\.Load\(\); for \(\$i = 0; \$i -lt 2;/);
  assert.equal(calls[0][2], true, '창 없이');
  assert.equal(playSound('ding.wav', 1, { dir: here, run, platform: 'linux' }), false);
  rmSync(here, { recursive: true, force: true });
});

test('내장 소리(사이렌·경보음·경고음): 올바른 WAV, 긴급 기본값은 사이렌, 저장 폴더에 만들고 바뀐 파일은 다시 만든다', () => {
  assert.deepEqual(BUILTIN_SOUNDS.map((s) => s.id), ['builtin:siren', 'builtin:alarm', 'builtin:beep']);
  assert.deepEqual(DEFAULT_SETTINGS.sounds.urgent, { file: 'builtin:siren', times: 1 }, '긴급 기본값은 사이렌');
  for (const [id, seconds] of [['builtin:siren', 3.6], ['builtin:alarm', 2.56], ['builtin:beep', 0.75]]) {
    const b = builtinWav(id);
    assert.equal(b.toString('ascii', 0, 4), 'RIFF');
    assert.equal(b.toString('ascii', 8, 16), 'WAVEfmt ');
    assert.deepEqual([b.readUInt16LE(20), b.readUInt16LE(22), b.readUInt32LE(24), b.readUInt16LE(34)], [1, 1, 22050, 16], `${id}: PCM 모노 22.05kHz 16비트`);
    assert.equal(b.readUInt32LE(40), b.length - 44);
    assert.ok(Math.abs((b.length - 44) / 2 / 22050 - seconds) < 0.01, `${id}: 길이`);
    let peak = 0;
    for (let i = 44; i < b.length; i += 2) peak = Math.max(peak, Math.abs(b.readInt16LE(i)));
    assert.ok(peak > 0.25 * 32767 && peak <= 0.31 * 32767, `${id}: 크기(최대의 30%)`);
    assert.equal(Math.abs(b.readInt16LE(44)), 0, `${id}: 첫 소리는 0 에서 시작(틱 소리 없음)`);
  }
  assert.throws(() => builtinWav('builtin:../x'));
  // 설정: 내장 소리 번호는 받고, 모르는 번호·경로는 버린다
  const s = validateSettings({ sounds: { urgent: { file: 'builtin:alarm', times: 2 }, high: { file: 'builtin:evil', times: 1 }, info: { file: 'builtin:../../x.wav', times: 1 } } });
  assert.deepEqual(s.sounds.urgent, { file: 'builtin:alarm', times: 2 });
  assert.equal(s.sounds.high.file, '');
  assert.equal(s.sounds.info.file, '');
  // 파일: 만들 폴더가 없으면 내장 소리는 쓰지 않고, 있으면 만들고, 바뀐 파일은 다시 만든다
  const dir = mkdtempSync(join(tmpdir(), 'sb-bsnd-'));
  try {
    assert.equal(soundPath('builtin:siren', dir), '', '만들 폴더를 받지 않으면 내장 소리 없음');
    const cache = join(dir, 'sounds');
    const p = soundPath('builtin:siren', dir, cache);
    assert.equal(p, join(cache, 'siren.wav'));
    assert.ok(readFileSync(p).equals(builtinWav('builtin:siren')));
    writeFileSync(p, 'RIFF 바뀐 파일');
    assert.equal(soundPath('builtin:siren', dir, cache), p);
    assert.ok(readFileSync(p).equals(builtinWav('builtin:siren')), '바뀐 파일은 다시 만든다');
    const calls = [];
    const run = (cmd, a) => (calls.push(a.at(-1)), { on() {}, unref() {} });
    assert.equal(playSound('builtin:beep', 1, { cacheDir: cache, run, platform: 'win32' }), true);
    assert.ok(calls[0].includes(join(cache, 'beep.wav')));
    assert.equal(playSound('builtin:beep', 1, { run, platform: 'win32' }), false, '만들 폴더 없이는 재생하지 않음');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  // 경로의 작은따옴표는 두 번 써서 글자 그대로(PowerShell 문자열이 끊기지 않게)
  assert.match(playArgs("C:\\Users\\O'Neil\\sounds\\siren.wav", 1).at(-1), /SoundPlayer 'C:\\Users\\O''Neil\\sounds\\siren\.wav'; /);
  assert.match(playArgs('C:\\a\u2019b\\s.wav', 1).at(-1), /'C:\\a\u2019\u2019b\\s\.wav'/);
});

test('설정 옮기기(1.0.0 → 1.1.0): 옛 기본 긴급 소리만 사이렌으로, 고른 소리는 그대로, 한 번만', () => {
  const old = { version: 1, sounds: { urgent: { file: 'Alarm01.wav', times: 2 }, high: { file: 'Windows Notify Calendar.wav', times: 1 }, info: { file: 'Windows Notify Email.wav', times: 1 } } };
  const m = migrateSettings(old);
  assert.equal(m.changed, true);
  assert.deepEqual(m.settings.sounds.urgent, { file: 'builtin:siren', times: 1 });
  assert.deepEqual(m.settings.sounds.info, old.sounds.info, '다른 소리는 그대로');
  assert.equal(old.sounds.urgent.file, 'Alarm01.wav', '받은 값은 바꾸지 않는다');
  assert.deepEqual(migrateSettings({ ...old, sounds: { ...old.sounds, urgent: { file: 'Alarm01.wav', times: 3 } } }).settings.sounds.urgent, { file: 'Alarm01.wav', times: 3 }, '횟수를 바꾼 사용자 설정');
  assert.deepEqual(migrateSettings({ ...old, sounds: { ...old.sounds, urgent: { file: 'Alarm05.wav', times: 2 } } }).settings.sounds.urgent.file, 'Alarm05.wav');
  const v2 = { ...old, version: 2 };
  assert.deepEqual(migrateSettings(v2), { settings: v2, changed: false }, '이미 옮긴 설정(사용자가 다시 Alarm01 을 고른 경우 포함)은 그대로');
  // 파일에서 읽을 때 한 번 옮기고 저장한다
  const dir = mkdtempSync(join(tmpdir(), 'sb-mig-'));
  try {
    writeFileSync(join(dir, 'settings.json'), JSON.stringify(old));
    assert.equal(loadSettings(dir).sounds.urgent.file, 'builtin:siren');
    const saved = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'));
    assert.equal(saved.version, 2);
    assert.equal(saved.sounds.urgent.file, 'builtin:siren');
    assert.equal(saved.sounds.info.file, 'Windows Notify Email.wav');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function raw(port, { method = 'GET', path = '/', host, headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method, path, headers: { host: host || `127.0.0.1:${port}`, ...headers } }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

/** 알림 흐름(SSE)은 끝나지 않으므로 상태 코드만 보고 끊는다 */
function sse(port, path) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, headers: { host: `127.0.0.1:${port}` } }, (res) => {
      resolve({ status: res.statusCode });
      req.destroy();
    });
    req.on('error', (err) => (err.code === 'ECONNRESET' ? null : reject(err)));
    req.end();
  });
}

test('화면 접속 열쇠: 파일에 두고 다시 켜도 같은 열쇠, 이상하면 새로', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-tok-'));
  try {
    const sub = join(dir, 'local', 'monitor');
    const a = loadUiToken(sub);
    assert.match(a, /^[0-9a-f]{48}$/);
    assert.equal(readFileSync(join(sub, 'ui-token'), 'utf8').trim(), a);
    assert.equal(loadUiToken(sub), a, '다시 켜도 같은 열쇠');
    writeFileSync(join(sub, 'ui-token'), 'not a token');
    const b = loadUiToken(sub);
    assert.match(b, /^[0-9a-f]{48}$/);
    assert.notEqual(b, a);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('화면 열기: cmd start 로 열쇠가 붙은 이 PC 주소만, cmd 가 따로 읽는 글자가 든 주소는 열지 않음', () => {
  const k = 'a1'.repeat(24);
  assert.deepEqual(browserCommand(`http://127.0.0.1:4840/?k=${k}`), ['cmd.exe', ['/d', '/c', 'start', '""', `http://127.0.0.1:4840/?k=${k}`]]);
  assert.ok(browserCommand('http://127.0.0.1:4841/'), '열쇠 없는 주소');
  for (const bad of [
    `http://127.0.0.1:4840/?k=${k}&calc`,
    `http://127.0.0.1:4840/?k=${k}|calc`,
    `http://127.0.0.1:4840/?k=%TEMP%`,
    `http://127.0.0.1:4840/?k=${k}" & calc`,
    `http://127.0.0.1:4840/?k=${k} x`,
    `http://127.0.0.1:4840/?k=${k.slice(2)}`,
    `http://example.com:4840/?k=${k}`,
    `https://127.0.0.1:4840/?k=${k}`,
    `file:///C:/Windows/System32/calc.exe`,
  ]) assert.equal(browserCommand(bad), null, bad);
});

test('모니터 화면 서버: 이 PC(127.0.0.1)만, 다른 주소 이름은 거절, 읽기·바꾸기 모두 접속 열쇠가 있어야', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-srv-'));
  let s = settings();
  const { getFeed } = fakeFeeds();
  const monitor = createMonitor({ cfg: { news: { feeds: [] } }, dir, getSettings: () => s, getFeed, log: () => {} });
  const played = [];
  const srv = await startServer({ monitor, dir, cfg: { site: { url: 'https://u.github.io/sec-brief' } }, getSettings: () => s, setSettings: (x) => (s = x), schedule: () => ({ nextCheck: 0 }), port: 0, play: (f, n) => (played.push([f, n]), true) });
  const { port, token } = srv;
  try {
    const page = await raw(port);
    assert.equal(page.status, 200);
    assert.ok(!page.body.includes(token) && !page.body.includes('monitor-token'), '화면 파일에는 열쇠가 없다(누구나 받을 수 있으므로)');
    assert.match(page.headers['content-security-policy'], /script-src 'self'/);
    assert.match(page.headers['content-security-policy'], /font-src 'self'/);
    assert.equal(page.headers['x-frame-options'], 'DENY');
    // 화면 글꼴은 정해 둔 이름만, 로고는 모니터 폴더의 brand/logo.png 가 쓸 수 있는 PNG 일 때만(저장소에는 로고가 없다)
    const font = await raw(port, { path: `/fonts/${FONT_FILES[0]}` });
    assert.equal(font.status, 200);
    assert.equal(font.headers['content-type'], 'font/woff2');
    assert.equal((await raw(port, { path: '/fonts/LICENSE.txt' })).status, 404);
    assert.equal((await raw(port, { path: '/fonts/../monitor.js' })).status, 200, '주소는 정리된 뒤 정해 둔 이름과만 맞춘다');
    assert.ok(!page.body.includes('<img class="brand-logo"'), '로고가 없으면 자리만 비운다');
    assert.equal((await raw(port, { path: '/brand/logo.png' })).status, 404);
    mkdirSync(join(dir, 'brand'), { recursive: true });
    writeFileSync(join(dir, 'brand', 'logo.png'), 'PNG 아님');
    assert.equal((await raw(port, { path: '/brand/logo.png' })).status, 404, 'PNG 가 아니면 주지 않는다');
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
    writeFileSync(join(dir, 'brand', 'logo.png'), png);
    const logo = await raw(port, { path: '/brand/logo.png' });
    assert.equal(logo.status, 200);
    assert.equal(logo.headers['content-type'], 'image/png');
    assert.match((await raw(port)).body, /<img class="brand-logo" src="\/brand\/logo\.png" alt="회사 로고" width="1" height="1">/);
    // 알림·설정을 읽는 요청도 열쇠가 있어야(같은 PC 의 다른 계정·다른 웹사이트는 열쇠를 모름)
    assert.equal((await raw(port, { path: '/api/state' })).status, 403, '열쇠 없이 상태 읽기');
    assert.equal((await raw(port, { path: '/api/state', headers: { 'x-monitor-token': 'x'.repeat(48) } })).status, 403, '틀린 열쇠');
    assert.equal((await sse(port, '/api/events')).status, 403, '열쇠 없이 알림 받기');
    assert.equal((await sse(port, `/api/events?k=${'0'.repeat(48)}`)).status, 403);
    assert.equal((await sse(port, `/api/events?k=${token}`)).status, 200);
    assert.equal((await raw(port, { path: '/api/ping' })).status, 200, '켜져 있는지 확인은 열쇠 없이(모니터 두 번 켜기 막기)');
    const state = JSON.parse((await raw(port, { path: '/api/state', headers: { 'x-monitor-token': token } })).body);
    assert.equal(state.app, 'sec-brief-monitor');
    assert.match(state.briefUrl, /^https:\/\/u\.github\.io\/sec-brief\/b\/\d{4}-\d{2}-\d{2}\.html$/);
    assert.equal((await raw(port, { path: '/api/state', host: 'evil.example' })).status, 421, 'DNS 재바인딩 막기');
    const json = { 'content-type': 'application/json' };
    const body = JSON.stringify({ ...s, intervalMinutes: 15 });
    assert.equal((await raw(port, { method: 'POST', path: '/api/settings', headers: json, body })).status, 403, '토큰 없음');
    assert.equal((await raw(port, { method: 'POST', path: '/api/settings', headers: { ...json, 'x-monitor-token': 'x'.repeat(48) }, body })).status, 403, '틀린 토큰');
    const ok = await raw(port, { method: 'POST', path: '/api/settings', headers: { ...json, 'x-monitor-token': token }, body });
    assert.equal(ok.status, 200);
    assert.equal(s.intervalMinutes, 15);
    assert.equal(JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')).intervalMinutes, 15, '이 PC 파일에 저장');
    await raw(port, { method: 'POST', path: '/api/sound-test', headers: { ...json, 'x-monitor-token': token }, body: JSON.stringify({ file: 'Windows Ding.wav' }) });
    assert.deepEqual(played, [['Windows Ding.wav', 1]]);
    const mute = await raw(port, { method: 'POST', path: '/api/mute', headers: { ...json, 'x-monitor-token': token }, body: JSON.stringify({ minutes: 60 }) });
    assert.equal(mute.status, 200);
    assert.ok(s.muteUntil > Date.now() + 59 * 60e3);
    assert.equal((await raw(port, { method: 'POST', path: '/api/settings', headers: { ...json, 'x-monitor-token': token }, body: '{나쁜' })).status, 400);
    assert.equal((await raw(port, { method: 'DELETE', path: '/api/settings' })).status, 405);
  } finally {
    srv.server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
