// 보안뉴스 모니터 실행: 화면 서버를 열고, 바로 한 번 확인한 뒤 설정한 주기(기본 10분)마다 확인한다.
// 이미 켜져 있으면(같은 포트에 모니터가 있으면) 새로 켜지 않고 그 화면만 연다.
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { ROOT } from '../config.mjs';
import { loadSettings } from './rules.mjs';
import { APP_ID, startServer } from './server.mjs';
import { playSound } from './sound.mjs';
import { createMonitor } from './watch.mjs';

export const MONITOR_DIR = join(ROOT, 'local', 'monitor');
export const MONITOR_PORT = 4840;

function openBrowser(url) {
  try {
    const child = spawn('explorer.exe', [url], { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => {});
    child.unref();
  } catch {
    // 브라우저를 못 열면 주소를 보고 직접 연다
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
    if (v?.file && v.times > 0) playSound(v.file, v.times);
  };
  const monitor = createMonitor({ cfg, dir, getSettings: () => settings, alarm, log, onChange: (info) => srv?.broadcast(info) });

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

  try {
    srv = await startServer({
      monitor,
      dir,
      cfg,
      port,
      getSettings: () => settings,
      setSettings: (s) => {
        const replan = s.intervalMinutes !== settings.intervalMinutes;
        settings = s;
        if (replan) plan();
      },
      schedule: () => ({ nextCheck }),
    });
  } catch (err) {
    if (err.code !== 'EADDRINUSE') throw err;
    if (await isMonitor(port)) {
      log(`보안뉴스 모니터가 이미 켜져 있습니다 — 화면을 엽니다: http://127.0.0.1:${port}/`);
      if (open) openBrowser(`http://127.0.0.1:${port}/`);
      return null;
    }
    throw new Error(`포트 ${port} 를 다른 프로그램이 쓰고 있습니다. --port 로 다른 번호를 주세요(예: --port 4841).`);
  }

  log(`보안뉴스 모니터를 켰습니다: ${srv.url}  (이 창을 닫으면 모니터도 꺼집니다)`);
  log(`설정·기록: ${dir}`);
  if (open) openBrowser(srv.url);
  await tick();
  return { srv, monitor, stop: () => { clearTimeout(timer); srv.server.close(); } };
}
