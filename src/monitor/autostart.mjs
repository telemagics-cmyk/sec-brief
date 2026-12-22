// Windows 에 로그인할 때 모니터를 자동으로 켜기 — 설정 화면에서 켤 때만(기본은 끔).
// 시작프로그램 폴더에 이 폴더의 news-monitor.bat 을 켜는 작은 .cmd 파일 하나를 둔다. 레지스트리·작업 스케줄러는 건드리지 않고
// 다른 프로그램도 띄우지 않으므로, 탐색기(shell:startup)에서 보고 지울 수 있다.
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { MONITOR_VERSION, compareVersions } from './version.mjs';

export const AUTOSTART_FILE = '보안뉴스 모니터.cmd';
const MARK = 'rem sec-brief-monitor autostart';
const MANUAL = "대신 실행 창(Win+R)에 shell:startup 을 입력해 열리는 폴더에 news-monitor.bat 의 바로 가기를 넣어도 됩니다";

/** 이 사용자의 시작프로그램 폴더 */
export function startupDir(env = process.env) {
  return env.APPDATA ? join(env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup') : '';
}

/**
 * 시작 파일 내용. cmd 는 .cmd 를 시스템 코드 페이지로 읽으므로 chcp 65001 다음 줄부터만 한글 경로를 적는다.
 * 경로의 % 는 두 번 적어야 글자 그대로다(다른 글자는 따옴표 안이라 괜찮다. " 는 Windows 폴더 이름에 쓸 수 없다).
 * 따옴표를 겹쳐 쓰면(cmd /c ""경로"") 경로의 & 에서 줄이 끊긴다 → 폴더는 start /d 로 주고 이름만 부른다
 */
export function autostartText(bat, version = MONITOR_VERSION) {
  const esc = (p) => p.replace(/%/g, '%%');
  return [
    '@echo off',
    `${MARK} ${version}`,
    'rem Made by the settings page of the security news monitor. Delete this file to stop starting it at sign-in.',
    'chcp 65001 >nul',
    `if exist "${esc(bat)}" start "Security News Monitor" /min /d "${esc(dirname(bat))}" "%ComSpec%" /d /c .\\news-monitor.bat`,
    '',
  ].join('\r\n');
}

function parse(text) {
  const mark = new RegExp(`^${MARK} (\\S+)`, 'm').exec(text);
  const target = /^if exist "(.+?)" start /m.exec(text)?.[1];
  return mark && target ? { version: mark[1], target: target.replace(/%%/g, '%') } : null;
}

/**
 * @param {{root:string, dir?:string, platform?:string}} o root: 이 모니터의 폴더, dir: 시작프로그램 폴더(시험용으로 바꿀 수 있다)
 */
export function autostart({ root, dir = startupDir(), platform = process.platform }) {
  const bat = join(root, 'news-monitor.bat');
  const file = join(dir, AUTOSTART_FILE);
  // 네트워크 폴더(\\서버\…)는 cmd 가 작업 폴더로 쓰지 못한다
  const supported = platform === 'win32' && Boolean(dir) && !root.startsWith('\\\\') && existsSync(dir) && existsSync(bat);
  const same = (a, b) => resolve(a).toLowerCase() === resolve(b).toLowerCase();
  const read = () => {
    try {
      return { exists: true, ...parse(readFileSync(file, 'utf8')) };
    } catch {
      return { exists: false };
    }
  };
  const write = () => {
    try {
      writeFileSync(file, autostartText(bat), 'utf8');
    } catch (err) {
      throw Object.assign(new Error(`시작프로그램 폴더에 파일을 만들지 못했습니다(${err.code || err.message})`), { code: 'autostart', hint: MANUAL });
    }
  };
  const status = () => {
    if (!supported) return { supported, on: false };
    const x = read();
    return { supported, on: Boolean(x.target && same(x.target, bat)), ...(x.target && !same(x.target, bat) ? { other: x.target } : {}) };
  };
  return {
    status,
    /** 켜기·끄기. 같은 이름의 다른 파일(직접 만든 것)은 덮어쓰거나 지우지 않는다 */
    set(on) {
      if (!supported) throw Object.assign(new Error('이 PC 에서는 자동으로 켜기를 쓸 수 없습니다'), { code: 'autostart' });
      const x = read();
      if (x.exists && !x.target) throw Object.assign(new Error(`시작프로그램 폴더에 이름이 같은 다른 파일(${AUTOSTART_FILE})이 있어 바꾸지 않았습니다`), { code: 'autostart' });
      if (on) write();
      else {
        try {
          rmSync(file, { force: true });
        } catch (err) {
          throw Object.assign(new Error(`시작프로그램 폴더의 파일을 지우지 못했습니다(${err.code || err.message})`), { code: 'autostart' });
        }
      }
      return status();
    },
    /** 이전 버전에서 켜 둔 자동 시작을 이 폴더로 돌린다(더 새 버전을 가리키고 그 폴더가 남아 있으면 그대로 둔다). 바꿨으면 true */
    follow() {
      if (!supported) return false;
      const x = read();
      if (!x.target || same(x.target, bat)) return false;
      if (existsSync(x.target) && compareVersions(x.version, MONITOR_VERSION) > 0) return false;
      write();
      return true;
    },
  };
}
