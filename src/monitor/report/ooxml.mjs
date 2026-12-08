// Word·PowerPoint 파일(OOXML)을 직접 쓸 때 함께 쓰는 글자 처리와 패키지 부품.
// 보고서 글은 웹 기사와 Claude 응답에서 오므로, 어떤 글자가 와도 파일이 열리고 보이는 내용이 바뀌지 않게 다룬다.
export const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

// XML 에 쓸 수 없는 글자(제어 문자·짝 없는 대리 문자·U+FFFE/FFFF)와 글자 순서를 뒤집어 보이게 하는 방향 제어 문자,
// 보이지 않는 글자(폭 없는 공백·BOM)는 지운다. 탭은 공백, 줄바꿈은 \n 으로 맞춘다.
const BAD_CHARS = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F\u{200B}-\u{200F}\u{202A}-\u{202E}\u{2060}-\u{2069}\u{FEFF}\u{FFFE}\u{FFFF}]|\p{Cs}/gu;
export const cleanText = (s) => String(s ?? '').replace(/\r\n?/g, '\n').replace(/\t/g, ' ').replace(BAD_CHARS, '');

const ENTITY = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
export const xmlEsc = (s) => cleanText(s).replace(/[&<>"']/g, (c) => ENTITY[c]);

export const REL = {
  officeDocument: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument',
  coreProps: 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties',
  appProps: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties',
  styles: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles',
  settings: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings',
  numbering: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering',
  header: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/header',
  footer: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer',
  hyperlink: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink',
  slideMaster: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster',
  slideLayout: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout',
  slide: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide',
  theme: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme',
  themeOverride: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/themeOverride',
  image: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image',
  tags: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/tags',
  presProps: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/presProps',
  viewProps: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/viewProps',
  tableStyles: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/tableStyles',
};

/** rels: [{ id, type, target, external? }] — external 이면 웹 주소(TargetMode="External") */
export const relsXml = (rels) => `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels
  .map((r) => `<Relationship Id="${xmlEsc(r.id)}" Type="${xmlEsc(r.type)}" Target="${xmlEsc(r.target)}"${r.external ? ' TargetMode="External"' : ''}/>`)
  .join('')}</Relationships>`;

/** overrides: { 부품 경로: 형식 }, defaults: { 확장자: 형식 } */
export function contentTypesXml(overrides, defaults = {}) {
  const def = { rels: 'application/vnd.openxmlformats-package.relationships+xml', xml: 'application/xml', ...defaults };
  return `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">${Object.entries(def)
    .map(([ext, type]) => `<Default Extension="${xmlEsc(ext)}" ContentType="${xmlEsc(type)}"/>`)
    .join('')}${Object.entries(overrides)
    .map(([part, type]) => `<Override PartName="/${xmlEsc(part)}" ContentType="${xmlEsc(type)}"/>`)
    .join('')}</Types>`;
}

export const CORE_TYPE = 'application/vnd.openxmlformats-package.core-properties+xml';
export const APP_TYPE = 'application/vnd.openxmlformats-officedocument.extended-properties+xml';
const APP_NAME = '보안뉴스 모니터';

// 문서 속성: 제목과 만든 프로그램만 적는다(이 PC 의 사용자·조직 이름은 넣지 않는다)
export function corePropsXml({ title, now }) {
  const iso = new Date(now).toISOString().replace(/\.\d+Z$/, 'Z');
  return `${XML_HEAD}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">`
    + `<dc:title>${xmlEsc(title)}</dc:title><dc:creator>${APP_NAME}</dc:creator><cp:lastModifiedBy>${APP_NAME}</cp:lastModifiedBy>`
    + `<dcterms:created xsi:type="dcterms:W3CDTF">${iso}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${iso}</dcterms:modified></cp:coreProperties>`;
}

export const appPropsXml = (extra = '') => `${XML_HEAD}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>${APP_NAME}</Application>${extra}</Properties>`;

// 보고서 색: 브리핑 메일과 같은 계열(남색·금색). 글자에 쓰는 색은 흰 바탕과 대비 4.5 이상
// (gold 는 줄·글머리표 같은 장식에만, 금색 글자는 goldText), 위험도·시기 색은 흰 글자를 올려도 대비 4.5 이상
export const COLOR = {
  navy: '223947',
  gold: 'A88442',
  goldText: '86672C',
  goldSoft: 'F3EAD8',
  goldLine: 'E2D6BC',
  ink: '1F3442',
  sub: '5B6770',
  line: 'C9CED3',
  head: 'EEF1F3',
  panel: 'F8F5ED',
  link: '0563C1',
  caution: 'B54708',
};
export const RISK_COLOR = { 긴급: 'B42318', 높음: 'B54708', 보통: '8A6A00', 낮음: '2E6B4F' };
export const RELEVANCE_COLOR = { 높음: 'B42318', 중간: 'B54708', 낮음: '2E6B4F' };
export const TERM_COLOR = { 즉시: 'B42318', 단기: 'B54708', 중장기: '2E5E8C' };
