// 취약점 선별
// - 악용 확인: CISA KEV 신규 등재분 (NVD 의 CVSS·참고 링크, EPSS 를 덧붙임)
// - 신규 고위험: 수집 창 안에 공개된 CVSS 기준 이상 CVE. 같은 공지·저장소의 CVE 는 한 묶음으로 보고,
//   관심 제품·KISA 권고·뉴스 보도·SSVC·EPSS 로 가점, 오래된 번호·워드프레스 플러그인·가정용 공유기 등은 감점한다.
import { cleanText, findCveIds, truncate, uniq } from './util.mjs';
import { CNA_VENDOR, COORDINATOR_CNAS, CWE_KO, HOME_DEVICE_VENDORS, VENDOR_ALIAS, VULN_PHRASES_KO, translateVulnName } from './vocab.mjs';

const NVD_DETAIL = 'https://nvd.nist.gov/vuln/detail/';

/** 표에 직접 적은 값만('Constructor' 라는 회사가 객체의 기본 속성 constructor 로 읽히지 않게) */
const lookUp = (table, key) => (Object.hasOwn(table, key) ? table[key] : '');

export function nvdUrl(id) {
  return `${NVD_DETAIL}${id}`;
}

/** CVSS 벡터 → {av, pr, ui, c, i, a} (v3·v4 모두) */
export function parseVector(vector) {
  const out = {};
  for (const part of String(vector ?? '').split('/')) {
    const [k, v] = part.split(':');
    if (k && v) out[k] = v;
  }
  return {
    av: out.AV, pr: out.PR, ui: out.UI,
    c: out.C ?? out.VC, i: out.I ?? out.VI, a: out.A ?? out.VA,
  };
}

export function isRemoteNoAuth(vector) {
  const v = parseVector(vector);
  return v.av === 'N' && v.pr === 'N';
}

/** 벡터·SSVC 로 만든 한 줄 영향 설명 */
export function impactText({ vector, ssvc, fallback = '' } = {}) {
  const v = parseVector(vector);
  const where = { N: '원격에서', A: '인접 네트워크에서', L: '로컬에서', P: '물리적 접근으로' }[v.av];
  const who = { N: '인증 없이', L: '낮은 권한으로', H: '관리자 권한으로' }[v.pr];
  const ui = v.ui === 'N' ? '사용자 개입 없이' : v.ui ? '사용자 동작이 필요하며' : '';
  const highs = ['c', 'i', 'a'].filter((k) => v[k] === 'H');
  let result = '';
  if (ssvc?.technicalImpact === 'total' || highs.length === 3) result = '시스템 장악 우려';
  else if (v.c === 'H' && v.i === 'H') result = '정보 탈취·변조 우려';
  else if (v.c === 'H') result = '중요 정보 노출 우려';
  else if (v.i === 'H') result = '데이터 변조 우려';
  else if (v.a === 'H') result = '서비스 마비 우려';
  const how = [where, who, ui].filter(Boolean).join(' ');
  const tail = ssvc?.automatable === 'yes' ? ' (자동화 공격 가능)' : '';
  if (!how && !result) return fallback;
  return `${how ? `${how} 공격 가능` : '공격 조건 확인 필요'}${result ? ` — ${result}` : ''}${tail}`;
}

function firstMatchKo(text) {
  for (const [re, ko] of VULN_PHRASES_KO) {
    if (/^(복수|취약점|세부 미공개)$/.test(ko)) continue;
    if (new RegExp(re.source, 'i').test(text)) return ko;
  }
  return '';
}

/** 취약점 유형(한국어): CWE 표 → 설명의 영어 표현 순서로 찾는다. */
export function vulnTypeKo({ cwes = [], description = '' } = {}) {
  for (const c of cwes) if (CWE_KO[c]) return CWE_KO[c];
  return firstMatchKo(description);
}

// 제품 이름 뒤에 올 수 있는 이음말: 'X 1.2 before 1.3', 'X is a ...', 'X (VCO) on-prem has ...'
const WORD = '[A-Z0-9][\\w.+/-]*';
const NEXT_WORD = `(?: (?:${WORD}|\\([A-Z0-9]{2,10}\\)|for|of))`;
const PRODUCT_PATTERNS = [
  new RegExp(`(?:discovered|found|identified|determined) in (${WORD}${NEXT_WORD}{0,4}?)(?= affecting| versions?\\b| up to| before| through| prior| \\d|,|\\.|$)`),
  new RegExp(`vulnerability in (?:the )?(${WORD}${NEXT_WORD}{0,4}?)(?: [a-z][\\w-]*)? (?:allows|could|may|before|through|from|versions?|\\d)`),
  new RegExp(`on affected (${WORD}(?: ${WORD}){0,4})`),
  new RegExp(`^(?:The )?([A-Za-z0-9][\\w.+/-]*${NEXT_WORD}{0,5}?)(?: \\([^)]{1,20}\\))? (?:(?:is an?|is affected|are affected|has|contains|before|through|prior|versions?|from|allows|in versions|on-prem)\\b|\\d)`),
  new RegExp(`\\bin (?:the )?([A-Z]${'[\\w.+/-]*'}${NEXT_WORD}{0,5}?) (?:allows|could|may|via|when|before|through|versions?)\\b`),
];

// 뉴스 보도 여부를 볼 때 흔해서 쓰면 안 되는 제품 낱말
const COMMON_PRODUCT_WORDS = new Set(
  ('server client edition manager management service services windows microsoft google apple cloud enterprise ' +
    'gateway portal plugin firmware router system systems software platform console agent center studio office ' +
    'network networks security access admin azure linux android chrome version versions orchestrator application ' +
    'applications library framework module driver kernel engine control controller ' +
    // 2026-12-22 실제 이름 700여 개를 뉴스 45일치와 맞춰 보고 더한 말(제품과 무관한 기사에 걸리던 것)과 그 비슷한 말
    'advanced agents analytics appliance assistant authentication automation autonomous backup booking browser browsers build builder business ' +
    'calendar camera campaign central china classic client clients cluster collaboration college commerce community compliance ' +
    'component connect contact container containers cookie create database deploy desktop developer development device devices ' +
    'directory email endpoint enterprise environment exposure extension extensions external files financial firewall forms ' +
    'foundation global identity integration intelligence international internet javascript logging managed master media ' +
    'migration mobile model models monitor monitoring online operator package packages payment policy premium print printer ' +
    'product products professional project projects provider proxy python quick remote replication report reports repository ' +
    'resource response rocket runtime scale script search secrets secure simple smart social source standard station storage ' +
    'suite support switch token tokens toolkit tools travel trusted tunnel users video virtual virtualization website wireless ' +
    'wordpress workflow workspace ' +
    // 보안 뉴스에 늘 나오는 말, 여러 기사에 두루 나오는 운영체제·기기·실행 환경
    'attack attacks breach crypto defender defense detection exploit exploits hacker incident malware patch phishing protection ransomware ' +
    'scanner threat threats vulnerability wallet wallets iphone ipados macos tvos visionos watchos safari outlook node.js ' +
    // 제품 이름에 든 보통 낱말
    'adaptive audio block board calculation church clone coder collect compiler conversational defect delivery dispatcher extreme flight ' +
    'front frontend gaming generic hospitality icons integrated interceptor macros marketing panel photo portfolio preview process profiles ' +
    'property reference regular reviews roster scrutiny serverless spring steam subsystem teams tedious toolbox traffic transaction transfer ' +
    'ultra vertex widget zones').split(' '),
);

/**
 * 뉴스 제목에서 찾을 제품 이름: 제조사 이름과 흔한 말을 뺀 다섯 글자 이상의 낱말. 'for …' 뒤는 그 제품이 도는 환경이라 뺀다
 * ('Sitejet Builder for cPanel' 의 cPanel). 제품 이름이 제조사 이름과 같으면(vBulletin·Webmin) 그 이름을 통째로.
 * 제품을 모르면(제조사 이름만 앎) 찾지 않는다 — 그 회사가 나온 기사 모두가 걸린다
 */
export function productTokens(product, vendor) {
  const name = String(product || '').trim();
  const useful = (w) => w.length >= 5 && !COMMON_PRODUCT_WORDS.has(w.toLowerCase());
  if (name && squash(name) === squash(vendor)) return useful(name) ? [name] : [];
  const vendorWords = new Set(wordsOf(vendor));
  return uniq(name.split(/\s+for\s+/i)[0].split(/[\s/(),;]+/)).filter((w) => useful(w) && !wordsOf(w).every((x) => vendorWords.has(x)));
}

/** 뉴스 글에 그 제품 이름이 낱말로 나오는가('China-nexus' 의 nexus 처럼 다른 말에 이어진 것은 아님) */
function inNews(newsText, name) {
  return new RegExp(`(^|[^A-Za-z0-9-])${escapeRe(name)}([^A-Za-z0-9]|$)`, 'i').test(newsText);
}

// 문장 첫머리라 대문자로 시작할 뿐 제품이 아닌 낱말
const NOT_PRODUCT = /^(A|An|The|This|In|It|There|All|Any|Some|Multiple|When|If|Due|On|For|By|Under)$/;

/** 설명에서 제품 이름을 찾는다(없으면 빈 문자열). */
export function productFromDescription(desc) {
  const d = String(desc ?? '').trim();
  if (!d || /^no description/i.test(d)) return '';
  for (const re of PRODUCT_PATTERNS) {
    const m = d.match(re);
    // 'In Eclipse Ditto versions …' 의 In 은 떼고, 'VMware Directory Service. Affected' 처럼 다음 문장까지 이어진 것은 앞 문장만
    // ('WebFactory Ltd. Login Lockdown' 의 Ltd. 는 문장 끝이 아님)
    const name = (m?.[1] ?? '').split(/(?<!\b(?:Ltd|Inc|Co|Corp|No|St|Dr|Mr|Jr|vs))\.\s/)[0].replace(/^In (?=[A-Z0-9])/, '').trim();
    if (name.length >= 2 && name.length <= 60 && !NOT_PRODUCT.test(name)) return name;
  }
  return '';
}

// ------------------------------------------------------------------ 이름: NVD 의 CPE → 설명 → CVE.org 의 제조사 기록

// 제조사 기록에 이름 대신 적혀 있는 말
const NO_NAME = /^(n\/?a|none|null|unknown|undefined|unspecified|tbc|tbd|various|multiple|[-*.]+)$/i;
// 회사 이름 끝에 붙는 말(법인 꼴·일반어): 이름을 짧게 하려고 뗀다('Apache Software Foundation' → 'Apache')
const VENDOR_TAIL = /[\s,]+(?:incorporated|inc|corporation|corp|company|co|limited|ltd|llc|gmbh|ag|se|s\.?p\.?a|s\.?r\.?l|s\.?a|b\.?v|a\.?ş|oy|ab|pbc|plc|pty|foundation|software|technologies|technology|project|(?:development )?team|group)\.?$/i;
// 제조사·제품 이름이 같은 것을 가리키는지 볼 때 세지 않는 말
const NAME_COMMON = new Set('software system systems network networks security technology technologies international solutions digital media data cloud open web wp the and for of'.split(' '));
// 회사 꼴을 떼고 이 말만 남으면 어느 회사인지 알 수 없다 → 떼지 않은 이름을 쓴다('Software AG'·'Cloud Software Group'·'Document Foundation')
const GENERIC_VENDOR = new Set([...NAME_COMMON, ...'document free general national global information internet online mobile smart advanced applied computer electronic electronics energy research'.split(' ')]);
/** 이름으로 쓰는 최대 글자 수(제목에 취약점 유형까지 들어가게) */
const NAME_MAX = 44;

const wordsOf = (s) => String(s ?? '').normalize('NFKC').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const squash = (s) => wordsOf(s).join('');

/** 제조사 기록의 회사 이름 → 짧은 이름('SAP_SE' → 'SAP', 'Progress Software Corporation' → 'Progress'). 주소 꼴·빈 말은 '' */
export function cleanVendor(raw) {
  let v = String(raw ?? '').normalize('NFKC').replace(/_/g, ' ').replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
  if (!v || NO_NAME.test(v) || /^[\w-]+(\.[\w-]+)*\.(com|net|org|io|dev|app|info|eu|de|nl|kr|jp|cn|tw)$/i.test(v)) return '';
  v = v.replace(/^the\s+/i, '');
  const whole = v;
  if (lookUp(VENDOR_ALIAS, v.toLowerCase())) return lookUp(VENDOR_ALIAS, v.toLowerCase());
  for (let before = ''; before !== v; ) {
    before = v;
    v = v.replace(VENDOR_TAIL, '').trim() || before;
  }
  if (GENERIC_VENDOR.has(v.toLowerCase())) return whole.replace(/,\s*(?:inc|ltd|llc|corp)\.?$/i, '');
  return lookUp(VENDOR_ALIAS, v.toLowerCase()) || v;
}

/** 제조사 기록의 제품 이름 → 짧은 이름: 뒤에 붙은 버전과(길면) 홍보 문구를 뗀다('FireBox – WooCommerce Popup Builder, …' → 'FireBox') */
export function cleanProduct(raw) {
  let p = String(raw ?? '').replace(/[™®©]/g, '').normalize('NFKC').replace(/\s+/g, ' ').trim();
  if (!p || NO_NAME.test(p)) return '';
  if (p.length > NAME_MAX) p = p.split(/\s[–—|]\s|\s?:\s|\s-\s(?=\S+ \S+ )/)[0].trim();
  if (p.length > NAME_MAX) p = p.replace(/\s*\([^)]*\)/g, '').trim();
  const noVersion = (s) => s.replace(/\s+(?:version\s+|v)?\d+(?:\.\d+)+\S*$/i, '').trim();
  let name = noVersion(p);
  // 버전이 괄호 안에 있었으면('MQTT Transmission 3.4.x (Ignition 7.9)') 열린 채 남은 괄호도 뗀다
  if (openParen(name)) name = noVersion(name.slice(0, name.lastIndexOf('(')).trim());
  return name || p;
}

/** 닫히지 않은 괄호가 있는가 */
const openParen = (s) => s.split('(').length > s.split(')').length;

/** 회사 이름과 제품 이름 잇기: 제품에 회사 이름이 이미 있거나(also: 같은 회사의 다른 표기) 회사 이름이 너무 길면 제품만 */
function joinName(vendor, product, also = '') {
  const pw = wordsOf(product);
  // 'HCLSoftware' + 'HCL Commerce' 처럼 앞부분만 같아도 이미 있는 것으로 본다
  const inProduct = (v) =>
    wordsOf(v).some((w) => w.length >= 2 && !NAME_COMMON.has(w) && (pw.some((p) => p === w || (p.length >= 3 && w.startsWith(p))) || (w.length >= 4 && squash(product).includes(w))));
  if (!vendor || inProduct(vendor) || inProduct(also)) return product;
  return vendor.length > 26 ? product : `${vendor} ${product}`;
}

/** 설명에서 뽑은 이름과 제조사 기록의 제품이 같은 것을 가리키는가(함수·화면 이름을 제품으로 잘못 뽑은 것을 거른다) */
function sameProduct(desc, vendor, product) {
  const vw = new Set(wordsOf(vendor));
  const pw = wordsOf(product);
  const own = pw.filter((w) => !vw.has(w) && !NAME_COMMON.has(w));
  const core = own.length ? own : pw; // 'hestiacp / hestiacp' 처럼 제품이 회사 이름과 같으면 그 이름으로
  const dw = wordsOf(desc);
  if (dw.some((w) => core.includes(w))) return true;
  // 'NebulaGraph' ↔ 'nebula', 'Versity Gateway' ↔ 'versitygw' 처럼 앞부분이 같은 말
  const near = (a, b) => a.length >= 4 && b.length >= 4 && (a.startsWith(b) || b.startsWith(a));
  if (dw.some((w) => !NAME_COMMON.has(w) && core.some((p) => near(w, p)))) return true;
  const a = dw.filter((w) => !vw.has(w)).join('');
  const b = core.join('');
  return a.length >= 4 && b.length >= 4 && (a.includes(b) || b.includes(a));
}

/**
 * CVE 하나의 이름 → { vendor, product, label }. 모르면 label 이 제조사 이름이나 ''.
 * 1) NVD 의 CPE  2) 설명에서 뽑은 이름  3) CVE.org 의 제조사 기록(names). 브리핑 당일의 새 CVE 는 CPE 가 거의 없고, 설명에서는
 * 이름을 못 찾거나('An OS command injection … allows') 함수·화면 이름을 뽑을 때가 있어, 제조사 기록과 같은 것을 가리킬 때만
 * 설명 쪽을 쓴다. 마이크로소프트는 기록의 제품이 'Windows 10 Version 1607' 같은 플랫폼이라 설명 쪽이 정확하다.
 * @param {object} row parseNvdCve 결과
 * @param {{vendor:string, product:string}[]} names CVE.org 의 제품 이름들(없으면 [])
 */
export function nameOf(row, names = []) {
  const cna = String(row.cna || '').toLowerCase();
  const coordinator = COORDINATOR_CNAS.has(cna);
  const mapped = coordinator ? '' : lookUp(CNA_VENDOR, cna);
  if (row.cpe?.vendor) {
    const vendor = titleCase(row.cpe.vendor);
    const product = row.cpe.product ? titleCase(row.cpe.product) : productFromDescription(row.description);
    return { vendor, product, label: product && !hasWord(product, vendor) ? `${vendor} ${product}` : product || vendor };
  }
  const desc = row.cpe?.product ? titleCase(row.cpe.product) : productFromDescription(row.description);
  const rec = names.map((n) => ({ vendor: cleanVendor(n.vendor), product: cleanProduct(n.product) })).find((n) => n.product);
  if (!rec) return { vendor: mapped, product: desc, label: desc && mapped && !hasWord(desc, mapped) ? `${mapped} ${desc}` : desc || mapped };
  // 표의 이름과 첫 낱말이 같으면 표의 이름(Arista ← Arista Networks), 다르면 기록(시스코가 번호를 준 Splunk 취약점)
  const vendor = rec.vendor && !(mapped && wordsOf(mapped)[0] === wordsOf(rec.vendor)[0]) ? rec.vendor : mapped || rec.vendor;
  if (prefersDescription({ cna, desc, vendor, product: rec.product, known: [rec.vendor, mapped] })) {
    const tidy = desc.replace(/\s+v?\d+(?:\.\d+)+$/i, '').replace(/^(\S+) \1(?= |$)/, '$1');
    // 조정 기관(GitHub·VulnCheck 등)의 기록은 회사 칸이 저장소 주인 이름이라 붙이지 않는다
    return { vendor, product: tidy, label: cutName(coordinator ? tidy : joinName(vendor, tidy, mapped)) };
  }
  // 'Google Chrome' + 'Chrome', 'Node.js' + 'node', 'Linux kernel' + 'Linux' 는 부르는 이름만으로 충분
  const known = vendor === mapped || Object.values(VENDOR_ALIAS).includes(vendor);
  const enough = known && wordsOf(rec.product).every((w) => wordsOf(vendor).includes(w));
  return { vendor, product: rec.product, label: cutName(enough ? vendor : joinName(vendor, rec.product, mapped)) };
}

/** 설명에서 뽑은 이름을 쓸지(아니면 제조사 기록의 제품) */
function prefersDescription({ cna, desc, vendor, product, known }) {
  if (!desc) return false;
  if (squash(desc) === squash(product)) return true;
  const vendorWords = new Set([vendor, ...known].flatMap(wordsOf));
  const own = wordsOf(desc).filter((w) => !vendorWords.has(w)).join(''); // 회사 이름을 뺀 나머지
  // 설명에서 회사 이름만 찾았으면('Apache') 기록 쪽에 더 있는지 보고, 'HX'·'TLS' 처럼 너무 짧으면 기록을 쓴다
  if (!own) return wordsOf(product).every((w) => vendorWords.has(w));
  if (own.length <= 3) return false;
  return cna === 'secure@microsoft.com' || sameProduct(desc, vendor, product);
}

/**
 * 묶음에 든 제품 이름들(많은 것부터, 건수가 같으면 점수 순). 한쪽 이름이 다른 쪽에 들어 있으면('Apache Grails' ⊂ 'Apache Grails Core')
 * 하나로 보고, 제품을 모르는 CVE(제조사 이름뿐)는 세지 않는다
 */
function productsOf(named, main) {
  const list = [];
  for (const n of named.some((x) => x.product) ? named.filter((x) => x.product) : [main]) {
    const key = squash(n.label);
    if (!key) continue;
    const same = list.find((x) => x.key.includes(key) || key.includes(x.key));
    if (same) same.count++;
    else list.push({ key, label: n.label, count: 1 });
  }
  return list.sort((a, b) => b.count - a.count).map((x) => x.label);
}

/** 이름들이 함께 시작하는 낱말('Citrix NetScaler ADC'·'Citrix NetScaler SVM' → 'Citrix NetScaler'). 제조사 이름으로 시작하지 않으면 제조사 이름 */
function sharedStart(names, vendor) {
  const words = names.map((n) => n.split(' '));
  let i = 0;
  while (words.every((w) => w.length > i + 1 && w[i].toLowerCase() === words[0][i].toLowerCase())) i++;
  const shared = words[0].slice(0, i).join(' ');
  return hasWord(shared, vendor) ? shared : vendor;
}

/** 이름이 길면 낱말 사이에서 자른다('Cisco Secure Firewall Adaptive Security…') */
function cutName(name) {
  if ([...name].length <= NAME_MAX) return name;
  const cut = truncate(name, NAME_MAX);
  // 괄호를 열다 말았으면 그 앞에서
  const at = openParen(cut) ? cut.lastIndexOf('(') : cut.lastIndexOf(' ');
  return at >= NAME_MAX * 0.5 ? `${cut.slice(0, at).replace(/[\s\-–—:,(/]+$/, '')}…` : cut;
}

function titleCase(s) {
  return String(s).replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

/** 'Microsoft Exchange Server' 에 'Microsoft' 가 낱말로 들어 있는가 ('Beta' 안의 'B' 는 아님) */
export function hasWord(text, word) {
  const first = String(word || '').toLowerCase().split(/\s+/)[0];
  return Boolean(first) && String(text || '').toLowerCase().split(/[\s/()-]+/).includes(first);
}

/** 같은 공지·저장소를 가리키는 참고 링크 키 */
export function refKeys(row) {
  const keys = [];
  for (const r of (row.refs || []).slice(0, 3)) {
    let u;
    try {
      u = new URL(r.url);
    } catch {
      continue;
    }
    const host = u.hostname.replace(/^www\./, '').toLowerCase();
    if (host === 'github.com') {
      const [owner, repo] = u.pathname.split('/').filter(Boolean);
      if (owner && repo && owner !== 'advisories' && owner !== 'cisagov') keys.push(`gh:${owner}/${repo}`.toLowerCase());
      continue;
    }
    if (/(^|\.)(nvd\.nist\.gov|cve\.org|mitre\.org|vuldb\.com|patchstack\.com|wordfence\.com|vulncheck\.com|gist\.github\.com|msrc\.microsoft\.com|youtube\.com|twitter\.com|x\.com)$/.test(host)) continue;
    keys.push(`${host}${u.pathname}${u.search}`.toLowerCase());
  }
  return keys;
}

function groupRows(rows) {
  const parent = rows.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const owner = new Map();
  rows.forEach((row, i) => {
    for (const k of refKeys(row)) {
      if (owner.has(k)) parent[find(i)] = find(owner.get(k));
      else owner.set(k, i);
    }
  });
  const groups = new Map();
  rows.forEach((row, i) => {
    const r = find(i);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(row);
  });
  return [...groups.values()];
}

function wordMatch(hay, term) {
  if (!term) return false;
  if (/^[\x20-\x7e]+$/.test(term)) {
    const esc = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|[^A-Za-z0-9])${esc}([^A-Za-z0-9]|$)`, 'i').test(hay);
  }
  return hay.includes(term);
}

/**
 * 제품 이름에 관심 제품·KISA 권고의 이름이 있는지: 저장소 이름('mcp-atlassian'·'php-generator'·'ueberauth_apple')이
 * Atlassian·PHP·Apple 제품으로 잡히지 않게 띄어쓰기·괄호·빗금으로 떨어진 낱말만 같다고 본다
 */
function nameMatch(name, term) {
  if (!term || !name) return false;
  if (!/^[\x20-\x7e]+$/.test(term)) return name.includes(term);
  return new RegExp(`(^|[\\s(/,])${escapeRe(term)}(?=$|[\\s),/])`, 'i').test(name);
}

/** 'Fortinet 제품 보안 업데이트 권고' → 'Fortinet' */
export function advisoryVendor(title) {
  const m = String(title).match(/^\s*(.+?)\s*(?:제품|보안|신규|취약점|업데이트)/);
  return m ? m[1].replace(/^\[[^\]]*\]\s*/, '').trim() : '';
}

const MS_CLOUD = /\bAzure\b|Microsoft 365|\bM365\b|Copilot|\bEntra\b|Dynamics 365|Power (Apps|Automate|Platform|Pages)|\bBing\b|Microsoft Account|\bAAD\b|Microsoft Purview|Defender for Cloud/;

function vendorLinks(row) {
  const refs = row?.refs || [];
  const tagged = refs.filter((r) => (r.tags || []).some((t) => /vendor advisory|patch|mitigation/i.test(t)));
  return uniq([...tagged, ...refs].map((r) => r.url)).filter((u) => !/nvd\.nist\.gov/.test(u));
}

function targetText(row, label) {
  if (row.cpe) return `${titleCase(row.cpe.vendor)} ${titleCase(row.cpe.product)}${row.cpe.range ? ` ${row.cpe.range}` : ''}`;
  const m = String(row.description).match(/\b(before|prior to|through|up to and including|up to)\s+v?(\d[\w.-]*\d|\d)/i);
  if (label && m) {
    const ver = m[2];
    const word = /before|prior/i.test(m[1]) ? `${ver} 미만` : `${ver} 이하`;
    return `${label} ${word}`;
  }
  return label || '';
}

/**
 * CISA KEV 신규 → 브리핑 항목
 * @param {{kevItems:object[], nvdById:Map, epss:Map, seenIds:Set<string>, limit:number}} p
 */
export function selectExploited({ kevItems, nvdById = new Map(), epss = new Map(), seenIds = new Set(), limit = 10 }) {
  const rows = kevItems
    .filter((k) => !seenIds.has(k.id))
    .map((k) => {
      const n = nvdById.get(k.id);
      const e = epss.get(k.id);
      const cwes = k.cwes?.length ? k.cwes : n?.cwes ?? [];
      const vector = n?.cvss?.vector || '';
      const links = uniq([...(k.vendorLinks || []), ...vendorLinks(n)]).slice(0, 3);
      return {
        id: k.id,
        section: 'exploited',
        vendor: k.vendor,
        product: k.product,
        name: k.name,
        dateAdded: k.dateAdded,
        due: k.due,
        ransomware: k.ransomware === 'Known',
        description: k.description,
        cwes,
        cvss: n?.cvss ? { score: n.cvss.score, version: n.cvss.version, vector } : null,
        ssvc: n?.ssvc ?? null,
        epss: e?.epss ?? null,
        epssPct: e?.percentile ?? null,
        published: n?.published ?? '',
        links,
        nvd: nvdUrl(k.id),
        affected: n?.affected ?? [],
        ko: {
          title: truncate(kevTitleKo(k, cwes), 60),
          target: `${k.vendor} ${k.product}`.trim(),
          impact: `실제 공격에 악용됨${k.ransomware === 'Known' ? '(랜섬웨어 공격에 쓰임)' : ''}${vector ? ` · ${impactText({ vector, ssvc: n?.ssvc })}` : ''}`,
          action: `벤더 권고에 따라 즉시 패치·완화 조치${k.due ? ` (CISA 조치 기한 ${k.due})` : ''}`,
        },
      };
    })
    .sort((a, b) => b.dateAdded.localeCompare(a.dateAdded) || Number(b.ransomware) - Number(a.ransomware) || (b.cvss?.score ?? 0) - (a.cvss?.score ?? 0));
  return { shown: rows.slice(0, limit), more: rows.slice(limit) };
}

/**
 * 묶음 안 CVE 들의 영향 제품·버전 구간을 제품마다 합친다(feed 용, 제품 20개·구간 200개까지).
 * all(모든 버전)·truncated(일부만) 표시는 하나라도 있으면 남기고, 자르면 truncated 를 켠다
 */
export function mergeAffected(list) {
  const map = new Map();
  let cut = false;
  for (const a of list) {
    const key = `${a.vendor}|${a.product}`;
    if (!map.has(key)) {
      if (map.size >= 20) {
        cut = true;
        continue;
      }
      map.set(key, { vendor: a.vendor, product: a.product, ranges: [], keys: new Set() });
    }
    const cur = map.get(key);
    if (a.all) cur.all = true;
    if (a.truncated) cur.truncated = true;
    for (const r of a.ranges || []) {
      const k = JSON.stringify(r);
      if (cur.keys.has(k)) continue;
      if (cur.ranges.length >= 200) {
        cur.truncated = true;
        break;
      }
      cur.keys.add(k);
      cur.ranges.push(r);
    }
  }
  const out = [...map.values()].map(({ keys, ...a }) => a);
  if (cut && out.length) out[out.length - 1].truncated = true;
  return out;
}

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * KEV 제목: 'Plex Media Server External Control of File Name or Path Vulnerability'
 *   → 'Plex Media Server 파일 이름·경로 외부 제어 취약점'
 * 번역하고도 영어 낱말이 둘 넘게 남으면 CWE 로 정한 유형을 쓴다.
 */
export function kevTitleKo(k, cwes = k.cwes || []) {
  const vendor = String(k.vendor || '').trim();
  const product = String(k.product || '').trim();
  const label = product && vendor && !hasWord(product, vendor) ? `${vendor} ${product}` : product || vendor;
  let rest = String(k.name || '');
  for (const p of [vendor, product]) if (p) rest = rest.replace(new RegExp(`^\\s*${escapeRe(p)}\\s+`, 'i'), '');
  const restKo = translateVulnName(rest);
  const englishLeft = (restKo.match(/[A-Za-z]{3,}/g) || []).length;
  const typeKo = englishLeft > 2 || !/[가-힣]/.test(restKo) ? `${vulnTypeKo({ cwes, description: rest }) || '보안'} 취약점` : restKo;
  return `${label} ${typeKo}`.trim();
}

/**
 * NVD 신규 고위험 → 묶음 단위 항목
 * @param {object} p
 * @param {object[]} p.nvdRows       parseNvdCve 결과
 * @param {Map} p.epss
 * @param {Set<string>} p.seenIds    최근 브리핑에서 다룬 CVE
 * @param {Set<string>} p.kevIds     악용 확인 칸에 이미 실은 CVE
 * @param {object[]} p.advisories    KISA 공지 (title, url)
 * @param {string} p.newsText        뉴스 제목들을 이은 글 (보도 여부 판단)
 * @param {Map} p.cna                CVE.org 의 제조사 기록(번호 → { names, affected }, src/sources/cveorg.mjs) — 이름·영향 버전에 씀
 */
export function selectCritical({ nvdRows, epss = new Map(), seenIds = new Set(), kevIds = new Set(), advisories = [], newsText = '', cna = new Map(), cvssMin = 9, limit = 5, watch = [], today }) {
  const year = Number(String(today || new Date().toISOString()).slice(0, 4));
  const all = nvdRows.filter((r) => r.cvss && r.cvss.score >= cvssMin);
  const fresh = all.filter((r) => !kevIds.has(r.id) && !seenIds.has(r.id));
  const advVendors = advisories.map((a) => ({ vendor: advisoryVendor(a.title), url: a.url, title: a.title })).filter((a) => a.vendor);
  const watchHasWp = watch.some((w) => /wordpress/i.test(w));
  const groups = groupRows(fresh).map((rows) => {
    rows.sort((a, b) => b.cvss.score - a.cvss.score || a.id.localeCompare(b.id));
    const top = rows[0];
    // 묶음 이름: 맨 위(점수가 가장 높은) CVE 의 제품, 모르면 같은 묶음의 다른 CVE 의 제품, 그것도 없으면 제조사
    const named = rows.map((r) => nameOf(r, cna.get(r.id)?.names));
    const main = named.find((n) => n.product) || named.find((n) => n.label) || named[0];
    const vendor = named[0].vendor || main.vendor;
    // 한 제조사의 공지에 제품이 여럿이면(Apple·Oracle·VMware 의 정기 공지) 그중 하나가 아니라 'Apple 제품'·'Citrix NetScaler 제품' 으로
    // (2026-12-16 'Apple HomeView Software … 등 38건' 은 그 제품이 38건 중 10건뿐이었다). 조정 기관의 묶음은 제조사가 섞여 있어
    // 맨 위 CVE 의 제품을 그대로 쓴다
    const byCount = productsOf(named, main);
    const wholeVendor = byCount.length > 1 && Boolean(vendor) && !COORDINATOR_CNAS.has(String(top.cna).toLowerCase()) && named.every((n) => !n.vendor || n.vendor.toLowerCase() === vendor.toLowerCase());
    const family = wholeVendor ? sharedStart(byCount, vendor) : '';
    const label = wholeVendor ? `${family} 제품` : main.label;
    // 한 공지에 든 제품 이름들 — 요약에 넘기고 '외 n개 제품'으로 알린다
    const products = wholeVendor ? byCount : [main.label, ...byCount.filter((p) => p !== main.label)];
    // 관심 제품·KISA 권고는 '무슨 제품인지'로만 맞춘다. 설명 전체로 맞추면 'PHP 로 만든 Joomla' 가 PHP 로 잡힌다.
    const cpeNames = rows.map((r) => (r.cpe ? `${r.cpe.vendor} ${r.cpe.product}` : '')).join(' ');
    const isProduct = (term) => wordMatch(cpeNames, term) || [vendor, ...(wholeVendor ? byCount : [label])].some((n) => nameMatch(n, term));
    const ids = rows.map((r) => r.id);
    const epssMax = Math.max(0, ...ids.map((id) => epss.get(id)?.epss ?? 0));
    const watchHit = watch.find(isProduct) || '';
    const kisa = advVendors.find((a) => isProduct(a.vendor));
    const newsHit = ids.some((id) => newsText.includes(id)) || productTokens(!wholeVendor ? main.product : family === vendor ? '' : family, vendor).some((t) => inNews(newsText, t));
    const oldId = ids.every((id) => Number(id.slice(4, 8)) < year - 1);
    const wordpress = rows.some((r) => /patchstack|wordfence/.test(r.cna) || /wordpress/i.test(r.description));
    const homeDevice = HOME_DEVICE_VENDORS.test(`${vendor} ${label}`);
    const msCloud = String(top.cna).toLowerCase() === 'secure@microsoft.com' && MS_CLOUD.test(top.description);
    const ssvc = rows.map((r) => r.ssvc).find((s) => s?.exploitation === 'active') || rows.map((r) => r.ssvc).find((s) => s?.exploitation === 'poc') || top.ssvc;
    let score = top.cvss.score;
    if (ssvc?.exploitation === 'active') score += 3;
    else if (ssvc?.exploitation === 'poc') score += 1.5;
    if (ssvc?.automatable === 'yes') score += 0.5;
    if (watchHit) score += 2;
    if (kisa) score += 2;
    if (newsHit) score += 2;
    score += epssMax * 5;
    if (isRemoteNoAuth(top.cvss.vector)) score += 0.5;
    score += Math.min(rows.length - 1, 3) * 0.2;
    if (oldId) score -= 2.5;
    if (wordpress && !watchHasWp) score -= 1.5;
    if (homeDevice && !watchHit) score -= 1.5;
    if (msCloud) score -= 1.5;
    if (top.status === 'Deferred') score -= 0.5;
    const cwes = uniq(rows.flatMap((r) => r.cwes));
    const typeKo = vulnTypeKo({ cwes, description: top.description });
    const docId = (top.refs?.[0]?.url.match(/docId=([a-z0-9-]+?)(?:en_us)?(?:&|$)/i) || [])[1];
    const sameName = Boolean(main.product) && !wholeVendor && label.toLowerCase() === vendor.toLowerCase(); // vBulletin·Xen 처럼 제품이 곧 제조사 이름
    const productKnown = label && (sameName || label.toLowerCase() !== vendor.toLowerCase());
    const name = productKnown ? label : docId && vendor ? `${vendor} 공지 ${docId}` : label || vendor || top.id;
    const links = uniq([...vendorLinks(top), ...(kisa ? [kisa.url] : [])]).slice(0, 3);
    return {
      id: top.id,
      ids,
      section: 'critical',
      label: name,
      ...(products.length > 1 ? { products: products.slice(0, 6) } : {}),
      // feed 용 제품 이름: 화면용으로 줄인 이름이면 온전한 이름, 제조사와 이름이 같은 제품이면 그 이름(이름만 봐서는 제품을 모르는 것과 가릴 수 없다)
      ...(name.endsWith('…') ? { product: main.product } : sameName ? { product: name } : {}),
      vendor,
      cna: top.cna,
      status: top.status,
      published: top.published,
      description: top.description,
      descriptions: rows.slice(0, 5).map((r) => ({ id: r.id, text: truncate(r.description, 300) })),
      cwes,
      cvss: { score: top.cvss.score, version: top.cvss.version, vector: top.cvss.vector },
      ssvc: ssvc ?? null,
      epss: epssMax || null,
      links,
      nvd: nvdUrl(top.id),
      // NVD 에 버전 구간이 없으면(당일의 새 CVE) 제조사 기록의 구간
      affected: mergeAffected(rows.flatMap((r) => ((r.affected || []).some((a) => a.ranges?.length) ? r.affected : [...(r.affected || []), ...(cna.get(r.id)?.affected || [])]))),
      flags: {
        watch: watchHit,
        kisa: kisa ? kisa.title : '',
        news: Boolean(newsHit),
        oldId,
        wordpress,
        homeDevice,
        msCloud,
        remoteNoAuth: isRemoteNoAuth(top.cvss.vector),
      },
      score: Math.round(score * 100) / 100,
      ko: {
        title: truncate(`${name} ${typeKo || '취약점'}${rows.length > 1 ? ` 등 ${rows.length}건` : ''}`, 60),
        target: products.length > 1 ? `${products[0]} 외 ${products.length - 1}개 제품` : targetText(top, label) || name,
        impact: impactText({ vector: top.cvss.vector, ssvc, fallback: '공격 조건 확인 필요' }),
        action: msCloud
          ? '클라우드 서비스 취약점 — 벤더가 조치했는지, 고객 조치가 필요한지 MSRC 공지에서 확인'
          : '벤더 보안 공지를 확인해 패치 적용',
      },
    };
  });
  groups.sort((a, b) => b.score - a.score || b.cvss.score - a.cvss.score);
  // 같은 벤더가 상위를 독차지하지 않게 벤더당 2묶음까지. 취합처(VulDB 의 가정용 공유기들처럼 벤더는 달라도 한 곳에서 쏟아지는 것)도 2묶음까지
  const shown = [];
  const count = new Map();
  for (const g of groups) {
    if (shown.length >= limit) break;
    const cnaKey = String(g.cna || '').toLowerCase();
    const keys = uniq([`v:${(g.vendor || g.cna || g.id).toLowerCase()}`, ...(COORDINATOR_CNAS.has(cnaKey) ? [`c:${cnaKey}`] : [])]);
    if (keys.some((k) => (count.get(k) || 0) >= 2)) continue;
    for (const k of keys) count.set(k, (count.get(k) || 0) + 1);
    shown.push(g);
  }
  const more = groups.filter((g) => !shown.includes(g));
  return { shown, more, total: all.length, fresh: fresh.length };
}

/** 뉴스에서 CVE 번호를 찾아 낼 때 쓰는 보조: 텍스트 묶음 */
export function newsTextOf(newsItems) {
  return newsItems.map((n) => `${n.title} ${(n.related || []).map((r) => r.title).join(' ')} ${n.snippet || ''}`).join('\n');
}

export { findCveIds, cleanText };
