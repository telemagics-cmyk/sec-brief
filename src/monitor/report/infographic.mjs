// 보고서 한 장 인포그래픽(PNG): 보고서 내용(model.mjs 의 buildModel 결과)으로 A4 세로 한 장 HTML 을 만들고,
// 이 PC 의 Edge(없으면 Chrome)를 화면 없이(--headless) 띄워 그림 파일로 찍는다. Claude 를 다시 부르지 않는다.
// - 원격 제어 포트·확장 기능 끄기 같은 옵션은 쓰지 않는다(보안 프로그램이 의심하거나 막을 수 있음). 임시 프로필을 쓰고 끝나면 지운다.
// - 페이지는 외부 주소를 하나도 읽지 않는다(글꼴·로고는 데이터 주소로 넣고 CSP 로 막음). 글은 모두 HTML 이스케이프한다.
// - 관리자 권한으로 켠 모니터에서는 Edge 가 권한을 낮춰 스스로 다시 실행하고 처음 프로세스는 바로 끝나므로,
//   프로세스가 끝난 뒤에도 그림 파일이 다 써질 때까지(PNG 끝 표시) 기다린다.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { LEVEL_KO, TERMS, TERM_HINT, kstText, line } from './model.mjs';
import { COLOR, RELEVANCE_COLOR, RISK_COLOR, TERM_COLOR, cleanText } from './ooxml.mjs';
import { ReportError } from './research.mjs';

export const PAGE = { width: 960, height: 1358, scale: 2 }; // A4 세로 비율, 그림은 1920×2716
const WORK_PREFIX = 'news-monitor-ig-';
const FONT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'fonts');
const FONTS = [
  ['IBM Plex Sans KR', 400, 'IBMPlexSansKR-Regular.woff2'],
  ['IBM Plex Sans KR', 500, 'IBMPlexSansKR-Medium.woff2'],
  ['IBM Plex Sans KR', 700, 'IBMPlexSansKR-Bold.woff2'],
  ['IBM Plex Mono', 500, 'IBMPlexMono-Medium.woff2'],
];

// 색: Word·기본 PowerPoint 와 같은 남색·금색, 회사 양식을 등록했으면 PowerPoint 회사 양식과 같은 남색·파랑.
// 글자에 쓰는 색은 흰 바탕과 대비 4.5 이상(accent 는 줄·점 같은 장식에만, 강조 글자는 accentText)
const PALETTES = {
  builtin: { navy: COLOR.navy, accent: COLOR.gold, accentText: COLOR.goldText, heroLabel: 'D8B66A', heroSoft: 'C9D3DA', ink: COLOR.ink, sub: COLOR.sub, line: 'D9DEE2', panel: COLOR.panel, tint: 'F4F6F8' },
  company: { navy: '004098', accent: '008CD6', accentText: '0070C0', heroLabel: 'A9D4F2', heroSoft: 'D2DDEC', ink: '262626', sub: '5F6672', line: 'D5DCE5', panel: 'F7F7F7', tint: 'F2F5F9' },
};

const RISK_STEP = { 낮음: 1, 보통: 2, 높음: 3, 긴급: 4 };
const RELEVANCE_STEP = { 낮음: 1, 중간: 2, 높음: 3 };
const FACTS = [
  ['who', '누가'],
  ['when', '언제'],
  ['where', '어디서'],
  ['what', '무엇을'],
  ['how', '어떻게'],
  ['why', '왜'],
];
// 선 그림 아이콘(24 칸, 선 색은 글자색을 따름)
const ICON = {
  who: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7"/>',
  when: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.2 2"/>',
  where: '<path d="M12 21s-7-6.1-7-11.4a7 7 0 0 1 14 0C19 14.9 12 21 12 21z"/><circle cx="12" cy="9.6" r="2.6"/>',
  what: '<path d="M12 3.5 2.5 20h19L12 3.5z"/><path d="M12 10v4.2M12 17.2v.3"/>',
  how: '<path d="M10.2 13.8a4 4 0 0 0 5.6 0l3-3a4 4 0 0 0-5.6-5.6l-1.1 1.1"/><path d="M13.8 10.2a4 4 0 0 0-5.6 0l-3 3a4 4 0 0 0 5.6 5.6l1.1-1.1"/>',
  why: '<circle cx="12" cy="12" r="9"/><path d="M9.6 9.4a2.5 2.5 0 1 1 3.4 2.4c-.6.3-1 .9-1 1.6v.4M12 17.2v.3"/>',
};
const UNKNOWN = '확인되지 않음';

const h = (s) => cleanText(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const REF_MARK = /\s*\[\d{1,3}(?:\s*[,~–-]\s*\d{1,3})*\]/g;
const bare = (v, max) => line(String(v ?? '').replace(REF_MARK, ''), max);
// 'YYYY-MM-DD HH:MM' → 'MM-DD HH:MM'(연도만 있는 'YYYY-MM' 은 그대로)
const shortDate = (d) => String(d || '').replace(/^\d{4}-(\d{2}-\d{2})/, '$1');
// 첫 문장만(옛 보고서처럼 그림용 짧은 글이 없을 때 긴 문장을 줄이는 데 씀)
const firstSentence = (s) => String(s || '').split(/(?<=[.!?。]|다\.)\s+/)[0];

/** 그림에 넣을 내용: Claude 가 쓴 그림용 짧은 글(infographic)을 먼저, 없는 칸(옛 보고서 등)은 보고서 본문에서 줄여 채운다 */
export function sheetOf(m) {
  const ig = m.infographic || {};
  const overview = new Map(m.overview || []);
  const facts = FACTS.map(([key, label]) => {
    const own = ig.facts?.[key] || '';
    const base = overview.get(label);
    const text = own || (base && base !== UNKNOWN ? bare(firstSentence(base), 60) : '');
    return { key, label, text };
  });
  const flow = ig.flow?.length
    ? ig.flow
    : (m.timeline || [])
        .filter((t) => !/출발 기사/.test(t.event)) // '출발 기사가 게재됐습니다' 같은 줄은 사건 흐름이 아님
        .slice(-5)
        .map((t) => ({ date: shortDate(t.date), text: bare(firstSentence(t.event), 56) }));
  const impact = ig.impact?.length ? ig.impact : (m.relevance?.points || []).slice(0, 3).map((p) => bare(firstSentence(p), 70));
  const open = ig.open?.length ? ig.open : (m.unknowns || []).slice(0, 2).map((p) => bare(p, 60));
  const actions = TERMS.map((term) => {
    const all = (m.actions || []).filter((a) => a.term === term);
    return { term, hint: TERM_HINT[term], items: all.slice(0, 3).map((a) => ({ title: bare(a.title, 60), owner: a.owner })), more: Math.max(0, all.length - 3) };
  });
  return { figures: ig.figures || [], facts, flow: flow.filter((s) => s.text).slice(0, 5), impact: impact.filter(Boolean), open: open.filter(Boolean), actions };
}

let fontCache = null;
function fontFaces() {
  if (!fontCache) {
    fontCache = FONTS.map(([family, weight, file]) => {
      try {
        const b64 = readFileSync(join(FONT_DIR, file)).toString('base64');
        return `@font-face{font-family:'${family}';font-weight:${weight};font-style:normal;src:url(data:font/woff2;base64,${b64}) format('woff2')}`;
      } catch {
        return ''; // 글꼴 파일이 없으면 맑은 고딕으로
      }
    }).join('\n');
  }
  return fontCache;
}

// 내용이 한 장보다 길면 글자·간격(rem)을 조금씩 줄여 맞춘다(너비는 그대로). 글꼴을 다 읽은 뒤 잰다
const FIT_SCRIPT = "(function(){var p=document.getElementById('page');function fit(){var s=10;while(p.scrollHeight>p.clientHeight+1&&s>7){s-=0.25;document.documentElement.style.fontSize=s+'px';}document.documentElement.setAttribute('data-fit',String(s));}(document.fonts&&document.fonts.ready?document.fonts.ready:Promise.resolve()).then(fit,fit);})();";
const FIT_HASH = createHash('sha256').update(FIT_SCRIPT).digest('base64');

function css(P) {
  const c = (x) => `#${x}`;
  return `
:root{--navy:${c(P.navy)};--accent:${c(P.accent)};--accent-text:${c(P.accentText)};--ink:${c(P.ink)};--sub:${c(P.sub)};--line:${c(P.line)};--panel:${c(P.panel)};--tint:${c(P.tint)};
--sans:'IBM Plex Sans KR','Malgun Gothic','맑은 고딕',sans-serif;--mono:'IBM Plex Mono','IBM Plex Sans KR','Malgun Gothic',monospace}
*{box-sizing:border-box}
html{font-size:10px}
body{margin:0;width:${PAGE.width}px;height:${PAGE.height}px;overflow:hidden;background:#fff;color:var(--ink);font:400 1.5rem/1.5 var(--sans);word-break:keep-all;overflow-wrap:anywhere;-webkit-font-smoothing:antialiased}
h1,h2,p,ul,ol{margin:0;padding:0}
ul,ol{list-style:none}
#page{width:${PAGE.width}px;height:${PAGE.height}px;overflow:hidden;display:flex;flex-direction:column}
#page>*{flex-shrink:0}
.clamp2,.clamp3,.clamp4{display:-webkit-box;-webkit-box-orient:vertical;overflow:hidden}
.clamp2{-webkit-line-clamp:2}.clamp3{-webkit-line-clamp:3}.clamp4{-webkit-line-clamp:4}
.top{display:flex;align-items:center;justify-content:space-between;gap:2rem;height:5.6rem;padding:0 4.4rem;border-bottom:.3rem solid var(--accent)}
.brand{display:flex;align-items:center;gap:1.4rem;min-width:0}
.brand img{height:3rem;width:auto;max-width:22rem;object-fit:contain}
.kicker{font-weight:700;font-size:1.4rem;color:var(--accent-text);letter-spacing:.02em}
.stamp{font:500 1.25rem var(--mono);color:var(--sub);white-space:nowrap}
.hero{background:var(--navy);color:#fff;padding:2.8rem 4.4rem 3rem;display:grid;grid-template-columns:1fr 25rem;gap:3.2rem;align-items:center}
.chip{display:inline-block;font-weight:500;font-size:1.3rem;color:${c(P.heroLabel)};border:1px solid ${c(P.heroLabel)};border-radius:.4rem;padding:.2rem 1rem;margin-bottom:1.2rem}
h1{font-size:3.3rem;line-height:1.28;font-weight:700;letter-spacing:-.01em;text-wrap:balance}
.lede{margin-top:1.3rem;font-size:1.55rem;line-height:1.6;color:${c(P.heroSoft)}}
.gauges{display:grid;gap:1.2rem}
.gauge{background:#fff;color:var(--ink);border-radius:.6rem;padding:1.2rem 1.6rem 1.4rem;border-left:.7rem solid var(--g)}
.g-label{display:block;font-size:1.25rem;color:var(--sub);font-weight:500}
.g-level{display:block;font-size:2.8rem;line-height:1.25;font-weight:700;color:var(--g)}
.bars{display:flex;gap:.4rem;margin-top:.7rem}
.bars i{flex:1;height:.7rem;border-radius:.2rem;background:#E3E7EB}
.bars i.on{background:var(--g)}
main{display:flex;flex-direction:column;justify-content:space-between;gap:2.2rem;padding:2.4rem 4.4rem 0;flex:1 0 auto}
main>*{flex-shrink:0}
h2{font-size:1.75rem;font-weight:700;color:var(--navy);margin-bottom:1.1rem;display:flex;align-items:center;gap:.9rem}
h2::before{content:'';width:.5rem;height:1.7rem;background:var(--accent);border-radius:.1rem}
h2 small{font-size:1.25rem;font-weight:500;color:var(--sub)}
.figures{display:grid;grid-template-columns:repeat(var(--n),1fr);gap:1.2rem}
.fig{background:var(--tint);border-top:.4rem solid var(--accent);border-radius:0 0 .6rem .6rem;padding:1.3rem 1.6rem 1.4rem}
.fig strong{display:block;font-size:3.3rem;line-height:1.2;font-weight:700;color:var(--navy);font-variant-numeric:tabular-nums}
.fig span{display:block;margin-top:.3rem;font-size:1.35rem;color:var(--sub);font-weight:500}
.facts{display:grid;grid-template-columns:repeat(3,1fr);gap:1rem}
.fact{display:grid;grid-template-columns:3.8rem 1fr;gap:1.1rem;align-items:start;border:1px solid var(--line);border-radius:.6rem;padding:1.2rem 1.3rem}
.ico{width:3.8rem;height:3.8rem;border-radius:50%;background:var(--tint);color:var(--navy);display:flex;align-items:center;justify-content:center}
.ico svg{width:2.2rem;height:2.2rem;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.f-label{display:block;font-size:1.25rem;font-weight:700;color:var(--accent-text)}
.f-text{font-size:1.45rem;line-height:1.45}
.f-text.none{color:var(--sub)}
.flow{display:grid;grid-template-columns:repeat(var(--n),1fr);position:relative}
.flow::before{content:'';position:absolute;left:calc(50%/var(--n));right:calc(50%/var(--n));top:3.35rem;height:.3rem;background:var(--line)}
.step{position:relative;text-align:center;padding:0 .8rem}
.step time{display:block;font:500 1.3rem/1.6 var(--mono);color:var(--navy);white-space:nowrap}
.dot{display:block;width:1.5rem;height:1.5rem;margin:.6rem auto .8rem;border-radius:50%;background:#fff;border:.35rem solid var(--navy);position:relative}
.step:last-child .dot{background:var(--accent);border-color:var(--accent)}
.step p{font-size:1.4rem;line-height:1.45}
.pair{display:grid;grid-template-columns:1.25fr 1fr;gap:2.4rem}
.pair.one{grid-template-columns:1fr}
.marks li{position:relative;padding-left:2.4rem;font-size:1.45rem;line-height:1.5;margin-bottom:.7rem}
.marks li::before{content:'';position:absolute;left:.2rem;top:.75rem;width:.9rem;height:.9rem;border-radius:.2rem;background:var(--navy)}
.marks.q li::before{content:'?';top:.2rem;left:0;width:1.7rem;height:1.7rem;border-radius:50%;background:none;border:.15rem solid var(--sub);color:var(--sub);font-size:1.1rem;font-weight:700;line-height:1.45rem;text-align:center}
.marks.q li{color:var(--sub)}
.terms{display:grid;grid-template-columns:repeat(3,1fr);gap:1.2rem}
.term{border:1px solid var(--line);border-radius:.6rem;overflow:hidden}
.term-head{background:var(--t);color:#fff;padding:.8rem 1.4rem;font-size:1.5rem;font-weight:700;display:flex;justify-content:space-between;align-items:baseline}
.term-head small{font-size:1.2rem;font-weight:500}
.term ol{padding:1.1rem 1.4rem .4rem;counter-reset:n}
.term li{counter-increment:n;position:relative;padding-left:2.7rem;margin-bottom:1rem}
.term li::before{content:counter(n);position:absolute;left:0;top:.15rem;width:1.9rem;height:1.9rem;border-radius:50%;background:var(--tint);color:var(--t);font:700 1.15rem/1.9rem var(--sans);text-align:center}
.a-title{font-size:1.45rem;line-height:1.4;font-weight:500}
.a-owner{display:block;font-size:1.2rem;color:var(--sub);margin-top:.1rem}
.term .more{font-size:1.2rem;color:var(--sub);padding:0 1.4rem 1.1rem 4.1rem}
.term .none{font-size:1.35rem;color:var(--sub)}
footer{margin-top:2.2rem;padding:1.3rem 4.4rem 1.6rem;border-top:1px solid var(--line);font-size:1.18rem;line-height:1.55;color:var(--sub)}
footer b{font-weight:500;color:var(--ink)}
`;
}

/**
 * 인포그래픽 HTML(한 장, 글꼴 포함, 외부 주소 없음)
 * @param {object} m buildModel() 결과
 * @param {object} [o]
 * @param {{data:Buffer}|null} [o.logo] 회사 로고(brand/logo.png)
 * @param {boolean} [o.company] 회사 PowerPoint 양식을 등록했으면 true(그 양식 색으로)
 * @param {boolean} [o.fonts] 글꼴을 넣을지(시험에서 끔)
 */
export function infographicHtml(m, { logo = null, company = false, fonts = true } = {}) {
  const P = company ? PALETTES.company : PALETTES.builtin;
  const s = sheetOf(m);
  const meta = m.meta || {};
  // 그림에는 출처 목록이 없으므로 글 속 출처 번호([1])는 뺀다
  const title = bare(m.title, 80);
  const headline = bare(m.headline, 240);
  const riskColor = `#${RISK_COLOR[m.risk.level] || RISK_COLOR.보통}`;
  const relColor = `#${RELEVANCE_COLOR[m.relevance.level] || RELEVANCE_COLOR.중간}`;
  const bars = (n, max) => Array.from({ length: max }, (_, i) => `<i${i < n ? ' class="on"' : ''}></i>`).join('');
  const gauge = (label, level, color, n, max) =>
    `<div class="gauge" style="--g:${color}"><span class="g-label">${h(label)}</span><span class="g-level">${h(level)}</span><span class="bars">${bars(n, max)}</span></div>`;
  const rule = [meta.rule, LEVEL_KO[meta.level] ? `모니터 ${LEVEL_KO[meta.level]} 알림` : ''].filter(Boolean).join(' · ');
  const published = meta.article?.published ? kstText(meta.article.published).slice(0, 10) : '';

  const figures = s.figures.length
    ? `<section><h2>숫자로 보는 사건</h2><div class="figures" style="--n:${s.figures.length}">${s.figures
        .map((f) => `<div class="fig"><strong>${h(f.value)}</strong><span>${h(f.label)}</span></div>`)
        .join('')}</div></section>`
    : '';
  const facts = `<section><h2>사건 개요</h2><div class="facts">${s.facts
    .map(
      (f) =>
        `<div class="fact"><span class="ico"><svg viewBox="0 0 24 24" aria-hidden="true">${ICON[f.key]}</svg></span><div><span class="f-label">${h(f.label)}</span><p class="f-text clamp3${f.text ? '' : ' none'}">${h(f.text || UNKNOWN)}</p></div></div>`,
    )
    .join('')}</div></section>`;
  const flow = s.flow.length
    ? `<section><h2>사건 흐름</h2><ol class="flow" style="--n:${s.flow.length}">${s.flow
        .map((st) => `<li class="step"><time>${h(st.date || '-')}</time><span class="dot"></span><p class="clamp3">${h(st.text)}</p></li>`)
        .join('')}</ol></section>`
    : '';
  const impact = s.impact.length
    ? `<section><h2>우리 조직에 미치는 영향 <small>관련성 ${h(m.relevance.level)}</small></h2><ul class="marks">${s.impact.map((x) => `<li class="clamp2">${h(x)}</li>`).join('')}</ul></section>`
    : '';
  const open = s.open.length ? `<section><h2>아직 확인되지 않은 점</h2><ul class="marks q">${s.open.map((x) => `<li class="clamp2">${h(x)}</li>`).join('')}</ul></section>` : '';
  const pair = impact || open ? `<div class="pair${impact && open ? '' : ' one'}">${impact}${open}</div>` : '';
  const actions = `<section class="actions"><h2>대응 방안</h2><div class="terms">${s.actions
    .map(
      (t) =>
        `<div class="term" style="--t:#${TERM_COLOR[t.term]}"><div class="term-head">${h(t.term)}<small>${h(t.hint)}</small></div>${
          t.items.length
            ? `<ol>${t.items
                .map((a) => `<li><span class="a-title clamp2">${h(a.title)}</span>${a.owner ? `<span class="a-owner">${h(a.owner)}</span>` : ''}</li>`)
                .join('')}</ol>${t.more ? `<p class="more">외 ${t.more}건은 보고서 참고</p>` : ''}`
            : '<ol><li class="none" style="padding:0;counter-increment:none">해당 없음</li></ol>'
        }</div>`,
    )
    .join('')}</div></section>`;
  const source = [meta.article?.outlet, published].filter(Boolean).join(', ');
  const scope = [`참고 자료 ${m.sources?.length || 0}건`, `웹 검색 ${meta.searches || 0}회`, `읽은 웹 페이지 ${meta.fetches || 0}개`].join(' · ');
  const footer = `<footer><p class="clamp2"><b>출발 기사</b> ${h(meta.article?.title || '')}${source ? ` (${h(source)})` : ''}</p><p>${h(scope)} · ${h(meta.modelName || 'Claude')} 조사·작성${
    meta.author ? ` · 작성 ${h(meta.author)}` : ''
  } · 근거와 출처 번호는 함께 만든 Word·PowerPoint 보고서에 있습니다.</p></footer>`;
  const csp = `default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:; script-src 'sha256-${FIT_HASH}'; base-uri 'none'; form-action 'none'`;
  const logoTag = logo?.data ? `<img src="data:image/png;base64,${logo.data.toString('base64')}" alt="">` : '';
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><title>${h(title)}</title>
<style>${fonts ? fontFaces() : ''}${css(P)}</style></head><body><div id="page">
<header class="top"><div class="brand">${logoTag}<span class="kicker">보안 이슈 한 장 요약</span></div><span class="stamp">${h(kstText(meta.createdAt))} 작성</span></header>
<section class="hero"><div>${rule ? `<span class="chip">${h(rule)}</span>` : ''}<h1 class="clamp3">${h(title)}</h1>${headline ? `<p class="lede clamp4">${h(headline)}</p>` : ''}</div>
<div class="gauges">${gauge('우리 조직 위험도', m.risk.level, riskColor, RISK_STEP[m.risk.level] || 2, 4)}${gauge('우리와의 관련성', m.relevance.level, relColor, RELEVANCE_STEP[m.relevance.level] || 2, 3)}</div></section>
<main>${figures}${facts}${flow}${pair}${actions}</main>
${footer}
</div><script>${FIT_SCRIPT}</script></body></html>`;
}

// ------------------------------------------------------------------ 브라우저로 그리기

const BROWSERS = [
  ['ProgramFiles(x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'],
  ['ProgramFiles', 'Microsoft', 'Edge', 'Application', 'msedge.exe'],
  ['LOCALAPPDATA', 'Microsoft', 'Edge', 'Application', 'msedge.exe'],
  ['ProgramFiles', 'Google', 'Chrome', 'Application', 'chrome.exe'],
  ['ProgramFiles(x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'],
  ['LOCALAPPDATA', 'Google', 'Chrome', 'Application', 'chrome.exe'],
];

/** 그림을 찍을 브라우저(Edge 먼저, 없으면 Chrome). 없으면 '' */
export function findBrowser(env = process.env, exists = existsSync) {
  for (const [v, ...rel] of BROWSERS) {
    if (!env[v]) continue;
    const p = join(env[v], ...rel);
    if (exists(p)) return p;
  }
  return '';
}

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_END = Buffer.from('0000000049454e44ae426082', 'hex'); // IEND 조각(파일 끝)

/** 다 써진 PNG 면 그 내용, 아니면 null */
export function finishedPng(file) {
  try {
    const b = readFileSync(file);
    return b.length > 57 && b.subarray(0, 8).equals(PNG_SIG) && b.subarray(-12).equals(PNG_END) ? b : null;
  } catch {
    return null;
  }
}

// 지난번에 지우지 못한 작업 폴더(1시간 지난 것)를 치운다
function sweep(tmp, now) {
  try {
    for (const d of readdirSync(tmp, { withFileTypes: true })) {
      if (!d.isDirectory() || !d.name.startsWith(WORK_PREFIX)) continue;
      const p = join(tmp, d.name);
      if (now - statSync(p).mtimeMs > 3600e3) rmSync(p, { recursive: true, force: true });
    }
  } catch {
    // 치우기 실패는 무시
  }
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * HTML 한 장을 PNG 로 찍는다.
 * @returns {Promise<Buffer>}
 */
export async function screenshot(html, { browser = findBrowser(), width = PAGE.width, height = PAGE.height, scale = PAGE.scale, timeoutMs = 60000, signal, spawnFn = spawn, tmp = tmpdir(), pollMs = 150, afterExitMs = 20000, now = Date.now } = {}) {
  if (!browser) throw new ReportError('인포그래픽을 그릴 브라우저(Microsoft Edge 또는 Chrome)를 찾지 못했습니다', 'no-browser', 'Edge 가 설치된 PC 에서 다시 만들어 보세요');
  sweep(tmp, now());
  const work = mkdtempSync(join(tmp, WORK_PREFIX));
  const page = join(work, 'infographic.html');
  const out = join(work, 'infographic.png');
  writeFileSync(page, html, 'utf8');
  const args = [
    '--headless',
    `--user-data-dir=${join(work, 'profile')}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--do-not-de-elevate',
    '--disable-background-networking',
    '--hide-scrollbars',
    '--mute-audio',
    `--force-device-scale-factor=${scale}`,
    `--window-size=${width},${height}`,
    '--virtual-time-budget=5000',
    `--screenshot=${out}`,
    pathToFileURL(page).href,
  ];
  let child = null;
  let exit = null; // { code, at } 또는 { error }
  let ok = false;
  try {
    try {
      child = spawnFn(browser, args, { stdio: 'ignore', windowsHide: true });
    } catch (err) {
      // Windows 에서 EPERM 은 'error' 이벤트가 아니라 여기서 던져진다(보안 프로그램이 새 프로세스를 막은 경우 등)
      throw new ReportError(`인포그래픽을 그릴 브라우저를 실행하지 못했습니다(${err.code || err.message})`, 'image-blocked', '보안 프로그램이 막았을 수 있습니다. 잠시 뒤 [인포그래픽]을 눌러 다시 만들어 보세요');
    }
    child.once('exit', (code) => (exit = { code, at: now() }));
    child.once('error', (error) => (exit = { error }));
    const deadline = now() + timeoutMs;
    for (;;) {
      if (signal?.aborted) throw new ReportError('취소했습니다', 'canceled');
      const png = finishedPng(out);
      if (png) {
        const w = png.readUInt32BE(16);
        const hgt = png.readUInt32BE(20);
        if (w !== width * scale || hgt !== height * scale) throw new ReportError(`인포그래픽 크기가 예상과 다릅니다(${w}×${hgt})`, 'image-size');
        ok = true;
        return png;
      }
      if (exit?.error) throw new ReportError(`인포그래픽을 그릴 브라우저를 실행하지 못했습니다(${exit.error.code || exit.error.message})`, 'image-blocked', '보안 프로그램이 막았을 수 있습니다');
      // 0 이 아닌 종료 코드면 그림을 남기지 못한 것(0 이면 권한을 낮춰 다시 뜬 브라우저가 이어서 찍을 수 있어 기다린다)
      if (exit && exit.code !== 0) throw new ReportError(`인포그래픽을 그리던 브라우저가 끝났습니다(종료 코드 ${exit.code})`, 'image-failed', '보안 프로그램이 브라우저를 끝냈을 수 있습니다');
      if (exit && now() - exit.at > afterExitMs) throw new ReportError('인포그래픽을 그리던 브라우저가 그림을 남기지 않고 끝났습니다', 'image-failed');
      if (now() > deadline) throw new ReportError('인포그래픽을 그리는 데 너무 오래 걸려 멈췄습니다', 'image-timeout');
      await wait(pollMs);
    }
  } finally {
    if (child && !exit) {
      // 그림을 다 쓴 브라우저는 스스로 끝나기를 잠깐 기다리고, 실패했거나 오래 걸리면 끝낸다
      for (let i = 0; ok && i < 20 && !exit; i++) await wait(100);
      if (!exit) child.kill();
    }
    for (let i = 0; i < 5; i++) {
      try {
        rmSync(work, { recursive: true, force: true });
        break;
      } catch {
        await wait(300); // 다시 뜬 브라우저가 프로필을 아직 쥐고 있으면 조금 뒤에(남으면 다음 그림 때 치움)
      }
    }
  }
}
