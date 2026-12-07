// 알림 소리: Windows 기본 소리 파일(C:\Windows\Media\*.wav)을 PowerShell 로 재생한다(창 없이, 브라우저를 닫아도 남).
// 파일 이름은 그 폴더 안의 .wav 만 받는다(경로·명령 끼워 넣기 막기).
import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export const MEDIA_DIR = join(process.env.SystemRoot || process.env.windir || 'C:\\Windows', 'Media');

/** 고를 수 있는 소리 파일 이름 */
export function listSounds(dir = MEDIA_DIR) {
  try {
    return readdirSync(dir).filter((f) => /^[\w .()-]+\.wav$/i.test(f)).sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}

/** 소리 파일의 전체 경로(없거나 이름이 이상하면 '') */
export function soundPath(file, dir = MEDIA_DIR) {
  if (!file || !/^[\w .()-]+\.wav$/i.test(file)) return '';
  const p = join(dir, file);
  return existsSync(p) ? p : '';
}

/** 재생 명령(PowerShell 인자). 경로는 작은따옴표 문자열로 — 이름 검사로 따옴표가 들어올 수 없다 */
export function playArgs(path, times) {
  const n = Math.min(5, Math.max(1, Math.round(times) || 1));
  const cmd = `$p = New-Object System.Media.SoundPlayer '${path}'; $p.Load(); for ($i = 0; $i -lt ${n}; $i++) { $p.PlaySync() }`;
  return ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', cmd];
}

/**
 * 소리 내기. Windows 가 아니거나 파일이 없으면 아무것도 하지 않고 false.
 * @returns {boolean} 재생을 시작했는지
 */
export function playSound(file, times = 1, { dir = MEDIA_DIR, run = spawn, platform = process.platform } = {}) {
  const p = soundPath(file, dir);
  if (!p || times <= 0 || platform !== 'win32') return false;
  try {
    const child = run('powershell.exe', playArgs(p, times), { windowsHide: true, stdio: 'ignore' });
    child.on?.('error', () => {});
    child.unref?.();
    return true;
  } catch {
    return false;
  }
}
