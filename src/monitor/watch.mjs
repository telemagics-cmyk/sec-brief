// 보안뉴스 모니터의 감시: 정해진 주기(기본 10분)마다 브리핑과 같은 뉴스 출처(config.json news.feeds)와
// 규칙별 Google 뉴스 검색을 읽어, 처음 보는 기사 중 규칙에 맞는 것을 알림으로 남기고 소리를 낸다.
// 처음 켤 때는 이미 나와 있던 기사(최근 24시간)를 목록에만 넣고 소리는 내지 않는다.
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { features, subjectOf } from '../news.mjs';
import { fetchFeed, splitAggregatorTitle } from '../sources/rss.mjs';
import { writeAtomic } from '../store.mjs';
import { canonicalUrl, publicError, safeUrl, shortHash } from '../util.mjs';
import { levelRank, matchItem, searchQueries } from './rules.mjs';

const HOUR = 3600e3;
const SEEN_KEEP = 7 * 24 * HOUR; // 본 기사 기억(같은 기사를 다시 알리지 않게)
const ALERT_KEEP = 14 * 24 * HOUR;
const ALERT_MAX = 800;
/** 이보다 오래된 기사는 새로 보여도 알리지 않음(검색이 옛 기사를 내놓을 때). 이보다 오래 확인하지 못했으면 그 사이 기사 일부를 놓친다 */
export const FRESH = 48 * HOUR;
const FIRST_RUN_SHOW = 24 * HOUR; // 처음 켤 때 목록에 넣을 최근 기사
const SAME_STORY = 0.45; // 같은 사건으로 볼 제목 유사도
const SAME_STORY_WINDOW = 48 * HOUR;
// 같은 규칙에서 같은 대상(회사 이름, 해킹사고는 제목의 주어 — 'LF몰'·'산은')이면 이 시간 안에는 한 알림으로 묶는다.
// 큰 사고 하나를 수십 곳이 보도해도(2026-12-07 동종업계 사이버 공격: 하루 130건) 알림·소리는 한 번
const SAME_TARGET_WINDOW = 12 * HOUR;

/**
 * 알림을 묶는 열쇠: 회사 이름 + 해킹사고 규칙은 맞은 이름(별칭은 첫 이름), 해킹사고 규칙은 제목의 주어. 없으면 ''.
 * 해킹사고 조건이 없는 규칙(회사 일반 기사)은 주제가 제각각이라 이름으로 묶지 않는다(제목이 비슷할 때만).
 */
export function targetKey(rule, matched, title) {
  if (rule.type === 'terms') return rule.incident && matched[0] ? `${rule.id}:${matched[0]}` : '';
  const s = subjectOf(title);
  return s ? `${rule.id}:s:${s}` : '';
}

// ---- 묶인 보도: 같은 언론사의 같은 기사(직접 피드와 Google 뉴스로 두 번, 검색 결과마다 다른 주소로 들어온 것)는 한 번만
const flat = (s) => String(s ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const sameArticle = (a, b) => a.url === b.url || (flat(a.outlet) === flat(b.outlet) && flat(a.title) === flat(b.title));

/** 알림에 같은 소식의 보도를 더한다. 이미 있는 기사면 그대로 두고 false */
function addCoverage(alert, it, t) {
  const others = alert.others || [];
  if (sameArticle(alert, it) || others.some((o) => sameArticle(o, it))) return false;
  alert.others = [...others, { outlet: it.outlet.slice(0, 60), url: it.url, title: it.title.slice(0, 200) }].slice(-40);
  alert.updatedAt = t;
  return true;
}

/** 옛 기록(1.4.0 까지)의 겹친 보도를 정리한다 */
function tidyCoverage(alert) {
  if (!Array.isArray(alert?.others)) return alert;
  const others = alert.others.filter((o, i, all) => o && !sameArticle(alert, o) && all.findIndex((p) => p && sameArticle(p, o)) === i);
  return others.length === alert.others.length ? alert : { ...alert, others };
}

/** 알림이 max 건을 넘으면 급하지 않은 것(참고 → 주의 → 긴급)부터, 같은 단계에서는 오래된 것부터 뺀다(순서는 그대로) */
export function trimAlerts(alerts, max = ALERT_MAX) {
  if (alerts.length <= max) return alerts;
  const drop = new Set([...alerts].sort((a, b) => levelRank(b.level) - levelRank(a.level) || a.detectedAt - b.detectedAt).slice(0, alerts.length - max));
  return alerts.filter((a) => !drop.has(a));
}

export function statePath(dir) {
  return join(dir, 'state.json');
}

export function loadState(dir) {
  const p = statePath(dir);
  if (!existsSync(p)) return { version: 1, seen: {}, alerts: [], lastCheck: 0, sources: [] };
  try {
    const s = JSON.parse(readFileSync(p, 'utf8'));
    const gap = { from: Number(s.gap?.from) || 0, to: Number(s.gap?.to) || 0 };
    return {
      version: 1,
      seen: s.seen && typeof s.seen === 'object' ? s.seen : {},
      alerts: Array.isArray(s.alerts) ? s.alerts.filter((a) => a && typeof a === 'object').map(tidyCoverage) : [],
      lastCheck: Number(s.lastCheck) || 0,
      lastOk: Number(s.lastOk) || Number(s.lastCheck) || 0, // 출처를 한 곳이라도 읽은 마지막 확인(1.4.0 까지는 기록이 없다)
      ...(gap.from && gap.to ? { gap } : {}),
      sources: Array.isArray(s.sources) ? s.sources : [],
      lastSound: s.lastSound && typeof s.lastSound === 'object' ? s.lastSound : {},
    };
  } catch {
    return { version: 1, seen: {}, alerts: [], lastCheck: 0, sources: [], broken: true };
  }
}

function saveState(dir, state) {
  mkdirSync(dir, { recursive: true });
  const { broken, ...rest } = state;
  writeAtomic(statePath(dir), JSON.stringify(rest));
}

function hostOf(u) {
  try {
    return new URL(u).hostname.replace(/^(www|m)\./, '');
  } catch {
    return '';
  }
}

/** 감시할 출처: 브리핑의 뉴스 출처(켜진 것) + 규칙별 Google 뉴스 검색 */
export function sourcesOf(cfg, settings) {
  const feeds = (cfg.news?.feeds || []).filter((f) => f.enabled !== false && f.url).map((f) => ({ id: f.id, name: f.name, url: f.url, lang: f.lang || 'ko', kind: f.kind || 'security' }));
  return [...feeds, ...searchQueries(settings)];
}

/** 출처 결과 → 기사 목록(언론사 이름·언어 붙임) */
function itemsOf(source, list) {
  const out = [];
  for (const it of list || []) {
    let { title } = it;
    let outlet = source.name;
    if (source.kind === 'aggregator') {
      const s = splitAggregatorTitle(it.title, it.source);
      title = s.title;
      outlet = s.outlet || it.source || source.name;
      if (/^https?:\/\//i.test(outlet)) outlet = hostOf(outlet) || source.name;
    }
    const url = safeUrl(it.link);
    if (!title || !url) continue;
    out.push({ title, url, outlet, lang: source.lang, description: it.description || '', published: it.published ? it.published.getTime() : 0, source: source.id });
  }
  return out;
}

/** 요약: Google 뉴스처럼 요약 칸이 '제목 + 언론사' 뿐이면 비운다(같은 글을 두 번 보이지 않게) */
export function snippetOf(it) {
  const flat = (s) => String(s || '').replace(/\s+/g, '');
  const d = String(it.description || '').trim();
  if (!d) return '';
  const rest = flat(d).replace(flat(it.title), '').replace(flat(it.outlet), '');
  return rest.length < 12 ? '' : d.slice(0, 300);
}

function cosine(a, b) {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (const [k, v] of a) {
    na += v * v;
    if (b.has(k)) dot += v * b.get(k);
  }
  for (const v of b.values()) nb += v * v;
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/** 제목 특징(규칙의 회사 이름 조각은 뺀다 — 같은 회사의 다른 기사를 한 사건으로 묶지 않게) */
function storyFeatures(title, ruleTerms) {
  const f = features(title);
  for (const t of ruleTerms) for (const k of features(t).keys()) f.delete(k);
  return f;
}

async function mapLimit(list, limit, fn) {
  const out = new Array(list.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, list.length) }, async () => {
      while (next < list.length) {
        const i = next++;
        out[i] = await fn(list[i], i);
      }
    }),
  );
  return out;
}

/**
 * 모니터 만들기. check() 가 한 번 확인한다(겹쳐 부르면 진행 중인 것을 기다림).
 * @param {object} o
 * @param {object} o.cfg loadConfig() 결과(뉴스 출처)
 * @param {string} o.dir 이 PC 의 저장 폴더(local/monitor)
 * @param {() => object} o.getSettings 지금 설정
 * @param {(level:string) => void} [o.alarm] 소리 내기(급한 알림 하나에 한 번)
 * @param {(feed:object) => Promise<object[]>} [o.getFeed]
 * @param {() => number} [o.now]
 */
export function createMonitor({ cfg, dir, getSettings, alarm = () => {}, getFeed = (f) => fetchFeed(f, { timeoutMs: 20000 }), now = () => Date.now(), log = console.log, onChange = () => {} }) {
  const state = loadState(dir);
  if (state.broken) log('  ! 모니터 기록 파일이 망가져 새로 시작합니다(기존 파일은 다음 저장 때 덮어씀)');
  let running = null;

  async function checkOnce() {
    const t0 = now();
    const settings = getSettings();
    const sources = sourcesOf(cfg, settings);
    const firstRun = !Object.keys(state.seen).length;
    const results = await mapLimit(sources, 6, async (s) => {
      const st = Date.now();
      try {
        const items = itemsOf(s, await getFeed(s));
        return { s, items, ok: true, ms: Date.now() - st };
      } catch (err) {
        return { s, items: [], ok: false, ms: Date.now() - st, error: publicError(err, 160) };
      }
    });

    const fresh = [];
    for (const r of results) {
      for (const it of r.items) {
        const key = shortHash(canonicalUrl(it.url), 16);
        if (state.seen[key]) continue;
        state.seen[key] = t0;
        fresh.push({ ...it, key });
      }
    }

    const added = [];
    for (const it of fresh) {
      const hits = matchItem(it, settings);
      if (!hits.length) continue;
      const age = it.published ? t0 - it.published : 0;
      if (firstRun ? age > FIRST_RUN_SHOW : age > FRESH) continue;
      const top = hits[0];
      // 같은 대상(같은 회사·같은 주어)이거나 같은 사건(제목이 비슷함)이면 앞 알림에 보도만 더한다 — 소리는 처음 한 번만
      // (소리가 나야 할 사고 소식이, '참고'로 낮춘 해설 알림에 조용히 묻히지 않게 자기보다 급하지 않은 알림에는 묶지 않는다)
      const key = targetKey(top.rule, top.matched, it.title);
      const ruleTerms = (top.rule.terms || []).flatMap((t) => t.split('/'));
      const f = storyFeatures(it.title, ruleTerms);
      const same = state.alerts.find(
        (a) =>
          a.rule === top.rule.id &&
          levelRank(a.level) <= levelRank(top.level) &&
          ((key && a.key === key && t0 - (a.updatedAt || a.detectedAt) < SAME_TARGET_WINDOW) ||
            (t0 - a.detectedAt < SAME_STORY_WINDOW && cosine(f, storyFeatures(a.title, ruleTerms)) >= SAME_STORY)),
      );
      if (same) {
        addCoverage(same, it, t0);
        continue;
      }
      const alert = {
        id: it.key,
        key: key || undefined,
        rule: top.rule.id,
        ruleName: top.rule.name,
        level: top.level,
        related: top.related || undefined, // 특정 사고 소식이 아니어서 '참고'로 낮춘 것
        also: hits.slice(1).map((h) => h.rule.name),
        matched: top.matched,
        title: it.title.slice(0, 300),
        url: it.url,
        outlet: it.outlet.slice(0, 60),
        lang: it.lang,
        snippet: snippetOf(it),
        published: it.published || 0,
        detectedAt: t0,
        first: firstRun || undefined,
        read: firstRun || undefined,
      };
      state.alerts.unshift(alert);
      added.push(alert);
    }

    // 오래된 기억 정리
    for (const [k, t] of Object.entries(state.seen)) if (t0 - t > SEEN_KEEP) delete state.seen[k];
    state.alerts = trimAlerts(state.alerts.filter((a) => t0 - a.detectedAt < ALERT_KEEP));
    const ok = results.filter((r) => r.ok).length;
    if (ok) {
      // 오래 꺼져 있었으면(또는 인터넷이 끊겼으면) 그 사이 기사는 FRESH 만큼만 본다 → 화면에 알린다
      if (state.lastOk && t0 - state.lastOk > FRESH) state.gap = { from: state.lastOk, to: t0 };
      state.lastOk = t0;
    }
    state.lastCheck = t0;
    state.lastMs = now() - t0;
    state.sources = results.map((r) => ({ id: r.s.id, name: r.s.name, ok: r.ok, count: r.items.length, ms: r.ms, ...(r.error ? { error: r.error } : {}) }));
    saveState(dir, state);

    // 소리는 한 번 확인에 한 번(가장 급한 것). 주의·참고는 같은 규칙이 cooldownMinutes 안에 울렸으면 건너뜀(긴급은 늘).
    // 특정 사고 소식이 아니어서 낮춘 기사는 목록에만 넣는다('참고'에 소리를 골라 두었어도 울리지 않음)
    const cooldown = (settings.cooldownMinutes ?? 30) * 60e3;
    state.lastSound = state.lastSound || {};
    const sounding = added
      .filter((a) => !a.first && !a.related && (a.level === 'urgent' || t0 - (state.lastSound[a.rule] || 0) >= cooldown))
      .sort((a, b) => levelRank(a.level) - levelRank(b.level));
    log(`${new Date(t0).toLocaleTimeString('ko-KR', { timeZone: 'Asia/Seoul', hour12: false })} 확인: 출처 ${ok}/${results.length}, 새 기사 ${fresh.length}, 새 알림 ${added.length}${firstRun ? '(처음 — 소리 없이 목록만)' : ''}`);
    if (sounding.length) {
      state.lastSound[sounding[0].rule] = t0;
      saveState(dir, state);
      alarm(sounding[0].level, sounding[0]);
    }
    onChange({ added: added.length, firstRun });
    return { added, fresh: fresh.length, firstRun, ok, total: results.length };
  }

  return {
    state,
    /** 한 번 확인(진행 중이면 그 결과를 기다림) */
    check() {
      if (!running) running = checkOnce().finally(() => { running = null; });
      return running;
    },
    get running() {
      return Boolean(running);
    },
    markRead(ids) {
      const set = ids === 'all' ? null : new Set(ids);
      for (const a of state.alerts) if (!set || set.has(a.id)) a.read = true;
      saveState(dir, state);
    },
  };
}
