// src/sources/cveorg.mjs — CVE.org(CVE 레코드 5.x)에 제조사(CNA)가 적은 영향 제품·버전.
// NVD 는 새 CVE 를 며칠 뒤에야 분석해 CPE 를 붙이므로, 브리핑 당일의 고위험 취약점은 대개 이쪽에만 제품 이름·영향 버전이 있다.
// 제품 이름은 고위험 취약점의 이름·관심 제품 판단(src/vulns.mjs nameOf)에, 버전은 feed(사내 자산 관리 프로그램이 가져가
// 비교하는 목록)에 쓴다. 실패해도 브리핑은 그대로 만든다(그 항목은 설명에서 뽑은 이름만).
// 알아볼 수 없는 버전은 버리지 않고 표시한다: 모든 버전이면 all, 커밋 번호처럼 버전이 아닌 값이 있으면 truncated
// — 받는 쪽은 이때 '범위 밖'이라 하지 않는다.
import { getJson } from '../http.mjs';

const BASE = 'https://cveawg.mitre.org/api/cve';
const VERSION_OK = /^[0-9A-Za-z][0-9A-Za-z.+_-]{0,40}$/;
const GIT_HASH = /^[0-9a-f]{12,64}$/i;
const ANY = /^(\*|-|0|n\/a|na|unspecified|all|any)$/i;
const ok = (v) => {
  const s = String(v ?? '').trim();
  return s && !ANY.test(s) && !GIT_HASH.test(s) && VERSION_OK.test(s) ? s : '';
};

// '3.0' → '3.1' (마지막 숫자를 하나 올린다, 숫자가 아니면 '')
function nextPrefix(prefix) {
  const parts = prefix.split('.');
  const last = Number(parts.at(-1));
  if (!parts[0] || !Number.isInteger(last)) return '';
  parts[parts.length - 1] = String(last + 1);
  return ok(parts.join('.'));
}

// GitHub 등은 '>= 3.0, < 3.5' 처럼 조건을 version 칸에 적는다 → 구간 하나(모르는 꼴이면 null)
function conditionRange(text) {
  const r = {};
  for (const part of String(text).split(/\s*,\s*/)) {
    const m = /^(>=|>|<=|<|=)\s*(\S+)$/.exec(part.trim());
    if (!m || !ok(m[2])) return null;
    r[{ '>=': 'si', '>': 'se', '<=': 'ei', '<': 'ee', '=': 'exact' }[m[1]]] = m[2];
  }
  return Object.keys(r).length ? r : null;
}

// 버전 한 줄 → { ranges } · { all } · { unknown }
function rangesOf(v) {
  const base = String(v.version ?? '').trim();
  const lt = String(v.lessThan ?? '').trim();
  const le = String(v.lessThanOrEqual ?? '').trim();
  if (v.versionType === 'git' || GIT_HASH.test(base)) return { unknown: true }; // 리눅스 커널 기록 등: 커밋 번호는 버전이 아니다
  if (lt || le) {
    const r = {};
    if (ok(base)) r.si = base;
    if (lt && !ANY.test(lt)) {
      const e = ok(lt.replace(/\.\*$/, ''));
      if (!e) return { unknown: true };
      r.ee = e;
    } else if (le && !ANY.test(le)) {
      // '3.0.*' 이하 = 3.0 계열 전부 → 3.1 미만
      const e = /\.\*$/.test(le) ? nextPrefix(le.replace(/\.\*$/, '')) : ok(le);
      if (!e) return { unknown: true };
      if (/\.\*$/.test(le)) r.ee = e;
      else r.ei = e;
    }
    if (!r.ee && !r.ei && !r.si) return { all: true }; // 0 ~ * : 모든 버전
    return { ranges: [r] };
  }
  if (!base || ANY.test(base)) return { all: true };
  if (/[<>=]/.test(base)) {
    const r = conditionRange(base);
    return r ? { ranges: [r] } : { unknown: true };
  }
  return ok(base) ? { ranges: [{ exact: base }] } : { unknown: true };
}

/** CVE 레코드 → [{ vendor, product, ranges: [{ si 이상, se 초과, ei 이하, ee 미만, exact 같음 }], all?, truncated? }] (영향 받음 표시만) */
export function affectedFromRecord(json) {
  const cna = json?.containers?.cna;
  const out = [];
  for (const a of Array.isArray(cna?.affected) ? cna.affected.slice(0, 20) : []) {
    const vendor = String(a?.vendor ?? '').trim().slice(0, 80);
    const product = String(a?.product ?? '').trim().slice(0, 120);
    if (!product || /^n\/a$/i.test(product)) continue;
    const ranges = [];
    const keys = new Set();
    let all = a.defaultStatus === 'affected';
    let truncated = false;
    const versions = Array.isArray(a.versions) ? a.versions : [];
    for (const v of versions.slice(0, 200)) {
      if (v?.status !== 'affected') continue;
      const got = rangesOf(v);
      if (got.all) all = true;
      if (got.unknown) truncated = true;
      for (const r of got.ranges ?? []) {
        const k = JSON.stringify(r);
        if (keys.has(k)) continue;
        keys.add(k);
        ranges.push(r);
      }
    }
    if (versions.length > 200) truncated = true;
    if (!ranges.length && !all && !truncated) continue;
    out.push({ vendor, product, ranges, ...(all ? { all: true } : {}), ...(truncated ? { truncated: true } : {}) });
  }
  return out;
}

/**
 * CVE 레코드 → 적힌 제품 이름들 [{ vendor, product }] (중복 없이 6개까지). '영향 받음'이 적힌 제품이 먼저이고, 고친 버전만
 * '영향 없음'으로 적어(Mozilla·JetBrains) affectedFromRecord 가 뺀 제품도 이름은 쓴다. 제품 칸 대신 꾸러미 이름만 적는 곳(CPAN)도 있다
 */
export function namesFromRecord(json) {
  const out = [];
  const list = Array.isArray(json?.containers?.cna?.affected) ? json.containers.cna.affected : [];
  const hit = (a) => a?.defaultStatus === 'affected' || (Array.isArray(a?.versions) && a.versions.some((v) => v?.status === 'affected'));
  for (const a of [...list.filter(hit), ...list.filter((x) => !hit(x))]) {
    const vendor = String(a?.vendor ?? '').trim().slice(0, 80);
    const product = String(a?.product || a?.packageName || '').trim().slice(0, 120);
    if (product && !out.some((x) => x.vendor === vendor && x.product === product)) out.push({ vendor, product });
    if (out.length >= 6) break;
  }
  return out;
}

/**
 * 여러 CVE 의 제조사 기록(동시에 6개씩, 하나에 10초까지, 실패한 번호는 건너뜀) → Map(번호 → { affected, names }).
 * budgetMs 를 넘기면 남은 번호는 받지 않는다(CVE.org 가 느린 날 브리핑이 늦어지지 않게)
 */
export async function fetchCnaRecords(ids, { concurrency = 6, timeoutMs = 10000, max = 300, budgetMs = 60000, get = getJson } = {}) {
  const list = [...new Set(ids)].filter((id) => /^CVE-\d{4}-\d{4,}$/.test(id)).slice(0, max);
  const out = new Map();
  const until = Date.now() + budgetMs;
  let next = 0;
  const worker = async () => {
    while (next < list.length && Date.now() < until) {
      const id = list[next++];
      try {
        const json = await get(`${BASE}/${id}`, { timeoutMs, retries: 1 });
        const rec = { affected: affectedFromRecord(json), names: namesFromRecord(json) };
        if (rec.affected.length || rec.names.length) out.set(id, rec);
      } catch {
        // 이 번호는 설명에서 뽑은 이름만 쓰고, 버전 없이 이름만으로 비교된다
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, list.length) }, worker));
  return out;
}
