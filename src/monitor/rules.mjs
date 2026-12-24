// 보안뉴스 모니터의 알림 조건(규칙)과 설정. 회사·업계 이름 같은 실제 키워드는 공개 저장소가 아니라
// 이 PC 의 local/monitor/settings.json 에만 둔다(.gitignore) — 여기 기본값에는 회사 이름을 넣지 않는다.
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isNoise } from '../news.mjs';
import { writeAtomic } from '../store.mjs';
import { lineOf } from './report/models.mjs';
import { validSoundName } from './sound.mjs';
import { storyKind } from './story.mjs';

export const LEVELS = ['urgent', 'high', 'info'];
export const LEVEL_KO = { urgent: '긴급', high: '주의', info: '참고' };
const LEVEL_RANK = { urgent: 0, high: 1, info: 2 };

/** 해킹사고를 가리키는 말(한국어·영어). 설정 화면에서 고칠 수 있다 */
export const INCIDENT_TERMS = [
  '해킹', '해커', '침해', '유출', '랜섬웨어', '디도스', 'DDoS', '악성코드', '사이버 공격', '사이버 위협', '피싱', '스미싱',
  '백도어', '계정 탈취', '정보 탈취', '기술 탈취', '산업기밀', '산업스파이', '다크웹', '공급망 공격', '보안 사고', '침입',
  'hack', 'hacker', 'breach', 'ransomware', 'cyberattack', 'cyber attack', 'data leak', 'leaked', 'malware', 'phishing',
  'intrusion', 'compromised', 'extortion', 'stolen data',
];

/** 해킹사고 규칙에서 빼는 말: 해킹이 들어가도 사고가 아닌 기사(행사·교육·마케팅 용어) */
export const INCIDENT_EXCLUDE = ['그로스해킹', '그로스 해킹', '해킹대회', '해킹 대회', '해킹방어대회', '화이트해커', '모의해킹 훈련', '해커톤', '인증 획득', '확인서 획득', '인증 취득'];

/**
 * 규칙 종류
 *   terms   : '이 말 중 하나'(terms)가 들어간 기사. incident 가 켜져 있으면 해킹사고 말도 함께 있어야 한다
 *   incident: 해킹사고 말이 들어간 기사(홍보·행사 기사는 뺀다)
 * scope: title(제목만) | all(제목+요약), langs: all | ko | en, search: Google 뉴스 검색으로도 찾기(terms 규칙만)
 * lowerRelated: 해킹사고 말은 있지만 특정 사고 소식이 아닌 기사(해설·전망·통계·증시·정책 — story.mjs)를 '참고'로 낮추고 소리를 내지 않음
 *   (국내 해킹사고 규칙만 기본으로 켬. 우리 회사·동종업계 이름이 든 기사는 드물고 중요해 그대로 둔다)
 */
export const DEFAULT_SETTINGS = {
  version: 2,
  intervalMinutes: 10,
  cooldownMinutes: 30, // 같은 규칙의 '주의·참고' 소리는 이 간격 안에 다시 내지 않는다(긴급은 늘 냄)
  muted: false,
  muteUntil: 0,
  sounds: {
    urgent: { file: 'builtin:siren', times: 1 }, // 내장 사이렌(sound.mjs) — 1.1.0 부터 기본값
    high: { file: 'Windows Notify Calendar.wav', times: 1 },
    info: { file: '', times: 0 },
  },
  incidentTerms: INCIDENT_TERMS,
  rules: [
    { id: 'company', name: '우리 회사 보안 이슈', type: 'terms', level: 'urgent', terms: [], incident: true, scope: 'all', langs: 'all', search: true, exclude: [], lowerRelated: false, enabled: true },
    { id: 'peers', name: '동종업계 보안 이슈', type: 'terms', level: 'high', terms: [], incident: true, scope: 'all', langs: 'all', search: true, exclude: [], lowerRelated: false, enabled: true },
    { id: 'incident', name: '국내 해킹사고', type: 'incident', level: 'high', terms: [], incident: true, scope: 'title', langs: 'ko', search: false, exclude: INCIDENT_EXCLUDE, lowerRelated: true, enabled: true },
    { id: 'company-news', name: '우리 회사 일반 기사', type: 'terms', level: 'info', terms: [], incident: false, scope: 'all', langs: 'all', search: true, exclude: [], lowerRelated: false, enabled: true },
  ],
  // 알림 기사로 만드는 보고서(Claude API). org(우리 조직 설명)는 보고서 작성 단계에서만 Claude API 로 보낸다
  report: { model: 'opus', org: '', author: '' },
};

const clone = (o) => JSON.parse(JSON.stringify(o));
const str = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
/** 여러 줄 글: 줄바꿈만 남기고 다른 제어 문자는 공백으로 */
const multiline = (v, max) => String(v ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, max);

function termList(v, { max = 200, len = 120 } = {}) {
  const raw = Array.isArray(v) ? v : String(v ?? '').split(/[\n,]/);
  const out = [];
  for (const t of raw) {
    const s = str(t, len);
    if (s && !out.includes(s)) out.push(s);
    if (out.length >= max) break;
  }
  return out;
}

/** 화면에서 받은 설정을 검사해 고친 사본을 돌려준다(모르는 칸은 버림, 길이·개수 제한) */
export function validateSettings(input, base = DEFAULT_SETTINGS) {
  const s = clone(base);
  const x = input && typeof input === 'object' ? input : {};
  const n = Number(x.intervalMinutes);
  if (Number.isFinite(n)) s.intervalMinutes = Math.min(60, Math.max(3, Math.round(n)));
  const cd = Number(x.cooldownMinutes);
  if (x.cooldownMinutes !== undefined && Number.isFinite(cd)) s.cooldownMinutes = Math.min(240, Math.max(0, Math.round(cd)));
  if (typeof x.muted === 'boolean') s.muted = x.muted;
  if (Number.isFinite(Number(x.muteUntil))) s.muteUntil = Math.max(0, Number(x.muteUntil));
  for (const lv of LEVELS) {
    const v = x.sounds?.[lv];
    if (!v) continue;
    const file = str(v.file, 80);
    s.sounds[lv] = { file: validSoundName(file) ? file : '', times: Math.min(5, Math.max(0, Math.round(Number(v.times) || 0))) };
  }
  if (x.incidentTerms !== undefined) s.incidentTerms = termList(x.incidentTerms);
  s.report = { ...clone(DEFAULT_SETTINGS.report), ...(s.report && typeof s.report === 'object' ? s.report : {}) };
  if (x.report && typeof x.report === 'object') {
    const r = x.report;
    if (lineOf(r.model)) s.report.model = lineOf(r.model); // 1.5.0 까지의 모델 번호(claude-opus-5-5)도 계열로 바꿔 읽는다
    if (r.org !== undefined) s.report.org = multiline(r.org, 1500);
    if (r.author !== undefined) s.report.author = str(r.author, 40);
  }
  if (Array.isArray(x.rules)) {
    s.rules = x.rules.slice(0, 20).map((r, i) => ({
      id: /^[a-z0-9-]{1,30}$/.test(r?.id) ? r.id : `rule-${i + 1}`,
      name: str(r?.name, 40) || `규칙 ${i + 1}`,
      type: r?.type === 'incident' ? 'incident' : 'terms',
      level: LEVELS.includes(r?.level) ? r.level : 'info',
      terms: termList(r?.terms),
      incident: r?.type === 'incident' ? true : Boolean(r?.incident),
      scope: r?.scope === 'title' ? 'title' : 'all',
      langs: ['ko', 'en'].includes(r?.langs) ? r.langs : 'all',
      search: r?.type === 'incident' ? false : Boolean(r?.search),
      exclude: termList(r?.exclude, { max: 100 }),
      // 1.4.0 까지의 설정에는 이 칸이 없다 → 기본값(해킹사고 규칙만 켬)
      lowerRelated: typeof r?.lowerRelated === 'boolean' ? r.lowerRelated : r?.type === 'incident',
      enabled: r?.enabled !== false,
    }));
    const seen = new Set();
    for (const r of s.rules) {
      while (seen.has(r.id)) r.id = `${r.id}-2`.slice(0, 30);
      seen.add(r.id);
    }
  }
  return s;
}

// 옛 기본 긴급 소리(1.0.0: Windows Alarm01 두 번). 이 값 그대로면 새 기본값(내장 사이렌)으로 바꾼다 — 사용자가 고른 소리는 그대로 둔다
const OLD_URGENT = { file: 'Alarm01.wav', times: 2 };

/** 설정 파일(옛 판 포함) → 지금 판. 바꾼 것이 있으면 changed(파일에 다시 쓴다) */
export function migrateSettings(raw) {
  const x = raw && typeof raw === 'object' ? structuredClone(raw) : {};
  if (Number(x.version) >= 2) return { settings: x, changed: false };
  const u = x.sounds?.urgent;
  if (u && u.file === OLD_URGENT.file && Number(u.times) === OLD_URGENT.times) x.sounds.urgent = clone(DEFAULT_SETTINGS.sounds.urgent);
  x.version = 2;
  return { settings: x, changed: true };
}

export function settingsPath(dir) {
  return join(dir, 'settings.json');
}

/** 설정 읽기: 없으면 기본값으로 만들고, 망가졌으면 기본값(원본은 그대로 둔다 — 덮어쓰지 않음) */
export function loadSettings(dir) {
  const p = settingsPath(dir);
  if (!existsSync(p)) {
    mkdirSync(dir, { recursive: true });
    saveSettings(dir, DEFAULT_SETTINGS);
    return clone(DEFAULT_SETTINGS);
  }
  let s;
  let changed = false;
  try {
    const m = migrateSettings(JSON.parse(readFileSync(p, 'utf8')));
    s = validateSettings(m.settings);
    changed = m.changed;
  } catch {
    return { ...clone(DEFAULT_SETTINGS), broken: true };
  }
  if (changed) {
    try {
      saveSettings(dir, s); // 한 번만 옮기게 바로 저장(못 써도 이번에는 옮긴 설정으로 동작)
    } catch {
      // 다음에 켤 때 다시 옮긴다
    }
  }
  return s;
}

export function saveSettings(dir, s) {
  mkdirSync(dir, { recursive: true });
  const { broken, ...rest } = s;
  writeAtomic(settingsPath(dir), `${JSON.stringify(rest, null, 2)}\n`);
}

// ------------------------------------------------------------------ 맞춰 보기

const norm = (s) => String(s ?? '').normalize('NFKC');

/**
 * 낱말 → 정규식. 띄어쓰기는 있든 없든('사이버 공격' = '사이버공격'), 영어는 대소문자 무시하고 낱말 앞에서만 시작
 * ('hack' 은 hacked·hackers 와 맞고 shack 과는 안 맞음), 세 글자 이하 영어 약어는 낱말 전체(APT ≠ aptitude).
 */
export function termRegex(term) {
  const t = norm(term).trim();
  if (!t) return null;
  const esc = t.split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s*');
  if (/^[\x20-\x7e]+$/.test(t)) {
    const short = t.replace(/\s/g, '').length <= 3;
    return new RegExp(`(?<![A-Za-z0-9])${esc}${short ? '(?![A-Za-z0-9])' : ''}`, 'i');
  }
  return new RegExp(esc, 'i');
}

/** 한 항목에 같은 대상의 다른 이름을 '/' 로: '가나다전자/가나다/GND' — 어느 이름이 맞아도 첫 이름으로 센다 */
export function aliasesOf(term) {
  return String(term ?? '').split('/').map((s) => s.trim()).filter(Boolean);
}

const reCache = new Map();
function regexOf(alias) {
  let re = reCache.get(alias);
  if (re === undefined) {
    re = termRegex(alias);
    if (reCache.size > 2000) reCache.clear();
    reCache.set(alias, re);
  }
  return re;
}

function hitsOf(text, terms, max = 6) {
  const out = [];
  for (const t of terms) {
    const names = aliasesOf(t);
    if (names.some((a) => regexOf(a)?.test(text))) {
      out.push(names[0]);
      if (out.length >= max) break;
    }
  }
  return out;
}

/**
 * 기사 하나를 규칙들에 맞춰 본다. 맞은 규칙을 급한 순으로(긴급 → 주의 → 참고), 각각 맞은 말과 함께.
 * level 은 이 기사에 쓸 단계(규칙의 단계, 특정 사고 소식이 아니면 '참고' — 그때 related: true).
 * @param {{title:string, description?:string, lang?:string}} item
 * @returns {{rule:object, level:string, related:boolean, matched:string[]}[]}
 */
export function matchItem(item, settings) {
  const title = norm(item.title);
  const all = `${title} ${norm(item.description)}`;
  let kind = ''; // 제목이 사고 소식인지(필요한 규칙이 있을 때 한 번만 본다)
  const isRelated = () => (kind ||= /[가-힣]/.test(title) ? storyKind(item.title) : 'incident') === 'related'; // 영어 제목은 가르지 않는다
  const out = [];
  for (const r of settings.rules || []) {
    if (!r.enabled) continue;
    if (r.langs !== 'all' && (item.lang || 'ko') !== r.langs) continue;
    if (r.type === 'terms' && !r.terms.length) continue;
    const text = r.scope === 'title' ? title : all;
    if (r.exclude?.length && hitsOf(text, r.exclude, 1).length) continue;
    const t = r.type === 'terms' ? hitsOf(text, r.terms) : [];
    if (r.type === 'terms' && !t.length) continue;
    let inc = [];
    if (r.type === 'incident' || r.incident) {
      inc = hitsOf(text, settings.incidentTerms || []);
      if (!inc.length) continue;
      // 해킹사고 규칙은 홍보·행사·인사 기사를 뺀다(브리핑의 뉴스 선별과 같은 기준)
      if (r.type === 'incident' && isNoise(title)) continue;
    }
    const related = Boolean(r.lowerRelated && inc.length && r.level !== 'info' && isRelated());
    out.push({ rule: r, level: related ? 'info' : r.level, related, matched: [...new Set([...t, ...inc])].slice(0, 6) });
  }
  return out.sort((a, b) => LEVEL_RANK[a.level] - LEVEL_RANK[b.level]);
}

export function levelRank(level) {
  return LEVEL_RANK[level] ?? 9;
}

// ------------------------------------------------------------------ Google 뉴스 검색

/** 검색에 쓰는 해킹사고 말(한국어 위주로 짧게 — 검색식이 너무 길면 Google 이 잘라 먹는다) */
const SEARCH_INCIDENT = ['해킹', '유출', '랜섬웨어', '사이버', '디도스', '악성코드', '침해', '탈취', '피싱'];

function quote(t) {
  return /\s/.test(t) ? `"${t.replace(/"/g, '')}"` : t.replace(/"/g, '');
}

/**
 * terms 규칙(search 켜짐)마다 Google 뉴스 검색 주소. 회사 이름이 많으면 8개씩 나눠 여러 번.
 * 결과 기사도 규칙에 다시 맞춰 보므로(matchItem) 검색이 느슨해도 알림은 규칙대로만 난다.
 */
export function searchQueries(settings, { days = 1 } = {}) {
  const out = [];
  for (const r of settings.rules || []) {
    if (!r.enabled || r.type !== 'terms' || !r.search || !r.terms.length) continue;
    const names = [...new Set(r.terms.flatMap(aliasesOf))].slice(0, 48);
    for (let i = 0; i < names.length; i += 8) {
      const group = names.slice(i, i + 8).map(quote).filter(Boolean);
      const who = group.length > 1 ? `(${group.join(' OR ')})` : group[0];
      const q = `${who}${r.incident ? ` (${SEARCH_INCIDENT.join(' OR ')})` : ''} when:${days}d`;
      out.push({
        id: `search-${r.id}-${i / 8 + 1}`,
        name: `Google 뉴스 검색(${r.name}${names.length > 8 ? ` ${i / 8 + 1}` : ''})`,
        url: `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=ko&gl=KR&ceid=KR:ko`,
        lang: 'ko',
        kind: 'aggregator',
        rule: r.id,
      });
    }
  }
  return out;
}
