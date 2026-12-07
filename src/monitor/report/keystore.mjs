// Claude API 키 보관: Windows DPAPI(지금 로그인한 사용자)로 암호화해 local/monitor/api-key.json 에 둔다.
// 다른 사용자나 다른 PC 에서는 풀 수 없다. 키는 화면·기록·오류 문구에 다시 보이지 않는다(끝 4자리만 보여 준다).
// PowerShell 에는 키를 명령줄이 아니라 표준 입력으로 넘긴다(명령줄은 다른 프로그램이 볼 수 있다).
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { writeAtomic } from '../../store.mjs';

const FILE = 'api-key.json';
const ENTROPY = 'sec-brief-monitor/report-key/v1'; // 같은 사용자의 다른 프로그램이 같은 방식으로 풀지 못하게 더하는 값

/** Claude API 키 모양: sk-ant- 로 시작, 영문·숫자·_- 만 */
export function validKey(key) {
  return typeof key === 'string' && /^sk-ant-[A-Za-z0-9_-]{20,300}$/.test(key);
}

const PS_HEAD = "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; $in=[Console]::In.ReadToEnd().Trim(); " +
  `$e=[Text.Encoding]::UTF8.GetBytes('${ENTROPY}'); `;
const PS_PROTECT = `${PS_HEAD}[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($in),$e,'CurrentUser'))`;
// 푼 키는 PowerShell 출력(파이프라인)으로 내보내지 않고 표준 출력 스트림에 바이트로 바로 쓴다.
// 파이프라인 출력은 그룹 정책의 'PowerShell 기록(Transcription)'이 켜져 있으면 기록 파일에 그대로 남는다.
const PS_UNPROTECT = `${PS_HEAD}$b=[Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($in),$e,'CurrentUser'); ` +
  '$o=[Console]::OpenStandardOutput(); $o.Write($b,0,$b.Length); $o.Flush()';
/** 시험용(기록 파일에 키가 남지 않는지 본다) */
export const PS_SCRIPTS = { protect: PS_PROTECT, unprotect: PS_UNPROTECT };

function powershell(script, input, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const out = [];
    let errText = '';
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.on('data', (c) => out.push(c));
    child.stderr.on('data', (c) => {
      errText += c;
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      // 오류 문구에는 입력(키)이 섞이지 않지만, 혹시 몰라 길이만 줄여 넘긴다
      if (code !== 0) reject(new Error(`Windows 암호화(DPAPI) 실패(종료 코드 ${code}): ${errText.replace(/\s+/g, ' ').trim().slice(0, 120)}`));
      else resolve(Buffer.concat(out).toString('utf8').trim());
    });
    child.stdin.on('error', () => {}); // PowerShell 을 못 켜면 'error' 쪽에서 알린다
    child.stdin.end(input);
  });
}

export const dpapi = {
  protect: (text) => powershell(PS_PROTECT, text),
  unprotect: (blob) => powershell(PS_UNPROTECT, blob),
};

/**
 * @param {string} dir 모니터 저장 폴더(local/monitor)
 * @param {{protect:(s:string)=>Promise<string>, unprotect:(s:string)=>Promise<string>}} [crypto] 시험용으로 바꿀 수 있다
 * @param {string} [platform]
 */
export function keyStore(dir, { crypto = dpapi, platform = process.platform } = {}) {
  const path = join(dir, FILE);
  const read = () => {
    try {
      const x = JSON.parse(readFileSync(path, 'utf8'));
      return x && typeof x.blob === 'string' && x.blob ? x : null;
    } catch {
      return null;
    }
  };
  return {
    /** 저장된 키가 있는지·끝 4자리(키 자체는 풀지 않는다) */
    info() {
      if (!existsSync(path)) return { stored: false };
      const x = read();
      return x ? { stored: true, hint: /^[A-Za-z0-9_-]{4}$/.test(x.hint) ? x.hint : '', savedAt: Number(x.savedAt) || 0 } : { stored: false, broken: true };
    },
    async save(key, now = Date.now()) {
      const k = String(key ?? '').trim();
      if (!validKey(k)) throw Object.assign(new Error('API 키 모양이 아닙니다(sk-ant- 로 시작하는 키를 붙여 넣으세요)'), { code: 'invalid' });
      if (platform !== 'win32' && crypto === dpapi) throw Object.assign(new Error('키 저장은 Windows 에서만 됩니다 — ANTHROPIC_API_KEY 환경 변수를 쓰세요'), { code: 'platform' });
      const blob = await crypto.protect(k);
      if (!blob || blob.includes(k)) throw new Error('키를 암호화하지 못했습니다');
      writeAtomic(path, `${JSON.stringify({ version: 1, blob, hint: k.slice(-4), savedAt: now }, null, 2)}\n`);
      return { stored: true, hint: k.slice(-4), savedAt: now };
    },
    /** 저장된 키를 푼다(없으면 null) */
    async load() {
      const x = read();
      if (!x) return null;
      const k = (await crypto.unprotect(x.blob)).trim();
      if (!validKey(k)) throw new Error('저장된 API 키를 풀지 못했습니다 — 설정에서 키를 다시 등록하세요');
      return k;
    },
    remove() {
      rmSync(path, { force: true });
    },
  };
}
