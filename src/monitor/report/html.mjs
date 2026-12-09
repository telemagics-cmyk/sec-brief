// 보안 이슈 보고서 → HTML 한 파일. Word 와 같은 내용·차례·색(남색·금색)으로, 브라우저로 열어 읽고 인쇄(A4)하기 좋게 만든다.
// 구성: 머리(제목·작성 정보) → 1 한눈에 보기 → 2 사건 개요(육하원칙) → 3 경과 → 4 분석 → 5 우리와의 관련성
//       → 6 대응방안 → 7 점검 목록 → (확인되지 않은 내용) → 참고 자료
// 안전: 스크립트 없음(CSP 로 막음), 글은 모두 이스케이프, 바깥 연결은 확인한 http(s) 주소만(새 창·리퍼러 안 보냄),
// 바깥에서 아무것도 불러오지 않는다(글꼴은 PC 에 있는 맑은 고딕 — 메일로 보내도 파일이 작다).
import { xmlEsc as h, COLOR, RISK_COLOR, RELEVANCE_COLOR, TERM_COLOR } from './ooxml.mjs';
import { kstText, scopeText, LEVEL_KO, TERM_HINT } from './model.mjs';

export const HTML_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";

const CSS = `
:root{--navy:#${COLOR.navy};--gold:#${COLOR.gold};--gold-text:#${COLOR.goldText};--gold-soft:#${COLOR.goldSoft};--ink:#${COLOR.ink};--sub:#${COLOR.sub};--line:#${COLOR.line};--head:#${COLOR.head};--panel:#${COLOR.panel};--link:#${COLOR.link};--caution:#${COLOR.caution};color-scheme:light}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;scroll-behavior:smooth}
body{margin:0;background:#F2F3F0;color:var(--ink);font:16px/1.7 "Malgun Gothic","맑은 고딕","Apple SD Gothic Neo","Noto Sans KR",sans-serif;word-break:keep-all;overflow-wrap:anywhere}
a{color:var(--link)}
.wrap{max-width:1200px;margin:0 auto;padding:32px 24px 72px;display:grid;grid-template-columns:200px minmax(0,1fr);gap:28px}
.toc{position:sticky;top:24px;align-self:start;font-size:14px;line-height:1.5}
.toc p{margin:0 0 8px;font-weight:700;color:var(--navy)}
.toc ol{list-style:none;margin:0;padding:0;border-left:2px solid var(--line)}
.toc a{display:block;margin-left:-2px;padding:5px 0 5px 12px;border-left:2px solid transparent;color:var(--sub);text-decoration:none}
.toc a:hover,.toc a:focus-visible{color:var(--navy);border-left-color:var(--gold)}
article{min-width:0;background:#fff;border:1px solid #E0E3DE;border-radius:4px;padding:44px 56px 56px}
.kicker{margin:0;color:var(--gold-text);font-size:14px;font-weight:700;letter-spacing:.02em}
h1{margin:6px 0 8px;color:var(--navy);font-size:30px;line-height:1.35;text-wrap:balance}
.made{margin:0 0 22px;padding-bottom:14px;border-bottom:3px solid var(--gold);color:var(--sub);font-size:14px}
h2{margin:44px 0 14px;padding-bottom:6px;border-bottom:2px solid var(--gold);color:var(--navy);font-size:21px;line-height:1.4;scroll-margin-top:16px}
h3{margin:22px 0 6px;color:var(--navy);font-size:17px}
p{margin:0 0 10px}
.tbl{overflow-x:auto;margin:0 0 6px}
table{width:100%;border-collapse:collapse;font-size:15px;line-height:1.6}
th,td{padding:8px 12px;border:1px solid var(--line);text-align:left;vertical-align:top}
thead th{background:var(--head);text-align:center;white-space:nowrap}
th[scope=row]{background:var(--head);font-weight:700;white-space:nowrap}
.meta th[scope=row]{width:120px}
.overview th[scope=row]{width:96px;text-align:center;vertical-align:middle}
.small{display:block;color:var(--sub);font-size:13px}
.glance{display:grid;grid-template-columns:160px minmax(0,1fr);border:1px solid var(--line)}
.risk{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;padding:16px;background:var(--c);color:#fff;text-align:center}
.risk small{font-size:13px}
.risk b{font-size:28px;line-height:1.2}
.why{padding:14px 18px;align-self:center}
.why p{margin:0}
.headline{margin:18px 0 8px;font-size:18px;font-weight:700;line-height:1.6}
ul.dots{margin:0 0 10px;padding-left:1.3em}
ul.dots li{margin:0 0 6px}
ul.dots li::marker{color:var(--gold)}
.ref{margin-left:2px;color:var(--link);font-size:13px;text-decoration:none;white-space:nowrap}
.ref:hover{text-decoration:underline}
.unconfirmed{margin-left:4px;color:var(--caution);font-size:13px;font-weight:700;white-space:nowrap}
.level{font-weight:700;color:var(--c)}
.when{width:150px;white-space:nowrap}
.refs{width:86px;text-align:center}
.term{width:96px;background:var(--c);color:#fff;text-align:center;vertical-align:middle;font-weight:700}
.term small{display:block;font-size:12px;font-weight:400}
.act{width:210px;font-weight:700}
.owner{width:120px;text-align:center;vertical-align:middle}
.note{color:var(--sub);font-size:14px}
ul.check{list-style:none;margin:0;padding:0}
ul.check li{position:relative;margin:0 0 6px;padding-left:1.6em}
ul.check li::before{content:"\\25A1";position:absolute;left:0;color:var(--gold-text)}
ol.sources{list-style:none;margin:0;padding:0}
ol.sources li{margin:0 0 10px;padding:4px 6px 4px 3em;text-indent:-2.6em;scroll-margin-top:16px}
ol.sources li:target{background:var(--gold-soft)}
ol.sources b{display:inline-block;min-width:2.6em;text-indent:0}
.src-meta{color:var(--sub);font-size:14px}
.url{display:block;text-indent:0;color:var(--sub);font-size:13px;word-break:break-all}
@media (max-width:1000px){.wrap{display:block;padding:16px 12px 48px}.toc{display:none}article{padding:28px 20px 36px}h1{font-size:25px}.glance{grid-template-columns:1fr}}
@media print{
@page{size:A4;margin:15mm 14mm}
body{background:#fff;font-size:10.5pt}
.wrap{display:block;max-width:none;padding:0}
.toc{display:none}
article{border:0;padding:0}
h2{break-after:avoid;margin-top:26px}
h3{break-after:avoid}
tr,li,.glance{break-inside:avoid}
.glance{grid-template-columns:130px minmax(0,1fr)}
a{color:inherit;text-decoration:none}
.risk,.term,thead th,th[scope=row],ol.sources li:target{-webkit-print-color-adjust:exact;print-color-adjust:exact}
}`;

const link = (url, text) => (url ? `<a href="${h(url)}" target="_blank" rel="noopener noreferrer">${h(text)}</a>` : h(text));
const refLinks = (refs) => (refs || []).map((n) => `<a class="ref" href="#src-${n}">[${n}]</a>`).join('');
const table = (cls, body) => `<div class="tbl"><table class="${cls}">${body}</table></div>`;
const note = (text) => `<p class="note">${h(text)}</p>`;
const dots = (items) => (items.length ? `<ul class="dots">${items.map((x) => `<li>${x}</li>`).join('')}</ul>` : '');

/** 글 속 [n] 표시를 참고 자료로 가는 연결로(참고 자료에 있는 번호만). 글은 먼저 이스케이프한다 */
function textWithRefs(text, known) {
  return h(text).replace(/\[(\d{1,3})\]/g, (m, n) => (known.has(Number(n)) ? `<a class="ref" href="#src-${n}">[${n}]</a>` : m));
}

function head(m) {
  const a = m.meta.article;
  const made = `${kstText(m.meta.createdAt)} 작성${m.meta.author ? ` · ${m.meta.author}` : ''}`;
  const articleLine = [a.outlet, a.published ? kstText(a.published) : ''].filter(Boolean).join(' · ');
  const rows = [
    ['출발 기사', `${link(a.url, a.title || '(제목 없음)')}${articleLine ? `<span class="small">${h(articleLine)}</span>` : ''}`],
    ['감지 조건', h(`${LEVEL_KO[m.meta.level] || ''} 알림 · ${m.meta.rule || '-'}${m.meta.matched.length ? ` (맞은 말: ${m.meta.matched.join(', ')})` : ''}`)],
    ['조사 범위', h(scopeText(m))],
  ];
  return `<header><p class="kicker">보안 이슈 보고서</p><h1>${h(m.title)}</h1><p class="made">${h(made)}</p></header>`
    + table('meta', `<tbody>${rows.map(([k, v]) => `<tr><th scope="row">${k}</th><td>${v}</td></tr>`).join('')}</tbody>`);
}

function glance(m, known) {
  const risk = `<div class="risk" style="--c:#${RISK_COLOR[m.risk.level]}"><small>우리 관점 위험도</small><b>${h(m.risk.level)}</b></div>`;
  const why = `<div class="why"><p>${textWithRefs(m.risk.reason || '판단 근거가 없습니다.', known)}</p><span class="small">우리와의 관련성: ${h(m.relevance.level)}</span></div>`;
  return `<div class="glance">${risk}${why}</div>${m.headline ? `<p class="headline">${textWithRefs(m.headline, known)}</p>` : ''}${dots(m.summary.map((s) => textWithRefs(s, known)))}`;
}

function overview(m, known) {
  return table('overview', `<tbody>${m.overview.map(([k, v]) => `<tr><th scope="row">${h(k)}</th><td>${textWithRefs(v, known)}</td></tr>`).join('')}</tbody>`);
}

function timeline(m, known) {
  if (!m.timeline.length) return note('날짜별 경과를 확인하지 못했습니다.');
  return table(
    'timeline',
    `<thead><tr><th scope="col">날짜</th><th scope="col">내용</th><th scope="col">출처</th></tr></thead><tbody>${m.timeline
      .map((t) => `<tr><td class="when">${h(t.date)}</td><td>${textWithRefs(t.event, known)}</td><td class="refs">${refLinks(t.refs) || '-'}</td></tr>`)
      .join('')}</tbody>`,
  );
}

function analysis(m, known) {
  if (!m.analysis.length) return note('분석할 자료를 찾지 못했습니다.');
  return m.analysis
    .map((a) => `<h3>${h(a.heading)}</h3>${dots(a.points.map((p) => `${textWithRefs(p.text, known)}${p.confirmed ? '' : '<span class="unconfirmed">(확인 안 됨)</span>'}${refLinks(p.refs)}`))}`)
    .join('');
}

function relevance(m, known) {
  const color = RELEVANCE_COLOR[m.relevance.level] ?? COLOR.ink;
  return `<p><b>관련성:</b> <span class="level" style="--c:#${color}">${h(m.relevance.level)}</span></p>${dots(m.relevance.points.map((p) => textWithRefs(p, known)))}`;
}

function actions(m, known) {
  if (!m.actions.length) return note('대응방안을 만들지 못했습니다.');
  return table(
    'actions',
    `<thead><tr><th scope="col">시기</th><th scope="col">조치</th><th scope="col">내용</th><th scope="col">담당</th></tr></thead><tbody>${m.actions
      .map(
        (a) =>
          `<tr><td class="term" style="--c:#${TERM_COLOR[a.term]}">${h(a.term)}<small>${h(TERM_HINT[a.term])}</small></td><td class="act">${textWithRefs(a.title, known)}</td><td>${textWithRefs(a.detail || '-', known)}</td><td class="owner">${h(a.owner || '-')}</td></tr>`,
      )
      .join('')}</tbody>`,
  ) + note('담당은 제안입니다. 조직의 역할 나눔에 맞게 정해 주세요.');
}

function checklist(m) {
  if (!m.checklist.length) return note('점검 목록이 없습니다.');
  return `<ul class="check">${m.checklist.map((c) => `<li>${h(c)}</li>`).join('')}</ul>`;
}

function sourceList(m) {
  if (!m.sources.length) return note('참고 자료가 없습니다.');
  return `<ol class="sources">${m.sources
    .map((s) => {
      const tail = [s.outlet, s.date].filter(Boolean).join(', ');
      return `<li id="src-${s.n}"><b>[${s.n}]</b>${link(s.url, s.title)}${tail ? `<span class="src-meta"> — ${h(tail)}</span>` : ''}${s.url ? `<span class="url">${h(s.url)}</span>` : ''}</li>`;
    })
    .join('')}</ol>`;
}

/** @param {object} m buildModel() 결과 → HTML 문서(글) */
export function buildHtml(m) {
  const known = new Set(m.sources.map((s) => s.n));
  const sections = [
    ['한눈에 보기', () => glance(m, known)],
    ['사건 개요', () => overview(m, known)],
    ['경과', () => timeline(m, known)],
    ['분석', () => analysis(m, known)],
    ['우리와의 관련성', () => relevance(m, known)],
    ['대응방안', () => actions(m, known)],
    ['점검 목록', () => checklist(m)],
    ...(m.unknowns.length ? [['확인되지 않은 내용', () => dots(m.unknowns.map((u) => textWithRefs(u, known)))]] : []),
    ['참고 자료', () => sourceList(m)],
  ];
  const toc = `<nav class="toc" aria-label="차례"><p>차례</p><ol>${sections.map(([t], i) => `<li><a href="#s${i + 1}">${i + 1}. ${h(t)}</a></li>`).join('')}</ol></nav>`;
  const body = sections.map(([t, fn], i) => `<section aria-labelledby="s${i + 1}"><h2 id="s${i + 1}">${i + 1}. ${h(t)}</h2>${fn()}</section>`).join('\n');
  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${HTML_CSP}">
<meta name="referrer" content="no-referrer">
<title>${h(`보안 이슈 보고서 — ${m.title}`)}</title>
<style>${CSS}</style>
</head>
<body>
<div class="wrap">
${toc}
<article>
${head(m)}
${body}
</article>
</div>
</body>
</html>
`;
}
