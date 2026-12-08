// 보고서 내용 정리: Claude 가 쓴 JSON 을 Word·PowerPoint 가 같이 쓰는 모양으로 바꾼다.
// 길이·개수를 제한하고(쪽이 넘치지 않게), 한자는 지우고(보고서에 한자를 쓰지 않는다),
// 출처 번호는 실제로 확인한 출처 목록에 있는 것만 남긴 뒤 쓰인 차례대로 1번부터 다시 붙인다(글 속 [n] 표시도 함께).
import { safeUrl } from '../../util.mjs';
import { cleanText } from './ooxml.mjs';

export const RISK_LEVELS = ['긴급', '높음', '보통', '낮음'];
export const RELEVANCE_LEVELS = ['높음', '중간', '낮음'];
export const TERMS = ['즉시', '단기', '중장기'];
export const TERM_HINT = { 즉시: '24시간 안', 단기: '1~2주 안', 중장기: '분기 안' };
export const LEVEL_KO = { urgent: '긴급', high: '주의', info: '참고' };
/** 교차 점검 결과. '점검 못 함'은 점검 요청이 실패해 초안을 그대로 쓴 경우(모델이 고르는 값이 아님) */
export const VERDICTS = ['확인됨', '일부 고침', '크게 고침'];
export const CHECK_FAILED = '점검 못 함';
/** 생각 수준(effort) 이름 */
export const EFFORT_KO = { max: '최대', xhigh: '아주 높음', high: '높음', medium: '보통', low: '낮음' };

const HANJA = /[\u{2E80}-\u{2FDF}\u{3400}-\u{4DBF}\u{4E00}-\u{9FFF}\u{F900}-\u{FAFF}\u{20000}-\u{3134F}]/gu;

/** 한 줄 글: 위험한 글자·한자를 지우고 공백을 하나로, 너무 길면 낱말 경계에서 자르고 … */
export function line(v, max = 200) {
  const s = cleanText(v).replace(HANJA, '').replace(/\(\s*\)/g, '').replace(/\s+/g, ' ').trim();
  const chars = [...s];
  if (chars.length <= max) return s;
  let cut = chars.slice(0, max - 1).join('');
  const sp = cut.lastIndexOf(' ');
  if (sp > cut.length - 16 && sp > max / 2) cut = cut.slice(0, sp);
  return `${cut.replace(/[\s,.·:;]+$/, '')}…`;
}

function lines(v, maxItems, maxLen) {
  const out = [];
  for (const x of Array.isArray(v) ? v : []) {
    const s = line(x, maxLen);
    if (s && !out.includes(s)) out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
}

const pick = (v, allowed, fallback) => (allowed.includes(v) ? v : fallback);
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

/** 'YYYY-MM-DD HH:MM'(한국 시각) */
export function kstText(ms) {
  if (!ms) return '';
  const d = new Date(ms + 9 * 3600e3);
  return d.toISOString().slice(0, 16).replace('T', ' ');
}

/**
 * @param {object} raw Claude 가 쓴 보고서 JSON(REPORT_SCHEMA)
 * @param {object} o
 * @param {{n:number,title:string,outlet:string,date:string,url:string}[]} o.sources 확인한 출처(번호는 조사 메모의 번호)
 * @param {object} o.meta 보고서 머리 정보(출발 기사·규칙·모델·조사량·비용·작성 시각)
 * @param {object} [o.check] 교차 점검 결과(research.mjs crossCheck 의 check, 모델 이름은 meta.check)
 */
export function buildModel(raw, { sources = [], meta = {}, check = null } = {}) {
  const r = obj(raw);
  const arr = (v) => (Array.isArray(v) ? v : []);
  const byNo = new Map();
  for (const s of sources) {
    const n = Number(s.n);
    if (Number.isInteger(n) && n > 0 && !byNo.has(n)) byNo.set(n, s);
  }
  const refs = (v) => {
    const out = [];
    for (const x of arr(v)) {
      const n = Number(x);
      if (!Number.isInteger(n) || !byNo.has(n) || out.includes(n)) continue;
      out.push(n);
      if (out.length >= 4) break;
    }
    return out;
  };

  // 출처 차례: 출발 기사(1번) → 경과·분석의 출처 칸에 쓰인 차례 → 쓰이지 않은 확인 출처
  const used = [];
  const use = (list) => list.forEach((n) => used.includes(n) || used.push(n));
  for (const t of arr(r.timeline)) use(refs(obj(t).sources));
  for (const a of arr(r.analysis)) for (const p of arr(obj(a).points)) use(refs(obj(p).sources));
  const order = [...new Set([...(byNo.has(1) ? [1] : []), ...used, ...byNo.keys()])];
  const renum = new Map(order.map((n, i) => [n, i + 1]));
  const re = (list) => list.map((n) => renum.get(n));
  // 글 속에 쓴 [n]·[2, 5]·[2-4] 표시도 새 번호로 바꾸고, 확인한 출처에 없는 번호는 지운다(출처 목록과 어긋나지 않게)
  const fixRefs = (v) =>
    String(v ?? '').replace(/(\s*)\[(\d{1,3}(?:\s*[,~–-]\s*\d{1,3})*)\]/g, (m, sp, inner) => {
      const nums = [];
      for (const part of inner.split(/\s*,\s*/)) {
        const rg = part.match(/^(\d{1,3})\s*[~–-]\s*(\d{1,3})$/);
        if (rg) for (let k = Number(rg[1]); k <= Math.min(Number(rg[2]), Number(rg[1]) + 9); k++) nums.push(k);
        else nums.push(Number(part));
      }
      const mapped = [...new Set(nums.map((n) => renum.get(n)).filter(Boolean))].sort((a, b) => a - b);
      return mapped.length ? `${sp}${mapped.map((n) => `[${n}]`).join('')}` : '';
    });
  const L = (v, max) => line(fixRefs(v), max);
  const Ls = (v, maxItems, maxLen) => lines(arr(v).map(fixRefs), maxItems, maxLen);

  const risk = obj(r.risk);
  const ov = obj(r.overview);
  const relevance = obj(r.relevance);
  const timeline = arr(r.timeline)
    .map((t) => ({ date: line(obj(t).date, 24) || '날짜 미상', event: L(obj(t).event, 170), refs: refs(obj(t).sources) }))
    .filter((t) => t.event)
    .slice(0, 12);
  const analysis = arr(r.analysis)
    .map((a) => ({
      heading: L(obj(a).heading, 34),
      points: arr(obj(a).points)
        .map((p) => ({ text: L(obj(p).text, 230), refs: refs(obj(p).sources), confirmed: obj(p).confirmed !== false }))
        .filter((p) => p.text)
        .slice(0, 5),
    }))
    .filter((a) => a.heading && a.points.length)
    .slice(0, 5);
  const termOrder = (t) => TERMS.indexOf(t);
  const actions = arr(r.actions)
    .map((a) => ({ term: pick(obj(a).term, TERMS, '단기'), title: L(obj(a).title, 60), detail: L(obj(a).detail, 230), owner: line(obj(a).owner, 24) }))
    .filter((a) => a.title)
    .map((a, i) => ({ ...a, i }))
    .sort((a, b) => termOrder(a.term) - termOrder(b.term) || a.i - b.i)
    .slice(0, 12)
    .map(({ i, ...a }) => a);

  const c = obj(check);
  const done = c.status === 'done';
  const checkOut = {
    status: done ? 'done' : c.status === 'failed' ? 'failed' : 'none',
    verdict: done ? pick(c.verdict, VERDICTS, '일부 고침') : CHECK_FAILED,
    summary: done ? L(c.summary, 300) : '',
    fixes: done
      ? arr(c.fixes)
        .map((f) => ({ where: line(obj(f).where, 40) || '-', before: L(obj(f).before, 160), after: L(obj(f).after, 200), reason: L(obj(f).reason, 200), refs: re(refs(obj(f).sources)) }))
        .filter((f) => f.after || f.reason)
        .slice(0, 12)
      : [],
    unverifiable: done ? Ls(c.unverifiable, 5, 200) : [],
    dropped: done ? arr(c.dropped).map((d) => ({ title: line(obj(d).title, 120) || '(제목 없음)', outlet: line(obj(d).outlet, 40) })).slice(0, 10) : [],
    error: c.status === 'failed' ? line(c.error, 160) : '',
  };

  const out = {
    title: L(r.title, 60) || line(meta.article?.title, 60) || '보안 이슈',
    headline: L(r.headline, 220),
    risk: { level: pick(risk.level, RISK_LEVELS, '보통'), reason: L(risk.reason, 220) },
    summary: Ls(r.summary, 5, 160),
    overview: [
      ['누가', ov.who],
      ['언제', ov.when],
      ['어디서', ov.where],
      ['무엇을', ov.what],
      ['어떻게', ov.how],
      ['왜', ov.why],
    ].map(([k, v]) => [k, L(v, 220) || '확인되지 않음']),
    timeline: timeline.map((t) => ({ ...t, refs: re(t.refs) })),
    analysis: analysis.map((a) => ({ ...a, points: a.points.map((p) => ({ ...p, refs: re(p.refs) })) })),
    relevance: { level: pick(relevance.level, RELEVANCE_LEVELS, '중간'), points: Ls(relevance.points, 5, 200) },
    actions,
    checklist: Ls(r.checklist, 10, 130),
    unknowns: Ls(r.unknowns, 5, 200),
    sources: order.map((n) => {
      const s = byNo.get(n);
      return { n: renum.get(n), title: line(s.title, 160) || '(제목 없음)', outlet: line(s.outlet, 40), date: line(s.date, 20), url: linkUrl(s.url) };
    }),
    check: checkOut,
    meta: normalizeMeta(meta),
  };
  return out;
}

function normalizeMeta(m) {
  const a = obj(m.article);
  return {
    createdAt: Number(m.createdAt) || Date.now(),
    article: { title: line(a.title, 200), outlet: line(a.outlet, 40), url: linkUrl(a.url), published: Number(a.published) || 0 },
    rule: line(m.rule, 40),
    level: LEVEL_KO[m.level] ? m.level : 'info',
    matched: lines(m.matched, 6, 30),
    model: line(m.model, 40),
    modelName: line(m.modelName, 40),
    related: Number(m.related) || 0,
    searches: Number(m.searches) || 0,
    fetches: Number(m.fetches) || 0,
    costUsd: Number(m.costUsd) || 0,
    author: line(m.author, 40),
    checkModelName: line(m.checkModelName, 40),
    checkEffort: EFFORT_KO[m.checkEffort] ? m.checkEffort : '',
    applyEffort: EFFORT_KO[m.applyEffort] ? m.applyEffort : '',
  };
}

/**
 * 교차 점검의 생각 수준: 사실 확인(3-1)과 반영(3-2)이 다르면 '사실 확인 생각 수준 최대, 반영 보통', 같으면 '생각 수준 최대'.
 * 기록이 없으면(1.1.0 까지) 둘 다 최대였다.
 * @param {{checkEffort?:string, applyEffort?:string}} meta
 */
export function checkEffortText(meta, sep = ', ') {
  const check = EFFORT_KO[meta?.checkEffort] || '최대';
  const apply = EFFORT_KO[meta?.applyEffort] || check;
  return apply === check ? `생각 수준 ${check}` : `사실 확인 생각 수준 ${check}${sep}반영 ${apply}`;
}

/** 작성·검증 한 줄: 'Claude Opus 5.5 조사·작성 → Claude Sonnet 5.5 교차 점검(사실 확인 생각 수준 최대, 반영 보통)' */
export function processText(m) {
  const writer = `${m.meta.modelName || 'Claude'} 조사·작성`;
  if (m.check.status === 'none') return writer;
  return `${writer} → ${m.meta.checkModelName || 'Claude Sonnet 5.5'} 교차 점검(${checkEffortText(m.meta)})`;
}

/** 교차 점검 결과 한 줄: '일부 고침 — 고친 곳 3건 · 뺀 출처 1건' / '점검 못 함 — 까닭' */
export function checkLine(m) {
  const c = m.check;
  if (c.status === 'none') return '';
  if (c.status === 'failed') return `${CHECK_FAILED}${c.error ? ` — ${c.error}` : ''}`;
  const parts = [c.fixes.length ? `고친 곳 ${c.fixes.length}건` : '고친 곳 없음', c.dropped.length ? `뺀 출처 ${c.dropped.length}건` : ''].filter(Boolean);
  return `${c.verdict} — ${parts.join(' · ')}`;
}

/** 출처 번호 표시: [1][3] */
export const refText = (list) => (list?.length ? list.map((n) => `[${n}]`).join('') : '');

/** 조사 범위 한 줄: 관련 보도 3건 · 웹 검색 5회 · 읽은 웹 페이지 2개 · 참고 자료 9건 */
export function scopeText(m) {
  return [
    m.meta.related ? `관련 보도 ${m.meta.related}건` : '',
    `웹 검색 ${m.meta.searches}회`,
    `읽은 웹 페이지 ${m.meta.fetches}개`,
    `참고 자료 ${m.sources.length}건`,
  ].filter(Boolean).join(' · ');
}

// Word·PowerPoint 는 아주 긴 연결 주소를 열지 못하거나 파일을 고치라고 묻는다 → 연결은 빼고 글만 남긴다
const linkUrl = (u) => {
  const s = safeUrl(u);
  return s.length <= 2000 ? s : '';
};
