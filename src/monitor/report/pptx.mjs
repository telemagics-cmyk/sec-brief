// 보안 이슈 보고서 → PowerPoint(PPTX). 외부 라이브러리 없이 OOXML 을 직접 쓴다.
// 구성(A4 가로 780×540pt): 표지 → 한눈에 보기 → 확인된 내용 → 경과 → 우리와의 관련성 → 조치사항(표 한 장 + 조치마다 상세)
//   (→ 점검 목록: 옛 보고서만) (→ 확인 중이거나 엇갈리는 내용) → 참고 자료 (→ 맺음: 양식에 맺음 레이아웃이 있을 때). 본문 글자는 12pt 안팎
// 틀은 내장 틀(남색·금색)이거나, 등록한 회사 양식을 정리한 틀(template.mjs)이다. 회사 양식이면 양식의 마스터·레이아웃·그림을 그대로 쓰고,
// 본문 구역·제목 자리·표지 글자색은 양식에서 읽은 값을, 표·상자 색은 양식과 어울리는 색(COMPANY)을 쓴다.
// PowerPoint 에는 넘치는 글을 다음 쪽으로 보내는 기능이 없으므로, 맑은 고딕 글자 폭 실측값(EASM 콘솔 보고서에서 PowerPoint 로 잰 값)으로
// 글 높이를 계산해 직접 쪽을 나눈다. 한글 낱말 가운데서 줄이 바뀌지 않게 문단마다 eaLnBrk="0" 을 쓴다.
import { XML_HEAD, REL, xmlEsc, cleanText, relsXml, COLOR, RISK_COLOR, RELEVANCE_COLOR, TERM_COLOR } from './ooxml.mjs';
import { packagePptx, PML_NS as NS } from './pptx-package.mjs';
import { kstText, scopeText, refText, urlLabel, firstActions, TERM_HINT } from './model.mjs';

const PML = 'application/vnd.openxmlformats-officedocument.presentationml';
const SLIDE_W = 780;
const SLIDE_H = 540;
const LEFT = 30;
const WIDTH = 720;
const COVER_TITLE = { x: 60, y: 146, w: 660, h: 116 };
// 내장 표지(남색 바탕) 글자색: 모두 남색과 대비 4.5 이상
const COVER = { label: 'D8B66A', main: 'FFFFFF', soft: 'C9D3DA' };
const SOURCES = 's-sources';

// 색. 글자에 쓰는 색은 흰 바탕과 대비 4.5 이상(accent 는 줄·글머리표 같은 장식에만, 강조 글자는 accentText),
// 위험도·관련성·시기 색은 흰 글자를 올려도 대비 4.5 이상. title 의 'inherit' 은 양식의 제목 글자색을 따른다는 뜻
const BUILTIN = {
  ink: COLOR.ink, title: COLOR.navy, navy: COLOR.navy, sub: COLOR.sub, head: COLOR.head, line: COLOR.line, grid: 'A9B1B8',
  link: COLOR.link, caution: COLOR.caution, panel: COLOR.panel, panelLine: COLOR.goldLine, card: 'F4F6F8', cardLine: 'DCE2E7',
  accent: COLOR.gold, accentText: COLOR.goldText, risk: RISK_COLOR, relevance: RELEVANCE_COLOR, term: TERM_COLOR,
};
// 회사 양식(참고 양식에서 잰 색): 파랑 008CD6(흰 바탕 대비 3.7 — 장식에만)·글자 파랑 0070C0·남색 004098·회색 F2F2F2/F7F7F7·테두리 D5DCE5
const COMPANY = {
  ink: '262626', title: 'inherit', navy: '004098', sub: '5F6672', head: 'F2F2F2', line: 'D5DCE5', grid: 'A6A6A6',
  link: COLOR.link, caution: COLOR.caution, panel: 'F7F7F7', panelLine: 'D5DCE5', card: 'F2F2F2', cardLine: 'D9D9D9',
  accent: '008CD6', accentText: '0070C0', risk: RISK_COLOR, relevance: RELEVANCE_COLOR, term: TERM_COLOR,
};
// 본문 구역(제목 띠 아래 ~ 아래 장식 위)·제목 자리·쪽 번호 자리
const BUILTIN_GEOMETRY = { top: 74, bottom: 498, title: { x: 30, y: 20, w: 560, h: 34 }, titleSz: 18, titleFont: '+mn-ea', pageNo: { x: 690, y: 511, w: 60, h: 16 }, pageSz: 8.5 };
const templateGeometry = (area) => ({
  top: area.top + 6,
  bottom: area.bottom - 4,
  title: area.title,
  titleSz: 16,
  titleFont: '+mj-ea',
  pageNo: { x: 690, y: 516, w: 68, h: 14 },
  pageSz: 8,
});

// 지금 만드는 보고서의 틀·색·구역. buildPptx 가 시작할 때 정하고 끝나면 되돌린다(buildPptx 는 중간에 기다리는 일이 없어 다른 보고서와 섞이지 않는다)
let FRAME = null;
let P = BUILTIN;
let G = BUILTIN_GEOMETRY;

const E = (pt) => Math.round(pt * 12700);
const SZ = (pt) => Math.max(Math.round(pt * 100), 100);

// ───────── 글자 폭·높이 추정 ─────────
// 맑은 고딕의 글자 폭(1/1000 em, 공백~물결표). 글꼴 파일의 값이며 PowerPoint 에서 잰 값과 맞는다
const ASCII_REG = [352, 289, 395, 606, 551, 836, 818, 232, 305, 305, 425, 701, 219, 410, 219, 396, 551, 551, 551, 551, 551, 551, 551, 551, 551, 551, 219, 219, 701, 701, 701, 460, 979, 658, 583, 635, 717, 517, 499, 702, 725, 270, 360, 590, 480, 917, 765, 773, 571, 773, 610, 543, 534, 703, 634, 954, 601, 563, 583, 305, 764, 305, 701, 426, 272, 520, 601, 473, 602, 535, 316, 602, 579, 246, 246, 506, 246, 880, 578, 599, 601, 602, 354, 433, 345, 578, 487, 736, 465, 493, 462, 305, 239, 305, 701];
const ASCII_BOLD = [352, 323, 476, 608, 580, 875, 857, 282, 358, 358, 456, 719, 262, 414, 262, 439, 580, 580, 580, 580, 580, 580, 580, 580, 580, 580, 262, 262, 719, 719, 719, 452, 979, 704, 637, 639, 746, 539, 524, 722, 770, 310, 431, 645, 512, 964, 798, 776, 615, 776, 654, 566, 583, 731, 671, 1010, 653, 606, 611, 358, 764, 358, 719, 426, 309, 543, 626, 487, 626, 550, 373, 626, 607, 274, 279, 555, 274, 923, 608, 620, 626, 626, 394, 462, 384, 608, 537, 795, 539, 536, 483, 358, 309, 358, 719];
const LINE_HEIGHT = 1.2; // PowerPoint 의 줄 간격 100% = 글자 크기의 1.2배 (실측)
const WIDTH_SLACK = 0.97; // 다른 글꼴로 대체되거나 줄 나눔 위치가 달라져도 넘치지 않게 약간 좁게 계산한다

// 웹 기사·AI 응답의 글자에는 무엇이든 올 수 있다. 실제보다 좁게 잡으면 글이 슬라이드 밖으로 넘치므로, 폭을 모르는 글자는 넓게 잡는다
function charWidth(cp, bold) {
  if (cp >= 32 && cp < 127) return (bold ? ASCII_BOLD : ASCII_REG)[cp - 32] / 1000;
  if (cp === 0xb7) return bold ? 0.262 : 0.219; // 가운뎃점
  if (cp === 0x2026) return bold ? 0.882 : 0.74; // 줄임표
  if (cp === 0x2022) return 0.417;
  if (cp === 0x2018 || cp === 0x2019) return 0.28;
  if (cp === 0x201c || cp === 0x201d) return 0.45;
  if (cp < 0x0590) return 0.72; // 라틴 확장·그리스·키릴
  if (cp < 0x1100) return 1.5; // 히브리·아랍·인도계·타이 등
  if (cp < 0x1200) return 1.03; // 한글 자모
  if (cp >= 0x2000 && cp < 0x2e00) return 1.03; // 문장 부호·화살표·기호
  if (cp === 0x2e3a) return 2.1;
  if (cp === 0x2e3b) return 3.1;
  if (cp >= 0x2e80 && cp < 0xa000) return 1.03; // 가나 등
  if (cp >= 0xac00 && cp < 0xd7b0) return 1.03; // 한글
  if (cp >= 0xfdf0 && cp <= 0xfdff) return 10; // 아랍어 합자
  if (cp >= 0xff00 && cp < 0xfff0) return 1.03; // 전각 글자
  if (cp >= 0x1f000 && cp < 0x1fb00) return 1.6; // 그림 글자
  return cp < 0x10000 ? 1.6 : 5;
}

// 문단이 몇 줄이 되는지: 공백에서 나누고, 한 줄보다 긴 낱말은 글자 단위로 나눈다
function countLines(runs, width, sz, bold) {
  const limit = Math.max(width * WIDTH_SLACK, 1);
  let lines = 1;
  let lineW = 0;
  let wordW = 0;
  for (const run of runs) {
    const size = run.sz ?? sz;
    const isBold = run.b ?? bold;
    const text = run.t;
    for (let i = 0; i < text.length; i++) {
      const code = text.codePointAt(i);
      if (code > 0xffff) i += 1;
      if (code === 10) {
        if (lineW + wordW > limit) lines += 1;
        lines += 1;
        lineW = 0;
        wordW = 0;
        continue;
      }
      const w = charWidth(code, isBold) * size;
      if (code === 32) {
        if (lineW + wordW > limit) {
          lines += 1;
          lineW = wordW;
        } else lineW += wordW;
        wordW = 0;
        lineW += w;
        continue;
      }
      wordW += w;
      if (wordW > limit) {
        lines += lineW > 0 ? 2 : 1;
        lineW = 0;
        wordW = w;
      }
    }
  }
  if (lineW + wordW > limit) lines += 1;
  return lines;
}

// 문단: { runs: [{ t, b, color, sz, link, font }], sz, b, color, font, align, bullet(true 또는 글자), num(번호)·numColor, before, after, line, keep, hang }
const T = (text, opts = {}) => ({ runs: [{ t: cleanText(text).trim() }], ...opts });
const R = (runs, opts = {}) => ({ runs: runs.map((r) => ({ ...r, t: cleanText(r.t) })), ...opts });

const markerWidth = (p) => (p.num ? 20 : p.bullet ? (p.bullet === true ? 11 : 18) : p.hang ?? 0);
function paraHeight(p, width) {
  const sz = p.sz ?? 10;
  const maxSize = Math.max(sz, ...p.runs.map((r) => r.sz ?? sz));
  const lines = countLines(p.runs, width - markerWidth(p), sz, p.b);
  return lines * maxSize * LINE_HEIGHT * (p.line ?? 1) + (p.before ?? 0) + (p.after ?? 0);
}
const parasHeight = (paras, width) => paras.reduce((sum, p) => sum + paraHeight(p, width), 0);

// 자르는 자리가 대리 쌍의 가운데면 그 앞에서 자른다(반쪽 글자는 XML 에 쓸 수 없다)
const safeCut = (s, at) => {
  const c = s.charCodeAt(at - 1);
  return at > 0 && at < s.length && c >= 0xd800 && c <= 0xdbff ? at - 1 : at;
};

// 문단을 주어진 높이에 들어가는 앞부분과 나머지로 나눈다. 한 줄도 안 들어가면 [null, p]
function splitPara(p, width, height) {
  const total = p.runs.reduce((n, r) => n + r.t.length, 0);
  const slice = (from, to) => {
    const runs = [];
    let at = 0;
    for (const r of p.runs) {
      const a = Math.max(from - at, 0);
      const b = Math.min(to - at, r.t.length);
      if (b > a) runs.push({ ...r, t: r.t.slice(a, b) });
      at += r.t.length;
    }
    return runs;
  };
  let lo = 0;
  let hi = total;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (paraHeight({ ...p, runs: slice(0, mid) }, width) <= height) lo = mid;
    else hi = mid - 1;
  }
  lo = safeCut(p.runs.map((r) => r.t).join(''), lo);
  if (lo <= 0) return [null, p];
  // 뒷부분에는 글머리표를 다시 붙이지 않고 들여쓰기만 잇는다
  return [{ ...p, runs: slice(0, lo), after: 0 }, lo < total ? { ...p, runs: slice(lo, total), before: 0, bullet: false, num: 0, hang: markerWidth(p) } : null];
}

// 주어진 폭·줄 수 안에 들어가게 글자를 줄인다(표지 제목처럼 쪽을 넘길 수 없는 자리)
function clipText(text, width, sz, bold, maxLines) {
  const s = cleanText(text).trim();
  const fits = (t) => countLines([{ t }], width, sz, bold) <= maxLines;
  if (fits(s)) return s;
  let lo = 0;
  let hi = s.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (fits(`${s.slice(0, mid)}…`)) lo = mid;
    else hi = mid - 1;
  }
  return `${s.slice(0, safeCut(s, lo)).trimEnd()}…`;
}

// ───────── 슬라이드와 도형 ─────────
const colorXml = (c) => (/^[0-9A-F]{6}$/.test(c) ? `<a:srgbClr val="${c}"/>` : `<a:schemeClr val="${c}"/>`);
const fillXml = (c) => `<a:solidFill>${colorXml(c)}</a:solidFill>`;
// 바탕을 칠한 칸의 기본 글자색: 밝은 바탕은 짙은 글자, 어두운 바탕은 흰 글자
function textOn(fill) {
  if (!fill || !/^[0-9A-F]{6}$/.test(fill)) return P.ink;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(fill.slice(i, i + 2), 16));
  return 0.299 * r + 0.587 * g + 0.114 * b > 140 ? P.ink : 'FFFFFF';
}

const GROUP_HEAD = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';
const xfrm = ({ x, y, w, h }) => `<a:xfrm><a:off x="${E(x)}" y="${E(y)}"/><a:ext cx="${E(w)}" cy="${E(h)}"/></a:xfrm>`;

// 레이아웃별 제목 자리. 회사 양식의 표지는 coverTemplate 이 제목 높이에 맞춰 따로 정한다(slide.titleSpec)
function titleSpec(layout) {
  if (layout === 'body') return { ...G.title, sz: G.titleSz, color: P.title, anchor: 'ctr', font: G.titleFont };
  if (layout === 'closing') return { x: 0, y: 135, w: SLIDE_W, h: 80, sz: 60, color: FRAME.closingColor, anchor: 'ctr', align: 'ctr' };
  return { ...COVER_TITLE, sz: 28, color: COVER.main, anchor: 'b', line: 1.05 };
}

class Slide {
  constructor(layout) {
    this.layout = layout;
    this.shapes = [];
    this.title = '';
    this.titleSpec = null;
    this.nextId = 3; // 1 은 도형 묶음, 2 는 제목
    this.links = [];
  }

  id() {
    this.nextId += 1;
    return this.nextId - 1;
  }

  // 연결: { slide: 이름표 }(다른 슬라이드 — 번호는 다 만든 뒤 정해진다) 또는 { url }(웹 주소). rId1 은 레이아웃
  link(target) {
    this.links.push(target);
    return `rId${this.links.length + 1}`;
  }

  runProps(run, p, base) {
    const color = run.color ?? p.color ?? base;
    const face = run.font ?? p.font ?? '+mn-ea';
    const link = run.link
      ? `<a:hlinkClick r:id="${this.link(run.link)}"${run.link.slide ? ' action="ppaction://hlinksldjump"' : ''}/>`
      : '';
    return `<a:rPr lang="ko-KR" altLang="en-US" sz="${SZ(run.sz ?? p.sz ?? 10)}" b="${run.b ?? p.b ? 1 : 0}" dirty="0">${color === 'inherit' ? '' : fillXml(color)}<a:latin typeface="${face}"/><a:ea typeface="${face}"/>${link}</a:rPr>`;
  }

  paraXml(p, base = P.ink) {
    const marker = markerWidth(p);
    const bullet = p.num
      ? `<a:buClr>${colorXml(p.numColor ?? P.navy)}</a:buClr><a:buFont typeface="+mj-lt"/><a:buAutoNum type="arabicPeriod" startAt="${p.num}"/>`
      : p.bullet
      ? `<a:buClr>${colorXml(p.bullet === true ? P.accent : P.accentText)}</a:buClr><a:buFont typeface="${p.bullet === true ? 'Arial' : '+mn-ea'}"/><a:buChar char="${p.bullet === true ? '•' : xmlEsc(p.bullet)}"/>`
      : '<a:buNone/>';
    const pPr = `<a:pPr marL="${E(marker)}" indent="${p.bullet || p.num ? -E(marker) : 0}" algn="${p.align ?? 'l'}" eaLnBrk="0" latinLnBrk="0">`
      + `<a:lnSpc><a:spcPct val="${Math.round((p.line ?? 1) * 100000)}"/></a:lnSpc><a:spcBef><a:spcPts val="${Math.round((p.before ?? 0) * 100)}"/></a:spcBef><a:spcAft><a:spcPts val="${Math.round((p.after ?? 0) * 100)}"/></a:spcAft>${bullet}</a:pPr>`;
    const runs = p.runs.flatMap((run) => {
      if (!run.t) return [];
      const props = this.runProps(run, p, base);
      return run.t.split('\n').map((ln, i) => `${i ? `<a:br>${props}</a:br>` : ''}${ln ? `<a:r>${props}<a:t>${xmlEsc(ln)}</a:t></a:r>` : ''}`);
    }).join('');
    return `<a:p>${pPr}${runs}${runs ? '' : `<a:endParaRPr lang="ko-KR" altLang="en-US" sz="${SZ(p.sz ?? 10)}" dirty="0"/>`}</a:p>`;
  }

  // 글자 상자·채운 도형
  shape({ x, y, w, h, paras = [], fill, line, lineW = 0.75, geom = 'rect', radius = 6, ins = [0, 0, 0, 0], anchor = 't', name = '글자' }) {
    const av = geom === 'roundRect' ? `<a:avLst><a:gd name="adj" fmla="val ${Math.min(Math.round((radius / Math.min(w, h)) * 100000), 50000)}"/></a:avLst>` : '<a:avLst/>';
    const isText = !fill && !line && geom === 'rect';
    const body = (paras.length ? paras : [T('')]).map((p) => this.paraXml(p, textOn(fill))).join('');
    this.shapes.push(`<p:sp><p:nvSpPr><p:cNvPr id="${this.id()}" name="${xmlEsc(name)}"/><p:cNvSpPr${isText ? ' txBox="1"' : ''}/><p:nvPr/></p:nvSpPr>`
      + `<p:spPr>${xfrm({ x, y, w, h })}<a:prstGeom prst="${geom}">${av}</a:prstGeom>${fill ? fillXml(fill) : '<a:noFill/>'}<a:ln${line ? ` w="${E(lineW)}"` : ''}>${line ? fillXml(line) : '<a:noFill/>'}</a:ln></p:spPr>`
      + `<p:txBody><a:bodyPr wrap="square" lIns="${E(ins[0])}" tIns="${E(ins[1])}" rIns="${E(ins[2])}" bIns="${E(ins[3])}" rtlCol="0" anchor="${anchor}"><a:noAutofit/></a:bodyPr><a:lstStyle/>${body}</p:txBody></p:sp>`);
  }

  // 표 한 덩어리: rows = [{ cells: [{ paras, fill, anchor }], h }]. 세로줄 없이 가로줄만 그어 글이 먼저 보이게 한다
  table({ x, y, cols, rows, firstRow, name = '표' }) {
    const none = (tag) => `<a:${tag} w="0"><a:noFill/></a:${tag}>`;
    const rule = (tag, strong) => `<a:${tag} w="${E(strong ? 1.5 : 0.75)}" cap="flat" cmpd="sng" algn="ctr">${fillXml(strong ? P.navy : P.grid)}<a:prstDash val="solid"/></a:${tag}>`;
    const borders = (i) => `${none('lnL')}${none('lnR')}${rule('lnT', i === 0)}${rule('lnB', false)}`;
    const totalW = cols.reduce((a, b) => a + b, 0);
    const totalH = rows.reduce((a, r) => a + r.h, 0);
    const grid = cols.map((c) => `<a:gridCol w="${E(c)}"/>`).join('');
    const trs = rows.map((row, i) => `<a:tr h="${E(row.h)}">${row.cells.map((c) => {
      const body = (c.paras?.length ? c.paras : [T('')]).map((p) => this.paraXml(p, textOn(c.fill))).join('');
      return `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/>${body}</a:txBody><a:tcPr marL="${E(CELL.l)}" marR="${E(CELL.r)}" marT="${E(CELL.t)}" marB="${E(CELL.b)}" anchor="${c.anchor ?? 't'}">${borders(i)}${c.fill ? fillXml(c.fill) : '<a:noFill/>'}</a:tcPr></a:tc>`;
    }).join('')}</a:tr>`).join('');
    this.shapes.push(`<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${this.id()}" name="${xmlEsc(name)}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>`
      + `<p:xfrm><a:off x="${E(x)}" y="${E(y)}"/><a:ext cx="${E(totalW)}" cy="${E(totalH)}"/></p:xfrm>`
      + `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr${firstRow ? ' firstRow="1"' : ''}/><a:tblGrid>${grid}</a:tblGrid>${trs}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`);
  }

  xml(number) {
    const spec = this.titleSpec ?? titleSpec(this.layout);
    const title = `<p:sp><p:nvSpPr><p:cNvPr id="2" name="제목"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr>${xfrm(spec)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>`
      + `<p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" rtlCol="0" anchor="${spec.anchor}"><a:noAutofit/></a:bodyPr><a:lstStyle/>${this.paraXml(T(this.title, { sz: spec.sz, b: true, color: spec.color, line: spec.line, align: spec.align, font: spec.font }))}</p:txBody></p:sp>`;
    const pageNo = this.layout !== 'body'
      ? ''
      : `<p:sp><p:nvSpPr><p:cNvPr id="${this.id()}" name="쪽 번호"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(G.pageNo)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>`
        + `<p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" rtlCol="0" anchor="ctr"><a:noAutofit/></a:bodyPr><a:lstStyle/><a:p><a:pPr algn="r"/><a:fld id="{B6F15528-21DE-4FAA-801E-634DDDAF4B2B}" type="slidenum"><a:rPr lang="en-US" sz="${SZ(G.pageSz)}" dirty="0">${fillXml(P.sub)}<a:latin typeface="+mn-ea"/><a:ea typeface="+mn-ea"/></a:rPr><a:t>${number}</a:t></a:fld></a:p></p:txBody></p:sp>`;
    return `${XML_HEAD}<p:sld ${NS}><p:cSld><p:spTree>${GROUP_HEAD}${title}${this.shapes.join('')}${pageNo}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
  }
}

// ───────── 표·상자의 높이와 쪽 나눔 ─────────
const CELL = { l: 6, r: 6, t: 5, b: 5 };
const cellInner = (w) => w - CELL.l - CELL.r;
const cellHeight = (cell, w) => parasHeight(cell.paras ?? [], cellInner(w)) + CELL.t + CELL.b;
const rowHeight = (cells, cols) => Math.max(...cells.map((c, i) => cellHeight(c, cols[i]))) + 0.5;

// 한 쪽보다 높은 칸은 잘라서 넣는다(표의 행은 쪽을 넘어 이어 쓸 수 없다). 보고서 글은 길이를 제한하므로 드물다
function fitCell(cell, w, maxH) {
  if (cellHeight(cell, w) <= maxH) return cell;
  const inner = cellInner(w);
  const note = T('… 이하 생략(전체 내용은 Word 보고서에 있습니다)', { sz: 9.5, color: P.sub });
  let room = maxH - CELL.t - CELL.b - paraHeight(note, inner);
  const kept = [];
  for (const p of cell.paras) {
    const h = paraHeight(p, inner);
    if (h <= room) {
      kept.push(p);
      room -= h;
      continue;
    }
    const [head] = splitPara(p, inner, room);
    if (head) kept.push(head);
    break;
  }
  return { ...cell, paras: [...kept, note] };
}

const BOX_INS = [12, 8, 12, 8];

class Section {
  constructor(deck, title) {
    this.deck = deck;
    this.title = title;
    this.slides = [];
    this.page();
  }

  page() {
    this.slide = this.deck.add('body');
    this.slides.push(this.slide);
    this.y = G.top;
  }

  room() {
    return G.bottom - this.y;
  }

  atTop() {
    return this.y <= G.top + 0.5;
  }

  finish() {
    const n = this.slides.length;
    this.slides.forEach((s, i) => {
      s.title = n > 1 ? `${this.title} (${i + 1}/${n})` : this.title;
    });
  }

  // 틀 없는 글. need: 이 글 뒤에 붙어 나와야 하는 내용의 높이(소제목이 쪽 끝에 홀로 남지 않게)
  text(paras, { gap = 6, need = 0 } = {}) {
    const h = parasHeight(paras, WIDTH);
    if (this.room() < h + need && !this.atTop()) this.page();
    this.slide.shape({ x: LEFT, y: this.y, w: WIDTH, h, paras });
    this.y += h + gap;
  }

  // 표: 쪽이 모자라면 머리글을 되풀이하며 다음 슬라이드로 이어 간다
  table({ cols, head, rows, name }) {
    const headCells = head.map((t) => ({ fill: P.head, anchor: 'ctr', paras: [T(t, { sz: 11, b: true, align: 'ctr', color: P.navy })] }));
    const headH = rowHeight(headCells, cols);
    const maxRow = G.bottom - G.top - headH - 2;
    const prepared = rows.map((cells) => {
      const fitted = cells.map((c, i) => fitCell(c, cols[i], maxRow));
      return { cells: fitted, h: rowHeight(fitted, cols) };
    });
    let i = 0;
    while (i < prepared.length) {
      if (this.room() < headH + prepared[i].h && !this.atTop()) this.page();
      const take = [{ cells: headCells, h: headH }];
      let used = headH;
      while (i < prepared.length && (used + prepared[i].h <= this.room() || take.length === 1)) {
        take.push(prepared[i]);
        used += prepared[i].h;
        i += 1;
      }
      this.slide.table({ x: LEFT, y: this.y, cols, rows: take, firstRow: true, name });
      this.y += used + 10;
      if (i < prepared.length) this.page();
    }
  }

  // 이름표가 붙은 줄 목록(분류·날짜 | 내용). 글을 자르지 않는다: 한 줄이 쪽보다 길거나 남은 자리에 다 안 들어가면
  // 문단 단위로(문단이 쪽보다 길면 문단 안에서) 나눠 다음 쪽에 '이름표 (계속)'으로 잇는다
  list({ rows, labelW, name }) {
    const cols = [labelW, WIDTH - labelW];
    const inner = cellInner(cols[1]);
    const pad = CELL.t + CELL.b + 0.5;
    const labelCell = (text, more) => ({ paras: [T(text, { sz: 12, b: true, color: P.navy, line: 1.05 }), ...(more ? [T('(계속)', { sz: 10, color: P.sub })] : [])] });
    let out = [];
    const flush = () => {
      if (!out.length) return;
      this.slide.table({ x: LEFT, y: this.y, cols, rows: out, name });
      this.y += out.reduce((n, r) => n + r.h, 0) + 10;
      out = [];
    };
    const left = () => this.room() - out.reduce((n, r) => n + r.h, 0);
    for (const row of rows) {
      let rest = [...row.paras];
      let more = false;
      while (rest.length) {
        const cell = labelCell(row.label, more);
        const min = cellHeight(cell, cols[0]) + 0.5;
        const took = [];
        let used = pad;
        const room = left();
        while (rest.length && used + paraHeight(rest[0], inner) <= room) {
          used += paraHeight(rest[0], inner);
          took.push(rest.shift());
        }
        const fresh = this.atTop() && !out.length;
        if (rest.length && !took.length && fresh) {
          const [head, tail] = splitPara(rest[0], inner, room - pad);
          if (!head) break; // 한 줄도 넣을 수 없는 경우의 무한 반복 방지
          took.push(head);
          used += paraHeight(head, inner);
          if (tail) rest[0] = tail;
          else rest.shift();
        }
        // 이름표만 남거나 이름표보다 낮은 자리면 통째로 다음 쪽에
        if (!took.length || (min > room && !fresh)) {
          rest = [...took, ...rest];
          flush();
          this.page();
          continue;
        }
        out.push({ cells: [cell, { paras: took }], h: Math.max(used, min) });
        if (rest.length) {
          more = true;
          flush();
          this.page();
        }
      }
    }
    flush();
  }

  // 나란한 상자들. 자리가 모자라면 문단 단위로(필요하면 문단 안에서) 다음 슬라이드로 이어 간다.
  // keep 문단(소제목)은 뒤 문단과 떨어뜨리지 않는다. 이어지는 슬라이드에는 '제목 (계속)'을 붙인다.
  boxes(cols, { gap = 8, minRoom = 70 } = {}) {
    const items = cols.map((c) => ({ ...c, rest: [...c.paras] }));
    let x0 = LEFT;
    for (const it of items) {
      it.x = x0;
      x0 += it.w + gap;
    }
    const inner = (it) => it.w - BOX_INS[0] - BOX_INS[2];
    const fullHeight = Math.max(...items.map((it) => parasHeight(it.paras, inner(it)))) + BOX_INS[1] + BOX_INS[3];
    if (fullHeight > this.room() && fullHeight <= G.bottom - G.top && !this.atTop()) this.page();
    while (items.some((it) => it.rest.length)) {
      if (this.room() < minRoom && !this.atTop()) this.page();
      const room = this.room() - BOX_INS[1] - BOX_INS[3];
      let tallest = 0;
      const drawn = [];
      for (const it of items) {
        if (!it.rest.length) continue;
        const took = [];
        let used = 0;
        while (it.rest.length) {
          const p = it.rest[0];
          const h = paraHeight(p, inner(it));
          if (used + h <= room) {
            took.push(it.rest.shift());
            used += h;
            continue;
          }
          const [head, tail] = splitPara(p, inner(it), room - used);
          if (head && !p.keep) {
            took.push(head);
            used += paraHeight(head, inner(it));
            if (tail) it.rest[0] = tail;
            else it.rest.shift();
          }
          break;
        }
        while (took.length && took[took.length - 1].keep && it.rest.length) {
          const last = took.pop();
          it.rest.unshift(last);
          used -= paraHeight(last, inner(it));
        }
        if (took.length) {
          drawn.push({ it, took });
          tallest = Math.max(tallest, used);
        }
        if (took.length && it.rest.length && it.title) {
          it.rest.unshift(T(`${it.title} (계속)`, { sz: 11, b: true, color: P.sub, keep: true, after: 3 }));
          it.title = '';
        }
      }
      if (!drawn.length) {
        if (this.atTop()) break; // 한 줄도 넣을 수 없는 경우의 무한 반복 방지
        this.page();
        continue;
      }
      const h = tallest + BOX_INS[1] + BOX_INS[3];
      for (const { it, took } of drawn) {
        this.slide.shape({ x: it.x, y: this.y, w: it.w, h, fill: it.fill, line: it.line, lineW: it.lineW ?? 0.75, anchor: it.anchor ?? 't', ins: BOX_INS, paras: took, name: it.name ?? '상자' });
      }
      this.y += h + gap;
      if (items.some((it) => it.rest.length)) this.page();
    }
  }
}

class Deck {
  constructor() {
    this.slides = [];
    this.anchors = new Map();
  }

  add(layout) {
    const s = new Slide(layout);
    this.slides.push(s);
    return s;
  }
}

// ───────── 슬라이드 내용 ─────────
const muted = (text, sz = 11, opts = {}) => T(text, { sz, color: P.sub, ...opts });
// 띄어 쓴 칸은 연결 밖에 둔다(연결 밑줄이 빈칸까지 이어지지 않게)
const refRun = (refs) => (refs.length ? [{ t: ' ', sz: 9.5 }, { t: refText(refs), sz: 9.5, color: P.link, link: { slide: SOURCES } }] : []);
const box = (o) => ({ fill: 'FFFFFF', line: P.line, ...o });

function coverInfo(m) {
  const a = m.meta.article;
  const made = `${kstText(m.meta.createdAt)} 작성${m.meta.author ? ` · ${m.meta.author}` : ''}`;
  const from = [a.outlet, a.published ? kstText(a.published) : ''].filter(Boolean).join(' · ');
  return { made, article: `출발 기사: ${a.title || '(제목 없음)'}${from ? ` (${from})` : ''}` };
}

function coverSlide(deck, m) {
  const s = deck.add('cover');
  if (FRAME.source === 'template') {
    coverTemplate(s, m);
    return;
  }
  s.title = clipText(m.title, COVER_TITLE.w, 28, true, 3);
  // 제목은 아래쪽(금색 줄 위)에 붙으므로, 보고서 이름은 제목 줄 수에 맞춰 제목 바로 위에 놓는다
  const titleH = countLines([{ t: s.title }], COVER_TITLE.w, 28, true) * 28 * LINE_HEIGHT * 1.05;
  s.shape({ x: 60, y: COVER_TITLE.y + COVER_TITLE.h - titleH - 34, w: 660, h: 26, anchor: 'b', paras: [T('보안 이슈 보고서', { sz: 14, b: true, color: COVER.label })], name: '보고서 이름' });
  s.shape({ x: 60, y: 272, w: 84, h: 3, fill: COVER.label, name: '금색 줄' });
  if (m.headline) s.shape({ x: 60, y: 286, w: 660, h: 60, paras: [T(clipText(m.headline, 660, 14, false, 3), { sz: 14, color: COVER.soft, line: 1.08 })], name: '핵심 한 줄' });
  s.shape({ x: 60, y: 356, w: 132, h: 26, geom: 'roundRect', radius: 5, fill: P.risk[m.risk.level], anchor: 'ctr', paras: [T(`위험도 ${m.risk.level}`, { sz: 11, b: true, color: 'FFFFFF', align: 'ctr' })], name: '위험도' });
  s.shape({ x: 202, y: 356, w: 132, h: 26, geom: 'roundRect', radius: 5, line: COVER.soft, lineW: 1, anchor: 'ctr', paras: [T(`관련성 ${m.relevance.level}`, { sz: 11, b: true, color: 'FFFFFF', align: 'ctr' })], name: '관련성' });
  const info = coverInfo(m);
  s.shape({
    x: 60, y: 430, w: 660, h: 62, anchor: 'b', name: '작성 정보',
    paras: [
      T(info.made, { sz: 11, b: true, color: COVER.main }),
      T(clipText(info.article, 660, 10.5, false, 2), { sz: 10.5, color: COVER.soft, before: 4, line: 1.05 }),
    ],
  });
}

// 회사 양식 표지: 위쪽 로고 줄(~45pt)과 아래 띠(~390pt) 사이 흰 바탕 가운데에 보고서 이름·제목·핵심 한 줄·위험도를 세로로 모아 놓고,
// 작성 정보는 띠 아래(~445pt 밑) 흰 바탕에 둔다. 제목 글자색은 양식의 표지 제목 색(coverColor)이다
function coverTemplate(s, m) {
  const X = 60;
  const W = 660;
  const lineH = (sz) => sz * LINE_HEIGHT * 1.05;
  s.title = clipText(m.title, W, 26, true, 3);
  const titleH = Math.ceil(countLines([{ t: s.title }], W, 26, true) * lineH(26)) + 2;
  const headline = m.headline ? clipText(m.headline, W, 13, false, 3) : '';
  const headH = headline ? Math.ceil(countLines([{ t: headline }], W, 13, false) * lineH(13)) + 2 : 0;
  const labelH = 20;
  const chipH = 26;
  const block = labelH + 10 + titleH + (headline ? 12 + headH : 0) + 18 + chipH;
  let y = Math.max(76, Math.round(230 - block / 2));
  s.shape({ x: X, y, w: W, h: labelH, anchor: 'ctr', paras: [T('보안 이슈 보고서', { sz: 13, b: true, color: P.sub, align: 'ctr' })], name: '보고서 이름' });
  y += labelH + 10;
  s.titleSpec = { x: X, y, w: W, h: titleH, sz: 26, color: FRAME.coverColor, anchor: 'ctr', align: 'ctr', line: 1.05 };
  y += titleH;
  if (headline) {
    y += 12;
    s.shape({ x: X, y, w: W, h: headH, paras: [T(headline, { sz: 13, color: P.sub, align: 'ctr', line: 1.05 })], name: '핵심 한 줄' });
    y += headH;
  }
  y += 18;
  const chipW = 132;
  const x0 = (SLIDE_W - chipW * 2 - 10) / 2;
  s.shape({ x: x0, y, w: chipW, h: chipH, geom: 'roundRect', radius: 5, fill: P.risk[m.risk.level], anchor: 'ctr', paras: [T(`위험도 ${m.risk.level}`, { sz: 11, b: true, color: 'FFFFFF', align: 'ctr' })], name: '위험도' });
  s.shape({ x: x0 + chipW + 10, y, w: chipW, h: chipH, geom: 'roundRect', radius: 5, line: P.navy, lineW: 1, anchor: 'ctr', paras: [T(`관련성 ${m.relevance.level}`, { sz: 11, b: true, color: P.navy, align: 'ctr' })], name: '관련성' });
  const info = coverInfo(m);
  s.shape({
    x: X, y: 456, w: W, h: 46, name: '작성 정보',
    paras: [
      T(info.made, { sz: 11, b: true, color: P.ink, align: 'ctr' }),
      T(clipText(info.article, W, 10, false, 2), { sz: 10, color: P.sub, before: 3, align: 'ctr', line: 1.05 }),
    ],
  });
}

function closingSlide(deck) {
  deck.add('closing').title = '감사합니다.';
}

// 글 속 [n] 표시는 참고 자료 슬라이드로 가는 연결로(참고 자료에 있는 번호만)
function textRuns(text, known) {
  const out = [];
  let at = 0;
  const s = String(text ?? '');
  for (const hit of s.matchAll(/\[(\d{1,3})\]/g)) {
    if (!known.has(Number(hit[1]))) continue;
    if (hit.index > at) out.push({ t: s.slice(at, hit.index) });
    out.push({ t: hit[0], sz: 9.5, color: P.link, link: { slide: SOURCES } });
    at = hit.index + hit[0].length;
  }
  if (at < s.length) out.push({ t: s.slice(at) });
  return out;
}

const firstTitle = (list) => (list[0].term === '즉시' ? '지금 할 일' : '먼저 할 일');

// 한눈에 보기: 위험도와 결론 → 핵심 요점(두 칸씩) → 수치 → 지금 할 일. 글이 짧으면 한 쪽에 다 들어간다
function glanceSlides(deck, m, title) {
  const sec = new Section(deck, title);
  const known = new Set(m.sources.map((s) => s.n));
  const cardW = 140;
  const textW = WIDTH - cardW;
  const headParas = [
    ...(m.headline ? [R(textRuns(m.headline, known).map((r) => (r.link ? { ...r, color: 'FFFFFF' } : r)), { sz: 16, b: true, color: 'FFFFFF', line: 1.08 })] : []),
    ...(m.risk.reason ? [T(`위험도를 이렇게 본 까닭: ${m.risk.reason}`, { sz: 11, color: 'E3E9ED', before: m.headline ? 6 : 0, line: 1.08 })] : []),
  ];
  const h = Math.min(Math.max(88, parasHeight(headParas, textW - 32) + 20), G.bottom - G.top - 120);
  sec.slide.shape({
    x: LEFT, y: sec.y, w: cardW, h, fill: P.risk[m.risk.level], anchor: 'ctr', ins: [8, 6, 8, 6], name: '위험도',
    paras: [T('위험도', { sz: 11, color: 'FFFFFF', align: 'ctr' }), T(m.risk.level, { sz: 28, b: true, color: 'FFFFFF', align: 'ctr' }), T(`관련성 ${m.relevance.level}`, { sz: 11, color: 'FFFFFF', align: 'ctr', before: 2 })],
  });
  sec.slide.shape({ x: LEFT + cardW, y: sec.y, w: textW, h, fill: P.navy, ins: [16, 10, 16, 10], anchor: 'ctr', paras: headParas.length ? headParas : [T('요약할 내용이 없습니다.', { sz: 12, color: 'FFFFFF' })], name: '핵심' });
  sec.y += h + 10;

  const labelled = m.summary.some((x) => x.label);
  if (labelled) {
    const w = (WIDTH - 8) / 2;
    for (let i = 0; i < m.summary.length; i += 2) {
      const pair = m.summary.slice(i, i + 2);
      sec.boxes(pair.map((x) => ({
        w: pair.length === 1 ? WIDTH : w, fill: P.card, line: P.cardLine, title: x.label, name: x.label || '핵심 요점',
        paras: [...(x.label ? [T(x.label, { sz: 11, b: true, color: P.accentText, keep: true, after: 2 })] : []), R(textRuns(x.text, known), { sz: 12, line: 1.08 })],
      })));
    }
  } else if (m.summary.length) {
    sec.boxes([box({ w: WIDTH, title: '핵심 요점', name: '핵심 요점', paras: m.summary.map((x, i) => R(textRuns(x.text, known), { sz: 12, bullet: true, before: i ? 5 : 0, line: 1.08 })) })]);
  }

  const figs = m.infographic.figures;
  if (figs.length) {
    const w = (WIDTH - 8 * (figs.length - 1)) / figs.length;
    const figH = 50;
    if (sec.room() < figH && !sec.atTop()) sec.page();
    figs.forEach((f, i) => sec.slide.shape({
      x: LEFT + i * (w + 8), y: sec.y, w, h: figH, line: P.line, anchor: 'ctr', ins: [12, 4, 8, 4], name: `수치 ${i + 1}`,
      paras: [T(clipText(f.value, w - 20, 18, true, 1), { sz: 18, b: true, color: P.navy }), T(clipText(f.label, w - 20, 10.5, false, 1), { sz: 10.5, color: P.sub })],
    }));
    sec.y += figH + 8;
  }

  const first = firstActions(m);
  if (first.length) {
    const color = P.term[first[0].term];
    sec.boxes([box({
      w: WIDTH, line: color, lineW: 1.75, title: firstTitle(first), name: firstTitle(first),
      paras: [
        R([{ t: firstTitle(first), color }, { t: `  ${TERM_HINT[first[0].term]}`, sz: 10.5, b: false, color: P.sub }], { sz: 13, b: true, keep: true, after: 2 }),
        ...first.map((a) => R([{ t: a.title, b: true }, ...(a.owner ? [{ t: `   ${a.owner}`, sz: 10.5, color: P.sub }] : [])], { sz: 12, num: a.no, numColor: color, before: 3 })),
      ],
    })], { minRoom: 40 });
  }
  sec.finish();
}

// 확인된 내용: 분류마다 한 줄. 사실은 하나도 줄이지 않고, 자리가 모자라면 같은 분류를 '(계속)'으로 다음 쪽에 잇는다
function factsSlides(deck, m, title) {
  const sec = new Section(deck, title);
  const known = new Set(m.sources.map((s) => s.n));
  if (m.facts.length) {
    sec.list({
      name: '확인된 내용',
      labelW: 128,
      rows: m.facts.map((f) => ({
        label: f.category,
        paras: f.items.map((p, i) => R([...textRuns(p.text, known), ...(p.confirmed ? [] : [{ t: '  확인 안 됨', b: true, sz: 10, color: P.caution }]), ...refRun(p.refs)], { sz: 12, bullet: true, before: i ? 4 : 0, line: 1.08 })),
      })),
    });
  } else sec.text([muted('확인된 내용을 정리하지 못했습니다.')]);
  sec.finish();
}

function timelineSlides(deck, m, title) {
  const sec = new Section(deck, title);
  const known = new Set(m.sources.map((s) => s.n));
  if (m.timeline.length) {
    sec.list({
      name: '경과',
      labelW: 128,
      rows: m.timeline.map((t) => ({ label: t.date, paras: [R([...textRuns(t.event, known), ...refRun(t.refs)], { sz: 12, line: 1.08 })] })),
    });
  } else sec.text([muted('날짜별 경과를 확인하지 못했습니다.')]);
  sec.finish();
}

function relevanceSlides(deck, m, title) {
  const sec = new Section(deck, title);
  const known = new Set(m.sources.map((s) => s.n));
  sec.boxes([
    { w: 140, fill: P.relevance[m.relevance.level], anchor: 'ctr', name: '관련성', paras: [T('우리와의 관련성', { sz: 11, color: 'FFFFFF', align: 'ctr' }), T(m.relevance.level, { sz: 28, b: true, color: 'FFFFFF', align: 'ctr', before: 2 })] },
    box({
      w: WIDTH - 148, title: '관련성 근거', name: '관련성 근거',
      paras: m.relevance.points.length ? m.relevance.points.map((p, i) => R(textRuns(p, known), { sz: 13, bullet: true, before: i ? 8 : 0, line: 1.12 })) : [muted('우리 조직과의 관련성을 판단할 자료가 부족합니다.')],
    }),
  ]);
  sec.finish();
}

// 조치사항: 먼저 한 표로 모아 보이고, 이어서 조치마다 까닭·단계·완료 기준을 적는다
function actionsSlides(deck, m, title) {
  const sec = new Section(deck, title);
  const known = new Set(m.sources.map((s) => s.n));
  if (!m.actions.length) {
    sec.text([muted('조치사항을 만들지 못했습니다.')]);
    sec.finish();
    return;
  }
  sec.table({
    cols: [44, 44, 376, 128, 128],
    head: ['완료', '번호', '할 일', '담당(제안)', '기한'],
    name: '조치사항',
    rows: m.actions.map((a) => [
      { anchor: 'ctr', paras: [T('□', { sz: 14, align: 'ctr', color: P.sub })] },
      { anchor: 'ctr', paras: [T(String(a.no), { sz: 12, b: true, align: 'ctr' })] },
      { anchor: 'ctr', paras: [T(a.title, { sz: 12, b: true, line: 1.05 })] },
      { anchor: 'ctr', paras: [T(a.owner || '-', { sz: 11 })] },
      { anchor: 'ctr', paras: [R([{ t: a.term, b: true, color: P.term[a.term] }, { t: `  ${TERM_HINT[a.term]}`, sz: 10, color: P.sub }], { sz: 11.5 })] },
    ]),
  });
  sec.text([muted('담당은 제안입니다. 조직의 역할 나눔에 맞게 정해 주세요.', 10)], { gap: 10 });
  const leftW = 196;
  const label = (t, i = 1) => T(t, { sz: 10.5, b: true, color: P.accentText, keep: true, before: i ? 8 : 0, after: 1 });
  for (const a of m.actions) {
    const color = P.term[a.term];
    const steps = a.steps.length ? a.steps.map((s, i) => R(textRuns(s, known), { sz: 12, num: i + 1, before: i ? 4 : 1, line: 1.08 })) : a.detail ? [R(textRuns(a.detail, known), { sz: 12, line: 1.08 })] : [];
    const right = [];
    const add = (name, paras) => paras.length && right.push(label(name, right.length), ...paras);
    add('까닭', a.why ? [R(textRuns(a.why, known), { sz: 12, line: 1.08 })] : []);
    add('할 일', steps);
    add('완료 기준', a.done ? [R(textRuns(a.done, known), { sz: 12, line: 1.08 })] : []);
    if (!right.length) right.push(muted('자세한 내용이 없습니다.'));
    sec.boxes([
      {
        w: leftW, fill: P.card, line: color, lineW: 1.25, name: `조치 ${a.no}`,
        paras: [
          R([{ t: a.term, color }, { t: `  ${TERM_HINT[a.term]}`, b: false, color: P.sub }], { sz: 11, b: true, after: 3 }),
          T(`${a.no}. ${a.title}`, { sz: 14, b: true, line: 1.05, keep: true, after: 2 }),
          ...(a.target ? [label('대상'), R(textRuns(a.target, known), { sz: 11, line: 1.05 })] : []),
          ...(a.owner ? [label('담당(제안)'), T(a.owner, { sz: 11 })] : []),
        ],
      },
      box({ w: WIDTH - leftW - 6, line: color, lineW: 1.25, title: `${a.no}. ${a.title}`, name: `조치 ${a.no} 내용`, paras: right }),
    ], { gap: 6, minRoom: 110 });
    sec.y += 4;
  }
  sec.finish();
}

// 옛 보고서(1.5.0 까지)에만 있는 점검 목록
function checklistSlides(deck, m, title) {
  const sec = new Section(deck, title);
  sec.boxes([box({ w: WIDTH, title: '점검 목록', name: '점검 목록', paras: m.checklist.map((c, i) => T(c, { sz: 12, bullet: '□', before: i ? 6 : 0, line: 1.08 })) })]);
  sec.finish();
}

function unknownsSlides(deck, m, title) {
  const sec = new Section(deck, title);
  const known = new Set(m.sources.map((s) => s.n));
  sec.boxes([{ w: WIDTH, fill: P.panel, line: P.panelLine, title: '확인 중이거나 엇갈리는 내용', name: '확인 중이거나 엇갈리는 내용', paras: m.unknowns.map((u, i) => R(textRuns(u, known), { sz: 12, bullet: true, before: i ? 6 : 0, line: 1.1 })) }]);
  sec.finish();
}

function sourcesSlides(deck, m, title) {
  const sec = new Section(deck, title);
  if (m.sources.length) {
    const cols = [46, 474, 200];
    sec.table({
      cols,
      head: ['번호', '자료', '매체 · 날짜'],
      name: '참고 자료',
      rows: m.sources.map((s) => {
        const addr = urlLabel(s.url);
        return [
          { anchor: 'ctr', paras: [T(`[${s.n}]`, { sz: 10.5, b: true, align: 'ctr' })] },
          { anchor: 'ctr', paras: [R([{ t: s.title, ...(s.url ? { color: P.link, link: { url: s.url } } : {}) }], { sz: 10.5, line: 1.05 }), ...(addr ? [T(clipText(addr, cellInner(cols[1]), 9, false, 1), { sz: 9, color: P.sub, before: 1 })] : [])] },
          { anchor: 'ctr', paras: [T([s.outlet, s.date].filter(Boolean).join(' · ') || '-', { sz: 10, color: P.sub })] },
        ];
      }),
    });
  } else sec.text([muted('참고 자료가 없습니다.')]);
  sec.text([muted(`조사 범위: ${scopeText(m)}`, 10)]);
  sec.finish();
}

// ───────── 내장 틀(마스터·레이아웃·테마) ─────────
const titlePh = (b, anchor) => `<p:sp><p:nvSpPr><p:cNvPr id="2" name="제목"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr>${xfrm(b)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" anchor="${anchor}"><a:normAutofit/></a:bodyPr><a:lstStyle/><a:p><a:r><a:rPr lang="ko-KR"/><a:t>제목</a:t></a:r></a:p></p:txBody></p:sp>`;
const decoRect = (id, name, b, fill) => `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr/><p:nvPr userDrawn="1"/></p:nvSpPr><p:spPr>${xfrm(b)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${fillXml(fill)}<a:ln><a:noFill/></a:ln></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="ko-KR"/></a:p></p:txBody></p:sp>`;
const decoText = (id, name, b, text, { sz, color, align = 'l' }) => `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr txBox="1"/><p:nvPr userDrawn="1"/></p:nvSpPr><p:spPr>${xfrm(b)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>`
  + `<p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" rtlCol="0" anchor="ctr"><a:noAutofit/></a:bodyPr><a:lstStyle/><a:p><a:pPr algn="${align}" eaLnBrk="0" latinLnBrk="0"/><a:r><a:rPr lang="ko-KR" altLang="en-US" sz="${SZ(sz)}" dirty="0">${fillXml(color)}<a:latin typeface="+mn-ea"/><a:ea typeface="+mn-ea"/></a:rPr><a:t>${xmlEsc(text)}</a:t></a:r></a:p></p:txBody></p:sp>`;
const layoutXml = (name, type, shapes, bg = '') => `${XML_HEAD}<p:sldLayout ${NS} type="${type}" preserve="1" userDrawn="1"><p:cSld name="${name}">${bg}<p:spTree>${GROUP_HEAD}${shapes}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;

function themeXml() {
  const B = BUILTIN;
  const scheme = [['dk1', B.ink], ['lt1', 'FFFFFF'], ['dk2', B.navy], ['lt2', B.head], ['accent1', B.navy], ['accent2', B.accent], ['accent3', B.sub], ['accent4', B.caution], ['accent5', '2E5E8C'], ['accent6', 'B42318'], ['hlink', B.link], ['folHlink', '6B4E9B']];
  const fonts = '<a:latin typeface="Malgun Gothic"/><a:ea typeface="Malgun Gothic"/><a:cs typeface="Malgun Gothic"/>';
  const fill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
  const line = (w) => `<a:ln w="${w}" cap="flat" cmpd="sng" algn="ctr">${fill}<a:prstDash val="solid"/></a:ln>`;
  const effect = '<a:effectStyle><a:effectLst/></a:effectStyle>';
  return `${XML_HEAD}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="보안 이슈 보고서"><a:themeElements><a:clrScheme name="보안 이슈 보고서">${scheme.map(([k, v]) => `<a:${k}><a:srgbClr val="${v}"/></a:${k}>`).join('')}</a:clrScheme>`
    + `<a:fontScheme name="보안 이슈 보고서"><a:majorFont>${fonts}</a:majorFont><a:minorFont>${fonts}</a:minorFont></a:fontScheme>`
    + `<a:fmtScheme name="보안 이슈 보고서"><a:fillStyleLst>${fill}${fill}${fill}</a:fillStyleLst><a:lnStyleLst>${line(6350)}${line(12700)}${line(19050)}</a:lnStyleLst><a:effectStyleLst>${effect}${effect}${effect}</a:effectStyleLst><a:bgFillStyleLst>${fill}${fill}${fill}</a:bgFillStyleLst></a:fmtScheme></a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/></a:theme>`;
}

const LEVEL1 = (sz, color) => `<a:lvl1pPr marL="0" algn="l" defTabSz="914400" rtl="0" eaLnBrk="0" latinLnBrk="0" hangingPunct="1"><a:spcBef><a:spcPct val="0"/></a:spcBef><a:buNone/><a:defRPr sz="${sz}" kern="1200"><a:solidFill><a:schemeClr val="${color}"/></a:solidFill><a:latin typeface="+mn-ea"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/></a:defRPr></a:lvl1pPr>`;
const DEFAULT_TEXT_STYLE = '<p:defaultTextStyle><a:defPPr><a:defRPr lang="ko-KR"/></a:defPPr><a:lvl1pPr marL="0" algn="l" defTabSz="914400" rtl="0" eaLnBrk="1" latinLnBrk="0" hangingPunct="1"><a:defRPr sz="1800" kern="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/></a:defRPr></a:lvl1pPr></p:defaultTextStyle>';

function builtinParts() {
  const B = BUILTIN;
  const titleBox = BUILTIN_GEOMETRY.title;
  const master = `${XML_HEAD}<p:sldMaster ${NS}><p:cSld><p:bg><p:bgPr><a:solidFill><a:schemeClr val="bg1"/></a:solidFill><a:effectLst/></p:bgPr></p:bg><p:spTree>${GROUP_HEAD}${titlePh(titleBox, 'ctr')}</p:spTree></p:cSld>`
    + '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>'
    + '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/><p:sldLayoutId id="2147483650" r:id="rId2"/></p:sldLayoutIdLst>'
    + `<p:txStyles><p:titleStyle>${LEVEL1(1800, 'tx2').replace('<a:defRPr sz="1800"', '<a:defRPr sz="1800" b="1"')}</p:titleStyle><p:bodyStyle>${LEVEL1(1200, 'tx1')}</p:bodyStyle><p:otherStyle>${LEVEL1(1800, 'tx1')}</p:otherStyle></p:txStyles></p:sldMaster>`;
  const cover = layoutXml('표지', 'title', `${titlePh(COVER_TITLE, 'b')}${decoRect(10, '금색 띠', { x: 0, y: 522, w: SLIDE_W, h: 18 }, B.accent)}`, `<p:bg><p:bgPr><a:solidFill><a:srgbClr val="${B.navy}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>`);
  const body = layoutXml('본문', 'titleOnly', titlePh(titleBox, 'ctr')
    + decoRect(10, '금색 줄', { x: LEFT, y: 58, w: WIDTH, h: 2 }, B.accent)
    + decoText(11, '보고서 이름', { x: 600, y: 30, w: 150, h: 16 }, '보안 이슈 보고서', { sz: 8.5, color: B.sub, align: 'r' })
    + decoRect(12, '아래 줄', { x: LEFT, y: 506, w: WIDTH, h: 0.75 }, B.line));
  const toMaster = relsXml([{ id: 'rId1', type: REL.slideMaster, target: '../slideMasters/slideMaster1.xml' }]);
  return [
    ['ppt/theme/theme1.xml', themeXml()],
    ['ppt/slideMasters/slideMaster1.xml', master],
    ['ppt/slideMasters/_rels/slideMaster1.xml.rels', relsXml([
      { id: 'rId1', type: REL.slideLayout, target: '../slideLayouts/slideLayout1.xml' },
      { id: 'rId2', type: REL.slideLayout, target: '../slideLayouts/slideLayout2.xml' },
      { id: 'rId3', type: REL.theme, target: '../theme/theme1.xml' },
    ])],
    ['ppt/slideLayouts/slideLayout1.xml', cover],
    ['ppt/slideLayouts/slideLayout2.xml', body],
    ['ppt/slideLayouts/_rels/slideLayout1.xml.rels', toMaster],
    ['ppt/slideLayouts/_rels/slideLayout2.xml.rels', toMaster],
  ].map(([name, data]) => ({ name, data }));
}

let builtinCache = null;
function builtinFrame() {
  builtinCache ??= {
    source: 'builtin',
    cx: E(SLIDE_W),
    cy: E(SLIDE_H),
    sizeType: 'A4',
    notesCx: 6858000,
    notesCy: 9144000,
    defaultTextStyle: DEFAULT_TEXT_STYLE,
    masters: [{ id: '2147483648', part: 'ppt/slideMasters/slideMaster1.xml' }],
    presTheme: 'ppt/theme/theme1.xml',
    layouts: { cover: 'ppt/slideLayouts/slideLayout1.xml', body: 'ppt/slideLayouts/slideLayout2.xml' },
    parts: builtinParts(),
    types: {
      'ppt/slideMasters/slideMaster1.xml': `${PML}.slideMaster+xml`,
      'ppt/slideLayouts/slideLayout1.xml': `${PML}.slideLayout+xml`,
      'ppt/slideLayouts/slideLayout2.xml': `${PML}.slideLayout+xml`,
      'ppt/theme/theme1.xml': 'application/vnd.openxmlformats-officedocument.theme+xml',
    },
    imageDefaults: {},
  };
  return builtinCache;
}

// 회사 양식을 쓸 수 있는지: 정리한 틀이고, 이 보고서의 좌표 기준인 A4 가로(780×540pt)일 때만(다른 크기면 글 배치가 어긋난다)
export function usableTemplate(frame) {
  return frame?.source === 'template' && Math.abs(frame.cx / 12700 - SLIDE_W) <= 1 && Math.abs(frame.cy / 12700 - SLIDE_H) <= 1;
}

// ───────── 파일 조립 ─────────
/**
 * @param {object} m buildModel() 결과
 * @param {{now?:number, frame?:object|null}} o frame: template.mjs readTemplateFile() 의 틀(없거나 쓸 수 없으면 내장 틀)
 */
export function buildPptx(m, { now = Date.now(), frame = null } = {}) {
  const saved = [FRAME, P, G];
  const company = usableTemplate(frame);
  FRAME = company ? frame : builtinFrame();
  P = company ? COMPANY : BUILTIN;
  G = company ? templateGeometry(frame.area) : BUILTIN_GEOMETRY;
  try {
    const deck = new Deck();
    coverSlide(deck, m);
    const plan = [
      ['한눈에 보기', glanceSlides],
      ['확인된 내용', factsSlides],
      ['경과', timelineSlides],
      ['우리와의 관련성', relevanceSlides],
      ['조치사항', actionsSlides],
      ...(m.checklist.length ? [['점검 목록', checklistSlides]] : []),
      ...(m.unknowns.length ? [['확인 중이거나 엇갈리는 내용', unknownsSlides]] : []),
      ['참고 자료', sourcesSlides, SOURCES],
    ];
    plan.forEach(([name, build, anchor], i) => {
      const first = deck.slides.length;
      build(deck, m, `${i + 1}. ${name}`);
      if (anchor) deck.anchors.set(anchor, deck.slides[first]);
    });
    if (FRAME.layouts.closing) closingSlide(deck);
    const slideNo = new Map(deck.slides.map((s, i) => [s, i + 1]));
    const slides = deck.slides.map((s, i) => ({
      xml: s.xml(i + 1),
      layout: s.layout,
      links: s.links.map((l) => (l.url ? { url: l.url } : { slide: slideNo.get(deck.anchors.get(l.slide)) ?? i + 1 })),
    }));
    return packagePptx(FRAME, slides, { title: `보안 이슈 보고서 — ${cleanText(m.title)}`, now });
  } finally {
    [FRAME, P, G] = saved;
  }
}

// 시험·점검용
export const measure = { countLines, paraHeight, clipText };
