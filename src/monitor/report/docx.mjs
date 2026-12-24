// 보안 이슈 보고서 → Word 문서(DOCX). 외부 라이브러리 없이 OOXML 을 직접 쓴다.
// 구성(1.5.1): 1 한눈에 보기(결론·핵심 요점·수치·지금 할 일) → 2 확인된 내용(분류별 표) → 3 경과 → 4 우리와의 관련성
//       → 5 조치사항(한 표 + 조치별 상세) → (확인 중이거나 엇갈리는 내용) → 참고 자료. 같은 사실은 한 곳에만 적는다.
// 읽기 좋게: 본문 10.5pt·줄 높이 1.5배, 표는 가로줄만(칸마다 두른 테두리 없음), 분류 이름은 왼쪽 칸에 굵게.
// Word 함정(이 PC 에서 겪은 것): lang 을 ko-KR 로만 두면 영문도 한글 글꼴로 그림(en-US + eastAsia ko-KR),
// 맑은 고딕 '1줄' 간격은 글자 크기의 약 1.7배(표 칸은 고정 줄 높이), 한글과 영문·숫자 사이 자동 간격(autoSpaceDE·DN)은 끔(켜 두면 'ABC 전자'처럼 벌어짐).
import { zipToBuffer } from './zip.mjs';
import { XML_HEAD, REL, xmlEsc, cleanText, relsXml, contentTypesXml, corePropsXml, appPropsXml, CORE_TYPE, APP_TYPE, COLOR, RISK_COLOR, RELEVANCE_COLOR, TERM_COLOR } from './ooxml.mjs';
import { firstActions, kstText, scopeText, urlLabel, LEVEL_KO, TERM_HINT } from './model.mjs';

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const FONT = 'Malgun Gothic';
const TEXT_WIDTH = 9638; // A4 폭 11906 - 왼쪽·오른쪽 여백 1134 (단위: 1/20pt)

// ───────── 글자·문단 ─────────
function rPr({ b, color, sz, style, fill } = {}) {
  const parts = [
    style ? `<w:rStyle w:val="${style}"/>` : '',
    b ? '<w:b/><w:bCs/>' : '',
    color ? `<w:color w:val="${color}"/>` : '',
    sz ? `<w:sz w:val="${sz}"/><w:szCs w:val="${sz}"/>` : '',
    fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${fill}"/>` : '',
  ].join('');
  return parts ? `<w:rPr>${parts}</w:rPr>` : '';
}

// 줄바꿈이 든 글자는 <w:br/> 로 나눈다
function run(text, o) {
  const props = rPr(o);
  return cleanText(text)
    .split('\n')
    .map((l) => `<w:r>${props}<w:t xml:space="preserve">${xmlEsc(l)}</w:t></w:r>`)
    .join(`<w:r>${props}<w:br/></w:r>`);
}

function para(content, { style, keepNext, numId, jc, before, after, line, exact, atLeast, ind, border, topBorder, shade, bookmark } = {}) {
  const spacing = before !== undefined || after !== undefined || line !== undefined
    ? `<w:spacing${before !== undefined ? ` w:before="${before}"` : ''}${after !== undefined ? ` w:after="${after}"` : ''}${line !== undefined ? ` w:line="${line}" w:lineRule="${exact ? 'exact' : atLeast ? 'atLeast' : 'auto'}"` : ''}/>`
    : '';
  const pPr = [
    style ? `<w:pStyle w:val="${style}"/>` : '',
    keepNext ? '<w:keepNext/>' : '',
    numId ? `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${numId}"/></w:numPr>` : '',
    topBorder ? `<w:pBdr><w:top w:val="single" w:sz="${topBorder.sz}" w:space="6" w:color="${topBorder.color}"/></w:pBdr>` : '',
    border ? `<w:pBdr><w:bottom w:val="single" w:sz="${border.sz}" w:space="4" w:color="${border.color}"/></w:pBdr>` : '',
    shade ? `<w:shd w:val="clear" w:color="auto" w:fill="${shade}"/>` : '',
    spacing,
    ind ? `<w:ind w:left="${ind.left ?? 0}" w:right="${ind.right ?? 0}"${ind.hanging ? ` w:hanging="${ind.hanging}"` : ''}/>` : '',
    jc ? `<w:jc w:val="${jc}"/>` : '',
  ].join('');
  const inner = bookmark ? `<w:bookmarkStart w:id="${bookmark.id}" w:name="${bookmark.name}"/>${content}<w:bookmarkEnd w:id="${bookmark.id}"/>` : content;
  return `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}${inner}</w:p>`;
}

// 표 칸 문단: 고정 줄 높이(글자 크기 × 1.5). sz 는 반 포인트 단위(21 = 10.5pt)
const BODY = 21;
const cellPara = (content, { sz = BODY, jc, before = 0, after = 0, keepNext, ind, numId, bookmark } = {}) => para(content, { after, before, line: Math.round(sz * 15), exact: true, jc, keepNext, ind, numId, bookmark });
const small = (text, o = {}) => cellPara(run(text, { sz: 18, color: COLOR.sub, ...o }), { sz: 18, ...(o.para || {}) });
const plain = (text, o = {}) => cellPara(run(text, { sz: BODY, ...o }), { sz: o.sz ?? BODY, jc: o.jc, after: o.after, before: o.before, keepNext: o.keepNext });
const label = (text, o = {}) => plain(text, { b: true, color: COLOR.navy, ...o });

const EDGE = { top: 'top', left: 'left', bottom: 'bottom', right: 'right' };
function cell(c, width) {
  const v = typeof c === 'string' ? { paras: [c] } : c;
  const borders = v.borders
    ? `<w:tcBorders>${Object.keys(EDGE).filter((k) => k in v.borders).map((k) => (v.borders[k] ? `<w:${k} w:val="single" w:sz="${v.borders[k].sz}" w:space="0" w:color="${v.borders[k].color}"/>` : `<w:${k} w:val="nil"/>`)).join('')}</w:tcBorders>`
    : '';
  const props = `<w:tcW w:w="${width}" w:type="dxa"/>${v.span ? `<w:gridSpan w:val="${v.span}"/>` : ''}${borders}${v.fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${v.fill}"/>` : ''}${v.mar ? `<w:tcMar><w:top w:w="${v.mar[0]}" w:type="dxa"/><w:left w:w="${v.mar[1]}" w:type="dxa"/><w:bottom w:w="${v.mar[2]}" w:type="dxa"/><w:right w:w="${v.mar[3]}" w:type="dxa"/></w:tcMar>` : ''}<w:vAlign w:val="${v.anchor ?? 'top'}"/>`;
  return `<w:tc><w:tcPr>${props}</w:tcPr>${(v.paras?.length ? v.paras : [cellPara('')]).join('')}</w:tc>`;
}

/**
 * 가로줄만 있는 표. rows 의 한 줄은 칸 배열이거나 { cells, split }(split: 쪽을 넘어 이어질 수 있음).
 * after: 표 뒤 간격(1/20pt)
 */
function table(widths, head, rows, { after = 100, frame = true, thin = false } = {}) {
  const grid = widths.map((w) => `<w:gridCol w:w="${w}"/>`).join('');
  const headRow = head
    ? `<w:tr><w:trPr><w:cantSplit/><w:tblHeader/></w:trPr>${head.map((h, i) => cell({ anchor: 'center', borders: { bottom: { sz: 6, color: COLOR.navy } }, paras: [cellPara(run(h.text ?? h, { b: true, sz: 19, color: COLOR.navy }), { sz: 19, jc: h.jc })] }, widths[i])).join('')}</w:tr>`
    : '';
  const body = rows
    .map((row) => {
      const { cells, split } = Array.isArray(row) ? { cells: row } : row;
      return `<w:tr>${split ? '' : '<w:trPr><w:cantSplit/></w:trPr>'}${cells.map((c, i) => cell(c, widths[i])).join('')}</w:tr>`;
    })
    .join('');
  return `<w:tbl><w:tblPr><w:tblStyle w:val="${thin ? 'DetailTable' : frame ? 'ReportTable' : 'PlainTable'}"/><w:tblW w:w="${widths.reduce((a, b) => a + b, 0)}" w:type="dxa"/><w:tblLayout w:type="fixed"/><w:tblLook w:val="04A0" w:firstRow="${head ? 1 : 0}" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="1" w:noVBand="1"/></w:tblPr><w:tblGrid>${grid}</w:tblGrid>${headRow}${body}</w:tbl>${para('', { after, line: 40, exact: true })}`;
}

// ───────── 연결 ─────────
class Links {
  constructor() {
    this.map = new Map();
  }

  // 웹 주소 연결의 관계 번호(같은 주소는 한 번만)
  id(url) {
    if (!this.map.has(url)) this.map.set(url, `rIdL${this.map.size + 1}`);
    return this.map.get(url);
  }

  rels() {
    return [...this.map.entries()].map(([url, id]) => ({ id, type: REL.hyperlink, target: url, external: true }));
  }
}

function webLink(links, url, text, o = {}) {
  if (!url) return run(text, o);
  return `<w:hyperlink r:id="${links.id(url)}" w:history="1">${run(text, { style: 'Hyperlink', ...o })}</w:hyperlink>`;
}

// 본문의 [2] 같은 출처 표시 → 참고 자료의 그 항목으로 가는 연결
function refRuns(refs, sz = 17) {
  return (refs || []).map((n) => `<w:hyperlink w:anchor="src_${n}" w:history="1">${run(`[${n}]`, { sz, color: COLOR.link })}</w:hyperlink>`).join('');
}

let known = new Set(); // 지금 만드는 문서의 출처 번호(buildDocx 가 정하고, 중간에 기다리는 일이 없어 섞이지 않는다)
/** 글 → 글자 조각. 글 속 [3] 표시는 참고 자료로 가는 연결로 */
function T(text, o = {}) {
  return String(text ?? '')
    .split(/(\[\d{1,3}\])/)
    .map((x) => (/^\[\d{1,3}\]$/.test(x) && known.has(Number(x.slice(1, -1))) ? refRuns([Number(x.slice(1, -1))]) : x ? run(x, o) : ''))
    .join('');
}

// ───────── 본문 ─────────
const h1 = (text, n) => para(run(`${n}. ${text}`), { style: 'Heading1' });
const bullet = (content, { after = 80, sz = BODY } = {}) => cellPara(content, { sz, numId: 1, after });
const note = (text) => cellPara(run(text, { sz: 18, color: COLOR.sub }), { sz: 18, before: 60, after: 80 });
const line = (color, sz = 4) => ({ sz, color });

function headBlock(m, links) {
  const a = m.meta.article;
  const made = `${kstText(m.meta.createdAt)} 작성${m.meta.author ? ` · ${m.meta.author}` : ''}`;
  const tail = [a.outlet, a.published ? kstText(a.published) : ''].filter(Boolean).join(' · ');
  return [
    cellPara(run(`보안 이슈 보고서${m.kind ? ` · ${m.kind}` : ''}`, { b: true, sz: 21, color: COLOR.goldText }), { sz: 21, after: 60 }),
    para(run(m.title, { b: true, sz: 40, color: COLOR.navy }), { before: 0, after: 80, line: 560, exact: false, atLeast: true }),
    cellPara(run(made, { sz: 18, color: COLOR.sub }), { sz: 18, after: 20 }),
    para(`${run('출발 기사: ', { sz: 18, color: COLOR.sub })}${webLink(links, a.url, a.title || '(제목 없음)', { sz: 18 })}${tail ? run(` (${tail})`, { sz: 18, color: COLOR.sub }) : ''}`, { before: 0, after: 60, line: 270, exact: true, border: { sz: 12, color: COLOR.gold } }),
  ].join('');
}

function glanceXml(m) {
  const wide = TEXT_WIDTH;
  const riskW = 1800;
  const none = { top: null, bottom: null, left: null, right: null };
  const verdict = table([riskW, wide - riskW], null, [[
    {
      fill: RISK_COLOR[m.risk.level], anchor: 'center', borders: none,
      paras: [
        cellPara(run('위험도', { sz: 19, color: 'FFFFFF' }), { sz: 19, jc: 'center' }),
        cellPara(run(m.risk.level, { b: true, sz: 40, color: 'FFFFFF' }), { sz: 36, jc: 'center' }),
        cellPara(run(`관련성 ${m.relevance.level}`, { sz: 19, color: 'FFFFFF' }), { sz: 19, jc: 'center', before: 40 }),
      ],
    },
    {
      fill: COLOR.navy, anchor: 'center', borders: none, mar: [180, 240, 180, 240],
      paras: [
        ...(m.headline ? [cellPara(run(m.headline, { b: true, sz: 26, color: 'FFFFFF' }), { sz: 26 })] : []),
        ...(m.risk.reason ? [cellPara(run(`위험도를 이렇게 본 까닭: ${m.risk.reason}`, { sz: 19, color: 'D5DEE4' }), { sz: 19, before: m.headline ? 100 : 0 })] : []),
      ],
    },
  ]], { frame: false, after: 140 });
  const labelled = m.summary.some((x) => x.label);
  const keys = m.summary.length
    ? table(labelled ? [1500, wide - 1500] : [wide], null, m.summary.map((x) => [...(labelled ? [{ paras: [label(x.label || '-', { sz: 22 })] }] : []), { paras: [cellPara(T(x.text, { sz: 22 }), { sz: 22 })] }]), { after: 160 })
    : '';
  const figs = m.infographic.figures;
  const gap = 140; // 상자 사이 빈 칸
  const w = figs.length ? Math.floor((wide - gap * (figs.length - 1)) / figs.length) : 0;
  const figures = figs.length
    ? table(figs.flatMap((_, i) => (i ? [gap, w] : [w])), null, [figs.flatMap((f, i) => [
        ...(i ? [{ mar: [0, 0, 0, 0], paras: [cellPara('')] }] : []),
        {
          fill: 'F1F4F6', mar: [110, 200, 110, 100],
          paras: [cellPara(run(f.value, { b: true, sz: 34, color: COLOR.navy }), { sz: 32 }), cellPara(run(f.label, { sz: 18, color: COLOR.sub }), { sz: 18 })],
        },
      ])], { frame: false, after: 160 })
    : '';
  const first = firstActions(m);
  const red = first[0]?.term === '즉시' ? TERM_COLOR.즉시 : COLOR.navy;
  const now = first.length
    ? table([wide], null, [[{
        borders: { top: line(red, 12), bottom: line(red, 12), left: line(red, 12), right: line(red, 12) }, mar: [140, 220, 120, 220],
        paras: [
          cellPara(`${run(first[0].term === '즉시' ? '지금 할 일' : '먼저 할 일', { b: true, sz: 24, color: red })}${first[0].term === '즉시' ? run(`  ${TERM_HINT.즉시}`, { sz: 19, color: COLOR.sub }) : ''}`, { sz: 24, after: 60 }),
          ...first.map((a) => cellPara(`${run(`${a.no}. `, { b: true, sz: 22, color: red })}${run(a.title, { b: true, sz: 22 })}${a.owner ? run(`  ${a.owner}`, { sz: 18, color: COLOR.sub }) : ''}`, { sz: 22, after: 40, ind: { left: 340, hanging: 340 } })),
        ],
      }]], { frame: false, after: 60 })
    : '';
  return `${verdict}${keys}${figures}${now}`;
}

function factsXml(m) {
  if (!m.facts.length) return note('확인된 내용을 정리하지 못했습니다.');
  const item = (p, last) => bullet(`${T(p.text)}${p.confirmed ? '' : run(' (확인 안 됨)', { sz: 18, color: COLOR.caution, b: true })}${p.refs.length ? run(' ', { sz: 17 }) : ''}${refRuns(p.refs)}`, { after: last ? 0 : 70 });
  return table([1950, TEXT_WIDTH - 1950], null, m.facts.map((f) => ({ split: true, cells: [{ paras: [label(f.category)] }, { paras: f.items.map((p, i) => item(p, i === f.items.length - 1)) }] })));
}

function timelineXml(m) {
  if (!m.timeline.length) return note('날짜별 경과를 확인하지 못했습니다.');
  return table([1950, TEXT_WIDTH - 1950], null, m.timeline.map((t) => [{ paras: [label(t.date)] }, { paras: [cellPara(`${T(t.event)}${t.refs.length ? run(' ', { sz: 17 }) : ''}${refRuns(t.refs)}`)] }]));
}

function relevanceXml(m) {
  const color = RELEVANCE_COLOR[m.relevance.level] ?? COLOR.ink;
  return [
    cellPara(`${run('관련성은 ', { sz: 22 })}${run(m.relevance.level, { b: true, sz: 22, color })}${run('입니다.', { sz: 22 })}`, { sz: 22, after: 90, keepNext: true }),
    ...m.relevance.points.map((p) => bullet(T(p))),
  ].join('');
}

function actionsXml(m) {
  if (!m.actions.length) return note('조치사항을 만들지 못했습니다.');
  const widths = [640, 620, TEXT_WIDTH - 640 - 620 - 1800 - 1500, 1800, 1500];
  const list = table(
    widths,
    [{ text: '완료', jc: 'center' }, { text: '번호', jc: 'center' }, '할 일', '담당(제안)', '기한'],
    m.actions.map((a) => [
      { anchor: 'center', paras: [plain('□', { sz: 26, jc: 'center', color: COLOR.sub })] },
      { anchor: 'center', paras: [plain(String(a.no), { b: true, jc: 'center' })] },
      { anchor: 'center', paras: [plain(a.title, { b: true })] },
      { anchor: 'center', paras: [plain(a.owner || '-', { sz: 19 })] },
      { anchor: 'center', paras: [plain(a.term, { b: true, color: TERM_COLOR[a.term] }), small(TERM_HINT[a.term])] },
    ]),
    { after: 160 },
  );
  const W = [1500, TEXT_WIDTH - 1500];
  const details = m.actions
    .map((a) => {
      const row = (k, paras) => (paras.length ? [{ cells: [{ paras: [label(k, { color: COLOR.sub })] }, { paras }], split: true }] : []);
      const text = (v) => (v ? [cellPara(T(v))] : []);
      const steps = a.steps.length
        ? a.steps.map((st, i) => cellPara(`${run(`${i + 1}.`, { b: true, color: COLOR.navy })}<w:r><w:tab/></w:r>${T(st)}`, { ind: { left: 380, hanging: 380 }, after: i === a.steps.length - 1 ? 0 : 60 }))
        : text(a.detail);
      const color = TERM_COLOR[a.term];
      const headXml = para(`${run(`${a.no}. ${a.title}`)}${run(`   ${a.term} · ${TERM_HINT[a.term]}`, { sz: 19, color })}`, { style: 'Heading2', topBorder: { sz: 24, color } });
      return `${headXml}${table(W, null, [...row('까닭', text(a.why)), ...row('대상', text(a.target)), ...row('할 일', steps), ...row('완료 기준', text(a.done)), ...row('담당(제안)', text(a.owner))], { after: 200, thin: true })}`;
    })
    .join('');
  return `${list}${details}${note('담당은 제안입니다. 조직의 역할 나눔에 맞게 정해 주세요.')}`;
}

function checklistXml(m) {
  // □ 다음 탭: 내어쓰기 자리로 가므로 두 줄이 되어도 글 첫머리가 맞는다(□ 는 맑은 고딕에 있는 글자)
  return m.checklist.map((x) => cellPara(`${run('□', { color: COLOR.goldText })}<w:r><w:tab/></w:r>${run(x)}`, { after: 70, ind: { left: 380, hanging: 380 } })).join('');
}

function sourcesXml(m, links) {
  let bm = 100;
  const list = m.sources.length
    ? m.sources
        .map((s) => {
          bm += 1;
          const tail = [s.outlet, s.date, urlLabel(s.url)].filter(Boolean).join(' · ');
          const first = `${run(`[${s.n}]`, { b: true, sz: 19 })}<w:r><w:tab/></w:r>${webLink(links, s.url, s.title, { sz: 19 })}`;
          return cellPara(`${first}${tail ? `<w:r><w:br/></w:r>${run(tail, { sz: 17, color: COLOR.sub })}` : ''}`, { sz: 19, after: 90, ind: { left: 560, hanging: 560 }, bookmark: { id: bm, name: `src_${s.n}` } });
        })
        .join('')
    : note('참고 자료가 없습니다.');
  const rule = `${LEVEL_KO[m.meta.level] || ''} 알림 · ${m.meta.rule || '-'}${m.meta.matched.length ? ` (맞은 말: ${m.meta.matched.join(', ')})` : ''}`;
  return `${list}${note(`조사 범위: ${scopeText(m)}`)}${note(`감지 조건: ${rule}`)}`;
}

// ───────── 고정 부품 ─────────
const tableStyle = (id, name, borders) => `<w:style w:type="table" w:customStyle="1" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="TableNormal"/><w:uiPriority w:val="39"/><w:tblPr>${borders}<w:tblCellMar><w:top w:w="90" w:type="dxa"/><w:left w:w="80" w:type="dxa"/><w:bottom w:w="90" w:type="dxa"/><w:right w:w="80" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>`;
function stylesXml() {
  const size = (n) => `<w:sz w:val="${n}"/><w:szCs w:val="${n}"/>`;
  const heading = (id, name, level, pPr, rp) => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/><w:qFormat/><w:pPr><w:keepNext/><w:keepLines/>${pPr}<w:outlineLvl w:val="${level}"/></w:pPr><w:rPr>${rp}</w:rPr></w:style>`;
  return `${XML_HEAD}<w:styles ${NS}>`
    + `<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${FONT}" w:eastAsia="${FONT}" w:hAnsi="${FONT}" w:cs="${FONT}"/>${size(21)}<w:lang w:val="en-US" w:eastAsia="ko-KR" w:bidi="ar-SA"/></w:rPr></w:rPrDefault>`
    + '<w:pPrDefault><w:pPr><w:autoSpaceDE w:val="0"/><w:autoSpaceDN w:val="0"/><w:spacing w:after="80" w:line="252" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>'
    + `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/><w:rPr><w:color w:val="${COLOR.ink}"/></w:rPr></w:style>`
    + '<w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/><w:uiPriority w:val="1"/><w:semiHidden/><w:unhideWhenUsed/></w:style>'
    + '<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:uiPriority w:val="99"/><w:semiHidden/><w:unhideWhenUsed/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>'
    + '<w:style w:type="numbering" w:default="1" w:styleId="NoList"><w:name w:val="No List"/><w:uiPriority w:val="99"/><w:semiHidden/><w:unhideWhenUsed/></w:style>'
    + heading('Heading1', 'heading 1', 0, `<w:spacing w:before="400" w:after="140" w:line="420" w:lineRule="exact"/>`, `<w:b/><w:bCs/><w:color w:val="${COLOR.navy}"/>${size(30)}`)
    + heading('Heading2', 'heading 2', 1, '<w:spacing w:before="200" w:after="60" w:line="360" w:lineRule="exact"/>', `<w:b/><w:bCs/><w:color w:val="${COLOR.ink}"/>${size(24)}`)
    + `<w:style w:type="paragraph" w:styleId="Header"><w:name w:val="header"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="0"/><w:jc w:val="right"/></w:pPr><w:rPr><w:color w:val="${COLOR.sub}"/>${size(15)}</w:rPr></w:style>`
    + `<w:style w:type="paragraph" w:styleId="Footer"><w:name w:val="footer"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="0"/><w:jc w:val="center"/></w:pPr><w:rPr><w:color w:val="${COLOR.sub}"/>${size(15)}</w:rPr></w:style>`
    + `<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:uiPriority w:val="99"/><w:rPr><w:color w:val="${COLOR.link}"/><w:u w:val="single"/></w:rPr></w:style>`
    + tableStyle('ReportTable', 'Report Table', `<w:tblBorders><w:top w:val="single" w:sz="12" w:space="0" w:color="${COLOR.navy}"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="${COLOR.line}"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="${COLOR.line}"/></w:tblBorders>`)
    + tableStyle('DetailTable', 'Report Detail Table', `<w:tblBorders>${['top', 'bottom', 'insideH'].map((b) => `<w:${b} w:val="single" w:sz="4" w:space="0" w:color="${COLOR.line}"/>`).join('')}</w:tblBorders>`)
    + tableStyle('PlainTable', 'Report Plain Table', '')
    + '</w:styles>';
}

const SETTINGS = `${XML_HEAD}<w:settings ${NS}><w:zoom w:percent="100"/><w:defaultTabStop w:val="720"/><w:characterSpacingControl w:val="compressPunctuation"/><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat><w:themeFontLang w:val="en-US" w:eastAsia="ko-KR"/></w:settings>`;

const NUMBERING = `${XML_HEAD}<w:numbering ${NS}><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="340" w:hanging="240"/></w:pPr><w:rPr><w:color w:val="${COLOR.gold}"/></w:rPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`;

const field = (code) => `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> ${code} </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`;

// ───────── 문서 조립 ─────────
/** @param {object} m buildModel() 결과 */
export function buildDocx(m, { now = Date.now() } = {}) {
  const links = new Links();
  known = new Set(m.sources.map((s) => s.n));
  const sections = [
    ['한눈에 보기', () => glanceXml(m)],
    ['확인된 내용', () => factsXml(m)],
    ['경과', () => timelineXml(m)],
    ['우리와의 관련성', () => relevanceXml(m)],
    ['조치사항', () => actionsXml(m)],
    ...(m.checklist.length ? [['점검 목록', () => checklistXml(m)]] : []),
    ...(m.unknowns.length ? [['확인 중이거나 엇갈리는 내용', () => m.unknowns.map((u) => bullet(T(u))).join('')]] : []),
    ['참고 자료', () => sourcesXml(m, links)],
  ];
  const body = `${headBlock(m, links)}${sections.map(([title, xml], i) => `${h1(title, i + 1)}${xml()}`).join('')}`;
  const headerText = `보안 이슈 보고서 · ${[...cleanText(m.title)].slice(0, 40).join('')}`;
  const document = `${XML_HEAD}<w:document ${NS}><w:body>${body}`
    + '<w:sectPr><w:headerReference w:type="default" r:id="rId4"/><w:footerReference w:type="default" r:id="rId5"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1247" w:right="1134" w:bottom="1134" w:left="1134" w:header="567" w:footer="454" w:gutter="0"/></w:sectPr>'
    + '</w:body></w:document>';

  const WML = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
  const parts = [
    ['[Content_Types].xml', contentTypesXml({
      'word/document.xml': `${WML}.document.main+xml`,
      'word/styles.xml': `${WML}.styles+xml`,
      'word/settings.xml': `${WML}.settings+xml`,
      'word/numbering.xml': `${WML}.numbering+xml`,
      'word/header1.xml': `${WML}.header+xml`,
      'word/footer1.xml': `${WML}.footer+xml`,
      'docProps/core.xml': CORE_TYPE,
      'docProps/app.xml': APP_TYPE,
    })],
    ['_rels/.rels', relsXml([
      { id: 'rId1', type: REL.officeDocument, target: 'word/document.xml' },
      { id: 'rId2', type: REL.coreProps, target: 'docProps/core.xml' },
      { id: 'rId3', type: REL.appProps, target: 'docProps/app.xml' },
    ])],
    ['word/document.xml', document],
    ['word/_rels/document.xml.rels', relsXml([
      { id: 'rId1', type: REL.styles, target: 'styles.xml' },
      { id: 'rId2', type: REL.settings, target: 'settings.xml' },
      { id: 'rId3', type: REL.numbering, target: 'numbering.xml' },
      { id: 'rId4', type: REL.header, target: 'header1.xml' },
      { id: 'rId5', type: REL.footer, target: 'footer1.xml' },
      ...links.rels(),
    ])],
    ['word/styles.xml', stylesXml()],
    ['word/settings.xml', SETTINGS],
    ['word/numbering.xml', NUMBERING],
    ['word/header1.xml', `${XML_HEAD}<w:hdr ${NS}>${para(run(headerText), { style: 'Header' })}</w:hdr>`],
    ['word/footer1.xml', `${XML_HEAD}<w:ftr ${NS}>${para(`${field('PAGE')}${run(' / ')}${field('NUMPAGES')}`, { style: 'Footer' })}</w:ftr>`],
    ['docProps/core.xml', corePropsXml({ title: `보안 이슈 보고서 — ${cleanText(m.title)}`, now })],
    ['docProps/app.xml', appPropsXml()],
  ];
  const mtime = new Date(now);
  return zipToBuffer(parts.map(([name, text]) => ({ name, data: Buffer.from(text, 'utf8'), mtime })));
}
