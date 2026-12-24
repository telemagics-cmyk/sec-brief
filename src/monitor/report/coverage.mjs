// 확인된 내용을 빠뜨리지 않게 하는 장치(1.5.1).
//   1) 조사 메모의 사실마다 번호({F12})를 붙여 작성 단계에 넘기고, 보고서의 사실·경과 칸에 어느 번호를 담았는지 적게 한다.
//   2) 보고서가 오면 번호가 빠진 사실, 번호는 적었지만 숫자·CVE·주소가 보고서 어디에도 없는 문장을 찾아
//      '그 밖에 확인된 내용'으로 덧붙인다(메모의 문장 그대로 — Claude 를 다시 부르지 않는다).
// '확인 안 됨'이라고 적은 문장과, 출처를 확인하지 못한 사실은 덧붙이지 않는다.

export const EXTRA_CATEGORY = '그 밖에 확인된 내용';

const FACT_SECTION = /^(?:\d+\.\s*)?(?:확인된 사실|경과|공격 수법|피해|대응)/;
const BULLET = /^(\s*)(?:[-*•]|\d{1,2}[.)])\s+(\S.*)$/;
const REFS = /\s*\[\d{1,3}(?:\s*[,~–-]\s*\d{1,3})*\]/g;
const MARK = /\{F\d{1,4}\}\s*/g;
// 확인되지 않았다는 문장(보고서의 '확인 중' 칸 몫)과 조사 과정 설명
const UNKNOWN = /확인 ?안 ?됨|확인되지 않|확인하지 못|확인된 바 없|알려지지 않|공개되지 않|공개하지 않|밝혀지지 않|밝히지 않|찾지 못|알 수 없|불분명/;
const PROCESS = /출발 기사|이번 조사(?:에서|로)|연결 주소|원문은 읽지/;

/** 글 속 {F12} 표시를 지운다 */
export const stripMarks = (s) => String(s ?? '').replace(MARK, '');

const plain = (s) => stripMarks(s).replace(/\*\*|__|`/g, '').replace(/\s+/g, ' ').trim();
const noRefs = (s) => plain(s).replace(REFS, '').trim();

/** 글에 적힌 출처 번호: [1][3], [2, 5], [2-4] */
export function refsIn(text) {
  const out = [];
  for (const m of String(text).matchAll(/\[(\d{1,3}(?:\s*[,~–-]\s*\d{1,3})*)\]/g)) {
    for (const part of m[1].split(/\s*,\s*/)) {
      const r = part.match(/^(\d{1,3})\s*[~–-]\s*(\d{1,3})$/);
      if (r) for (let k = Number(r[1]); k <= Math.min(Number(r[2]), Number(r[1]) + 9); k++) out.push(k);
      else out.push(Number(part));
    }
  }
  return [...new Set(out)];
}

/**
 * 메모의 사실에 번호를 붙인다. 묶음 이름(굵은 글씨만 있는 줄, 아래 항목을 거느린 짧은 줄)은 번호 없이 아래 사실의 앞말이 된다.
 * @returns {{text:string, facts:{id:number, section:string, context:string, text:string, refs:number[]}[]}}
 */
export function markFacts(notes) {
  const lines = String(notes ?? '').split(/\r?\n/);
  const facts = [];
  const out = [];
  let section = '';
  let group = '';
  let parents = []; // { indent, label }
  const add = (text, context) => {
    const id = facts.length + 1;
    facts.push({ id, section, context, text: plain(text), refs: refsIn(text) });
    return `{F${id}} `;
  };
  const deeperNext = (i, indent) => {
    for (let k = i + 1; k < lines.length; k++) {
      if (!lines[k].trim()) continue;
      const b = lines[k].match(BULLET);
      return Boolean(b && b[1].length > indent);
    }
    return false;
  };
  lines.forEach((ln, i) => {
    const head = ln.match(/^#{1,4}\s+(.*)$/);
    if (head) {
      if (/^#{1,2}\s/.test(ln)) section = FACT_SECTION.test(head[1].trim()) ? head[1].trim() : '';
      group = /^#{3,4}\s/.test(ln) ? noRefs(head[1]) : '';
      parents = [];
      out.push(ln);
      return;
    }
    if (!section || !ln.trim() || /^\s*(?:-{3,}|\*{3,})\s*$/.test(ln)) {
      out.push(ln);
      return;
    }
    if (/^\s*\|/.test(ln)) {
      const cells = ln.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      const rule = cells.every((c) => /^:?-{2,}:?$/.test(c));
      const isHead = /^\s*\|[\s:|-]+$/.test(lines[i + 1] || '');
      if (rule || isHead || !cells.some(Boolean)) out.push(ln);
      else out.push(ln.replace(/^(\s*\|\s*)/, `$1${add(cells.filter(Boolean).join(': '), group)}`));
      return;
    }
    const b = ln.match(BULLET);
    if (!b) {
      const bold = ln.trim().match(/^\*\*([^*]+)\*\*\s*:?\s*(?:\[[\d,\s]+\]\s*)*$/);
      if (bold) {
        group = noRefs(bold[1]).replace(/[:：]$/, '').trim();
        parents = [];
        out.push(ln);
      } else out.push(noRefs(ln).length >= 20 ? `${add(ln, group)}${ln.trim()}` : ln);
      return;
    }
    const indent = b[1].length;
    parents = parents.filter((p) => p.indent < indent);
    const body = noRefs(b[2]);
    if (deeperNext(i, indent) && (/[:：]$/.test(body) || body.length <= 40)) {
      parents.push({ indent, label: body.replace(/[:：.]$/, '').trim() });
      out.push(ln);
      return;
    }
    const context = [group, ...parents.map((p) => p.label)].filter(Boolean).join(' · ');
    out.push(ln.replace(b[2], () => `${add(b[2], context)}${b[2]}`));
  });
  return { text: out.join('\n'), facts };
}

// ------------------------------------------------------------------ 숫자·표시 뽑기

const UNIT = { 조: 1e12, 억: 1e8, 천만: 1e7, 백만: 1e6, 만: 1e4, 천: 1e3 };
const DATES = /\d{4}\s*[-./]\s*\d{1,2}(?:\s*[-./]\s*\d{1,2})?|(?<![\d.])\d{1,2}[-/]\d{1,2}(?![\d.])|\d{4}\s*년|\d{1,2}\s*월|\d{1,2}\s*일(?!\s*간)|\d{1,2}:\d{2}|\d{1,2}\s*시(?!간)(?:\s*\d{1,2}\s*분)?/g;

/** 규모를 나타내는 수(값으로): '3,145억' → 314500000000, '1만 2,000' → 12000. 날짜·시각·한 자리 정수·출처 번호는 뺀다 */
export function numbersIn(text) {
  const s = String(text).replace(REFS, ' ').replace(/CVE-\d{4}-\d{4,}/gi, ' ').replace(/\b\d+(?:\.\d+){2,}\b/g, ' ').replace(DATES, ' ');
  const out = new Set();
  for (const m of s.matchAll(/\d[\d,]*(?:\.\d+)?(?:\s*(?:조|억|천만|백만|만|천)(?:\s*\d[\d,]*(?:\.\d+)?(?=\s*(?:조|억|천만|백만|만|천)|[^\d.]|$))?)*/g)) {
    let sum = 0;
    for (const p of m[0].matchAll(/(\d[\d,]*(?:\.\d+)?)\s*(조|억|천만|백만|만|천)?/g)) sum += Number(p[1].replace(/,/g, '')) * (UNIT[p[2]] || 1);
    if (!Number.isFinite(sum) || (sum < 10 && Number.isInteger(sum))) continue;
    out.add(Number(sum.toPrecision(8)));
  }
  return out;
}

/** 그대로 남아 있어야 하는 표시: CVE 번호·버전(1.2.3)·IP·해시·도메인 */
export function marksIn(text) {
  const s = String(text).replace(/\[\.\]/g, '.');
  const out = new Set();
  for (const re of [/CVE-\d{4}-\d{4,}/gi, /\b\d+(?:\.\d+){2,}\b/g, /\b[0-9a-f]{32,64}\b/gi, /\b[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*\.(?:com|net|org|kr|io|onion|ru|cn|xyz|top|info)\b/gi]) {
    for (const m of s.matchAll(re)) out.add(m[0].toLowerCase());
  }
  return out;
}

const namesIn = (text) => new Set([...noRefs(text).matchAll(/[A-Za-z][A-Za-z0-9+&-]{2,}/g)].map((m) => m[0].toLowerCase()));

function bigrams(text) {
  const s = noRefs(text).replace(/[^\p{L}\p{N}]+/gu, '').toLowerCase();
  const out = new Set();
  for (let i = 0; i + 2 <= s.length; i++) out.add(s.slice(i, i + 2));
  return out;
}

/** 문장 나누기(마침표 뒤의 출처 번호는 앞 문장에 붙인다) */
export function sentencesOf(text) {
  return plain(text)
    .split(/(?<=[.!?](?:\s*\[\d[\d,\s~–-]*\])*)\s+(?!\[\d)/)
    .map((s) => s.trim())
    .filter(Boolean);
}

const strings = (v, out = []) => {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => strings(x, out));
  else if (v && typeof v === 'object') Object.values(v).forEach((x) => strings(x, out));
  return out;
};
const missing = (need, have) => [...need].some((x) => !have.has(x));
const mostlyMissing = (need, have) => need.size > 0 && [...need].filter((x) => !have.has(x)).length / need.size > 0.5;

/**
 * 보고서에 담기지 않은 사실.
 * @param {ReturnType<typeof markFacts>['facts']} facts
 * @param {object} report 작성 단계가 돌려준 JSON(facts·timeline 의 memo 칸에 담은 사실 번호)
 * @param {{verified?:Set<number>, alias?:Map<number, number>}} [o] verified: 확인한 출처 번호
 * @returns {{text:string, sources:number[], memo:number[]}[]}
 */
export function missingFacts(facts, report, { verified = null, alias = new Map() } = {}) {
  const r = report || {};
  const items = [
    ...(Array.isArray(r.facts) ? r.facts : []).flatMap((c) => (Array.isArray(c?.items) ? c.items : []).map((x) => ({ ...x, text: `${c.category || ''} ${x?.text || ''}` }))),
    ...(Array.isArray(r.timeline) ? r.timeline : []).map((t) => ({ ...t, text: `${t?.date || ''} ${t?.event || ''}` })),
  ];
  const declared = new Set(items.flatMap((x) => (Array.isArray(x.memo) ? x.memo : [])).map(Number));
  // 출처 번호 칸(정수)은 빼고 글만 — 그림용 줄임 글에만 남은 수치는 담은 것으로 치지 않는다
  const { infographic, ...body } = r;
  const all = strings(body).join('\n');
  const numbers = numbersIn(all);
  const marks = marksIn(all);
  const names = namesIn(all);
  const grams = [...items.map((x) => x.text), ...strings([body.summary, body.unknowns, body.headline])].map(bigrams);

  // 비슷한 항목 셋을 합친 것에 문장의 글자쌍이 얼마나 들어 있는지
  const shown = (s) => {
    const g = bigrams(s);
    if (!g.size) return true;
    const top = grams
      .map((x) => ({ x, hit: [...g].filter((k) => x.has(k)).length }))
      .sort((a, b) => b.hit - a.hit)
      .slice(0, 3);
    const hit = [...g].filter((k) => top.some((t) => t.x.has(k))).length;
    return hit / g.size >= 0.55;
  };

  const out = [];
  const seen = new Set();
  for (const f of facts) {
    const refs = [...new Set(f.refs.map((n) => alias.get(n) ?? n))];
    const ok = verified ? refs.filter((n) => verified.has(n)) : refs;
    if (refs.length && !ok.length) continue;
    const lost = sentencesOf(f.text).filter((s) => {
      const bare = noRefs(s);
      if (bare.length < 8 || UNKNOWN.test(bare) || PROCESS.test(bare)) return false;
      const keysGone = missing(numbersIn(s), numbers) || missing(marksIn(s), marks);
      if (declared.has(f.id)) return keysGone;
      return keysGone || mostlyMissing(namesIn(s), names) || !shown(s);
    });
    if (!lost.length) continue;
    const own = [...new Set(lost.flatMap(refsIn).map((n) => alias.get(n) ?? n))].filter((n) => !verified || verified.has(n));
    const body_ = lost.map(noRefs).join(' ').replace(/\s+([.,])/g, '$1');
    const text = f.context && !body_.startsWith(f.context) ? `${f.context}: ${body_}` : body_;
    if (seen.has(text)) continue;
    seen.add(text);
    out.push({ text, sources: own.length ? own : ok, memo: [f.id] });
  }
  return out;
}
