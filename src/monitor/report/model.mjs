// 보고서 내용 정리: Claude 가 쓴 JSON 을 Word·PowerPoint·HTML·인포그래픽이 같이 쓰는 모양으로 바꾼다.
// 보고서 파일에는 작성에 쓴 도구(Claude·모델 이름)를 적지 않는다(1.4.0 사용자 요청) — meta.model·modelName 은 화면·기록용.
// 한자는 지우고(보고서에 한자를 쓰지 않는다), 앞부분은 짧게 자르되 확인된 내용(facts)·조치 단계는 자르거나 버리지 않는다(1.5.1).
// 출처 번호는 실제로 확인한 출처 목록에 있는 것만 남긴 뒤 쓰인 차례대로 1번부터 다시 붙인다(글 속 [n] 표시도 함께).
// 1.5.0 까지의 보고서(report.json 4판까지: overview·analysis·checklist)도 같은 모양으로 바꿔 새 디자인으로 보여 준다.
import { safeUrl } from '../../util.mjs';
import { stripMarks } from './coverage.mjs';
import { cleanText } from './ooxml.mjs';

export const KINDS = ['침해사고', '취약점', '제도·정책', '기타'];
export const RISK_LEVELS = ['긴급', '높음', '보통', '낮음'];
export const RELEVANCE_LEVELS = ['높음', '중간', '낮음'];
export const TERMS = ['즉시', '단기', '중장기'];
export const TERM_HINT = { 즉시: '24시간 안', 단기: '1~2주 안', 중장기: '분기 안' };
export const LEVEL_KO = { urgent: '긴급', high: '주의', info: '참고' };

const HANJA = /[\u{2E80}-\u{2FDF}\u{3400}-\u{4DBF}\u{4E00}-\u{9FFF}\u{F900}-\u{FAFF}\u{20000}-\u{3134F}]/gu;

/** 한 줄 글: 위험한 글자·한자를 지우고 공백을 하나로, 너무 길면 낱말 경계에서 자르고 … */
export function line(v, max = 200) {
  const s = stripMarks(cleanText(v)).replace(HANJA, '').replace(/\(\s*\)/g, '').replace(/\s+/g, ' ').trim();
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
 */
export function buildModel(raw, { sources = [], meta = {} } = {}) {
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
      if (out.length >= 6) break;
    }
    return out;
  };

  // 확인된 내용: 분류별 사실. 옛 보고서는 사건 개요(육하원칙)와 분석 주제를 분류로 본다
  const groups = arr(r.facts).length
    ? arr(r.facts).map((c) => ({ category: obj(c).category, items: arr(obj(c).items) }))
    : arr(r.analysis).map((a) => ({ category: obj(a).heading, items: arr(obj(a).points) }));

  // 출처 차례: 출발 기사(1번) → 확인된 내용·경과의 출처 칸에 쓰인 차례 → 쓰이지 않은 확인 출처
  const used = [];
  const use = (list) => list.forEach((n) => used.includes(n) || used.push(n));
  for (const g of groups) for (const p of g.items) use(refs(obj(p).sources));
  for (const t of arr(r.timeline)) use(refs(obj(t).sources));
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
    .map((t) => ({ date: line(obj(t).date, 24) || '날짜 미상', event: L(obj(t).event, 400), refs: refs(obj(t).sources) }))
    .filter((t) => t.event)
    .slice(0, 60);
  // 같은 분류는 하나로 모으고, 글이 똑같은 사실은 한 번만(출처는 합침)
  const facts = [];
  const old = OVERVIEW.map(([k, label]) => [label, L(ov[k], 400)]).filter(([, v]) => v);
  if (old.length) facts.push({ category: '사건 개요', items: old.map(([label, v]) => ({ text: `${label}: ${v}`, refs: [], confirmed: true })) });
  for (const g of groups) {
    const category = L(g.category, 40) || '기타';
    let to = facts.find((f) => f.category === category);
    for (const p of g.items) {
      const text = L(obj(p).text, 1000);
      if (!text) continue;
      if (!to) facts.push((to = { category, items: [] }));
      const same = to.items.find((x) => x.text === text);
      const list = refs(obj(p).sources);
      if (same) same.refs = [...new Set([...same.refs, ...list])];
      else to.items.push({ text, refs: list, confirmed: obj(p).confirmed !== false });
    }
  }
  const termOrder = (t) => TERMS.indexOf(t);
  const actions = arr(r.actions)
    .map(obj)
    .map((a) => ({
      term: pick(a.term, TERMS, '단기'),
      title: L(a.title, 90),
      why: L(a.why, 300),
      target: L(a.target, 300),
      steps: Ls(a.steps, 12, 500),
      detail: L(a.detail, 500), // 옛 보고서(단계 없이 한 문장)
      done: L(a.done, 300),
      owner: line(a.owner, 40),
    }))
    .filter((a) => a.title)
    .map((a, i) => ({ ...a, i }))
    .sort((a, b) => termOrder(a.term) - termOrder(b.term) || a.i - b.i)
    .slice(0, 15)
    .map(({ i, ...a }, n) => ({ ...a, no: n + 1 }));

  const out = {
    kind: pick(r.kind, KINDS, ''),
    title: L(r.title, 60) || line(meta.article?.title, 60) || '보안 이슈',
    headline: L(r.headline, 220),
    risk: { level: pick(risk.level, RISK_LEVELS, '보통'), reason: L(risk.reason, 260) },
    // 핵심 요점: { label, text }. 옛 보고서는 꼬리표 없는 문장
    summary: arr(r.summary)
      .map((x) => (typeof x === 'string' ? { label: '', text: L(x, 220) } : { label: L(obj(x).label, 16), text: L(obj(x).text, 220) }))
      .filter((x, i, all) => x.text && all.findIndex((y) => y.text === x.text) === i)
      .slice(0, 5),
    overview: old,
    facts: facts.map((f) => ({ ...f, items: f.items.map((p) => ({ ...p, refs: re(p.refs) })) })),
    timeline: timeline.map((t) => ({ ...t, refs: re(t.refs) })),
    relevance: { level: pick(relevance.level, RELEVANCE_LEVELS, '중간'), points: Ls(relevance.points, 6, 300) },
    actions,
    checklist: Ls(r.checklist, 12, 160), // 옛 보고서에만 있음(1.5.1 부터 조치마다 완료 기준)
    unknowns: Ls(r.unknowns, 10, 400),
    infographic: infographicOf(r.infographic),
    sources: order.map((n) => {
      const s = byNo.get(n);
      return { n: renum.get(n), title: line(s.title, 160) || '(제목 없음)', outlet: line(s.outlet, 40), date: line(s.date, 20), url: linkUrl(s.url) };
    }),
    meta: normalizeMeta(meta),
  };
  return out;
}

const OVERVIEW = [['who', '누가'], ['when', '언제'], ['where', '어디서'], ['what', '무엇을'], ['how', '어떻게'], ['why', '왜']];

// 그림용 글에는 출처 번호를 싣지 않는다(그림에는 출처 목록이 없음)
const noRefs = (v) => String(v ?? '').replace(/\s*\[\d{1,3}(?:\s*[,~–-]\s*\d{1,3})*\]/g, '');

/**
 * 인포그래픽(한 장 그림)에 쓸 짧은 글. 지시문의 길이보다 넉넉히 자르고(그림이 글자 크기를 줄여 맞춤),
 * 수치는 숫자가 든 것만 남긴다. 옛 보고서(이 칸 없음)는 빈 값 — 그림을 만들 때 본문에서 줄여 채운다(infographic.mjs)
 */
export function infographicOf(raw) {
  const g = obj(raw);
  const arr = (v) => (Array.isArray(v) ? v : []);
  const t = (v, max) => line(noRefs(v), max);
  const facts = obj(g.facts);
  return {
    figures: arr(g.figures)
      .map((f) => ({ value: t(obj(f).value, 16), label: t(obj(f).label, 24) }))
      .filter((f) => f.value && f.label && /\d/.test(f.value))
      .slice(0, 4),
    facts: Object.fromEntries(['who', 'when', 'where', 'what', 'how', 'why'].map((k) => [k, t(facts[k], 40)])),
    flow: arr(g.flow)
      .map((s) => ({ date: t(obj(s).date, 16), text: t(obj(s).text, 44) }))
      .filter((s) => s.text)
      .slice(0, 5),
    impact: lines(arr(g.impact).map(noRefs), 3, 70),
    open: lines(arr(g.open).map(noRefs), 2, 60),
  };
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
  };
}

/**
 * 참고 자료 아래에 적을 주소 글: 짧은 원문 주소만 그대로, Google 뉴스 연결 주소나 아주 긴 주소는 어디인지만(연결은 제목에 걸려 있다)
 */
export function urlLabel(url) {
  if (!url) return '';
  let host = '';
  try {
    host = new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
  if (host === 'news.google.com') return 'Google 뉴스 연결 주소';
  return url.length <= 90 ? url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '') : host;
}

/** 가장 급한 조치(한눈에 보기에 보일 것): '즉시'를 먼저, 없으면 앞의 것 */
export function firstActions(m, max = 3) {
  const now = m.actions.filter((a) => a.term === '즉시');
  return (now.length ? now : m.actions).slice(0, max);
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
