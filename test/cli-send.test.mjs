// 실제 CLI(send --scheduled)를 가짜 시각·가짜 Microsoft 서버로 실행해 정시 실행의 기다리기·건너뛰기·예비 경고를 시험한다.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { ROOT } from '../src/config.mjs';
import { saveBrief } from '../src/store.mjs';
import { startFakeSmtp } from './fake-smtp.mjs';
import { sampleBrief } from './fixtures.mjs';

const DATE = '2026-10-29';
const mails = [];
let graphError = null;
let authError = null;
let server;
let base;

before(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const json = (status, obj) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(obj));
      if (req.url === '/auth/token') {
        if (authError) return json(400, authError);
        return json(200, { access_token: 'acc', refresh_token: 'rt-next', scope: 'https://graph.microsoft.com/Mail.Send https://graph.microsoft.com/User.Read', expires_in: 3600 });
      }
      if (req.url.startsWith('/graph/me/sendMail')) {
        if (graphError) return json(graphError.status, graphError.body);
        mails.push(JSON.parse(body).message.subject);
        return res.writeHead(202).end();
      }
      if (req.url.startsWith('/graph/me')) return json(200, { mail: null, userPrincipalName: 'sender@outlook.kr' });
      return json(404, {});
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

function dataDir() {
  const dir = mkdtempSync(join(tmpdir(), 'sb-cli-'));
  saveBrief(dir, sampleBrief({ date: DATE }), '# 시험');
  return dir;
}

/** DATE 의 KST 시각(HH:MM:SS)에 GitHub Actions 안인 것처럼 `send --scheduled` 를 실행한다 */
function send(dir, kstTime, event = 'workflow_dispatch') {
  return cli(dir, { kstTime, event });
}

/** 가짜 날짜·시각에 CLI 명령을 실행한다 (기본: DATE, `send --scheduled`) */
function cli(dir, { date = DATE, kstTime = '07:30:00', event = 'workflow_dispatch', args = ['send', '--scheduled'], extraEnv = {} } = {}) {
  const env = {
    ...process.env,
    GITHUB_OUTPUT: '', // 이 시험이 GitHub Actions 에서 돌 때 바깥 작업의 출력 파일에 쓰지 않게
    FAKE_NOW: `${date}T${kstTime}+09:00`,
    GITHUB_ACTIONS: 'true',
    GITHUB_EVENT_NAME: event,
    SEC_BRIEF_DATA_DIR: dir,
    SITE_URL: 'https://u.github.io/sec-brief',
    OUTLOOK_AUTH_BASE: `${base}/auth`,
    GRAPH_BASE: `${base}/graph`,
    OUTLOOK_CLIENT_ID: '0a1b2c3d-1111-2222-3333-444455556666',
    OUTLOOK_REFRESH_TOKEN: 'seed-rt',
    MAIL_TO: 'me@example.org',
    // 저장소의 .env(로컬 비밀값)가 끼어들어 실제로 보내거나 Google 뉴스를 부르지 않게, 빈 값 대신 공백으로 막는다(공백은 '설정 없음')
    KAKAO_REST_API_KEY: ' ',
    KAKAO_REFRESH_TOKEN: ' ',
    SMTP_HOST: ' ',
    MAIL_TITLE: ' ',
    MAIL_NEWS_KEYWORD: ' ',
    ASSET_URL: ' ',
    ...extraEnv,
  };
  const clock = pathToFileURL(join(ROOT, 'test', 'fake-clock.mjs')).href;
  const started = Date.now();
  return new Promise((resolve) => {
    const p = spawn(process.execPath, ['--import', clock, join(ROOT, 'src', 'cli.mjs'), ...args], { cwd: ROOT, env });
    // 기다리기 판단이 고장 나면 몇 시간씩 멈추므로 시험은 20초에 끊는다
    const timer = setTimeout(() => p.kill(), 20000);
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (out += d));
    p.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, out, ms: Date.now() - started });
    });
  });
}

test('정시 실행(외부 호출): 07:20 전에 끝나면 발송 시각까지 기다렸다 보낸다', async () => {
  const dir = dataDir();
  const before = mails.length;
  const r = await send(dir, '07:19:57');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /발송 시각\(07:20 KST\)까지 1분 기다립니다/);
  assert.ok(r.ms >= 2000, `기다리지 않음: ${r.ms}ms`);
  assert.match(r.out, /메일 발송 완료 \(Outlook, 받는 사람 1명\): 2026-10-29/);
  assert.equal(mails.length, before + 1);
  assert.ok(!/예비 예약 실행이 보냈습니다/.test(r.out), '정시 실행에는 예비 경고 없음');
  rmSync(dir, { recursive: true, force: true });
});

test('정시 실행을 밤중에 부르면 기다리지 않고(작업 시간 제한 초과) 이번에는 보내지 않는다', async () => {
  const dir = dataDir();
  const before = mails.length;
  const r = await send(dir, '01:00:00');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /::notice::발송 시각\(07:20 KST\)까지 380분 남아 이번 실행에서는 보내지 않습니다/);
  assert.equal(mails.length, before);
  assert.ok(r.ms < 30000);
  rmSync(dir, { recursive: true, force: true });
});

test('GitHub 예비 예약이 보내면 늦은 발송 경고, 이미 보낸 날은 경고 없이 건너뜀', async () => {
  const dir = dataDir();
  const r = await send(dir, '08:31:00', 'schedule');
  assert.equal(r.code, 0, r.out);
  assert.ok(!/기다립니다/.test(r.out));
  assert.match(r.out, /메일 발송 완료/);
  assert.match(r.out, /::warning::GitHub 예비 예약 실행이 보냈습니다\(늦은 발송\)/);

  const again = await send(dir, '09:42:00', 'schedule');
  assert.equal(again.code, 0, again.out);
  assert.match(again.out, /2026-10-29 브리핑 메일은 이미 보냈습니다/);
  assert.ok(!/예비 예약 실행이 보냈습니다/.test(again.out));
  rmSync(dir, { recursive: true, force: true });
});

test('정시·예약 실행은 주말·공휴일에 보내지 않고, 직접 실행은 쉬는 날에도 보낸다', async () => {
  const dir = dataDir();
  const before = mails.length;
  const sat = await cli(dir, { date: '2026-10-31' });
  assert.equal(sat.code, 0, sat.out);
  assert.match(sat.out, /::notice::10\.31\(토\)은 쉬는 날\(토요일\)이라 보내지 않습니다/);
  const xmas = await cli(dir, { date: '2026-12-25', event: 'schedule' });
  assert.equal(xmas.code, 0, xmas.out);
  assert.match(xmas.out, /쉬는 날\(성탄절\)이라 보내지 않습니다/);
  assert.equal(mails.length, before);
  const manual = await cli(dir, { date: '2026-10-31', args: ['send'] });
  assert.equal(manual.code, 0, manual.out);
  assert.match(manual.out, /메일 발송 완료 \(Outlook, 받는 사람 1명\): 2026-10-29/, '가장 최근 브리핑');
  assert.equal(mails.length, before + 1);
  rmSync(dir, { recursive: true, force: true });
});

test('workday: 워크플로가 읽는 proceed 값 — 정시·예약 실행은 쉬는 날 false, 직접 실행은 true', async () => {
  const dir = dataDir();
  const file = join(dir, 'github-output.txt');
  const day = async (date, scheduled) => {
    writeFileSync(file, '');
    const r = await cli(dir, { date, args: ['workday', ...(scheduled ? ['--scheduled'] : [])], extraEnv: { GITHUB_OUTPUT: file } });
    assert.equal(r.code, 0, r.out);
    return { out: r.out, run: readFileSync(file, 'utf8').trim() };
  };
  assert.equal((await day('2026-10-29', true)).run, 'proceed=true');
  const sat = await day('2026-10-31', true);
  assert.equal(sat.run, 'proceed=false');
  assert.match(sat.out, /::notice::10\.31\(토\)은 쉬는 날\(토요일\)이라 브리핑을 만들지도 보내지도 않습니다/);
  assert.equal((await day('2027-09-15', true)).run, 'proceed=false', '추석');
  assert.equal((await day('2027-02-09', true)).run, 'proceed=false', '대체공휴일');
  const manual = await day('2026-12-25', false);
  assert.equal(manual.run, 'proceed=true', '직접 실행은 공휴일에도');
  assert.match(manual.out, /쉬는 날\(성탄절\)이지만 직접 실행이라 만듭니다/);
  // 2026-12-03 02:04·12-04 06:13: 전날 GitHub 예약이 19~23시간 밀려 새벽에 돌아 정시(07:00)보다 먼저 수집했다 →
  // 가장 이른 예약(06:55) 전에 도는 예약 실행은 쉰다. 정시 호출(workflow_dispatch)·늦게 온 오늘 예약은 그대로
  const at = async (kstTime, event) => {
    writeFileSync(file, '');
    const r = await cli(dir, { kstTime, event, args: ['workday', '--scheduled'], extraEnv: { GITHUB_OUTPUT: file } });
    assert.equal(r.code, 0, r.out);
    return { out: r.out, run: readFileSync(file, 'utf8').trim() };
  };
  const stale = await at('06:13:00', 'schedule');
  assert.equal(stale.run, 'proceed=false');
  assert.match(stale.out, /::notice::지난 예약 실행이 늦게\(06:13 KST\) 돌았습니다/);
  assert.equal((await at('02:04:00', 'schedule')).run, 'proceed=false');
  assert.equal((await at('06:58:00', 'schedule')).run, 'proceed=true', '오늘 06:55 예약');
  assert.equal((await at('09:40:00', 'schedule')).run, 'proceed=true', '늦게 온 오늘 예약(예비)');
  assert.equal((await at('06:13:00', 'workflow_dispatch')).run, 'proceed=true', '정시 호출·직접 실행은 시각과 상관없이');
  const unknown = await day('2030-01-02', true);
  assert.equal(unknown.run, 'proceed=true');
  assert.match(unknown.out, /::warning::2030년 공휴일 자료가 없어/);
  rmSync(dir, { recursive: true, force: true });
});

// 2026-11-02 Microsoft 가 실제로 돌려준 응답: 발송에서 정지, 다음 실행부터는 토큰 갱신부터 막힘
const SUSPENDED = {
  status: 403,
  body: { error: { code: 'ErrorAccountSuspend', message: 'Account suspended. Follow the instructions in your Inbox to verify your account., WASCL UserAction verdict is not None. Actual verdict is Suspend, ShowTierUpgrade.' } },
};
const ABUSE_MODE = { error: 'invalid_grant', error_description: 'AADSTS70000: User account is found to be in service abuse mode. Trace ID: 1', error_codes: [70000] };

function smtpEnv(port) {
  return { SMTP_HOST: '127.0.0.1', SMTP_PORT: String(port), SMTP_SECURITY: 'none', SMTP_USER: 'backup@example.com', SMTP_PASS: 'app-pass', MAIL_TO: 'a@example.org,b@example.net' };
}

test('Outlook 계정 정지: 예비가 없으면 실패로 끝난다(2026-11-02 그대로)', async () => {
  graphError = SUSPENDED;
  const dir = dataDir();
  try {
    const r = await send(dir, '07:30:00');
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /메일 발송 실패: Outlook ErrorAccountSuspend: Account suspended/);
  } finally {
    graphError = null;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Gmail(SMTP)과 Outlook 이 다 있으면 Gmail 로 보낸다 — Outlook 이 정지돼도 상관없고, 같은 날 다시 보내지 않는다', async () => {
  const got = [];
  const smtp = await startFakeSmtp({ mails: got });
  graphError = SUSPENDED;
  const before = mails.length;
  const dir = dataDir();
  try {
    const r = await cli(dir, { extraEnv: smtpEnv(smtp.port) });
    assert.equal(r.code, 0, r.out);
    assert.ok(!/::warning::메일/.test(r.out), r.out);
    assert.match(r.out, /메일 발송 완료 \(SMTP, 받는 사람 2명\): 2026-10-29/);
    assert.equal(mails.length, before, 'Outlook 으로는 보내지 않음');
    assert.equal(got.length, 1, '메일이 한 통 나감');
    assert.ok(got[0].to.includes('<a@example.org>') && got[0].to.includes('<b@example.net>'), got[0].to.join());
    assert.equal(JSON.parse(readFileSync(join(dir, 'mail-state.json'), 'utf8')).last_sent, DATE, '발송 기록');

    const again = await cli(dir, { kstTime: '08:30:00', extraEnv: smtpEnv(smtp.port) });
    assert.equal(again.code, 0, again.out);
    assert.match(again.out, /2026-10-29 브리핑 메일은 이미 보냈습니다/);
    assert.equal(got.length, 1, '같은 날 두 번 보내지 않음');
  } finally {
    graphError = null;
    smtp.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Gmail(SMTP)이 실패하면 Outlook 예비로 보내고(경고), 예비까지 실패하면 두 이유를 모두 알린다', async () => {
  const got = [];
  const smtp = await startFakeSmtp({ mails: got, failAuth: () => true }); // 앱 비밀번호가 바뀐 날처럼 로그인 실패
  const before = mails.length;
  const dir = dataDir();
  const dir2 = dataDir();
  try {
    const r = await cli(dir, { extraEnv: smtpEnv(smtp.port) });
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /::warning::메일을 SMTP\(Gmail\)로 보내지 못해 예비\(Outlook\)로 보냈습니다 — Outlook 은 접수 뒤 반송할 수 있으니 받았는지 확인하세요: SMTP 로그인 실패/);
    assert.match(r.out, /메일 발송 완료 \(Outlook, 받는 사람 2명\): 2026-10-29/);
    assert.equal(mails.length, before + 1);
    assert.equal(got.length, 0);

    // 예비도 막힘(Outlook 토큰 갱신이 서비스 남용 모드)
    authError = ABUSE_MODE;
    const bad = await cli(dir2, { extraEnv: smtpEnv(smtp.port) });
    assert.equal(bad.code, 1, bad.out);
    assert.match(bad.out, /메일 발송 실패: SMTP 로그인 실패.*예비\(Outlook\)도 실패: Outlook invalid_grant AADSTS70000/);
  } finally {
    authError = null;
    smtp.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(dir2, { recursive: true, force: true });
  }
});
