// 알림 소리: 내장 소리(사이렌·경보음·경고음 — 이 프로그램이 직접 합성한 WAV)와 Windows 기본 소리 파일(C:\Windows\Media\*.wav)을
// PowerShell 로 재생한다(창 없이, 브라우저를 닫아도 남).
// 소리 이름은 내장 소리 번호(builtin:siren 등)나 Windows 소리 폴더 안의 .wav 이름만 받는다(경로·명령 끼워 넣기 막기).
// 내장 소리는 저장소에 파일로 두지 않고, 처음 쓸 때 모니터 저장 폴더(local/monitor/sounds/)에 만든다(내용이 다르면 다시 만든다).
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const MEDIA_DIR = join(process.env.SystemRoot || process.env.windir || 'C:\\Windows', 'Media');
const WAV_RE = /^[\w .()-]+\.wav$/i;

/** 내장 소리(긴급할수록 위). id 는 설정 파일에 그대로 적힌다 */
export const BUILTIN_SOUNDS = [
  { id: 'builtin:siren', name: '사이렌', hint: '오르내리는 경보음, 약 3.6초' },
  { id: 'builtin:alarm', name: '경보음(두 음)', hint: '높고 낮은 두 음 반복, 약 2.6초' },
  { id: 'builtin:beep', name: '경고음(세 번)', hint: '짧은 삐 소리 세 번, 약 0.8초' },
];
export const isBuiltinSound = (file) => BUILTIN_SOUNDS.some((s) => s.id === file);
/** 설정에 쓸 수 있는 소리 이름인지(파일이 실제로 있는지는 보지 않는다) */
export const validSoundName = (file) => typeof file === 'string' && (isBuiltinSound(file) || WAV_RE.test(file));

/** 고를 수 있는 Windows 소리 파일 이름 */
export function listSounds(dir = MEDIA_DIR) {
  try {
    return readdirSync(dir).filter((f) => WAV_RE.test(f)).sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}

// ───────── 내장 소리 합성(16비트 모노 PCM, 22.05kHz) ─────────
const RATE = 22050;
// 크기: 최대의 30%(평균 크기 RMS 약 0.26). Windows Alarm01(RMS 약 0.06)보다 또렷이 크지만 갑자기 귀를 찢지는 않게
const VOLUME = 0.3;

// 부드럽게 깎은 사각파: 사인파보다 귀에 잘 띄고(경보 장치 소리에 가까움) 사각파보다 덜 거슬린다
const TONE_K = 2.2;
const tone = (phase) => Math.tanh(TONE_K * Math.sin(phase)) / Math.tanh(TONE_K);

/**
 * @param {number} seconds 길이
 * @param {(t:number) => number} freqAt 시각(초) → 높이(Hz). 위상을 이어 가므로 높이가 바뀌어도 '틱' 소리가 나지 않는다
 * @param {(t:number) => number} [gainAt] 시각 → 크기(0~1)
 */
function synth(seconds, freqAt, gainAt = () => 1) {
  const n = Math.round(seconds * RATE);
  const out = new Float32Array(n);
  const fade = Math.round(0.012 * RATE);
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    phase += (2 * Math.PI * freqAt(t)) / RATE;
    if (phase > 2 * Math.PI) phase -= 2 * Math.PI;
    const env = Math.min(1, i / fade, (n - 1 - i) / fade);
    out[i] = VOLUME * env * gainAt(t) * tone(phase);
  }
  return out;
}

function wav(samples) {
  const data = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), i * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'ascii');
  h.writeUInt32LE(36 + data.length, 4);
  h.write('WAVEfmt ', 8, 'ascii');
  h.writeUInt32LE(16, 16); // fmt 크기
  h.writeUInt16LE(1, 20); // PCM
  h.writeUInt16LE(1, 22); // 모노
  h.writeUInt32LE(RATE, 24);
  h.writeUInt32LE(RATE * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36, 'ascii');
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

const RECIPES = {
  // 사이렌(웨일): 620Hz → 1400Hz 로 천천히 올랐다 내려오기를 두 번(한 번에 1.8초)
  'builtin:siren': () => synth(3.6, (t) => 620 + 780 * (0.5 - 0.5 * Math.cos((2 * Math.PI * t) / 1.8))),
  // 경보음(하이-로): 960Hz 와 770Hz 를 0.32초씩 번갈아 네 번
  'builtin:alarm': () => synth(2.56, (t) => (Math.floor(t / 0.32) % 2 ? 770 : 960)),
  // 경고음: 1050Hz 를 0.16초씩 세 번(사이는 0.09초 쉼)
  'builtin:beep': () => synth(0.75, () => 1050, (t) => {
    const at = t % 0.25;
    return at < 0.16 ? Math.min(1, at / 0.006, (0.16 - at) / 0.006) : 0;
  }),
};
const cache = new Map();

/** 내장 소리의 WAV 파일 내용(Buffer) */
export function builtinWav(id) {
  if (!RECIPES[id]) throw new Error(`내장 소리가 아닙니다: ${id}`);
  if (!cache.has(id)) cache.set(id, wav(RECIPES[id]()));
  return cache.get(id);
}

/**
 * 소리의 전체 경로(없거나 이름이 이상하면 '').
 * @param {string} file 내장 소리 번호 또는 Windows 소리 폴더의 .wav 이름
 * @param {string} [dir] Windows 소리 폴더
 * @param {string} [cacheDir] 내장 소리를 만들어 둘 폴더(없으면 내장 소리는 쓰지 않는다)
 */
export function soundPath(file, dir = MEDIA_DIR, cacheDir = '') {
  if (isBuiltinSound(file)) {
    if (!cacheDir) return '';
    const p = join(cacheDir, `${file.slice('builtin:'.length)}.wav`);
    const data = builtinWav(file);
    try {
      if (!existsSync(p) || !readFileSync(p).equals(data)) {
        mkdirSync(cacheDir, { recursive: true });
        writeFileSync(p, data);
      }
      return p;
    } catch {
      return '';
    }
  }
  if (!file || !WAV_RE.test(file)) return '';
  const p = join(dir, file);
  return existsSync(p) ? p : '';
}

/**
 * 재생 명령(PowerShell 인자). 경로는 작은따옴표 문자열로 쓴다. 소리 이름에는 따옴표가 들어올 수 없지만 내장 소리를 둔 폴더 경로
 * (사용자 폴더 이름 등)에는 있을 수 있으므로, PowerShell 이 작은따옴표로 읽는 글자(' ‘ ’ ‚ ‛)는 두 번 써서 글자 그대로 둔다
 */
export function playArgs(path, times) {
  const n = Math.min(5, Math.max(1, Math.round(times) || 1));
  const quoted = String(path).replace(/['‘’‚‛]/g, (c) => c + c);
  const cmd = `$p = New-Object System.Media.SoundPlayer '${quoted}'; $p.Load(); for ($i = 0; $i -lt ${n}; $i++) { $p.PlaySync() }`;
  return ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', cmd];
}

/**
 * 소리 내기. Windows 가 아니거나 파일이 없으면 아무것도 하지 않고 false.
 * @param {{dir?:string, cacheDir?:string, run?:Function, platform?:string}} [o] cacheDir: 내장 소리를 만들어 둘 폴더(local/monitor/sounds)
 * @returns {boolean} 재생을 시작했는지
 */
export function playSound(file, times = 1, { dir = MEDIA_DIR, cacheDir = '', run = spawn, platform = process.platform } = {}) {
  if (times <= 0 || platform !== 'win32') return false;
  const p = soundPath(file, dir, cacheDir);
  if (!p) return false;
  try {
    const child = run('powershell.exe', playArgs(p, times), { windowsHide: true, stdio: 'ignore' });
    child.on?.('error', () => {});
    child.unref?.();
    return true;
  } catch {
    return false;
  }
}
