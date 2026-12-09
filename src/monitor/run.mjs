// 보안뉴스 모니터 실행: 화면 서버를 열고, 바로 한 번 확인한 뒤 설정한 주기(기본 10분)마다 확인한다.
// 이미 켜져 있으면(같은 포트에 모니터가 있으면) 새로 켜지 않고 그 화면만 연다.
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { ROOT } from '../config.mjs';
import { createReportJobs } from './report/jobs.mjs';
import { KEY_IMPORT_FILE, keyStore } from './report/keystore.mjs';
import { loadSettings } from './rules.mjs';
import { APP_ID, loadUiToken, startServer } from './server.mjs';
import { playSound } from './sound.mjs';
import { createMonitor } from './watch.mjs';

export const MONITOR_DIR = join(ROOT, 'local', 'monitor');
export const MONITOR_PORT = 4840;
/** 모니터 배포판 버전(tools/package-monitor.mjs 가 묶음 이름에 쓴다) */
export const MONITOR_VERSION = '1.4.0';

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

async function isMonitor(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/ping`, { signal: AbortSignal.timeout(3000) });
    return (await res.json()).app === APP_ID;
  } catch {
    return false;
  }
}

/**
 * @param {object} cfg loadConfig() 결과
 * @param {{port?:number, open?:boolean, dir?:string, log?:Function}} opts
 */
export async function runMonitor(cfg, { port = MONITOR_PORT, open = true, dir = MONITOR_DIR, log = console.log } = {}) {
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
  // 알림 기사로 보고서 만들기(Claude API) — 키는 이 PC 의 local/monitor/api-key.json(Windows 암호화)
  const keystore = keyStore(dir);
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
    const ms = settings.intervalMinutes * 60e3;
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

  // 화면 접속 열쇠(이 PC 의 이 사용자만 읽는 파일). 브라우저는 처음 열 때 주소(?k=)로 받아 기억한다
  const token = loadUiToken(dir);
  try {
    srv = await startServer({
      monitor,
      dir,
      cfg,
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
    });
  } catch (err) {
    if (err.code !== 'EADDRINUSE') throw err;
    if (await isMonitor(port)) {
      log(`보안뉴스 모니터가 이미 켜져 있습니다 — 화면을 엽니다: http://127.0.0.1:${port}/?k=${token}`);
      if (open) openBrowser(`http://127.0.0.1:${port}/?k=${token}`);
      return null;
    }
    throw new Error(`포트 ${port} 를 다른 프로그램이 쓰고 있습니다. --port 로 다른 번호를 주세요(예: --port 4841).`);
  }

  log(`보안뉴스 모니터를 켰습니다: ${srv.url}  (버전 ${MONITOR_VERSION} · 이 창을 닫으면 모니터도 꺼집니다)`);
  log(`화면 주소(접속 열쇠 포함 — 브라우저가 열리지 않으면 이 주소를 여세요): ${srv.url}?k=${token}`);
  log(`설정·기록: ${dir}`);
  if (open) openBrowser(`${srv.url}?k=${token}`);
  await tick();
  return { srv, monitor, reports, stop: () => { clearTimeout(timer); reports.stopAll(); srv.server.close(); } };
}
