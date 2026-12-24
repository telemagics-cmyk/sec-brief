// 보안 이슈 보고서 → HTML 한 파일. Word 와 같은 내용·차례·색(남색·금색)으로, 브라우저로 열어 읽고 인쇄(A4)하기 좋게 만든다.
// 구성(1.5.1): 1 한눈에 보기(결론·핵심 요점·수치·지금 할 일) → 2 확인된 내용(분류별 표) → 3 경과 → 4 우리와의 관련성
//       → 5 조치사항(한 표 + 조치별 카드) → (6 확인 중이거나 엇갈리는 내용) → 참고 자료. 같은 사실은 한 곳에만 적는다.
// 안전: 스크립트 없음(CSP 로 막음), 글은 모두 이스케이프, 바깥 연결은 확인한 http(s) 주소만(새 창·리퍼러 안 보냄),
// 바깥에서 아무것도 불러오지 않는다(글꼴 Pretendard 는 파일 안에 넣음 — 받는 PC 에 없어도 같은 모양).
import { fontFaces, FONT_STACK } from './fonts.mjs';
import { xmlEsc as h, COLOR, RISK_COLOR, RELEVANCE_COLOR, TERM_COLOR } from './ooxml.mjs';
import { firstActions, kstText, scopeText, urlLabel, LEVEL_KO, TERM_HINT } from './model.mjs';

export const HTML_CSP = "default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:; base-uri 'none'; form-action 'none'";

const CSS = `
:root{--navy:#${COLOR.navy};--gold:#${COLOR.gold};--gold-text:#${COLOR.goldText};--gold-soft:#${COLOR.goldSoft};--ink:#1B2A35;--body:#2B3B47;--sub:#${COLOR.sub};--line:#DCE1E5;--soft:#F4F6F8;--panel:#${COLOR.panel};--link:#${COLOR.link};--caution:#${COLOR.caution};color-scheme:light}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;scroll-behavior:smooth}
body{margin:0;background:#ECEFF1;color:var(--body);font:400 17px/1.7 ${FONT_STACK};word-break:keep-all;overflow-wrap:anywhere}
a{color:var(--link)}
p,h1,h2,h3,ul,ol,dl,dd{margin:0;padding:0}
ul,ol{list-style:none}
b,strong{font-weight:700;color:var(--ink)}
small{font-size:inherit;font-weight:400}
.wrap{max-width:1240px;margin:0 auto;padding:32px 24px 72px;display:grid;grid-template-columns:196px minmax(0,1fr);gap:32px}
.toc{position:sticky;top:28px;align-self:start;font-size:15px;line-height:1.45}
.toc p{margin:0 0 10px;font-weight:700;color:var(--navy)}
.toc a{display:block;padding:7px 0 7px 14px;border-left:3px solid #D3D9DE;color:var(--sub);text-decoration:none}
.toc a:hover,.toc a:focus-visible{color:var(--navy);border-left-color:var(--gold)}
article{min-width:0;background:#fff;border-radius:10px;padding:48px 60px 64px;box-shadow:0 1px 3px rgba(27,42,53,.12)}
.kicker{display:flex;flex-wrap:wrap;align-items:center;gap:10px;color:var(--gold-text);font-size:16px;font-weight:700}
.kicker span{padding:1px 10px;border:1px solid currentColor;border-radius:4px;font-size:14px}
h1{margin:8px 0 10px;color:var(--navy);font-size:34px;font-weight:700;line-height:1.32;letter-spacing:-.02em;text-wrap:balance}
.made{color:var(--sub);font-size:15px}
.from{margin-top:2px;color:var(--sub);font-size:15px}
section{margin-top:56px}
section:first-of-type{margin-top:28px}
h2{margin:0 0 18px;color:var(--navy);font-size:25px;font-weight:700;line-height:1.35;letter-spacing:-.01em;scroll-margin-top:20px}
h2::before{content:"";display:block;width:36px;height:4px;margin-bottom:12px;background:var(--gold)}
.ref{margin-left:3px;color:var(--link);font-size:13px;text-decoration:none;white-space:nowrap}
.ref:hover{text-decoration:underline}
.tag{margin-left:6px;color:var(--caution);font-size:14px;font-weight:700;white-space:nowrap}
.note{margin-top:12px;color:var(--sub);font-size:15px}
.verdict{padding:26px 30px 28px;background:var(--navy);border-radius:8px;color:#fff}
.badges{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:14px}
.badge{padding:4px 14px;border-radius:5px;background:var(--c,transparent);color:#fff;font-size:16px;font-weight:700;line-height:1.5}
.badge.line{border:1px solid #9FB0BC}
.headline{font-size:23px;font-weight:700;line-height:1.5;letter-spacing:-.01em;text-wrap:pretty}
.why{margin-top:12px;color:#D5DEE4;font-size:16px;line-height:1.65}
.verdict .ref{color:#CFE0EE}
.keys{margin-top:22px;border-top:2px solid var(--navy)}
.keys>div{display:grid;grid-template-columns:120px minmax(0,1fr);gap:20px;padding:14px 4px;border-bottom:1px solid var(--line)}
.keys dt{color:var(--navy);font-weight:700}
.keys dd{color:var(--ink);font-size:18px;line-height:1.6}
.keys.plain>div{grid-template-columns:minmax(0,1fr)}
.figs{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin-top:22px}
.figs li{padding:16px 18px;background:var(--soft);border-radius:8px}
.figs strong{display:block;color:var(--navy);font-size:28px;line-height:1.3;letter-spacing:-.02em;font-variant-numeric:tabular-nums}
.figs span{color:var(--sub);font-size:15px}
.now{margin-top:22px;padding:22px 26px 20px;border:2px solid #${TERM_COLOR.즉시};border-radius:8px}
.now h3{color:#${TERM_COLOR.즉시};font-size:19px;font-weight:700}
.now h3 small{margin-left:6px;color:var(--sub);font-size:15px}
.now ol{margin-top:10px}
.now li{display:flex;gap:12px;padding:8px 0;border-top:1px solid var(--line)}
.now li:first-child{border-top:0}
.now a{flex:1;min-width:0;color:var(--ink);font-size:18px;font-weight:600;line-height:1.5;text-decoration:none}
.now a:hover{text-decoration:underline}
.no{flex:none;width:28px;height:28px;border-radius:50%;background:var(--c,var(--navy));color:#fff;font-size:15px;font-weight:700;line-height:28px;text-align:center;font-variant-numeric:tabular-nums}
.who{flex:none;color:var(--sub);font-size:15px;line-height:28px}
.facts{border-top:2px solid var(--navy)}
.facts>div{display:grid;grid-template-columns:168px minmax(0,1fr);gap:24px;padding:16px 4px;border-bottom:1px solid var(--line)}
.facts dt{color:var(--navy);font-weight:700;line-height:1.6}
.dots li{position:relative;padding-left:16px}
.dots li+li{margin-top:7px}
.dots li::before{content:"";position:absolute;left:1px;top:.72em;width:5px;height:5px;border-radius:50%;background:var(--gold)}
.time li{display:grid;grid-template-columns:168px minmax(0,1fr);gap:24px;padding:0 4px}
.time time{padding:10px 0;white-space:nowrap;color:var(--navy);font-weight:700;font-variant-numeric:tabular-nums}
.time p{position:relative;padding:10px 0 10px 26px;border-left:2px solid var(--line)}
.time p::before{content:"";position:absolute;left:-7px;top:1.22em;width:8px;height:8px;border:2px solid var(--gold);border-radius:50%;background:#fff}
.level{margin-bottom:12px;font-size:18px}
.level b{color:var(--c)}
.tbl{overflow-x:auto}
table{width:100%;border-collapse:collapse;font-size:16px;line-height:1.55}
th,td{padding:12px 10px;border-bottom:1px solid var(--line);text-align:left;vertical-align:middle}
thead th{border-top:2px solid var(--navy);border-bottom:1px solid var(--navy);color:var(--navy);font-weight:700;white-space:nowrap}
.sum td:nth-child(3) a{color:var(--ink);font-weight:600;text-decoration:none}
.sum td:nth-child(3) a:hover{text-decoration:underline}
.sum .box{width:44px;color:var(--sub);font-size:20px;line-height:1;text-align:center}
.sum .num{width:52px;text-align:center;font-weight:700;font-variant-numeric:tabular-nums}
.sum .owner{width:170px}
.sum .term{width:150px;white-space:nowrap}
.term b{color:var(--c)}
.term small{display:block;color:var(--sub);font-size:14px}
.act{margin-top:22px;border:1px solid var(--line);border-top:4px solid var(--c);border-radius:0 0 8px 8px;scroll-margin-top:20px}
.act header{display:flex;flex-wrap:wrap;align-items:flex-start;gap:12px;padding:18px 24px 14px}
.act h3{flex:1 1 280px;color:var(--ink);font-size:20px;font-weight:700;line-height:1.45}
.act .chip{flex:none;padding:3px 12px;border-radius:5px;background:var(--c);color:#fff;font-size:15px;font-weight:700}
.act dl{padding:0 24px 20px}
.act dl>div{display:grid;grid-template-columns:104px minmax(0,1fr);gap:16px;padding:10px 0;border-top:1px solid var(--line)}
.act dt{color:var(--sub);font-weight:700}
.act dd{color:var(--ink)}
.steps{counter-reset:s}
.steps li{position:relative;counter-increment:s;padding-left:30px}
.steps li+li{margin-top:8px}
.steps li::before{content:counter(s) ".";position:absolute;left:4px;color:var(--navy);font-weight:700;font-variant-numeric:tabular-nums}
.check li{position:relative;padding-left:26px}
.check li+li{margin-top:7px}
.check li::before{content:"\\25A1";position:absolute;left:0;color:var(--gold-text)}
.sources li{position:relative;padding:9px 6px 9px 48px;border-bottom:1px solid var(--line);font-size:16px;line-height:1.55;scroll-margin-top:20px}
.sources li:target{background:var(--gold-soft)}
.sources b{position:absolute;left:6px}
.sources a{color:var(--ink);text-decoration-color:#9FB0BC;text-underline-offset:3px}
.src{display:block;color:var(--sub);font-size:14px}
.about{margin-top:22px;padding:14px 18px;background:var(--soft);border-radius:8px;color:var(--sub);font-size:15px}
@media (max-width:1040px){.wrap{display:block;padding:0}.toc{display:none}article{border-radius:0;padding:28px 20px 40px;box-shadow:none}}
@media (max-width:640px){
body{font-size:16px}
h1{font-size:27px}
h2{font-size:22px}
section{margin-top:44px}
.verdict{padding:20px}
.headline{font-size:20px}
.keys>div,.facts>div,.time li,.act dl>div{grid-template-columns:minmax(0,1fr);gap:4px}
.time time{padding:10px 0 0}
.time p{border-left:0;padding:0 0 12px}
.time p::before{display:none}
.now{padding:18px}
.now li{flex-wrap:wrap}
.who{flex-basis:100%;padding-left:40px;line-height:1.4}
.sum .owner,.sum .term{width:auto}
.act header{padding:16px}
.act dl{padding:0 16px 16px}
}
@media print{
@page{size:A4;margin:15mm 14mm}
body{background:#fff;font-size:10.5pt;line-height:1.6}
.wrap{display:block;max-width:none;padding:0}
.toc{display:none}
article{border-radius:0;padding:0;box-shadow:none}
h1{font-size:20pt}
h2{font-size:14.5pt;break-after:avoid}
section{margin-top:26px}
.headline{font-size:13.5pt}
.keys dd,.now a{font-size:11pt}
.keys>div,.facts li,.time li,.now,tr,.act header,.act dl>div,.steps li,.sources li{break-inside:avoid}
.act header{break-after:avoid}
a{color:inherit;text-decoration:none}
.verdict,.badge,.no,.act .chip,.figs li,.about,.sources li:target{-webkit-print-color-adjust:exact;print-color-adjust:exact}
}`;

const link = (url, text) => (url ? `<a href="${h(url)}" target="_blank" rel="noopener noreferrer">${h(text)}</a>` : h(text));
const refLinks = (refs) => (refs || []).map((n) => `<a class="ref" href="#src-${n}">[${n}]</a>`).join('');
const note = (text) => `<p class="note">${h(text)}</p>`;
const dots = (items) => (items.length ? `<ul class="dots">${items.map((x) => `<li>${x}</li>`).join('')}</ul>` : '');
const c = (hex) => `style="--c:#${hex}"`;

/** 글 속 [n] 표시를 참고 자료로 가는 연결로(참고 자료에 있는 번호만). 글은 먼저 이스케이프한다 */
function textWithRefs(text, known) {
  return h(text).replace(/\[(\d{1,3})\]/g, (m, n) => (known.has(Number(n)) ? `<a class="ref" href="#src-${n}">[${n}]</a>` : m));
}

function head(m) {
  const a = m.meta.article;
  const made = `${kstText(m.meta.createdAt)} 작성${m.meta.author ? ` · ${m.meta.author}` : ''}`;
  const tail = [a.outlet, a.published ? kstText(a.published) : ''].filter(Boolean).join(' · ');
  return `<header><p class="kicker">보안 이슈 보고서${m.kind ? `<span>${h(m.kind)}</span>` : ''}</p><h1>${h(m.title)}</h1><p class="made">${h(made)}</p>`
    + `<p class="from">출발 기사: ${link(a.url, a.title || '(제목 없음)')}${tail ? ` (${h(tail)})` : ''}</p></header>`;
}

function glance(m, known) {
  const T = (s) => textWithRefs(s, known);
  const verdict = `<div class="verdict"><p class="badges"><span class="badge" ${c(RISK_COLOR[m.risk.level])}>위험도 ${h(m.risk.level)}</span><span class="badge line">우리와의 관련성 ${h(m.relevance.level)}</span></p>`
    + `${m.headline ? `<p class="headline">${T(m.headline)}</p>` : ''}${m.risk.reason ? `<p class="why">위험도를 이렇게 본 까닭: ${T(m.risk.reason)}</p>` : ''}</div>`;
  const labelled = m.summary.some((s) => s.label);
  const keys = m.summary.length
    ? `<dl class="keys${labelled ? '' : ' plain'}">${m.summary.map((s) => `<div>${labelled ? `<dt>${h(s.label)}</dt>` : ''}<dd>${T(s.text)}</dd></div>`).join('')}</dl>`
    : '';
  const figs = m.infographic.figures;
  const figures = figs.length ? `<ul class="figs">${figs.map((f) => `<li><strong>${h(f.value)}</strong><span>${h(f.label)}</span></li>`).join('')}</ul>` : '';
  const first = firstActions(m);
  const now = first.length
    ? `<div class="now"><h3>${first[0].term === '즉시' ? `지금 할 일<small>${h(TERM_HINT.즉시)}</small>` : '먼저 할 일'}</h3><ol>${first
        .map((a) => `<li><span class="no" ${c(TERM_COLOR[a.term])}>${a.no}</span><a href="#act-${a.no}">${h(a.title)}</a>${a.owner ? `<span class="who">${h(a.owner)}</span>` : ''}</li>`)
        .join('')}</ol></div>`
    : '';
  return verdict + keys + figures + now;
}

function factTable(m, known) {
  if (!m.facts.length) return note('확인된 내용을 정리하지 못했습니다.');
  const item = (p) => `${textWithRefs(p.text, known)}${p.confirmed ? '' : '<span class="tag">확인 안 됨</span>'}${refLinks(p.refs)}`;
  return `<dl class="facts">${m.facts.map((f) => `<div><dt>${h(f.category)}</dt><dd>${dots(f.items.map(item))}</dd></div>`).join('')}</dl>`;
}

function timeline(m, known) {
  if (!m.timeline.length) return note('날짜별 경과를 확인하지 못했습니다.');
  return `<ol class="time">${m.timeline.map((t) => `<li><time>${h(t.date)}</time><p>${textWithRefs(t.event, known)}${refLinks(t.refs)}</p></li>`).join('')}</ol>`;
}

function relevance(m, known) {
  const color = RELEVANCE_COLOR[m.relevance.level] ?? COLOR.ink;
  return `<p class="level" ${c(color)}>관련성은 <b>${h(m.relevance.level)}</b>입니다.</p>${dots(m.relevance.points.map((p) => textWithRefs(p, known)))}`;
}

function actions(m, known) {
  if (!m.actions.length) return note('조치사항을 만들지 못했습니다.');
  const T = (s) => textWithRefs(s, known);
  const rows = m.actions
    .map((a) => `<tr><td class="box">□</td><td class="num">${a.no}</td><td><a href="#act-${a.no}">${h(a.title)}</a></td><td class="owner">${h(a.owner || '-')}</td><td class="term" ${c(TERM_COLOR[a.term])}><b>${h(a.term)}</b><small>${h(TERM_HINT[a.term])}</small></td></tr>`)
    .join('');
  const table = `<div class="tbl"><table class="sum"><thead><tr><th scope="col">완료</th><th scope="col">번호</th><th scope="col">할 일</th><th scope="col">담당(제안)</th><th scope="col">기한</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  const cards = m.actions
    .map((a) => {
      const row = (k, v) => (v ? `<div><dt>${k}</dt><dd>${v}</dd></div>` : '');
      const steps = a.steps.length ? `<ol class="steps">${a.steps.map((s) => `<li>${T(s)}</li>`).join('')}</ol>` : a.detail ? T(a.detail) : '';
      return `<div class="act" id="act-${a.no}" ${c(TERM_COLOR[a.term])}><header><span class="no" ${c(TERM_COLOR[a.term])}>${a.no}</span><h3>${h(a.title)}</h3><span class="chip">${h(a.term)} · ${h(TERM_HINT[a.term])}</span></header>`
        + `<dl>${row('까닭', T(a.why))}${row('대상', T(a.target))}${row('할 일', steps)}${row('완료 기준', T(a.done))}${row('담당(제안)', h(a.owner))}</dl></div>`;
    })
    .join('');
  return `${table}${cards}${note('담당은 제안입니다. 조직의 역할 나눔에 맞게 정해 주세요.')}`;
}

const checklist = (m) => `<ul class="check">${m.checklist.map((x) => `<li>${h(x)}</li>`).join('')}</ul>`;

function sourceList(m) {
  const list = m.sources.length
    ? `<ol class="sources">${m.sources
        .map((s) => {
          const tail = [s.outlet, s.date, urlLabel(s.url)].filter(Boolean).join(' · ');
          return `<li id="src-${s.n}"><b>[${s.n}]</b>${link(s.url, s.title)}${tail ? `<span class="src">${h(tail)}</span>` : ''}</li>`;
        })
        .join('')}</ol>`
    : note('참고 자료가 없습니다.');
  const rule = `${LEVEL_KO[m.meta.level] || ''} 알림 · ${m.meta.rule || '-'}${m.meta.matched.length ? ` (맞은 말: ${m.meta.matched.join(', ')})` : ''}`;
  return `${list}<p class="about">조사 범위: ${h(scopeText(m))}<br>감지 조건: ${h(rule)}</p>`;
}

/** @param {object} m buildModel() 결과 → HTML 문서(글) */
export function buildHtml(m) {
  const known = new Set(m.sources.map((s) => s.n));
  const sections = [
    ['한눈에 보기', () => glance(m, known)],
    ['확인된 내용', () => factTable(m, known)],
    ['경과', () => timeline(m, known)],
    ['우리와의 관련성', () => relevance(m, known)],
    ['조치사항', () => actions(m, known)],
    ...(m.checklist.length ? [['점검 목록', () => checklist(m)]] : []),
    ...(m.unknowns.length ? [['확인 중이거나 엇갈리는 내용', () => dots(m.unknowns.map((u) => textWithRefs(u, known)))]] : []),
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
<style>${fontFaces([400, 600, 700])}${CSS}</style>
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
