// 회사 PowerPoint 양식(.pptx) 읽기·정리. EASM 콘솔 보고서(lib/pptx-template.js)에서 같은 회사 양식으로 실제 PowerPoint 시험과
// 독립 검토를 마친 코드를 옮겨 왔다(내장 기본 틀·등록 화면 부분은 뺐다).
// 양식에서는 슬라이드 내용을 쓰지 않는다: 첫 슬라이드의 레이아웃을 표지, 둘째를 본문, 마지막을(본문과 다르면) 맺음 모양으로 쓰고,
// 그 레이아웃과 마스터·테마·그림만 가져온다. 보관하는 양식도 그 부품만 남긴 정리본이다(원래 슬라이드 내용·민감도 표시·미리 보기는 없다).
// 회사 양식에는 로고가 들어 있으므로 공개 저장소에 넣지 않는다 — 정리본은 이 PC 의 local/monitor/brand/ 에만 둔다(tools/set-report-template.mjs).
import fs from 'node:fs';
import path from 'node:path';
import { listZip, readEntry, checkEntryName } from './zip.mjs';
import { REL, XML_HEAD, relsXml, xmlEsc } from './ooxml.mjs';
import { packagePptx } from './pptx-package.mjs';

export const BASE_W = 780; // 좌표 기준: A4 가로 슬라이드(pt). 크기가 다른 양식은 비례해서 늘리거나 줄인다
export const BASE_H = 540;
const EMU = 12700;

const TYPE = {
  master: 'application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml',
  layout: 'application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml',
  theme: 'application/vnd.openxmlformats-officedocument.theme+xml',
  themeOverride: 'application/vnd.openxmlformats-officedocument.themeOverride+xml',
  tags: 'application/vnd.openxmlformats-officedocument.presentationml.tags+xml',
};
const IMAGE_TYPES = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', tif: 'image/tiff', tiff: 'image/tiff',
  emf: 'image/x-emf', wmf: 'image/x-wmf', svg: 'image/svg+xml', wdp: 'image/vnd.ms-photo',
};
const HDPHOTO_REL = 'http://schemas.microsoft.com/office/2007/relationships/hdphoto';
const NS_URI = {
  a: 'http://schemas.openxmlformats.org/drawingml/2006/main',
  r: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
  p: 'http://schemas.openxmlformats.org/presentationml/2006/main',
};

const DEFAULT_AREA = { top: 66.2, bottom: 507, title: { x: 18.7, y: 18.5, w: 640, h: 26.7 } };

export class TemplateError extends Error {}
const fail = (message) => {
  throw new TemplateError(message);
};

// ───────── XML 검사와 훑기 (파서 의존성 없이). 조작한 파일에서도 입력 크기에 비례한 시간만 쓴다 ─────────
const isSpace = (c) => c === 32 || c === 9 || c === 10 || c === 13;

// onText(from, to): 태그 사이의 글자 구간을 알려 준다(주석·CDATA 는 빼고)
function* xmlTags(xml, onText) {
  let i = 0;
  let textFrom = 0;
  while ((i = xml.indexOf('<', i)) >= 0) {
    onText?.(textFrom, i);
    if (xml.startsWith('<?', i) || xml.startsWith('<!--', i) || xml.startsWith('<![CDATA[', i)) {
      const close = xml.startsWith('<?', i) ? '?>' : xml.startsWith('<!--', i) ? '-->' : ']]>';
      const e = xml.indexOf(close, i);
      if (e < 0) fail('XML 이 잘렸습니다');
      i = e + close.length;
      textFrom = i;
      continue;
    }
    if (xml.startsWith('<!', i)) fail('문서 형식 선언(DTD)이 든 파일은 쓸 수 없습니다');
    let j = i + 1;
    let quote = 0;
    for (; j < xml.length; j++) {
      const c = xml.charCodeAt(j);
      if (quote) {
        if (c === quote) quote = 0;
      } else if (c === 34 || c === 39) quote = c;
      else if (c === 62) break;
    }
    if (j >= xml.length) fail('XML 이 잘렸습니다');
    const raw = xml.slice(i + 1, j);
    const closing = raw[0] === '/';
    const self = raw.endsWith('/');
    const name = /^[^\s/>]+/.exec(closing ? raw.slice(1) : raw)?.[0] ?? '';
    if (!name) fail('XML 형식이 올바르지 않습니다');
    yield { name, closing, self, raw, start: i, end: j + 1 };
    i = j + 1;
    textFrom = i;
  }
  onText?.(textFrom, xml.length);
}

// 태그의 속성: [[이름, 원문 값], …]. 작은따옴표도 받는다
function rawAttrs(tag) {
  const { raw, name, closing, self } = tag;
  const end = self ? raw.length - 1 : raw.length;
  const out = [];
  let i = name.length + (closing ? 1 : 0);
  while (i < end) {
    if (isSpace(raw.charCodeAt(i))) {
      i += 1;
      continue;
    }
    let j = i;
    while (j < end && raw[j] !== '=' && !isSpace(raw.charCodeAt(j))) j += 1;
    const key = raw.slice(i, j);
    while (j < end && isSpace(raw.charCodeAt(j))) j += 1;
    if (raw[j] !== '=') fail('XML 속성 형식이 올바르지 않습니다');
    j += 1;
    while (j < end && isSpace(raw.charCodeAt(j))) j += 1;
    const q = raw[j];
    if (q !== '"' && q !== "'") fail('XML 속성 형식이 올바르지 않습니다');
    const close = raw.indexOf(q, j + 1);
    if (close < 0 || close >= end) fail('XML 속성 형식이 올바르지 않습니다');
    out.push([key, raw.slice(j + 1, close)]);
    i = close + 1;
    if (i < end && !isSpace(raw.charCodeAt(i))) fail('XML 속성 형식이 올바르지 않습니다');
  }
  return out;
}

const NAMED_ENTITY = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const ENTITY_AT = /&(?:amp|lt|gt|quot|apos|#[0-9]{1,7}|#x[0-9a-fA-F]{1,6});/y;
const validChar = (n) => n === 9 || n === 10 || n === 13 || (n >= 0x20 && n <= 0xd7ff) || (n >= 0xe000 && n <= 0xfffd) || (n >= 0x10000 && n <= 0x10ffff);
const numericOf = (body) => (body[1] === 'x' ? parseInt(body.slice(2), 16) : Number(body.slice(1)));

// s[at] 의 & 가 올바른 참조인지 본다
function checkEntity(s, at) {
  ENTITY_AT.lastIndex = at;
  const m = ENTITY_AT.exec(s);
  if (!m) fail('XML 에 알 수 없는 문자 참조(&…;)가 있습니다');
  if (m[0][1] === '#' && !validChar(numericOf(m[0].slice(1, -1)))) fail('XML 에 쓸 수 없는 문자 참조가 있습니다');
}

const decodeXml = (v) => (v.includes('&')
  ? v.replace(/&(amp|lt|gt|quot|apos|#[0-9]{1,7}|#x[0-9a-fA-F]{1,6});/g, (_, body) => (body[0] === '#' ? String.fromCodePoint(numericOf(body)) : NAMED_ENTITY[body]))
  : v);

// 속성 하나의 값(참조를 푼 글자). 없으면 undefined
function attr(tag, name) {
  for (const [key, value] of rawAttrs(tag)) if (key === name) return decodeXml(value);
  return undefined;
}

const XML_NAME = /^[A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?$/;
const prefixOf = (name) => {
  const c = name.indexOf(':');
  return c < 0 ? '' : name.slice(0, c);
};

// XML 이 올바른지 본다: 쓸 수 없는 글자·DTD·태그 짝·최상위 요소 하나·속성 중복·선언 안 한 접두어·잘못된 문자 참조.
// 양식의 부품은 그대로 보고서에 들어가므로, 여기서 걸러야 "보고서 파일을 열 수 없음"이 되지 않는다.
export function checkXml(xml) {
  if (/[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(xml)) fail('XML 에 쓸 수 없는 글자가 있습니다');
  const stack = [];
  const scopes = [];
  const prefixes = new Map([['xml', 1], ['xmlns', 1]]);
  let roots = 0;
  let amp = xml.indexOf('&');
  const onText = (from, to) => {
    if (!stack.length && to > from && /\S/.test(xml.slice(from, to))) fail('XML 최상위 요소 밖에 글자가 있습니다');
    if (amp >= 0 && amp < from) amp = xml.indexOf('&', from);
    while (amp >= 0 && amp < to) {
      checkEntity(xml, amp);
      amp = xml.indexOf('&', amp + 1);
    }
  };
  const declare = (list, delta) => {
    for (const p of list) prefixes.set(p, (prefixes.get(p) ?? 0) + delta);
  };
  for (const t of xmlTags(xml, onText)) {
    if (!XML_NAME.test(t.name)) fail('XML 이름이 올바르지 않습니다');
    if (t.closing) {
      if (stack.pop() !== t.name) fail('XML 태그의 짝이 맞지 않습니다');
      declare(scopes.pop(), -1);
      continue;
    }
    if (!stack.length) {
      roots += 1;
      if (roots > 1) fail('XML 최상위 요소가 둘 이상입니다');
    }
    const attrs = rawAttrs(t);
    const names = new Set();
    const declared = [];
    for (const [key, value] of attrs) {
      if (!XML_NAME.test(key)) fail('XML 이름이 올바르지 않습니다');
      if (names.has(key)) fail('XML 태그에 같은 속성이 두 번 있습니다');
      names.add(key);
      if (value.includes('<')) fail('XML 속성 값이 올바르지 않습니다');
      for (let a = value.indexOf('&'); a >= 0; a = value.indexOf('&', a + 1)) checkEntity(value, a);
      if (key.startsWith('xmlns:')) declared.push(key.slice(6));
    }
    declare(declared, 1);
    for (const n of [t.name, ...names]) {
      const p = prefixOf(n);
      if (p && !(prefixes.get(p) > 0)) fail(`XML 에 선언하지 않은 접두어(${p})가 있습니다`);
    }
    if (t.self) declare(declared, -1);
    else {
      stack.push(t.name);
      scopes.push(declared);
      if (stack.length > 256) fail('XML 이 너무 깊게 중첩되어 있습니다');
    }
  }
  if (stack.length) fail('XML 태그의 짝이 맞지 않습니다');
  if (roots !== 1) fail('XML 최상위 요소가 없습니다');
}

const rootOf = (xml) => xmlTags(xml).next().value;

// parent 태그의 바로 아래 자식들: [{ name, tag, xml }]
function childrenOf(xml, parent) {
  const out = [];
  let depth = -1;
  let cur = null;
  for (const t of xmlTags(xml)) {
    if (depth < 0) {
      if (t.name === parent && !t.closing && !t.self) depth = 0;
      continue;
    }
    if (t.closing) {
      depth -= 1;
      if (depth < 0) break;
      if (depth === 0 && cur) {
        out.push({ name: cur.name, tag: cur, xml: xml.slice(cur.start, t.end) });
        cur = null;
      }
    } else if (t.self) {
      if (depth === 0) out.push({ name: t.name, tag: t, xml: xml.slice(t.start, t.end) });
    } else {
      if (depth === 0) cur = t;
      depth += 1;
    }
  }
  return out;
}

// 조건에 맞는 요소를 통째로 지운다(주석 안의 글자는 건드리지 않는다)
function dropElements(xml, shouldDrop) {
  let out = '';
  let last = 0;
  let skip = 0;
  for (const t of xmlTags(xml)) {
    if (skip > 0) {
      if (t.closing) skip -= 1;
      else if (!t.self) skip += 1;
      if (skip === 0) last = t.end;
      continue;
    }
    if (!t.closing && shouldDrop(t)) {
      out += xml.slice(last, t.start);
      if (t.self) last = t.end;
      else skip = 1;
    }
  }
  return out + xml.slice(last);
}

// 도형의 위치·크기(EMU 정수만)와 자리표시자 태그
function shapeInfo(xml) {
  let off = null;
  let rect = null;
  let ph = null;
  const int = (v) => (/^-?\d{1,10}$/.test(v ?? '') ? Number(v) : NaN);
  for (const t of xmlTags(xml)) {
    if (t.closing) continue;
    if (t.name === 'p:ph' && !ph) ph = t;
    else if (t.name === 'a:off' && !off) off = t;
    else if (t.name === 'a:ext' && off && !rect && attr(t, 'cx') !== undefined) {
      const r = { x: int(attr(off, 'x')), y: int(attr(off, 'y')), cx: int(attr(t, 'cx')), cy: int(attr(t, 'cy')) };
      rect = Object.values(r).every(Number.isFinite) && r.cx >= 0 && r.cy >= 0 ? r : null;
      if (!rect) off = { invalid: true, raw: '', name: '', closing: false, self: false };
    }
    if (ph && rect) break;
  }
  return { rect, ph };
}

// 본문을 놓을 수 있는 구역: 위쪽 머리 장식(띠·로고) 아래부터 아래쪽 꼬리 장식 위까지. 제목 자리표시자가 있으면 그 자리에 제목을 쓴다
function detectArea(xmls, cx, cy) {
  const sy = BASE_H / cy;
  const sx = BASE_W / cx;
  let top = 0;
  let bottom = BASE_H;
  let title = null;
  for (const xml of xmls) {
    for (const child of childrenOf(xml, 'p:spTree')) {
      if (!['p:pic', 'p:sp', 'p:cxnSp', 'p:grpSp', 'p:graphicFrame'].includes(child.name)) continue;
      const { rect, ph } = shapeInfo(child.xml);
      if (ph) {
        if (rect && ['title', 'ctrTitle'].includes(attr(ph, 'type'))) title = { x: rect.x * sx, y: rect.y * sy, w: rect.cx * sx, h: rect.cy * sy };
        continue;
      }
      if (!rect) continue;
      const y1 = rect.y * sy;
      const y2 = (rect.y + rect.cy) * sy;
      if (y2 <= BASE_H * 0.25) top = Math.max(top, y2);
      else if (y1 >= BASE_H * 0.75) bottom = Math.min(bottom, y1);
    }
  }
  const area = { ...DEFAULT_AREA };
  if (top > 0) area.top = Math.max(top, 40) + 8;
  if (bottom < BASE_H) area.bottom = bottom - 4;
  if (title && title.w > 100 && title.x >= 0 && title.y >= 0 && title.x + title.w <= BASE_W + 1 && title.y < BASE_H * 0.3) {
    area.title = { ...title, h: Math.min(Math.max(title.h, 24), 40) };
    area.top = Math.max(area.top, area.title.y + area.title.h + 8);
  }
  if (area.bottom - area.top < 280) return { ...DEFAULT_AREA }; // 장식을 잘못 읽은 경우
  return area;
}

// 표지·맺음의 글자색: 양식의 그 슬라이드에서 처음 나오는 글자색을 따른다 (어두운 배경의 맺음 슬라이드 등)
const SCHEME_NAMES = new Set(['tx1', 'tx2', 'bg1', 'bg2', 'dk1', 'dk2', 'lt1', 'lt2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6']);
function firstRunColor(xml) {
  // 글자 속성(a:rPr) 바로 아래의 a:solidFill 안에 있는 첫 색
  let step = 0;
  for (const t of xmlTags(xml)) {
    if (step === 0) {
      if (t.name === 'a:rPr' && !t.closing && !t.self) step = 1;
    } else if (step === 1) {
      step = t.name === 'a:solidFill' && !t.closing && !t.self ? 2 : 0;
    } else {
      const value = attr(t, 'val') ?? '';
      if (t.name === 'a:srgbClr') return /^[0-9A-Fa-f]{6}$/.test(value) ? value.toUpperCase() : '';
      if (t.name === 'a:schemeClr') return SCHEME_NAMES.has(value) ? value : '';
      step = 0;
    }
  }
  return '';
}

// 테마의 글꼴 표에는 중국어·일본어 글꼴 이름(한자·가나)이 들어 있다. 보고서 파일 안에 필요 없는 글자이므로 그 줄만 뺀다
const cleanTheme = (xml) => dropElements(xml, (t) => t.name === 'a:font' && attr(t, 'script') !== undefined && /[^\x20-\x7e가-힣]/.test(attr(t, 'typeface') ?? ''));

// ───────── 등록한 양식 읽기 ─────────
const LIMITS = { file: 50 * 1024 * 1024, entries: 5000, xmlPart: 20 * 1024 * 1024, mediaPart: 50 * 1024 * 1024, total: 120 * 1024 * 1024, rels: 5000, masters: 256, nameLength: 200 };
const ALLOWED_RELS = new Set([REL.slideLayout, REL.slideMaster, REL.theme, REL.themeOverride, REL.image, REL.tags, HDPHOTO_REL]);
// 슬라이드 크기 이름(ST_SlideSizeType): 이 밖의 값이 있으면 PowerPoint 가 파일을 열지 못한다
const SIZE_TYPES = new Set(['screen4x3', 'letter', 'A4', '35mm', 'overhead', 'banner', 'custom', 'ledger', 'A3', 'B4ISO', 'B5ISO', 'B4JIS', 'B5JIS', 'hagakiCard', 'screen16x9', 'screen16x10']);
// 보고서를 만들 때 새로 쓰는 부품과 겹치는 경로는 양식에서 가져올 수 없다
const RESERVED_PART = /^ppt\/(?:slides|notesSlides|notesMasters|handoutMasters|comments|embeddings|_rels)\/|^ppt\/(?:presentation|presProps|viewProps|tableStyles)\.xml$/i;
const RELS_ID = /^[A-Za-z_][\w.-]{0,200}$/;

function resolveTarget(partName, target) {
  const joined = target.startsWith('/') ? target.slice(1) : path.posix.join(path.posix.dirname(partName), target);
  return path.posix.normalize(joined);
}
const relsNameOf = (part) => `${path.posix.dirname(part)}/_rels/${path.posix.basename(part)}.rels`;
const validId = (v) => /^\d{10}$/.test(v ?? '') && Number(v) >= 2147483648 && Number(v) <= 4294967295;
const validSize = (v) => /^\d{1,9}$/.test(v ?? '') && Number(v) >= 1 && Number(v) <= 51206400;

// 부품의 최상위 요소와 꼭 필요한 자식을 본다. 이름공간 주소가 다른 파일(Strict OOXML 등)은 받지 않는다
function requireRoot(xml, rootName, needed = []) {
  const root = rootOf(xml);
  if (root?.name !== rootName) fail(`양식 부품의 형식이 올바르지 않습니다(${rootName} 이 아닙니다)`);
  for (const [prefix, uri] of Object.entries(NS_URI)) {
    const value = attr(root, `xmlns:${prefix}`);
    if (value !== undefined && value !== uri) fail('지원하지 않는 형식입니다. PowerPoint 에서 일반 .pptx 형식으로 다시 저장한 뒤 등록하세요');
  }
  if (needed.length) {
    const kids = new Set(childrenOf(xml, rootName).map((c) => c.name));
    for (const n of needed) if (!kids.has(n)) fail(`양식 부품에 필요한 내용이 없습니다(${n})`);
  }
}

// SVG 그림은 글자 파일이라 외부 주소·스크립트를 담을 수 있다. 그런 그림은 보고서에 싣지 않는다(표준 DOCTYPE 은 그대로 둔다)
function checkSvg(svg, part) {
  const doctype = /<!DOCTYPE[^>]*>/i.exec(svg)?.[0];
  if ((doctype && !/^<!DOCTYPE\s+svg\s+PUBLIC\s+"[^"]*"\s+"http:\/\/www\.w3\.org\/[^"]*"\s*>$/i.test(doctype)) || /<!ENTITY|<script\b|<foreignObject\b|\bhref\s*=\s*["'](?!#|data:)/i.test(svg)) {
    fail(`외부 연결이나 스크립트가 든 SVG 그림은 쓸 수 없습니다: ${path.posix.basename(part)}`);
  }
}

function checkTheme(xml) {
  requireRoot(xml, 'a:theme', ['a:themeElements']);
  const kids = new Set(childrenOf(xml, 'a:themeElements').map((c) => c.name));
  for (const n of ['a:clrScheme', 'a:fontScheme', 'a:fmtScheme']) if (!kids.has(n)) fail(`테마에 필요한 내용이 없습니다(${n})`);
}

/**
 * .pptx 내용으로 틀을 만든다. 믿을 수 없는 파일로 보고 읽는다:
 * 압축을 푼 크기 상한, DTD 거부, XML 형식 검사, 외부 연결 거부, 그림·테마·레이아웃 외의 부품(매크로·OLE 등) 거부. 슬라이드·문서 속성(민감도 표시 포함)·미리 보기는 가져오지 않는다.
 */
export function parseTemplate(buf) {
  try {
    return parseTemplateInner(buf);
  } catch (err) {
    if (err instanceof TemplateError) throw err;
    throw new TemplateError('PPTX 파일이 아니거나 손상되어 읽을 수 없습니다');
  }
}

function parseTemplateInner(buf) {
  if (buf.length > LIMITS.file) fail('양식 파일은 50MB 까지 등록할 수 있습니다');
  const entries = listZip(buf);
  if (entries.length > LIMITS.entries) fail('양식 파일의 부품이 너무 많습니다');
  const byName = new Map(entries.filter((e) => !e.dir).map((e) => [e.name, e]));
  let total = 0;
  const read = (name, maxSize) => {
    const e = byName.get(name);
    if (!e) fail(`양식에 필요한 부품이 없습니다: ${name}`);
    total += e.size;
    if (total > LIMITS.total) fail('양식 파일의 내용이 너무 큽니다');
    return readEntry(buf, e, { maxSize });
  };
  const texts = new Map();
  const text = (name) => {
    if (texts.has(name)) return texts.get(name);
    let xml = read(name, LIMITS.xmlPart).toString('utf8');
    if (xml.charCodeAt(0) === 0xfeff) xml = xml.slice(1);
    // UTF-8 이 아니라고 적힌 부품은 글자가 깨진 채 보고서에 들어가게 된다
    const declared = /^\s*<\?xml[^?]{0,200}encoding\s*=\s*["']([^"']{1,40})/i.exec(xml)?.[1];
    if (declared && !/^utf-?8$/i.test(declared)) fail('UTF-8 이 아닌 XML 은 쓸 수 없습니다. PowerPoint 에서 다시 저장한 뒤 등록하세요');
    checkXml(xml);
    texts.set(name, xml);
    return xml;
  };
  // 부품의 연결 목록. 한 번만 읽는다
  const relsCache = new Map();
  const relsOf = (part) => {
    if (relsCache.has(part)) return relsCache.get(part);
    const name = relsNameOf(part);
    const out = [];
    if (byName.has(name)) {
      const ids = new Set();
      requireRoot(text(name), 'Relationships');
      for (const t of xmlTags(text(name))) {
        if (t.name !== 'Relationship' || t.closing) continue;
        if (out.length >= LIMITS.rels) fail('양식 부품의 연결이 너무 많습니다');
        const id = attr(t, 'Id') ?? '';
        const target = attr(t, 'Target') ?? '';
        const type = attr(t, 'Type') ?? '';
        if (!RELS_ID.test(id) || ids.has(id) || !target || !type) fail('양식의 연결 정보가 올바르지 않습니다');
        ids.add(id);
        const external = attr(t, 'TargetMode') === 'External';
        out.push({ id, type, target, external, part: external ? '' : resolveTarget(part, target) });
      }
    }
    relsCache.set(part, out);
    return out;
  };

  // 프레젠테이션: 크기·마스터·슬라이드 순서
  const pkgRels = [];
  for (const t of xmlTags(text('_rels/.rels'))) {
    if (t.name === 'Relationship' && !t.closing) pkgRels.push({ type: attr(t, 'Type'), target: (attr(t, 'Target') ?? '').replace(/^\//, '') });
  }
  const presPart = pkgRels.find((r) => r.type === REL.officeDocument)?.target;
  if (!presPart || !/^ppt\/[^/]+\.xml$/.test(presPart)) fail('PowerPoint 파일이 아닙니다. PowerPoint 에서 일반 .pptx 형식으로 저장한 파일을 쓰세요');
  const pres = text(presPart);
  requireRoot(pres, 'p:presentation');
  const presKids = childrenOf(pres, 'p:presentation');
  const presChild = (name) => presKids.find((c) => c.name === name);
  const presRels = relsOf(presPart);
  const relById = new Map(presRels.map((r) => [r.id, r]));
  const sldSz = presChild('p:sldSz')?.tag;
  const cx = validSize(sldSz && attr(sldSz, 'cx')) ? Number(attr(sldSz, 'cx')) : 0;
  const cy = validSize(sldSz && attr(sldSz, 'cy')) ? Number(attr(sldSz, 'cy')) : 0;
  if (cx < 914400 || cy < 914400) fail('슬라이드 크기를 읽을 수 없습니다');
  const sizeType = attr(sldSz, 'type') ?? '';
  const notesTag = presChild('p:notesSz')?.tag;
  const masterTags = childrenOf(presChild('p:sldMasterIdLst')?.xml ?? '', 'p:sldMasterIdLst').filter((c) => c.name === 'p:sldMasterId');
  if (!masterTags.length || masterTags.length > LIMITS.masters) fail('슬라이드 마스터를 찾을 수 없습니다');
  const usedIds = new Set();
  const claimId = (id) => {
    if (!validId(id) || usedIds.has(id)) fail('양식의 마스터·레이아웃 번호가 올바르지 않습니다');
    usedIds.add(id);
  };
  const masterList = masterTags.map((c) => {
    const rel = relById.get(attr(c.tag, 'r:id') ?? '');
    if (!rel || rel.type !== REL.slideMaster) fail('슬라이드 마스터를 찾을 수 없습니다');
    return { id: attr(c.tag, 'id'), part: rel.part };
  });
  const slideTags = childrenOf(presChild('p:sldIdLst')?.xml ?? '', 'p:sldIdLst').filter((c) => c.name === 'p:sldId');
  // 쓰는 슬라이드는 첫째·둘째·마지막뿐이다
  const slidePart = (index) => {
    const rel = relById.get(attr(slideTags[index].tag, 'r:id') ?? '');
    if (!rel || rel.type !== REL.slide) fail('슬라이드를 찾을 수 없습니다');
    return rel.part;
  };

  // 표지·본문·맺음 레이아웃
  const layoutOfSlide = (slide) => {
    requireRoot(text(slide), 'p:sld');
    const layout = relsOf(slide).find((r) => r.type === REL.slideLayout)?.part;
    if (!layout) fail('슬라이드의 레이아웃을 찾을 수 없습니다');
    return layout;
  };
  const masterOfLayout = (layout) => relsOf(layout).find((r) => r.type === REL.slideMaster)?.part;
  let cover;
  let body;
  let closing = null;
  let coverColor = '';
  let closingColor = '';
  if (slideTags.length) {
    const first = slidePart(0);
    const last = slidePart(slideTags.length - 1);
    cover = layoutOfSlide(first);
    body = slideTags.length > 1 ? layoutOfSlide(slidePart(1)) : cover;
    coverColor = firstRunColor(text(first));
    if (slideTags.length >= 3) {
      const lastLayout = layoutOfSlide(last);
      if (lastLayout !== body) {
        closing = lastLayout;
        closingColor = firstRunColor(text(last));
      }
    }
  } else {
    // 슬라이드가 없는 양식(.potx 등): 레이아웃 종류로 고른다
    const all = masterList.flatMap((m) => relsOf(m.part).filter((r) => r.type === REL.slideLayout).map((r) => r.part));
    if (!all.length) fail('레이아웃을 찾을 수 없습니다');
    const typed = (...types) => all.find((p) => types.includes(attr(rootOf(text(p)) ?? { raw: '', name: '', closing: false, self: false }, 'type')));
    cover = typed('title') ?? all[0];
    body = typed('titleOnly', 'obj', 'blank') ?? all[1] ?? all[0];
  }
  const layouts = { cover, body, closing };
  const usedLayouts = new Set(Object.values(layouts).filter(Boolean));

  // 마스터는 쓰는 레이아웃만 남긴다 (쓰지 않는 레이아웃에 남은 글자·그림을 보고서에 싣지 않는다)
  const usedMasters = new Set();
  const listedMasters = new Set(masterList.map((m) => m.part));
  for (const layout of usedLayouts) {
    const m = masterOfLayout(layout);
    if (!m || !listedMasters.has(m)) fail('레이아웃의 마스터를 찾을 수 없습니다');
    usedMasters.add(m);
    const rel = relsOf(m).find((r) => r.type === REL.slideLayout && r.part === layout);
    const listed = childrenOf(childrenOf(text(m), 'p:sldMaster').find((c) => c.name === 'p:sldLayoutIdLst')?.xml ?? '', 'p:sldLayoutIdLst');
    if (!rel || !listed.some((c) => attr(c.tag, 'r:id') === rel.id)) fail('마스터의 레이아웃 목록이 올바르지 않습니다');
  }
  const masters = masterList.filter((m) => usedMasters.has(m.part));
  for (const m of masters) claimId(m.id);

  const parts = [];
  const types = Object.create(null);
  const imageDefaults = Object.create(null);
  const seen = new Set();
  const lowerNames = new Set();
  const queue = [];
  const enqueue = (part) => {
    if (seen.has(part)) return;
    seen.add(part);
    queue.push(part);
  };
  const typeOfRel = new Map([[REL.slideMaster, TYPE.master], [REL.slideLayout, TYPE.layout], [REL.theme, TYPE.theme], [REL.themeOverride, TYPE.themeOverride], [REL.tags, TYPE.tags]]);
  const setType = (part, type) => {
    if (types[part] && types[part] !== type) fail(`양식의 부품 종류가 서로 다릅니다: ${part}`);
    types[part] = type;
  };
  for (const m of usedMasters) {
    setType(m, TYPE.master);
    enqueue(m);
  }
  for (const l of usedLayouts) {
    setType(l, TYPE.layout);
    enqueue(l);
  }
  const presTheme = presRels.find((r) => r.type === REL.theme && !r.external);
  if (presTheme) {
    setType(presTheme.part, TYPE.theme);
    enqueue(presTheme.part);
  }
  // 대기열을 앞에서부터 읽는다(같은 부품을 가리키는 연결이 아주 많아도 한 번씩만 처리한다)
  for (let at = 0; at < queue.length; at += 1) {
    const part = queue[at];
    if (checkEntryName(part) || checkEntryName(relsNameOf(part)) || !part.startsWith('ppt/') || part.length > LIMITS.nameLength || RESERVED_PART.test(part)) fail(`양식의 부품 경로가 올바르지 않습니다: ${part}`);
    const lower = part.toLowerCase();
    if (lowerNames.has(lower)) fail(`양식에 대소문자만 다른 부품이 있습니다: ${part}`);
    lowerNames.add(lower);
    const isMaster = usedMasters.has(part);
    const isXml = /\.xml$/i.test(part);
    const allRels = isXml ? relsOf(part) : [];
    const rels = isMaster ? allRels.filter((r) => r.type !== REL.slideLayout || usedLayouts.has(r.part)) : allRels;
    for (const r of rels) {
      if (r.external) fail('외부 파일이나 웹 주소로 연결된 내용이 든 양식은 쓸 수 없습니다. PowerPoint 에서 연결을 없애고 다시 저장한 뒤 등록하세요');
      if (!ALLOWED_RELS.has(r.type)) fail(`양식에 쓸 수 없는 내용이 들어 있습니다(${r.type.split('/').pop()}). 그림·테마·레이아웃만 쓸 수 있습니다`);
      if (typeOfRel.has(r.type)) setType(r.part, typeOfRel.get(r.type));
      enqueue(r.part);
    }
    if (isXml) {
      let xml = text(part);
      if (isMaster) {
        requireRoot(xml, 'p:sldMaster', ['p:cSld', 'p:clrMap']);
        if (rels.filter((r) => r.type === REL.theme).length !== 1) fail('마스터의 테마를 찾을 수 없습니다');
        // 안 쓰는 레이아웃은 목록에서 빼고, 남는 레이아웃의 번호를 확인한다
        const keepIds = new Set(rels.filter((r) => r.type === REL.slideLayout).map((r) => r.id));
        xml = dropElements(xml, (t) => {
          if (t.name !== 'p:sldLayoutId') return false;
          if (!keepIds.has(attr(t, 'r:id') ?? '')) return true;
          claimId(attr(t, 'id'));
          return false;
        });
      } else if (types[part] === TYPE.layout) {
        requireRoot(xml, 'p:sldLayout', ['p:cSld']);
        if (!usedLayouts.has(part)) fail(`양식의 부품이 올바르지 않습니다: ${part}`);
      } else if (types[part] === TYPE.theme) {
        checkTheme(xml);
        xml = cleanTheme(xml);
      } else if (types[part] === TYPE.themeOverride) {
        requireRoot(xml, 'a:themeOverride');
      } else if (types[part] === TYPE.tags) {
        requireRoot(xml, 'p:tagLst');
      } else {
        fail(`양식의 부품 종류를 알 수 없습니다: ${part}`);
      }
      parts.push({ name: part, data: Buffer.from(xml, 'utf8') });
      if (rels.length) parts.push({ name: relsNameOf(part), data: Buffer.from(relsXml(rels), 'utf8') });
    } else {
      const ext = path.posix.extname(part).slice(1).toLowerCase();
      if (!Object.hasOwn(IMAGE_TYPES, ext)) fail(`양식에 쓸 수 없는 파일이 들어 있습니다: ${path.posix.basename(part)}`);
      imageDefaults[ext] = IMAGE_TYPES[ext];
      const data = read(part, LIMITS.mediaPart);
      if (ext === 'svg') checkSvg(data.toString('utf8'), part);
      parts.push({ name: part, data, store: true }); // 그림은 이미 압축돼 있어 다시 압축하지 않는다
    }
  }

  // 기본 글자 모양: 새 프레젠테이션에 그대로 넣어도 되는 것만 쓴다(접두어가 선언돼 있어야 한다)
  let defaultTextStyle = presChild('p:defaultTextStyle')?.xml ?? '';
  try {
    if (defaultTextStyle) checkXml(`<p:presentation ${NS}>${defaultTextStyle}</p:presentation>`);
  } catch {
    defaultTextStyle = '';
  }
  const bodyMaster = text(masterOfLayout(body));
  return {
    source: 'template',
    cx,
    cy,
    sizeType: SIZE_TYPES.has(sizeType) ? sizeType : '',
    notesCx: validSize(notesTag && attr(notesTag, 'cx')) ? Number(attr(notesTag, 'cx')) : 6858000,
    notesCy: validSize(notesTag && attr(notesTag, 'cy')) ? Number(attr(notesTag, 'cy')) : 9144000,
    defaultTextStyle: defaultTextStyle || DEFAULT_TEXT_STYLE,
    masters,
    presTheme: presTheme?.part ?? '',
    layouts,
    parts,
    types: { ...types },
    imageDefaults: { ...imageDefaults },
    area: detectArea([bodyMaster, text(body)], cx, cy),
    coverColor: coverColor || '008CD6',
    closingColor: closingColor || 'tx1',
  };
}

// ───────── 정리본에 쓰는 부품 ─────────
const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const GROUP_HEAD = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';
const DEFAULT_TEXT_STYLE = '<p:defaultTextStyle><a:defPPr><a:defRPr lang="ko-KR"/></a:defPPr><a:lvl1pPr marL="0" algn="l" defTabSz="914400" rtl="0" eaLnBrk="1" latinLnBrk="0" hangingPunct="1"><a:defRPr sz="1800" kern="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/></a:defRPr></a:lvl1pPr></p:defaultTextStyle>';
const emu = (pt) => Math.round(pt * EMU);

// ───────── 파일 경로·읽기 ─────────
// 경로 검사. 네트워크 경로는 열지 않는다(열기만 해도 이 PC 의 계정 정보가 그 서버로 전달될 수 있다)
export function cleanTemplatePath(input) {
  const raw = (typeof input === 'string' ? input : '').trim().replace(/^["']+|["']+$/g, '').trim();
  if (!raw) fail('양식 파일의 경로를 입력하세요');
  if (raw.length > 1024 || /[\u0000-\u001f]/.test(raw)) fail('경로가 올바르지 않습니다');
  if (/^[\\/]{2}/.test(raw)) fail('네트워크 경로의 파일은 열지 않습니다. 이 PC 로 복사한 뒤 그 경로를 입력하세요');
  if (!path.isAbsolute(raw)) fail('드라이브부터 쓴 전체 경로를 입력하세요');
  if (process.platform === 'win32' && raw.slice(2).includes(':')) fail('경로가 올바르지 않습니다');
  if (!/\.(pptx|potx)$/i.test(raw)) fail('.pptx 또는 .potx 파일만 등록할 수 있습니다');
  return path.normalize(raw);
}

// 파일이 그대로면 다시 분석하지 않는다(화면을 열 때와 PPTX 를 받을 때마다 큰 양식을 다시 읽지 않게. 읽을 수 없다는 결과도 기억한다)
const frameCache = new Map();
export function readTemplateFile(file) {
  let st;
  try {
    st = fs.statSync(file);
  } catch {
    return null;
  }
  let hit = frameCache.get(file);
  if (!hit || hit.mtimeMs !== st.mtimeMs || hit.size !== st.size) {
    hit = { mtimeMs: st.mtimeMs, size: st.size, frame: null, error: null };
    try {
      hit.frame = parseTemplate(fs.readFileSync(file));
    } catch (err) {
      hit.error = err;
    }
    frameCache.set(file, hit);
  }
  if (hit.error) throw hit.error;
  return hit.frame;
}

// 틀을 깨끗한 양식 파일(.pptx)로 다시 쓴다: 마스터·레이아웃·테마·그림과, 어느 레이아웃이 표지·본문·맺음인지와 그 글자색을 알려 주는 빈 슬라이드만 담는다.
// 원래 슬라이드의 내용·문서 속성(민감도 표시 포함)·미리 보기는 들어가지 않으며, 다시 읽으면(parseTemplate) 같은 틀이 된다.
export function exportTemplate(frame, { now = Date.now() } = {}) {
  const color = (c) => (/^[0-9A-F]{6}$/.test(c) ? `<a:srgbClr val="${c}"/>` : `<a:schemeClr val="${c}"/>`);
  const slide = (text, c) => `${XML_HEAD}<p:sld ${NS}><p:cSld><p:spTree>${GROUP_HEAD}<p:sp><p:nvSpPr><p:cNvPr id="2" name="${text}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>`
    + `<p:spPr><a:xfrm><a:off x="${emu(30)}" y="${emu(240)}"/><a:ext cx="${emu(300)}" cy="${emu(40)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>`
    + `<p:txBody><a:bodyPr wrap="square"/><a:lstStyle/><a:p><a:r><a:rPr lang="ko-KR" sz="2000" dirty="0"><a:solidFill>${color(c)}</a:solidFill></a:rPr><a:t>${xmlEsc(text)}</a:t></a:r></a:p></p:txBody></p:sp>`
    + '</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>';
  const slides = [
    { xml: slide('표지', frame.coverColor), layout: 'cover' },
    { xml: slide('본문', 'tx1'), layout: 'body' },
    ...(frame.layouts.closing ? [{ xml: slide('맺음', frame.closingColor), layout: 'closing' }] : []),
  ];
  return packagePptx(frame, slides, { title: '보고서 양식', now });
}