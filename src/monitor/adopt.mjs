// 새 버전 폴더를 처음 켤 때, 옆에 있는 이전 버전 폴더에서 설정·알림 기록·보고서·API 키를 이어받는다.
// 배포판은 버전마다 폴더가 따로라(zip 을 새로 풂) 이어받지 않으면 고른 소리·규칙이 되돌아가고, 알림·보고서 목록이 비고,
// 이미 본 기사가 처음 본 것처럼 다시 들어온다. 이전 폴더에서는 읽기만 한다(옮기거나 고치거나 지우지 않음).
// 찾는 곳은 이 폴더 옆과 한 단계 위(zip 이름 폴더 안에 풀린 경우)의 news-monitor* 폴더, 그중 가장 최근까지 쓴 하나다.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { writeAtomic } from '../store.mjs';
import { validEntry } from './report/jobs.mjs';
import { KEY_IMPORT_FILE, importSavedAt } from './report/keystore.mjs';
import { migrateSettings, saveSettings, settingsPath, validateSettings } from './rules.mjs';
import { statePath } from './watch.mjs';

/** 이어받기를 한 번 살펴봤다는 표시(다음에 켤 때 다시 하지 않는다). 이어받은 내용도 적어 화면에 알린다 */
export const ADOPT_FILE = 'adopted.json';
const DIR_RE = /^news-monitor/i;
const DATA = ['local', 'monitor'];

function readJson(path) {
  try {
    const x = JSON.parse(readFileSync(path, 'utf8'));
    return x && typeof x === 'object' ? x : null;
  } catch {
    return null;
  }
}

/** 옆과 한 단계 위에 있는 다른 모니터 폴더들(이 폴더는 뺀다) */
export function previousApps(root) {
  const here = resolve(root);
  const look = (base) => {
    try {
      return readdirSync(base, { withFileTypes: true }).filter((d) => d.isDirectory() && DIR_RE.test(d.name)).map((d) => join(base, d.name));
    } catch {
      return []; // 읽을 수 없는 폴더
    }
  };
  const out = new Map();
  for (const base of [dirname(here), dirname(dirname(here))]) {
    for (const d of look(base)) for (const app of [d, ...look(d)]) out.set(resolve(app).toLowerCase(), app);
  }
  out.delete(here.toLowerCase());
  return [...out.values()];
}

/** 이전 버전 가운데 가장 최근까지 확인을 돌린 것. 없으면 null */
export function latestPrevious(root) {
  let best = null;
  for (const app of previousApps(root)) {
    const dir = join(app, ...DATA);
    const lastCheck = Number(readJson(statePath(dir))?.lastCheck) || 0;
    if (lastCheck > (best?.lastCheck || 0)) best = { app, dir, lastCheck, version: /(\d+\.\d+\.\d+)/.exec(basename(app))?.[1] || '' };
  }
  return best;
}

/** 저장된 키: 묶음에 담아 온 키(평문 파일)와 이전 버전의 키 가운데 나중에 저장한 것을 쓴다. 이전 키를 쓰게 됐으면 true */
async function adoptKey(prev, dir, keystore) {
  const from = join(prev.dir, 'api-key.json');
  const to = join(dir, 'api-key.json');
  const old = readJson(from);
  if (!old?.blob || existsSync(to)) return false;
  const packed = join(dir, KEY_IMPORT_FILE);
  if (existsSync(packed) && importSavedAt(readFileSync(packed, 'utf8')) > (Number(old.savedAt) || 0)) return false;
  copyFileSync(from, to);
  try {
    if (!(await keystore.load())) throw new Error('빈 키');
  } catch (err) {
    // 다른 PC·다른 Windows 사용자의 키는 풀 수 없다 → 담아 온 키를 쓰게 되돌린다.
    // 보안 프로그램이 암호화 실행을 막은 때는 키가 틀린 것이 아니므로 그대로 둔다
    if (err.code !== 'blocked') {
      rmSync(to, { force: true });
      return false;
    }
    return true;
  }
  rmSync(packed, { force: true }); // 평문 키는 더 필요 없다
  return true;
}

function adoptReports(prev, dir) {
  const list = readJson(join(prev.dir, 'reports', 'index.json'))?.reports;
  const done = [];
  for (const e of Array.isArray(list) ? list.filter(validEntry) : []) {
    const from = join(prev.dir, 'reports', e.id);
    const to = join(dir, 'reports', e.id);
    try {
      mkdirSync(to, { recursive: true });
      for (const f of readdirSync(from, { withFileTypes: true })) if (f.isFile()) copyFileSync(join(from, f.name), join(to, f.name));
      done.push(e);
    } catch {
      // 폴더를 지웠거나 읽을 수 없는 보고서는 건너뛴다
    }
  }
  if (done.length) writeAtomic(join(dir, 'reports', 'index.json'), `${JSON.stringify({ version: 1, reports: done }, null, 2)}\n`);
  return done.length;
}

/** 화면 로고·보고서 양식: 새 묶음에 없을 때만 */
function adoptBrand(prev, dir) {
  const copy = (names) => {
    const has = (base, n) => existsSync(join(base, 'brand', n));
    if (has(dir, names[0]) || !has(prev.dir, names[0])) return;
    mkdirSync(join(dir, 'brand'), { recursive: true });
    for (const n of names) if (has(prev.dir, n)) copyFileSync(join(prev.dir, 'brand', n), join(dir, 'brand', n));
  };
  copy(['logo.png']);
  copy(['report-template.pptx', 'report-template.json']);
}

/**
 * 처음 켜는 폴더(확인 기록이 없음)면 이전 버전의 것을 이어받는다. 이미 쓰던 폴더면 아무것도 하지 않는다.
 * @param {{root:string, dir:string, keystore:object, now?:number, log?:Function}} o
 * @returns {Promise<null | {at:number, version:string, app:string, lastCheck:number, alerts:number, reports:number, settings:boolean, key:boolean}>} 이어받은 것(없으면 null)
 */
export async function adoptPrevious({ root, dir, keystore, now = Date.now(), log = console.log }) {
  if (existsSync(statePath(dir)) || existsSync(join(dir, ADOPT_FILE))) return null;
  const prev = latestPrevious(root);
  const mark = (x) => writeAtomic(join(dir, ADOPT_FILE), `${JSON.stringify({ at: now, ...x }, null, 2)}\n`);
  if (!prev) {
    mark({ from: null });
    return null;
  }
  mkdirSync(dir, { recursive: true }); // 설정도 키도 없이 만든 묶음에는 이 폴더가 없다
  const got = { version: prev.version, app: prev.app, lastCheck: prev.lastCheck, alerts: 0, reports: 0, settings: false, key: false };
  const step = async (what, fn) => {
    try {
      await fn();
    } catch (err) {
      log(`! 이전 버전에서 이어받지 못했습니다 — ${what}: ${err.message}`);
    }
  };
  await step('설정', () => {
    const s = readJson(settingsPath(prev.dir));
    if (!s) return;
    saveSettings(dir, validateSettings(migrateSettings(s).settings));
    got.settings = true;
  });
  await step('회사 표시', () => adoptBrand(prev, dir));
  await step('API 키', async () => {
    got.key = await adoptKey(prev, dir, keystore);
  });
  await step('보고서', () => {
    got.reports = adoptReports(prev, dir);
  });
  // 알림 기록은 맨 나중에: 이 파일이 있으면 '쓰던 폴더'로 보므로, 앞에서 멈췄으면 다음에 켤 때 처음부터 다시 한다
  await step('알림 기록', () => {
    const s = readJson(statePath(prev.dir));
    writeAtomic(statePath(dir), JSON.stringify(s));
    got.alerts = Array.isArray(s.alerts) ? s.alerts.length : 0;
  });
  mark({ from: got });
  return { at: now, ...got };
}

/** 이 폴더가 이어받은 내용(화면 안내용). 없으면 null */
export function adoptedInfo(dir) {
  const x = readJson(join(dir, ADOPT_FILE));
  return x?.from && Number(x.at) ? { at: Number(x.at), ...x.from } : null;
}
