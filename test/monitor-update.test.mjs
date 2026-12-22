// 보안뉴스 모니터 1.5.0: 이전 버전 이어받기, 자동으로 켜기, 화면 안내, 겹쳐 켰을 때, 브리핑 웹 주소.
// 임시 폴더와 가짜 암호화만 쓴다 — 실제 시작프로그램 폴더·DPAPI·뉴스·브라우저는 건드리지 않는다.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ADOPT_FILE, adoptPrevious, adoptedInfo, previousApps } from '../src/monitor/adopt.mjs';
import { AUTOSTART_FILE, autostart, autostartText } from '../src/monitor/autostart.mjs';
import { pagesUrl } from '../src/monitor/brief-site.mjs';
import { monitorNotices } from '../src/monitor/notices.mjs';
import { KEY_IMPORT_FILE, importSavedAt, keyImportText, keyStore, parseKeyImport } from '../src/monitor/report/keystore.mjs';
import { DEFAULT_SETTINGS, validateSettings } from '../src/monitor/rules.mjs';
import { runMonitor } from '../src/monitor/run.mjs';
import { startServer } from '../src/monitor/server.mjs';
import { MONITOR_VERSION, compareVersions } from '../src/monitor/version.mjs';
import { createMonitor } from '../src/monitor/watch.mjs';

const OLD_KEY = `sk-ant-api03-${'Old_'.repeat(10)}oLd1`;
const NEW_KEY = `sk-ant-api03-${'New_'.repeat(10)}nEw2`;
/** 시험용 암호화: 뒤집어 base64 */
const fakeCrypto = {
  protect: async (s) => Buffer.from([...s].reverse().join('')).toString('base64'),
  unprotect: async (b) => [...Buffer.from(b, 'base64').toString()].reverse().join(''),
};
const quiet = () => {};

/** 폴더 안 모든 파일의 이름·내용 요약(바뀌지 않았는지 견줄 때) */
function fingerprint(dir) {
  const out = [];
  const walk = (rel) => {
    for (const d of readdirSync(join(dir, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) walk(r);
      else out.push(`${r}:${createHash('sha256').update(readFileSync(join(dir, r))).digest('hex')}`);
    }
  };
  walk('');
  return out.sort().join('\n');
}

const put = (path, data) => {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data));
};

/** 쓰던 모니터 폴더 하나를 만든다 */
function oldApp(app, { lastCheck = 100, alerts = [], settings = null, reports = [], brand = [] } = {}) {
  const dir = join(app, 'local', 'monitor');
  put(join(dir, 'state.json'), { version: 1, seen: { k1: lastCheck }, alerts, lastCheck, sources: [] });
  if (settings) put(join(dir, 'settings.json'), settings);
  for (const r of reports) put(join(dir, 'reports', r.id, r.docx), `docx ${r.id}`);
  if (reports.length) put(join(dir, 'reports', 'index.json'), { version: 1, reports });
  for (const n of brand) put(join(dir, 'brand', n), `old ${n}`);
  return dir;
}

test('이전 버전 이어받기: 옆 폴더 가운데 가장 최근까지 쓴 것의 설정·알림·보고서·회사 표시·키를 옮겨 적고, 이전 폴더는 그대로', async () => {
  const work = mkdtempSync(join(tmpdir(), 'sb-adopt-'));
  try {
    const mine = validateSettings(structuredClone(DEFAULT_SETTINGS));
    mine.sounds.high = { file: 'Windows Notify Calendar.wav', times: 2 };
    mine.rules.find((r) => r.id === 'company').terms = ['OO회사'];
    delete mine.rules[2].lowerRelated; // 1.4.0 까지의 설정에는 없다
    const report = { id: '2026-12-09_1015_ab12cd34', docx: '2026-12-09 제목.docx', pptx: '2026-12-09 제목.pptx', createdAt: 1 };
    oldApp(join(work, 'news-monitor-1.3.0'), { lastCheck: 100, alerts: [{ id: 'old', title: '옛 알림', detectedAt: 1 }] });
    // zip 이름 폴더 안에 한 번 더 풀린 모양
    const prevApp = join(work, 'news-monitor-1.4.0-windows-x64', 'news-monitor-1.4.0');
    const prev = oldApp(prevApp, {
      lastCheck: 200,
      alerts: [{ id: 'a', title: '알림 하나', level: 'high', detectedAt: 200 }, { id: 'b', title: '알림 둘', level: 'info', detectedAt: 150 }],
      settings: mine,
      reports: [report, { ...report, id: '../bad' }, { ...report, id: '2026-12-09_1115_ab12cd34' }],
      brand: ['logo.png', 'report-template.pptx', 'report-template.json'],
    });
    rmSync(join(prev, 'reports', '2026-12-09_1115_ab12cd34'), { recursive: true }); // 사용자가 폴더를 지운 보고서
    const ksOld = keyStore(prev, { crypto: fakeCrypto });
    await ksOld.save(OLD_KEY, 1700000005000);
    put(join(prev, 'ui-token'), 'a'.repeat(48));
    const before = fingerprint(work);

    const root = join(work, 'news-monitor-1.5.0-windows-x64', 'news-monitor-1.5.0');
    const dir = join(root, 'local', 'monitor');
    // 묶음에 담겨 온 것: 만든 PC 의 설정, 더 먼저 저장한 키, 로고
    put(join(dir, 'settings.json'), validateSettings(structuredClone(DEFAULT_SETTINGS)));
    put(join(dir, KEY_IMPORT_FILE), keyImportText(NEW_KEY, 1700000001000));
    put(join(dir, 'brand', 'logo.png'), 'new logo');
    assert.deepEqual(previousApps(root).map((p) => p.slice(work.length + 1).replaceAll('\\', '/')).sort(), ['news-monitor-1.3.0', 'news-monitor-1.4.0-windows-x64', 'news-monitor-1.4.0-windows-x64/news-monitor-1.4.0', 'news-monitor-1.5.0-windows-x64']);

    const ks = keyStore(dir, { crypto: fakeCrypto });
    const got = await adoptPrevious({ root, dir, keystore: ks, now: 999, log: quiet });
    assert.deepEqual(got, { at: 999, version: '1.4.0', app: prevApp, lastCheck: 200, alerts: 2, reports: 1, settings: true, key: true });
    const s = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'));
    assert.deepEqual(s.sounds.high, { file: 'Windows Notify Calendar.wav', times: 2 }, '쓰던 소리');
    assert.deepEqual(s.rules[0].terms, ['OO회사']);
    assert.equal(s.rules[2].lowerRelated, true, '없던 칸은 새 기본값');
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8')).alerts.map((a) => a.id), ['a', 'b']);
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'reports', 'index.json'), 'utf8')).reports.map((r) => r.id), [report.id], '모양이 이상하거나 폴더가 없는 보고서는 뺀다');
    assert.equal(readFileSync(join(dir, 'reports', report.id, report.docx), 'utf8'), `docx ${report.id}`);
    assert.equal(readFileSync(join(dir, 'brand', 'logo.png'), 'utf8'), 'new logo', '묶음에 있는 것은 그대로');
    assert.equal(readFileSync(join(dir, 'brand', 'report-template.pptx'), 'utf8'), 'old report-template.pptx', '없는 것만 가져온다');
    assert.equal(await ks.load(), OLD_KEY, '나중에 저장한 키');
    assert.ok(!existsSync(join(dir, KEY_IMPORT_FILE)), '쓰지 않게 된 평문 키는 지운다');
    assert.ok(!existsSync(join(dir, 'ui-token')), '접속 열쇠는 옮기지 않는다');
    assert.deepEqual(adoptedInfo(dir), got);
    rmSync(join(work, 'news-monitor-1.5.0-windows-x64'), { recursive: true });
    assert.equal(fingerprint(work), before, '이전 폴더는 읽기만 한다');
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('이어받기는 처음 켤 때 한 번만: 쓰던 폴더이거나 옆에 이전 버전이 없으면 아무것도 바꾸지 않는다', async () => {
  const work = mkdtempSync(join(tmpdir(), 'sb-adopt2-'));
  try {
    const root = join(work, 'news-monitor-1.5.0');
    const dir = join(root, 'local', 'monitor');
    const ks = keyStore(dir, { crypto: fakeCrypto });
    mkdirSync(dir, { recursive: true });
    oldApp(join(work, 'other-app')); // 이름이 다른 폴더는 보지 않는다
    assert.equal(await adoptPrevious({ root, dir, keystore: ks, log: quiet }), null);
    assert.ok(existsSync(join(dir, ADOPT_FILE)), '살펴봤다는 표시');
    assert.equal(adoptedInfo(dir), null);
    // 그 뒤에 이전 버전 폴더가 생겨도 다시 하지 않는다
    oldApp(join(work, 'news-monitor-1.4.0'), { alerts: [{ id: 'a' }] });
    assert.equal(await adoptPrevious({ root, dir, keystore: ks, log: quiet }), null);
    assert.ok(!existsSync(join(dir, 'state.json')));
    // 이미 쓰던 폴더(확인 기록이 있음)
    const used = oldApp(join(work, 'news-monitor-9.9.9'), { lastCheck: 5, alerts: [{ id: 'mine' }] });
    const before = fingerprint(used);
    assert.equal(await adoptPrevious({ root: join(work, 'news-monitor-9.9.9'), dir: used, keystore: keyStore(used, { crypto: fakeCrypto }), log: quiet }), null);
    assert.equal(fingerprint(used), before);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('이어받는 API 키: 나중에 저장한 쪽, 풀 수 없는 키면 담아 온 키, 보안 프로그램이 막은 것이면 그대로 둔다', async () => {
  const work = mkdtempSync(join(tmpdir(), 'sb-adopt3-'));
  try {
    const prev = oldApp(join(work, 'news-monitor-1.4.0'));
    await keyStore(prev, { crypto: fakeCrypto }).save(OLD_KEY, 1700000005000);
    const fresh = (name, packedAt) => {
      const root = join(work, name, 'app');
      const dir = join(root, 'local', 'monitor');
      if (packedAt !== undefined) put(join(dir, KEY_IMPORT_FILE), keyImportText(NEW_KEY, packedAt));
      return { root, dir };
    };
    // root 의 한 단계 위에서 찾으므로 work/<이름>/app → work 의 news-monitor-1.4.0
    const later = fresh('later', 1700000009000);
    const ks1 = keyStore(later.dir, { crypto: fakeCrypto });
    assert.equal((await adoptPrevious({ ...later, keystore: ks1, log: quiet })).key, false);
    assert.equal((await ks1.importPending()).hint, NEW_KEY.slice(-4), '담아 온 키가 더 나중이면 그것을 쓴다');

    const bad = fresh('other-user', 1);
    const ks2 = keyStore(bad.dir, { crypto: { ...fakeCrypto, unprotect: async () => { throw new Error('다른 사용자의 키'); } } });
    assert.equal((await adoptPrevious({ ...bad, keystore: ks2, log: quiet })).key, false);
    assert.ok(!existsSync(join(bad.dir, 'api-key.json')) && existsSync(join(bad.dir, KEY_IMPORT_FILE)), '풀 수 없는 키는 두지 않고 담아 온 키를 남긴다');

    const blocked = fresh('blocked');
    const ks3 = keyStore(blocked.dir, { crypto: { ...fakeCrypto, unprotect: async () => { throw Object.assign(new Error('막힘'), { code: 'blocked' }); } } });
    assert.equal((await adoptPrevious({ ...blocked, keystore: ks3, log: quiet })).key, true);
    assert.equal(ks3.info().hint, OLD_KEY.slice(-4), '키가 틀린 것이 아니므로 그대로 둔다');
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  // 저장한 때는 키 옮기기 파일의 주석 줄에
  assert.equal(importSavedAt(keyImportText(OLD_KEY, 1700000005000.4)), 1700000005000);
  assert.equal(parseKeyImport(keyImportText(OLD_KEY, 1700000005000)), OLD_KEY);
  assert.equal(importSavedAt(keyImportText(OLD_KEY)), 0);
  assert.equal(importSavedAt(undefined), 0);
});

test('자동으로 켜기: 고를 때만 시작프로그램 폴더에 파일 하나, 끄면 지우고, 직접 만든 같은 이름의 파일은 건드리지 않는다', () => {
  const work = mkdtempSync(join(tmpdir(), 'sb-auto-'));
  try {
    const startup = join(work, 'Startup');
    mkdirSync(startup);
    const mk = (name) => {
      const root = join(work, name);
      put(join(root, 'news-monitor.bat'), '@echo off\r\n');
      return { root, bat: join(root, 'news-monitor.bat'), auto: autostart({ root, dir: startup, platform: 'win32' }) };
    };
    const file = join(startup, AUTOSTART_FILE);
    const a = mk('news-monitor-1.5.0 100%완료');
    assert.deepEqual(a.auto.status(), { supported: true, on: false });
    assert.equal(a.auto.follow(), false, '켜 두지 않았으면 만들지 않는다');
    assert.deepEqual(readdirSync(startup), []);
    assert.deepEqual(a.auto.set(true), { supported: true, on: true });
    const text = readFileSync(file, 'utf8');
    assert.ok(text.includes(`"${a.bat.replace('%', '%%')}"`), '경로의 % 는 두 번');
    assert.ok(!/[^\r]\n/.test(text), 'CRLF');
    assert.ok(text.indexOf('chcp 65001') < text.indexOf('if exist') && /^[\x00-\x7f]*$/.test(text.slice(0, text.indexOf('if exist'))), '한글 경로는 코드 페이지를 바꾼 다음 줄부터');
    assert.equal(a.auto.follow(), false, '이미 이 폴더를 켠다');

    // 옛 버전이 켜지게 되어 있으면 새 버전이 켜지게 바꾼다
    const old = mk('news-monitor-1.4.9');
    writeFileSync(file, autostartText(old.bat, '1.4.9'));
    assert.deepEqual(a.auto.status(), { supported: true, on: false, other: old.bat });
    assert.equal(a.auto.follow(), true);
    assert.equal(a.auto.status().on, true);
    // 더 새 버전이 켜지게 되어 있으면 옛 버전을 한 번 켰다고 돌려놓지 않는다. 그 폴더를 지웠으면 바꾼다
    const next = mk('news-monitor-9.0.0');
    writeFileSync(file, autostartText(next.bat, '9.0.0'));
    assert.equal(a.auto.follow(), false);
    assert.equal(a.auto.status().other, next.bat);
    rmSync(next.root, { recursive: true });
    assert.equal(a.auto.follow(), true);

    assert.deepEqual(a.auto.set(false), { supported: true, on: false });
    assert.deepEqual(readdirSync(startup), []);
    // 사용자가 직접 만든 같은 이름의 파일
    writeFileSync(file, 'start notepad');
    assert.throws(() => a.auto.set(true), /이름이 같은 다른 파일/);
    assert.throws(() => a.auto.set(false), /이름이 같은 다른 파일/);
    assert.equal(a.auto.follow(), false);
    assert.equal(readFileSync(file, 'utf8'), 'start notepad');

    // 쓸 수 없는 곳: Windows 가 아님, 실행 파일이 없음, 시작프로그램 폴더 없음, 네트워크 폴더
    assert.equal(autostart({ root: a.root, dir: startup, platform: 'linux' }).status().supported, false);
    assert.equal(autostart({ root: join(work, '없음'), dir: startup, platform: 'win32' }).status().supported, false);
    assert.equal(autostart({ root: a.root, dir: '', platform: 'win32' }).status().supported, false);
    assert.equal(autostart({ root: '\\\\server\\share\\news-monitor', dir: startup, platform: 'win32' }).status().supported, false);
    assert.throws(() => autostart({ root: a.root, dir: '', platform: 'win32' }).set(true), /쓸 수 없습니다/);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  assert.ok(compareVersions('1.10.0', '1.9.9') > 0 && compareVersions('1.5.0', '1.5.0') === 0 && compareVersions('이상함', '1.0.0') < 0);
});

test('화면 안내: 오래 꺼져 있던 기간은 사흘, 이어받은 것은 이레 동안만', () => {
  const now = Date.parse('2026-12-22T03:32:00Z');
  const gap = { from: Date.parse('2026-12-09T12:06:00Z'), to: now };
  const adopted = { at: now, version: '1.4.0', settings: true, alerts: 158, reports: 2, key: true };
  const [g, a] = monitorNotices({ adopted, gap, moved: true, now });
  assert.match(g.text, /^12\.09 21:06부터 12\.22 12:32까지 뉴스를 확인하지 못했습니다/);
  assert.match(g.text, /최근 2일 치만/);
  assert.equal(g.brief, true);
  assert.equal(a.text, '이전 버전(1.4.0)에서 설정, 알림 158건, 보고서 2건, API 키를 이어받았습니다. 이전 폴더는 그대로 두었습니다. 자동으로 켜기도 이 버전으로 바꿨습니다.');
  assert.deepEqual(monitorNotices({ adopted: { ...adopted, reports: 0, key: false }, now }).map((n) => n.text), ['이전 버전(1.4.0)에서 설정, 알림 158건을 이어받았습니다. 이전 폴더는 그대로 두었습니다.']);
  const DAY = 24 * 3600e3;
  assert.deepEqual(monitorNotices({ adopted, gap, now: now + 4 * DAY }).map((n) => n.id), [`adopted-${now}`]);
  assert.deepEqual(monitorNotices({ adopted, gap, now: now + 8 * DAY }), []);
  assert.deepEqual(monitorNotices({ now }), []);
});

test('브리핑 웹 주소: 저장소의 origin 이 GitHub 일 때만 Pages 주소로', () => {
  const work = mkdtempSync(join(tmpdir(), 'sb-pages-'));
  try {
    const of = (url) => {
      put(join(work, '.git', 'config'), `[core]\n\tbare = false\n[remote "origin"]\n\turl = ${url}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n[branch "main"]\n\tremote = origin\n`);
      return pagesUrl(work);
    };
    assert.equal(pagesUrl(work), '', '저장소가 아님');
    assert.equal(of('https://github.com/Some-User/sec-brief.git'), 'https://some-user.github.io/sec-brief');
    assert.equal(of('git@github.com:some-user/sec-brief.git'), 'https://some-user.github.io/sec-brief');
    assert.equal(of('https://token@github.com/some-user/sec-brief'), 'https://some-user.github.io/sec-brief', '주소에 섞인 로그인 정보는 넣지 않는다');
    assert.equal(of('https://github.com/some-user/some-user.github.io.git'), 'https://some-user.github.io');
    assert.equal(of('https://gitlab.com/some-user/sec-brief.git'), '');
    assert.equal(of('https://evil.example/github.com/some-user/sec-brief.git'), '');
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

/** 뉴스 출처 없이 도는 모니터 설정(바깥으로 나가지 않는다) */
const CFG = { news: { feeds: [] }, site: { url: '' } };
const noStartup = { status: () => ({ supported: false, on: false }), set: quiet, follow: () => false };
const freePort = () =>
  new Promise((resolve) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

test('겹쳐 켜기: 같은 폴더면 화면만 열고, 다른 폴더(이전 버전)나 다른 프로그램이면 무엇을 할지 알린다', async () => {
  const work = mkdtempSync(join(tmpdir(), 'sb-join-'));
  const logs = [];
  let on = null;
  let other = null;
  try {
    const port = await freePort();
    const root = join(work, 'news-monitor-1.5.0');
    const dir = join(root, 'local', 'monitor');
    oldApp(join(work, 'news-monitor-1.4.0'), { alerts: [{ id: 'a', title: '알림', level: 'info', detectedAt: Date.now() }], lastCheck: Date.now() - 1000 });
    const opts = { port, open: false, startup: noStartup, log: (m) => logs.push(m) };
    on = await runMonitor(CFG, { ...opts, dir, root });
    assert.equal(on.monitor.state.alerts.length, 1, '켜면서 이전 버전의 알림을 이어받았다');
    assert.ok(logs.some((l) => l.includes('이전 버전(1.4.0)에서 이어받았습니다')), logs.join('\n'));
    const ping = await (await fetch(`http://127.0.0.1:${port}/api/ping`)).json();
    assert.equal(ping.version, MONITOR_VERSION);
    // 같은 폴더에서 한 번 더
    logs.length = 0;
    assert.equal(await runMonitor(CFG, { ...opts, dir, root }), null);
    assert.match(logs.join('\n'), /이미 켜져 있습니다/);
    // 다른 폴더에서
    const elsewhere = join(work, 'other', 'news-monitor-1.6.0');
    await assert.rejects(runMonitor(CFG, { ...opts, dir: join(elsewhere, 'local', 'monitor'), root: elsewhere }), (err) => {
      assert.match(err.message, new RegExp(`다른 폴더에서 켠 보안뉴스 모니터\\(버전 ${MONITOR_VERSION}\\)가 이미 켜져 있습니다`));
      assert.match(err.message, /검은 창.*닫고 news-monitor\.bat 을 다시 실행/);
      return true;
    });
    assert.ok(!existsSync(join(elsewhere, 'local', 'monitor', ADOPT_FILE)), '켜지 못했으면 이어받지도 않는다(다음에 제대로 켤 때 한다)');
    on.stop();
    on = null;

    // 1.4.0 까지는 /api/ping 이 버전을 알려 주지 않는다. 다른 프로그램이면 포트를 바꾸라고 한다
    // (다른 포트에서: 앞 모니터와 맺은 연결이 남아 있을 수 있다)
    const port2 = await freePort();
    let answer = { app: 'sec-brief-monitor' };
    other = createServer((req, res) => {
      res.writeHead(req.url === '/api/ping' ? 200 : 403, { 'content-type': 'application/json' });
      res.end(JSON.stringify(answer));
    });
    await new Promise((r) => other.listen(port2, '127.0.0.1', r));
    await assert.rejects(runMonitor(CFG, { ...opts, port: port2, dir, root }), /다른 폴더에서 켠 보안뉴스 모니터가 이미 켜져 있습니다/);
    answer = { hello: 1 };
    await assert.rejects(runMonitor(CFG, { ...opts, port: port2, dir, root }), new RegExp(`포트 ${port2} 를 다른 프로그램이 쓰고 있습니다\\. --port`));
  } finally {
    on?.stop();
    other?.close();
    other?.closeAllConnections();
    rmSync(work, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('화면 서버: 버전·안내·자동으로 켜기 상태를 주고, 바꾸는 요청은 접속 열쇠가 있어야', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-srv5-'));
  let s = validateSettings(structuredClone(DEFAULT_SETTINGS));
  const monitor = createMonitor({ cfg: CFG, dir, getSettings: () => s, getFeed: async () => [], log: quiet });
  monitor.state.alerts = Array.from({ length: 410 }, (_, i) => ({ id: `n${i}`, level: i === 409 ? 'urgent' : 'info', title: `알림 ${i}`, detectedAt: 1000 - i }));
  let on = false;
  const startup = {
    status: () => ({ supported: true, on }),
    set: (v) => {
      if (v === true && on) throw Object.assign(new Error('이름이 같은 다른 파일'), { code: 'autostart' });
      on = v;
      return { supported: true, on };
    },
  };
  const srv = await startServer({ monitor, dir, cfg: CFG, getSettings: () => s, setSettings: (x) => (s = x), schedule: () => ({ nextCheck: 0 }), port: 0, play: quiet, startup, notices: () => [{ id: 'x', text: '안내' }] });
  const base = `http://127.0.0.1:${srv.port}`;
  const post = (path, body, token = srv.token) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-monitor-token': token }, body: JSON.stringify(body) });
  try {
    const st = await (await fetch(`${base}/api/state`, { headers: { 'x-monitor-token': srv.token } })).json();
    assert.equal(st.status.version, MONITOR_VERSION);
    assert.deepEqual(st.notices, [{ id: 'x', text: '안내' }]);
    assert.deepEqual(st.autostart, { supported: true, on: false });
    assert.equal(st.briefUrl, '', '브리핑 주소를 모르면 링크를 내지 않는다');
    assert.equal(st.alerts.length, 400);
    assert.ok(st.alerts.some((a) => a.level === 'urgent'), '가장 오래된 긴급 알림이 참고에 밀려나지 않는다');
    assert.equal((await post('/api/autostart', { on: true }, 'x'.repeat(48))).status, 403);
    assert.equal(on, false);
    assert.deepEqual(await (await post('/api/autostart', { on: true })).json(), { ok: true, autostart: { supported: true, on: true } });
    const again = await post('/api/autostart', { on: true });
    assert.equal(again.status, 400);
    assert.match((await again.json()).message, /이름이 같은 다른 파일/, '못 바꾼 까닭을 화면에 준다');
    await post('/api/autostart', { on: 'yes' });
    assert.equal(on, false, 'true 가 아니면 끄기');
  } finally {
    srv.server.close();
    srv.server.closeAllConnections();
    rmSync(dir, { recursive: true, force: true });
  }
});
