// 보안뉴스 모니터 실행: 화면 서버를 열고, 바로 한 번 확인한 뒤 설정한 주기(기본 10분)마다 확인한다.
// 이미 켜져 있으면(같은 포트에 모니터가 있으면) 새로 켜지 않고 그 화면만 연다.
import { spawn } from 'node:child_process';
import { createServer as createNetServer } from 'node:net';
import { join } from 'node:path';
import { ROOT } from '../config.mjs';
import { adoptPrevious, adoptedInfo } from './adopt.mjs';
import { autostart } from './autostart.mjs';
import { pagesUrl } from './brief-site.mjs';
import { monitorNotices } from './notices.mjs';
import { createReportJobs } from './report/jobs.mjs';
import { KEY_IMPORT_FILE, keyStore } from './report/keystore.mjs';
import { loadSettings } from './rules.mjs';
import { APP_ID, loadUiToken, startServer } from './server.mjs';
import { playSound } from './sound.mjs';
import { MONITOR_VERSION } from './version.mjs';
import { createMonitor } from './watch.mjs';

export const MONITOR_DIR = join(ROOT, 'local', 'monitor');
export const MONITOR_PORT = 4840;
export { MONITOR_VERSION };
/** 출처를 한 곳도 읽지 못했으면(로그인 직후·절전에서 깬 직후에는 인터넷이 아직 안 된다) 주기를 기다리지 않고 이만큼 뒤에 다시 확인한다 */
const RETRY_MS = 60e3;

/**
 * 명령줄 → runMonitor 옵션. 쓸 수 있는 것: --port 번호(--port=번호), --no-open
 * @returns {{port: number, open: boolean}}
 */
export function monitorArgs(argv) {
  let port = MONITOR_PORT;
  let open = true;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--no-open') open = false;
    else if (a === '--port' || a.startsWith('--port=')) {
      port = Number(a === '--port' ? argv[++i] : a.slice('--port='.length));
      if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('--port 는 1024~65535 사이 번호입니다.');
    } else throw new Error(`알 수 없는 옵션입니다: ${a} (쓸 수 있는 것: --port 번호, --no-open)`);
  }
  return { port, open };
}

/**
 * 기본 브라우저로 화면을 연다. 탐색기(explorer.exe)는 ?k= 가 붙은 주소를 브라우저에 넘기지 못하고 '문서' 폴더를 연다
 * (2026-12-07 일반 권한으로 확인) → cmd 의 start 를 쓴다. cmd 가 따로 읽는 글자(& | ^ % < > " 공백)가 섞이지 않게
 * 이 프로그램이 만드는 모양의 주소만 연다.
 */
export function browserCommand(url) {
  if (!/^http:\/\/127\.0\.0\.1:\d{1,5}\/(?:\?k=[0-9a-f]{48})?$/.test(url)) return null;
  return ['cmd.exe', ['/d', '/c', 'start', '""', url]];
}

function openBrowser(url) {
  const cmd = browserCommand(url);
  if (!cmd) return;
  try {
    const child = spawn(cmd[0], cmd[1], { detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true });
    child.on('error', () => {});
    child.unref();
  } catch {
    // 브라우저를 못 열면 창에 적힌 주소를 직접 연다
  }
}

/** 그 포트에 켜져 있는 모니터({app, version — 1.4.0 까지는 없음}). 모니터가 아니면 null */
async function runningMonitor(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/ping`, { signal: AbortSignal.timeout(3000) });
    const x = await res.json();
    return x.app === APP_ID ? x : null;
  } catch {
    return null;
  }
}

/** 켜져 있는 모니터가 이 폴더의 것인지: 이 폴더의 접속 열쇠로 열리는지 본다 */
async function sameFolder(port, token) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/state`, { headers: { 'x-monitor-token': token }, signal: AbortSignal.timeout(5000) });
    await res.body?.cancel();
    return res.ok;
  } catch {
    return false;
  }
}

/** 포트를 쓸 수 있는지(잠깐 열어 보고 닫는다) */
function portFree(port) {
  return new Promise((resolve, reject) => {
    const s = createNetServer();
    s.once('error', (err) => (err.code === 'EADDRINUSE' ? resolve(false) : reject(err)));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });
}

/** 포트가 이미 쓰이고 있을 때: 이 폴더의 모니터면 화면만 열고(null), 아니면 무엇을 해야 하는지 알리는 오류 */
async function joinRunning({ port, dir, open, log }) {
  const other = `--port 로 다른 번호를 주세요(예: --port ${port === MONITOR_PORT ? port + 1 : MONITOR_PORT + 1}).`;
  const running = await runningMonitor(port);
  if (!running) throw new Error(`포트 ${port} 를 다른 프로그램이 쓰고 있습니다. ${other}`);
  const token = loadUiToken(dir);
  if (!(await sameFolder(port, token))) {
    // 새 버전을 켰는데 옛 버전 창이 아직 켜져 있는 경우. 이 폴더의 열쇠로는 그 화면을 열 수 없다
    throw new Error(
      `다른 폴더에서 켠 보안뉴스 모니터${running.version ? `(버전 ${running.version})` : ''}가 이미 켜져 있습니다. ` +
        `먼저 켜 둔 검은 창(제목: Security News Monitor)을 닫고 news-monitor.bat 을 다시 실행하세요. 함께 켜 두려면 ${other}`,
    );
  }
  log(`보안뉴스 모니터가 이미 켜져 있습니다 — 화면을 엽니다: http://127.0.0.1:${port}/?k=${token}`);
  if (open) openBrowser(`http://127.0.0.1:${port}/?k=${token}`);
  return null;
}

/**
 * @param {object} cfg loadConfig() 결과
 * @param {{port?:number, open?:boolean, dir?:string, root?:string, startup?:object, log?:Function}} opts
 *   root: 프로그램 폴더(이전 버전을 그 옆에서 찾는다), startup: autostart() 결과(시험에서 바꿔 넣는다)
 */
export async function runMonitor(cfg, { port = MONITOR_PORT, open = true, dir = MONITOR_DIR, root = ROOT, startup = autostart({ root }), log = console.log } = {}) {
  if (!(await portFree(port))) return joinRunning({ port, dir, open, log });
  // 알림 기사로 보고서 만들기(Claude API) — 키는 이 PC 의 local/monitor/api-key.json(Windows 암호화)
  const keystore = keyStore(dir);
  // 새 버전 폴더를 처음 켜면 옆에 있는 이전 버전의 설정·알림·보고서·키를 이어받는다(설정을 읽기 전에)
  const adopted = await adoptPrevious({ root, dir, keystore, log });
  if (adopted) {
    log(`이전 버전${adopted.version ? `(${adopted.version})` : ''}에서 이어받았습니다: ` +
      `설정 ${adopted.settings ? '예' : '아니요'} · 알림 ${adopted.alerts}건 · 보고서 ${adopted.reports}건${adopted.key ? ' · API 키' : ''}  (${adopted.app} — 이전 폴더는 그대로 두었습니다)`);
  }
  let settings = loadSettings(dir);
  if (settings.broken) log(`! 설정 파일(${join(dir, 'settings.json')})을 읽지 못해 기본 설정으로 동작합니다. 화면에서 다시 저장하세요.`);
  let srv = null;
  let timer = null;
  let nextCheck = 0;

  const alarm = (level) => {
    const s = settings;
    if (s.muted || s.muteUntil > Date.now()) return;
    const v = s.sounds?.[level];
    if (v?.file && v.times > 0) playSound(v.file, v.times, { cacheDir: join(dir, 'sounds') });
  };
  const monitor = createMonitor({ cfg, dir, getSettings: () => settings, alarm, log, onChange: (info) => srv?.broadcast(info) });
  // 배포판에 담아 온 키가 있으면 화면을 열기 전에 이 PC 의 Windows 암호화로 옮긴다(평문 파일은 지운다)
  try {
    const moved = await keystore.importPending();
    if (moved?.ok) {
      log(`배포판에 담아 온 Claude API 키(끝 ${moved.hint})를 이 PC 의 Windows 암호화 저장소로 옮겼습니다.` +
        (moved.removed ? '' : ` 평문 파일(${join(dir, KEY_IMPORT_FILE)})을 지우지 못했으니 직접 지우세요.`));
    } else if (moved) {
      log(`! ${join(dir, KEY_IMPORT_FILE)} 에서 API 키를 찾지 못해 옮기지 않았습니다. 화면의 설정에서 키를 등록한 뒤 이 파일을 지우세요.`);
    }
  } catch (err) {
    log(`! 배포판에 담아 온 API 키를 이 PC 에 저장하지 못했습니다(${err.hint ? `${err.message}. ${err.hint}` : err.message}). ${KEY_IMPORT_FILE} 은 그대로 두었으니 다음에 켤 때 다시 시도합니다.`);
  }
  const reports = createReportJobs({
    dir,
    getSettings: () => settings,
    findAlert: (id) => monitor.state.alerts.find((a) => a.id === id),
    keystore,
    log,
    onChange: () => srv?.broadcast({ report: true }),
  });

  const plan = () => {
    clearTimeout(timer);
    const offline = monitor.state.sources.length > 0 && monitor.state.sources.every((s) => !s.ok);
    const ms = offline ? Math.min(RETRY_MS, settings.intervalMinutes * 60e3) : settings.intervalMinutes * 60e3;
    nextCheck = Date.now() + ms;
    timer = setTimeout(tick, ms);
  };
  async function tick() {
    srv?.broadcast({ running: true });
    try {
      await monitor.check();
    } catch (err) {
      log(`! 확인 중 오류: ${err.message}`);
    }
    plan();
    srv?.broadcast({ planned: true });
  }

  // 이전 버전에서 '자동으로 켜기'를 켜 두었으면 이제 이 폴더가 켜지게 바꾼다
  let moved = false;
  try {
    moved = startup.follow();
    if (moved) log('Windows 에 로그인할 때 이 폴더의 모니터가 켜지도록 자동 시작을 바꿨습니다.');
  } catch (err) {
    log(`! 자동 시작을 이 폴더로 바꾸지 못했습니다: ${err.message}. 화면의 설정에서 다시 켜세요.`);
  }

  // 화면 접속 열쇠(이 PC 의 이 사용자만 읽는 파일). 브라우저는 처음 열 때 주소(?k=)로 받아 기억한다
  const token = loadUiToken(dir);
  try {
    srv = await startServer({
      monitor,
      dir,
      cfg: { ...cfg, site: { ...cfg.site, url: cfg.site?.url || pagesUrl(root) } },
      port,
      token,
      getSettings: () => settings,
      setSettings: (s) => {
        const replan = s.intervalMinutes !== settings.intervalMinutes;
        settings = s;
        if (replan) plan();
      },
      schedule: () => ({ nextCheck }),
      reports,
      keystore,
      startup,
      notices: () => monitorNotices({ adopted: adoptedInfo(dir), gap: monitor.state.gap, moved, now: Date.now() }),
    });
  } catch (err) {
    // 거의 동시에 두 번 켠 때(위에서 본 뒤 다른 창이 먼저 포트를 잡음)
    if (err.code === 'EADDRINUSE') return joinRunning({ port, dir, open, log });
    throw err;
  }

  log(`보안뉴스 모니터를 켰습니다: ${srv.url}  (버전 ${MONITOR_VERSION} · 이 창을 닫으면 모니터도 꺼집니다)`);
  log(`화면 주소(접속 열쇠 포함 — 브라우저가 열리지 않으면 이 주소를 여세요): ${srv.url}?k=${token}`);
  log(`설정·기록: ${dir}`);
  if (open) openBrowser(`${srv.url}?k=${token}`);
  await tick();
  return { srv, monitor, reports, stop: () => { clearTimeout(timer); reports.stopAll(); srv.server.close(); } };
}
