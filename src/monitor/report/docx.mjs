// 보안 이슈 보고서 → Word 문서(DOCX). 외부 라이브러리 없이 OOXML 을 직접 쓴다.
// 구성: 머리(제목·작성 정보) → 1 한눈에 보기 → 2 사건 개요(육하원칙) → 3 경과 → 4 분석 → 5 우리와의 관련성
//       → 6 대응방안 → 7 점검 목록 → (확인되지 않은 내용) → 교차 점검 결과 → 참고 자료
// Word 함정(이 PC 에서 겪은 것): lang 을 ko-KR 로만 두면 영문도 한글 글꼴로 그림(en-US + eastAsia ko-KR),
// 맑은 고딕 '1줄' 간격은 글자 크기의 약 1.7배(표 칸은 고정 줄 높이), 한글·숫자 자동 간격(autoSpaceDN)은 끔.
import { zipToBuffer } from './zip.mjs';
import { XML_HEAD, REL, xmlEsc, cleanText, relsXml, contentTypesXml, corePropsXml, appPropsXml, CORE_TYPE, APP_TYPE, COLOR, RISK_COLOR, RELEVANCE_COLOR, TERM_COLOR } from './ooxml.mjs';
import { kstText, scopeText, processText, checkLine, checkEffortText, LEVEL_KO, TERM_HINT, CHECK_FAILED } from './model.mjs';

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

function para(content, { style, keepNext, numId, jc, before, after, line, exact, ind, border, shade, bookmark } = {}) {
  const spacing = before !== undefined || after !== undefined || line !== undefined
    ? `<w:spacing${before !== undefined ? ` w:before="${before}"` : ''}${after !== undefined ? ` w:after="${after}"` : ''}${line !== undefined ? ` w:line="${line}" w:lineRule="${exact ? 'exact' : 'auto'}"` : ''}/>`
    : '';
  const pPr = [
    style ? `<w:pStyle w:val="${style}"/>` : '',
    keepNext ? '<w:keepNext/>' : '',
    numId ? `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${numId}"/></w:numPr>` : '',
    border ? `<w:pBdr><w:bottom w:val="single" w:sz="${border.sz}" w:space="4" w:color="${border.color}"/></w:pBdr>` : '',
    shade ? `<w:shd w:val="clear" w:color="auto" w:fill="${shade}"/>` : '',
    spacing,
    ind ? `<w:ind w:left="${ind.left ?? 0}" w:right="${ind.right ?? 0}"${ind.hanging ? ` w:hanging="${ind.hanging}"` : ''}/>` : '',
    jc ? `<w:jc w:val="${jc}"/>` : '',
  ].join('');
  const inner = bookmark ? `<w:bookmarkStart w:id="${bookmark.id}" w:name="${bookmark.name}"/>${content}<w:bookmarkEnd w:id="${bookmark.id}"/>` : content;
  return `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}${inner}</w:p>`;
}

// 표 칸 문단: 고정 줄 높이(글자 크기 × 1.3)
const cellPara = (content, { sz = 18, jc, after = 0 } = {}) => para(content, { after, before: 0, line: Math.round(sz * 13), exact: true, jc });
const small = (text, o = {}) => cellPara(run(text, { sz: 16, color: COLOR.sub, ...o }), { sz: 16 });
const plain = (text, o = {}) => cellPara(run(text, { sz: 18, ...o }), { sz: 18, jc: o.jc });

function cell(c, width) {
  const v = typeof c === 'string' ? { paras: [c] } : c;
  const props = `<w:tcW w:w="${width}" w:type="dxa"/>${v.fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${v.fill}"/>` : ''}<w:vAlign w:val="${v.anchor ?? 'top'}"/>`;
  return `<w:tc><w:tcPr>${props}</w:tcPr>${(v.paras?.length ? v.paras : [cellPara('')]).join('')}</w:tc>`;
}

function table(widths, head, rows) {
  const grid = widths.map((w) => `<w:gridCol w:w="${w}"/>`).join('');
  const headRow = head
    ? `<w:tr><w:trPr><w:cantSplit/><w:tblHeader/></w:trPr>${head.map((h, i) => cell({ fill: COLOR.head, anchor: 'center', paras: [cellPara(run(h, { b: true, sz: 17 }), { sz: 17, jc: 'center' })] }, widths[i])).join('')}</w:tr>`
    : '';
  const body = rows.map((row) => `<w:tr><w:trPr><w:cantSplit/></w:trPr>${row.map((c, i) => cell(c, widths[i])).join('')}</w:tr>`).join('');
  return `<w:tbl><w:tblPr><w:tblStyle w:val="ReportTable"/><w:tblW w:w="${widths.reduce((a, b) => a + b, 0)}" w:type="dxa"/><w:tblLayout w:type="fixed"/><w:tblLook w:val="04A0" w:firstRow="${head ? 1 : 0}" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="1" w:noVBand="1"/></w:tblPr><w:tblGrid>${grid}</w:tblGrid>${headRow}${body}</w:tbl>${para('', { after: 60, line: 120, exact: true })}`;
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
function refRuns(refs, sz = 16) {
  return (refs || []).map((n) => `<w:hyperlink w:anchor="src_${n}" w:history="1">${run(`[${n}]`, { sz, color: COLOR.link })}</w:hyperlink>`).join('');
}

// ───────── 본문 ─────────
const h1 = (text, n) => para(run(`${n}. ${text}`), { style: 'Heading1' });
const h2 = (text) => para(run(text), { style: 'Heading2' });
const bullet = (content) => para(content, { numId: 1, after: 50 });
const note = (text) => para(run(text, { sz: 17, color: COLOR.sub }), { after: 80 });

function headBlock(m, links) {
  const a = m.meta.article;
  const made = `${kstText(m.meta.createdAt)} 작성${m.meta.author ? ` · ${m.meta.author}` : ''}`;
  const articleLine = [a.outlet, a.published ? kstText(a.published) : ''].filter(Boolean).join(' · ');
  const rows = [
    ['출발 기사', [cellPara(webLink(links, a.url, a.title || '(제목 없음)', { sz: 18 })), ...(articleLine ? [small(articleLine)] : [])]],
    ['감지 조건', [plain(`${LEVEL_KO[m.meta.level] || ''} 알림 · ${m.meta.rule || '-'}${m.meta.matched.length ? ` (맞은 말: ${m.meta.matched.join(', ')})` : ''}`)]],
    ['조사 범위', [plain(scopeText(m))]],
    ['작성·검증', [plain(processText(m)), ...(checkLine(m) ? [small(`교차 점검: ${checkLine(m)}`, m.check.status === 'failed' ? { color: COLOR.caution, b: true } : {})] : [])]],
  ];
  return [
    para(run('보안 이슈 보고서', { b: true, sz: 18, color: COLOR.goldText }), { after: 40 }),
    para(run(m.title, { b: true, sz: 34, color: COLOR.navy }), { after: 40 }),
    para(run(made, { sz: 17, color: COLOR.sub }), { after: 160, border: { sz: 12, color: COLOR.gold } }),
    table([1500, TEXT_WIDTH - 1500], null, rows.map(([k, paras]) => [{ fill: COLOR.head, paras: [plain(k, { b: true })] }, { paras }])),
  ].join('');
}

function glanceXml(m) {
  const riskCell = {
    fill: RISK_COLOR[m.risk.level],
    anchor: 'center',
    paras: [cellPara(run('우리 관점 위험도', { sz: 16, color: 'FFFFFF' }), { sz: 16, jc: 'center' }), cellPara(run(m.risk.level, { b: true, sz: 28, color: 'FFFFFF' }), { sz: 28, jc: 'center' })],
  };
  const reason = { anchor: 'center', paras: [plain(m.risk.reason || '판단 근거가 없습니다.'), small(`우리와의 관련성: ${m.relevance.level}`)] };
  return [
    table([1900, TEXT_WIDTH - 1900], null, [[riskCell, reason]]),
    m.headline ? para(run(m.headline, { b: true, sz: 21, color: COLOR.ink }), { after: 100 }) : '',
    ...m.summary.map((s) => bullet(run(s))),
  ].join('');
}

function overviewXml(m) {
  return table([1300, TEXT_WIDTH - 1300], null, m.overview.map(([k, v]) => [{ fill: COLOR.head, anchor: 'center', paras: [plain(k, { b: true, jc: 'center' })] }, { paras: [plain(v)] }]));
}

function timelineXml(m) {
  if (!m.timeline.length) return note('날짜별 경과를 확인하지 못했습니다.');
  return table(
    [1700, TEXT_WIDTH - 1700 - 1100, 1100],
    ['날짜', '내용', '출처'],
    m.timeline.map((t) => [{ paras: [plain(t.date)] }, { paras: [plain(t.event)] }, { paras: [cellPara(refRuns(t.refs) || run('-', { sz: 16 }), { sz: 16, jc: 'center' })] }]),
  );
}

function analysisXml(m) {
  if (!m.analysis.length) return note('분석할 자료를 찾지 못했습니다.');
  return m.analysis
    .map((a) => `${h2(a.heading)}${a.points.map((p) => bullet(`${run(p.text)}${p.confirmed ? '' : run(' (확인 안 됨)', { sz: 16, color: COLOR.caution, b: true })}${p.refs.length ? run(' ', { sz: 16 }) : ''}${refRuns(p.refs)}`)).join('')}`)
    .join('');
}

function relevanceXml(m) {
  const color = RELEVANCE_COLOR[m.relevance.level] ?? COLOR.ink;
  return [
    para(`${run('관련성: ', { b: true })}${run(m.relevance.level, { b: true, color })}`, { after: 60, keepNext: true }),
    ...m.relevance.points.map((p) => bullet(run(p))),
  ].join('');
}

function actionsXml(m) {
  if (!m.actions.length) return note('대응방안을 만들지 못했습니다.');
  const widths = [1150, 2500, TEXT_WIDTH - 1150 - 2500 - 1400, 1400];
  return `${table(
    widths,
    ['시기', '조치', '내용', '담당'],
    m.actions.map((a) => [
      { fill: TERM_COLOR[a.term], anchor: 'center', paras: [plain(a.term, { b: true, color: 'FFFFFF', jc: 'center' }), cellPara(run(TERM_HINT[a.term], { sz: 15, color: 'FFFFFF' }), { sz: 15, jc: 'center' })] },
      { paras: [plain(a.title, { b: true })] },
      { paras: [plain(a.detail || '-')] },
      { paras: [plain(a.owner || '-', { jc: 'center' })], anchor: 'center' },
    ]),
  )}${note('담당은 제안입니다. 조직의 역할 나눔에 맞게 정해 주세요.')}`;
}

function checklistXml(m) {
  if (!m.checklist.length) return note('점검 목록이 없습니다.');
  // □ 다음 탭: 내어쓰기 자리로 가므로 두 줄이 되어도 글 첫머리가 맞는다(□ 는 맑은 고딕에 있는 글자)
  return m.checklist.map((c) => para(`${run('□', { color: COLOR.goldText })}<w:r><w:tab/></w:r>${run(c)}`, { after: 50, ind: { left: 340, hanging: 340 } })).join('');
}

// 교차 점검(다른 모델이 사실관계·출처를 원문과 다시 맞춰 본 결과)
const VERDICT_COLOR = { 확인됨: '2E6B4F', '일부 고침': COLOR.navy, '크게 고침': 'B42318', [CHECK_FAILED]: COLOR.sub };

function checkXml(m) {
  const c = m.check;
  const verdictCell = {
    fill: VERDICT_COLOR[c.verdict] ?? COLOR.sub,
    anchor: 'center',
    paras: [cellPara(run('교차 점검', { sz: 16, color: 'FFFFFF' }), { sz: 16, jc: 'center' }), cellPara(run(c.verdict, { b: true, sz: 24, color: 'FFFFFF' }), { sz: 24, jc: 'center' })],
  };
  const about = c.status === 'failed'
    ? [plain(`교차 점검을 마치지 못했습니다${c.error ? `(${c.error})` : ''}. 이 보고서는 작성 단계의 내용 그대로입니다.`, { b: true, color: COLOR.caution })]
    : [plain(c.summary || '출처 원문과 맞춰 본 결과 고칠 곳을 찾지 못했습니다.')];
  about.push(small(`${m.meta.checkModelName || 'Claude Sonnet 5.5'} · ${checkEffortText(m.meta, ' · ')}${c.status === 'done' ? ` · 고친 곳 ${c.fixes.length}건${c.dropped.length ? ` · 뺀 출처 ${c.dropped.length}건` : ''}` : ''}`));
  const out = [table([1900, TEXT_WIDTH - 1900], null, [[verdictCell, { anchor: 'center', paras: about }]])];
  if (c.fixes.length) {
    out.push(h2('고친 곳'));
    out.push(table(
      [1500, 4300, TEXT_WIDTH - 1500 - 4300],
      ['위치', '고친 내용', '까닭·근거'],
      c.fixes.map((f) => [
        { paras: [plain(f.where, { b: true })] },
        { paras: [...(f.before ? [small(`전: ${f.before}`)] : []), plain(`후: ${f.after || '-'}`)] },
        { paras: [cellPara(`${run(f.reason || '-', { sz: 17 })}${f.refs.length ? run(' ', { sz: 16 }) : ''}${refRuns(f.refs)}`, { sz: 17 })] },
      ]),
    ));
  }
  if (c.unverifiable.length) out.push(h2('점검하지 못한 내용'), ...c.unverifiable.map((u) => bullet(run(u))));
  if (c.dropped.length) out.push(h2('참고 자료에서 뺀 출처'), ...c.dropped.map((d) => bullet(run(`${d.title}${d.outlet ? ` — ${d.outlet}` : ''}`))));
  return out.join('');
}

function sourcesXml(m, links) {
  if (!m.sources.length) return note('참고 자료가 없습니다.');
  let bm = 100;
  return m.sources
    .map((s) => {
      bm += 1;
      const tail = [s.outlet, s.date].filter(Boolean).join(', ');
      const first = `${run(`[${s.n}] `, { b: true, sz: 18 })}${webLink(links, s.url, s.title, { sz: 18 })}${tail ? run(` — ${tail}`, { sz: 17, color: COLOR.sub }) : ''}`;
      const url = s.url ? `<w:r><w:br/></w:r>${run(s.url, { sz: 15, color: COLOR.sub })}` : '';
      return para(`${first}${url}`, { after: 80, ind: { left: 420, hanging: 420 }, bookmark: { id: bm, name: `src_${s.n}` } });
    })
    .join('');
}

// ───────── 고정 부품 ─────────
function stylesXml() {
  const size = (n) => `<w:sz w:val="${n}"/><w:szCs w:val="${n}"/>`;
  const heading = (id, name, level, pPr, rp) => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/><w:qFormat/><w:pPr><w:keepNext/><w:keepLines/>${pPr}<w:outlineLvl w:val="${level}"/></w:pPr><w:rPr>${rp}</w:rPr></w:style>`;
  return `${XML_HEAD}<w:styles ${NS}>`
    + `<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${FONT}" w:eastAsia="${FONT}" w:hAnsi="${FONT}" w:cs="${FONT}"/>${size(19)}<w:lang w:val="en-US" w:eastAsia="ko-KR" w:bidi="ar-SA"/></w:rPr></w:rPrDefault>`
    + '<w:pPrDefault><w:pPr><w:autoSpaceDN w:val="0"/><w:spacing w:after="80" w:line="252" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>'
    + `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/><w:rPr><w:color w:val="${COLOR.ink}"/></w:rPr></w:style>`
    + '<w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/><w:uiPriority w:val="1"/><w:semiHidden/><w:unhideWhenUsed/></w:style>'
    + '<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:uiPriority w:val="99"/><w:semiHidden/><w:unhideWhenUsed/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>'
    + '<w:style w:type="numbering" w:default="1" w:styleId="NoList"><w:name w:val="No List"/><w:uiPriority w:val="99"/><w:semiHidden/><w:unhideWhenUsed/></w:style>'
    + heading('Heading1', 'heading 1', 0, `<w:pBdr><w:bottom w:val="single" w:sz="8" w:space="3" w:color="${COLOR.gold}"/></w:pBdr><w:spacing w:before="300" w:after="120"/>`, `<w:b/><w:bCs/><w:color w:val="${COLOR.navy}"/>${size(27)}`)
    + heading('Heading2', 'heading 2', 1, '<w:spacing w:before="160" w:after="60"/>', `<w:b/><w:bCs/><w:color w:val="${COLOR.navy}"/>${size(21)}`)
    + `<w:style w:type="paragraph" w:styleId="Header"><w:name w:val="header"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="0"/><w:jc w:val="right"/></w:pPr><w:rPr><w:color w:val="${COLOR.sub}"/>${size(15)}</w:rPr></w:style>`
    + `<w:style w:type="paragraph" w:styleId="Footer"><w:name w:val="footer"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="0"/><w:jc w:val="center"/></w:pPr><w:rPr><w:color w:val="${COLOR.sub}"/>${size(15)}</w:rPr></w:style>`
    + `<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:uiPriority w:val="99"/><w:rPr><w:color w:val="${COLOR.link}"/><w:u w:val="single"/></w:rPr></w:style>`
    + `<w:style w:type="table" w:customStyle="1" w:styleId="ReportTable"><w:name w:val="Report Table"/><w:basedOn w:val="TableNormal"/><w:uiPriority w:val="39"/><w:tblPr><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((b) => `<w:${b} w:val="single" w:sz="4" w:space="0" w:color="${COLOR.line}"/>`).join('')}</w:tblBorders><w:tblCellMar><w:top w:w="50" w:type="dxa"/><w:left w:w="90" w:type="dxa"/><w:bottom w:w="50" w:type="dxa"/><w:right w:w="90" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>`
    + '</w:styles>';
}

const SETTINGS = `${XML_HEAD}<w:settings ${NS}><w:zoom w:percent="100"/><w:defaultTabStop w:val="720"/><w:characterSpacingControl w:val="compressPunctuation"/><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat><w:themeFontLang w:val="en-US" w:eastAsia="ko-KR"/></w:settings>`;

const NUMBERING = `${XML_HEAD}<w:numbering ${NS}><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="340" w:hanging="240"/></w:pPr><w:rPr><w:color w:val="${COLOR.gold}"/></w:rPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`;

const field = (code) => `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> ${code} </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`;

// ───────── 문서 조립 ─────────
/** @param {object} m buildModel() 결과 */
export function buildDocx(m, { now = Date.now() } = {}) {
  const links = new Links();
  const sections = [
    ['한눈에 보기', () => glanceXml(m)],
    ['사건 개요', () => overviewXml(m)],
    ['경과', () => timelineXml(m)],
    ['분석', () => analysisXml(m)],
    ['우리와의 관련성', () => relevanceXml(m)],
    ['대응방안', () => actionsXml(m)],
    ['점검 목록', () => checklistXml(m)],
    ...(m.unknowns.length ? [['확인되지 않은 내용', () => m.unknowns.map((u) => bullet(run(u))).join('')]] : []),
    ...(m.check.status !== 'none' ? [['교차 점검 결과', () => checkXml(m)]] : []),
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
