#!/usr/bin/env node
// tools/package-monitor.mjs — 보안뉴스 모니터만 다른 PC 에서 설치 없이 쓰는 배포판(zip)으로 묶는다(Windows 64비트, Node.js 포함).
//   node tools/package-monitor.mjs                 dist/ 에 만든다: 이 PC 의 모니터 설정과 저장한 Claude API 키를 함께 담는다(이름 끝 '-키포함')
//   node tools/package-monitor.mjs --no-key        API 키는 빼고 만든다(다른 사람에게 줄 때)
//   node tools/package-monitor.mjs --no-settings   설정도 빼고 기본 설정으로 만든다
//   node tools/package-monitor.mjs --no-brand      화면 로고·보고서 회사 양식(local/monitor/brand)을 빼고 만든다
//   node tools/package-monitor.mjs --no-runtime    Node.js 를 넣지 않는다(받는 PC 에 Node.js 22 이상 필요)
//   node tools/package-monitor.mjs --node 24.23.0  함께 넣을 Node.js 버전(22 이상)
//   node tools/package-monitor.mjs --out <폴더>     결과를 둘 폴더(기본: dist — 저장소에 올리지 않는다)
// 이 PC 에만 있는 회사 표시(화면 로고 logo.png, 보고서 PowerPoint 양식 정리본)는 저장소에 없지만 배포판에는 담는다(--no-brand 로 뺀다).
// 넣지 않는 것: 알림 기록(state.json)·만든 보고서·화면 접속 열쇠(ui-token)·이 PC 에서만 풀리는 암호화된 키 파일(api-key.json),
// 일일 브리핑(수집·발송) 코드와 nodemailer. 넣을 소스는 src/monitor/main.mjs 에서 import 를 따라가 정한다.
// API 키: 이 PC 의 Windows 암호화(DPAPI)는 다른 PC 에서 풀 수 없다 → 풀어서 평문 파일(local/monitor/api-key-import.txt)로 담고,
// 받은 PC 에서 모니터를 처음 켤 때 그 PC 의 Windows 암호화로 옮긴 뒤 평문 파일을 지운다. 키는 어디에도 출력하지 않는다(끝 4자리만).
// Node.js 는 nodejs.org 공식 zip 을 받아 SHASUMS256.txt 로 SHA-256 을 확인한 뒤 node.exe 와 LICENSE 만 넣는다(<결과 폴더>/.cache 에 보관).
// 다 만든 zip 은 다시 읽어 내용이 같은지·넣으면 안 되는 파일이 없는지·키가 다른 파일에 섞이지 않았는지 확인한다.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pagesUrl } from '../src/monitor/brief-site.mjs';
import { TEMPLATE_FILE } from '../src/monitor/report/jobs.mjs';
import { KEY_IMPORT_FILE, keyImportText, keyStore, parseKeyImport, validKey } from '../src/monitor/report/keystore.mjs';
import { usableTemplate } from '../src/monitor/report/pptx.mjs';
import { readTemplateFile } from '../src/monitor/report/template.mjs';
import { unzip, zipToBuffer } from '../src/monitor/report/zip.mjs';
import { migrateSettings, validateSettings } from '../src/monitor/rules.mjs';
import { MONITOR_PORT, MONITOR_VERSION } from '../src/monitor/run.mjs';
import { FONT_FILES, brandLogo } from '../src/monitor/server.mjs';

export const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_NODE = '24.23.0';
const NODE_DIST = 'https://nodejs.org/dist';
const ENTRY = 'src/monitor/main.mjs';
const PUBLIC_DIR = 'src/monitor/public';
const BAT = 'tools/monitor-dist/news-monitor.bat';
const DATA = 'local/monitor';
const BRAND = `${DATA}/brand`;
const FONT_DIR = `${PUBLIC_DIR}/fonts`;
const FONT_LICENSE = 'LICENSE.txt';
export const README = '처음 읽어 주세요.txt';
const SDK = 'node_modules/@anthropic-ai/sdk';

/** 묶음 안에 있으면 안 되는 것(묶음 안 상대 경로). 넣는 목록을 고치다 실수해도 막히도록 다 만든 뒤 한 번 더 본다 */
const FORBIDDEN = [
  // 기록·보고서·접속 열쇠·이 PC 의 암호화된 키(설정·옮길 키·회사 표시 세 파일만 된다)
  new RegExp(`^${DATA}/(?!settings\\.json$|${KEY_IMPORT_FILE.replace(/\./g, '\\.')}$|brand/(?:logo\\.png|report-template\\.pptx|report-template\\.json)$)`),
  /(^|\/)\.env/i,
  /^\.(git|dual-brain|github)/,
  /^(test|data|_site|dist|tools)\//,
  /^node_modules\/nodemailer\//,
  /\.map$/,
  /\.d\.[cm]?ts$/,
];

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const mb = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)}MB`;
const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

// ------------------------------------------------------------------ 넣을 파일 정하기

const IMPORT_RE = /(?:^|[\s;])(?:import|export)\s[^'"`]*?from\s*['"]([^'"]+)['"]|(?:^|[\s;(=])import\s*\(\s*['"]([^'"]+)['"]\s*\)|^\s*import\s*['"]([^'"]+)['"]/gm;

/** 시작 파일에서 import 를 따라가, 읽는 저장소 파일(상대 경로)과 외부 패키지 이름을 모은다 */
export function moduleGraph(root, entry = ENTRY) {
  const files = new Set();
  const packages = new Set();
  const visit = (abs) => {
    const rel = relative(root, abs).replaceAll('\\', '/');
    if (files.has(rel)) return;
    if (rel.startsWith('..') || !existsSync(abs)) throw new Error(`import 하는 파일이 저장소 안에 없습니다: ${rel}`);
    files.add(rel);
    const src = readFileSync(abs, 'utf8');
    if (/import\s*\(\s*`/.test(src)) throw new Error(`${rel}: 글자 틀(\`)로 만든 import 는 묶을 파일을 정할 수 없습니다`);
    for (const m of src.matchAll(IMPORT_RE)) {
      const spec = m[1] || m[2] || m[3];
      if (spec.startsWith('node:')) continue;
      if (spec.startsWith('.')) visit(resolve(dirname(abs), spec));
      else packages.add(spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0]);
    }
  };
  visit(resolve(root, entry));
  return { files: [...files].sort(), packages: [...packages].sort() };
}

/** package-lock.json 으로, 외부 패키지와 그것이 쓰는 패키지의 node_modules 폴더(상대 경로)를 모은다 */
export function packageClosure(root, names) {
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
  const pk = lock.packages || {};
  const out = new Set();
  const walk = (name, from) => {
    // Node 의 node_modules 찾기와 같게: 가까운 node_modules 부터 위로
    for (let base = from; ; ) {
      const key = `${base ? `${base}/` : ''}node_modules/${name}`;
      if (pk[key]) {
        if (out.has(key)) return;
        if (!existsSync(join(root, key, 'package.json'))) throw new Error(`${key} 가 설치돼 있지 않습니다 — npm ci 를 먼저 하세요`);
        out.add(key);
        for (const d of Object.keys(pk[key].dependencies || {})) walk(d, key);
        return;
      }
      if (!base) throw new Error(`package-lock.json 에 ${name} 이(가) 없습니다`);
      const cut = base.lastIndexOf('/node_modules/');
      base = cut >= 0 ? base.slice(0, cut) : '';
    }
  };
  for (const n of names) walk(n, '');
  return [...out].sort();
}

/** 패키지 폴더의 파일들. 실행에 쓰지 않는 타입 정의·소스 맵과 SDK 의 TypeScript 원본(src)은 뺀다 */
function packageFiles(root, pkgRel) {
  const out = [];
  const walk = (rel) => {
    for (const d of readdirSync(join(root, rel), { withFileTypes: true }).sort(byName)) {
      const r = `${rel}/${d.name}`;
      if (d.isDirectory()) {
        if (d.name === 'node_modules') continue; // 안쪽 패키지는 package-lock 항목으로 따로 넣는다
        if (r === `${SDK}/src`) continue;
        walk(r);
      } else if (d.isFile() && !/\.map$|\.d\.[cm]?ts$/.test(d.name)) out.push(r);
    }
  };
  walk(pkgRel);
  return out;
}

/** 배포판 실행 파일: 영문만(cmd 는 시스템 코드 페이지로 읽는다), 줄 끝 CRLF */
function batText(root) {
  const raw = readFileSync(join(root, BAT));
  if (raw.some((b) => b > 0x7e || (b < 0x20 && b !== 0x0d && b !== 0x0a && b !== 0x09))) throw new Error(`${BAT} 에 영문이 아닌 글자가 있습니다`);
  return Buffer.from(raw.toString('ascii').replace(/\r\n|\r|\n/g, '\r\n'), 'ascii');
}

// ------------------------------------------------------------------ 안내 파일

/** 처음 읽어 주세요.txt — 메모장으로 열리게 UTF-8(BOM)·CRLF */
export function readmeText({ version, nodeVersion = '', keyHint = '', settings = false, rules = 0, brand = [], site = '' }) {
  const L = [
    `보안뉴스 모니터 ${version} — Windows 64비트용${nodeVersion ? ` (Node.js v${nodeVersion} 포함)` : ' (Node.js 22 이상을 따로 설치해야 함)'}`,
    '',
    '10분마다 보안 뉴스를 확인해, 알림 규칙(회사 이름·동종업계·해킹사고 등)에 맞는 기사가 나오면 소리로 알려 주는 프로그램입니다.',
    '알림 기사로 Word·PowerPoint·HTML 보고서와 한 장짜리 인포그래픽(PNG 그림)도 만들 수 있습니다(Claude API 키가 있을 때).',
    '',
    '■ 실행 방법',
    '1. zip 파일을 원하는 폴더(예: 바탕 화면, 문서)에 모두 압축 해제합니다. zip 안에서 바로 실행하지 마세요.',
    '   인터넷·메일로 받은 zip 이면, 풀기 전에 zip 파일을 마우스 오른쪽 단추로 눌러 [속성]에서 아래쪽 [차단 해제]를',
    '   선택하고 [확인]을 누르세요. 그러면 실행할 때 나오는 보안 경고가 나오지 않습니다.',
    '2. 풀린 폴더의 news-monitor.bat 을 두 번 클릭합니다.',
    '   보안 경고 창이 나오면 [실행]을, "Windows의 PC 보호" 창이 나오면 [추가 정보] › [실행]을 누르세요.',
    `3. 검은 창이 열리고 브라우저에 모니터 화면(http://127.0.0.1:${MONITOR_PORT}/)이 열립니다.`,
    '   검은 창을 닫으면 모니터도 꺼집니다. 쓰는 동안에는 닫지 말고 최소화해 두세요.',
    '',
    nodeVersion
      ? 'Node.js 를 따로 설치하지 않아도 됩니다(runtime 폴더에 공식 배포본이 들어 있음). 관리자 권한도 필요 없습니다.'
      : 'Node.js 22 이상(LTS 권장)을 https://nodejs.org 에서 설치한 뒤 실행하세요. 관리자 권한은 필요 없습니다.',
    '',
    '■ 이 PC 에서 이전 버전을 쓰고 있었다면',
    '1. 이전 버전의 검은 창을 닫습니다. 켜져 있으면 새 버전은 켜지지 않고 그 까닭을 알려 줍니다.',
    '2. 이 버전을 이전 버전 폴더(news-monitor-…) 옆에 풀고 켭니다.',
    '   처음 켤 때 이전 버전의 설정, 알림 기록, 만든 보고서, API 키를 저절로 이어받고, 무엇을 이어받았는지 화면 위쪽에 보여 줍니다.',
    '   설정은 이 묶음에 담긴 것보다 이전 버전에서 쓰던 것이 우선이고, API 키는 나중에 저장한 것을 씁니다.',
    '3. 이전 폴더는 읽기만 하고 그대로 둡니다. 새 버전이 잘 되는 것을 확인한 뒤 지우세요.',
    '- 이전 버전과 떨어진 곳에 풀었다면, 새 버전을 켜기 전에 이전 폴더의 local 폴더를 새 폴더로 복사하세요.',
    '  (저장된 API 키는 같은 PC 의 같은 Windows 사용자만 풀 수 있습니다.)',
    '',
    '■ 이 묶음에 담긴 설정',
  ];
  if (settings) L.push(`- 만든 PC 의 모니터 설정 그대로: 알림 규칙 ${rules}개와 낱말, 소리, 확인 주기, 보고서 설정(모델·우리 조직 설명·작성자).`);
  else L.push('- 기본 설정입니다. 화면 오른쪽 위 [설정]에서 알림 규칙(회사 이름·동종업계 이름 등)을 채우세요.');
  if (keyHint) {
    L.push(
      `- Claude API 키(끝 ${keyHint}). 처음 켤 때 이 PC 의 Windows 암호화 저장소로 옮기고, 함께 온 평문 파일`,
      `  (local\\monitor\\${KEY_IMPORT_FILE})은 지웁니다. 검은 창에 "Claude API 키(끝 ${keyHint})를 … 옮겼습니다" 가 나오면 끝난 것입니다.`,
    );
  } else {
    L.push('- Claude API 키는 들어 있지 않습니다. 보고서를 만들려면 화면의 [설정] › 보고서(Claude API)에 키를 붙여 넣고 [키 저장]을 누르세요.');
  }
  if (brand.includes('logo')) L.push('- 화면 왼쪽 위에 보이는 회사 로고(local\\monitor\\brand\\logo.png).');
  if (brand.includes('template')) {
    L.push(
      '- 보고서 PowerPoint 의 회사 양식(local\\monitor\\brand\\report-template.pptx, 만든 PC 에서 등록한 정리본).',
      '  양식을 바꾸려면 만든 PC 에서 다시 등록하고 새 배포판을 만드세요.',
    );
  }
  if (site) L.push(`- 일일 보안 브리핑 웹 주소(${site}/). 화면의 '최근 보안 브리핑 열기'가 엽니다.`);
  L.push(
    '- 알림 기록과 만든 보고서는 들어 있지 않습니다. 이어받을 이전 버전이 없으면, 처음 켤 때 최근 24시간 기사를',
    '  소리 없이 목록에만 보여 주고 그다음 확인부터 새 기사에 소리를 냅니다.',
    '- 이 PC 에서 화면으로 바꾼 설정은 이 PC 에만 저장됩니다(만든 PC 와 따로).',
    '',
  );
  if (keyHint) {
    L.push(
      '■ API 키 주의',
      '- 이 zip 에는 API 키가 평문으로 들어 있습니다. 비밀번호처럼 다루세요. 메일·메신저·공유 폴더에 올리지 말고,',
      '  옮긴 뒤에는 zip 파일을 지우세요.',
      '- zip 이 다른 사람 손에 들어갔다면 Claude Console(https://platform.claude.com/settings/keys)에서 그 키를 사용 중지하고',
      '  새 키를 만들어 각 PC 의 [설정]에 다시 등록하세요. 사용 요금은 키를 만든 조직에 청구됩니다.',
      '',
    );
  }
  L.push(
    '■ 알림 소리와 단계',
    '- 긴급 알림의 기본 소리는 사이렌입니다. 화면의 [설정] › 확인 주기와 소리에서 단계별로 바꾸고 [들어 보기]로 확인할 수 있습니다.',
    "- 1.5.0 부터 '국내 해킹사고' 규칙은 특정 회사·기관의 사고 소식만 '주의'로 알립니다. 해킹이라는 말은 있지만 해설·전망·통계·",
    "  증시·정책인 기사는 '참고'로 낮추고 [관련 기사] 표시를 붙이며 소리를 내지 않습니다. 제목으로 가리므로 틀릴 수 있어,",
    "  가리기 어려운 기사는 낮추지 않습니다. 모두 '주의'로 받으려면 [설정] › 알림 규칙에서",
    "  '특정 사고 소식이 아닌 기사는 참고로 낮추고 소리 내지 않기'를 끄세요.",
    '',
    '■ 보고서를 만들 때 밖으로 보내는 것',
    '- [보고서 만들기]를 누르면 기사 제목·주소·요약, 알림 규칙 이름·맞은 말, 설정의 "우리 조직 설명"이 Claude API 로 보내집니다.',
    '  규칙 이름과 조직 설명은 보고서를 쓰는 단계에만 보내고, 웹 검색을 하는 단계에는 넣지 않습니다.',
    '- 보고서 1건에 4~6분쯤 걸리고, 비용은 약 0.7~1.7달러입니다(Opus 기준, 추정).',
    '- 1.5.1 부터 보고서를 만들 때마다 가장 새 Claude Opus 를 찾아 씁니다. 새 모델을 쓸 수 없으면 바로 앞 버전으로 만들고 까닭을 화면에 적습니다.',
    '  (예: Claude Opus 5.6 은 Claude Console 의 데이터 보관 기간이 30일인 조직에서만 쓸 수 있습니다.)',
    '- [설정] › 우리 조직 설명에 쓰는 시스템·장비(VPN, 메일, 서버, 클라우드 등)를 적을수록 조치사항이 구체적입니다.',
    '  단계별 걸린 시간은 보고서 폴더의 조사메모.txt 머리와 report.json 에 남습니다.',
    '- 1.2.0 부터 다른 모델이 보고서를 다시 확인하는 교차 점검 단계는 없습니다(보고서가 14~21분 걸려 뺐습니다).',
    '  중요한 판단에 쓰기 전에는 보고서의 참고 자료 원문을 직접 확인하세요.',
    '- 인포그래픽은 이 PC 의 Microsoft Edge 를 화면 없이 띄워 그립니다(인터넷·Claude 를 따로 쓰지 않음).',
    '  그리지 못해도 Word·PowerPoint·HTML 은 만들어지고, 보고서 목록의 [인포그래픽]을 누르면 다시 그립니다.',
    '- HTML 보고서는 브라우저로 열어 읽고 인쇄(A4)할 수 있습니다. 보고서 파일에는 작성에 쓴 도구(Claude·모델 이름)를 적지 않습니다.',
    '',
    '■ 요구 사항',
    '- Windows 10·11 (64비트), 최신 브라우저(Microsoft Edge, Chrome — 인포그래픽 그림도 Edge 로 그림)',
    '- 인터넷 연결(뉴스 사이트·Google 뉴스, 보고서를 만들 때 api.anthropic.com)',
    '- 보고서 파일을 열려면 Word·PowerPoint (없어도 파일은 만들어집니다)',
  );
  if (nodeVersion) {
    L.push(
      '- 회사 PC 의 백신·보안 프로그램이 runtime\\node.exe 실행을 막으면 보안 담당자에게 허용을 요청하세요',
      '  (Node.js 공식 실행 파일이며 OpenJS Foundation 의 디지털 서명이 있습니다).',
    );
  }
  L.push(
    '',
    '■ 화면과 접속 열쇠',
    `- 화면은 이 PC 에서만 열립니다(127.0.0.1). 다른 PC 에서는 접속할 수 없습니다.`,
    '- 처음 열 때 주소에 붙은 접속 열쇠(?k=…)를 브라우저가 기억합니다. 다른 브라우저에서 "접속 열쇠가 없습니다" 가 보이면',
    '  news-monitor.bat 을 다시 실행하거나, 검은 창에 적힌 "화면 주소" 를 여세요.',
    '- 모니터가 이미 켜져 있을 때 news-monitor.bat 을 다시 실행하면 새로 켜지 않고 화면만 엽니다.',
    '',
    '■ 데이터 위치',
    '- 설정·키·알림 기록·보고서는 이 폴더 안의 local\\monitor 에 저장됩니다. 그래서 쓸 수 있는 폴더(바탕 화면·문서 등)에 풀어야 합니다.',
    '  C:\\Program Files 처럼 관리자 권한이 필요한 폴더나 읽기 전용 USB 에서는 동작하지 않습니다.',
    "- 지울 때: '자동으로 켜기'를 켰으면 먼저 [설정]에서 끄고, 모니터 창을 닫은 뒤 폴더를 통째로 지우면 됩니다. 설치한 것이 없습니다.",
    '',
    '■ Windows 를 켤 때 자동으로 켜기 (선택, 기본은 꺼짐)',
    "- 화면의 [설정] › 확인 주기와 소리에서 'Windows 에 로그인하면 모니터를 자동으로 켜기'를 고르고 [저장]을 누르세요.",
    '  로그인하면 검은 창이 최소화된 채로 켜지고 브라우저에 화면이 열립니다.',
    '  모니터가 꺼져 있는 동안에는 알림이 오지 않고, 이틀 넘게 꺼져 있으면 그 사이 기사 일부를 놓칩니다.',
    "- 시작프로그램 폴더에 '보안뉴스 모니터.cmd' 파일 하나를 만들고, 끄고 저장하면 지웁니다(레지스트리·서비스는 쓰지 않음).",
    '  다음에 새 버전으로 바꾸면 새 버전이 켜지도록 저절로 바뀝니다.',
    '- 예전에 시작프로그램 폴더에 직접 넣은 바로 가기가 있으면 지우세요. 이전 버전이 함께 켜집니다.',
    '',
    '■ 회사망(프록시·SSL 검사)에서',
    '- 뉴스와 Claude API 연결은 Windows 인증서 저장소의 인증서도 신뢰하므로 회사 SSL 검사 장비를 거쳐도 동작합니다.',
    '- 프록시를 거쳐야 하는 망이면 명령 프롬프트에서 이 폴더로 이동(cd)한 뒤 프록시 주소를 정하고 실행하세요.',
    '      set HTTPS_PROXY=http://프록시주소:포트',
    '      news-monitor.bat',
    '',
    `■ 다른 포트로 실행 (${MONITOR_PORT} 을 다른 프로그램이 쓰는 경우 — 명령 프롬프트에서 이 폴더로 이동한 뒤)`,
    `      news-monitor.bat --port ${MONITOR_PORT + 1}`,
    '',
    '■ 들어 있는 파일',
    '- news-monitor.bat ........ 실행',
    '- src\\ .................... 프로그램(화면·보고서 글꼴 Pretendard 는 src\\monitor\\public\\fonts, 사용권 SIL Open Font License 는 같은 폴더의 LICENSE.txt)',
    '- config.json ............. 뉴스 출처 목록',
    '- node_modules\\ ........... Claude API 연결 라이브러리(@anthropic-ai/sdk 와 구성 요소, 사용권은 각 폴더에)',
  );
  if (nodeVersion) L.push('- runtime\\node.exe, runtime\\LICENSE  Node.js 실행 파일과 사용권');
  const local = [settings && '설정(settings.json)', keyHint && `옮겨 올 API 키(${KEY_IMPORT_FILE})`, brand.length && '회사 로고·보고서 양식(brand)'].filter(Boolean);
  if (local.length) L.push(`- local\\monitor\\ .......... ${local.join(' · ')}`);
  L.push('');
  return Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(L.join('\r\n'), 'utf8')]);
}

// ------------------------------------------------------------------ Node.js 공식 배포본

async function download(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(10 * 60e3) });
  if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

/** nodejs.org 공식 zip(Windows 64비트)을 받아(또는 보관본을 다시 써) SHA-256 을 확인하고 node.exe·LICENSE 를 꺼낸다 */
export async function nodeRuntime(version, cacheDir, log = console.log) {
  if (!/^\d+\.\d+\.\d+$/.test(version) || Number(version.split('.')[0]) < 22) throw new Error(`Node.js 버전이 올바르지 않습니다(22 이상): ${version}`);
  mkdirSync(cacheDir, { recursive: true });
  const zipName = `node-v${version}-win-x64.zip`;
  const sumsFile = join(cacheDir, `SHASUMS256-v${version}.txt`);
  let sums;
  try {
    sums = await download(`${NODE_DIST}/v${version}/SHASUMS256.txt`);
    writeFileSync(sumsFile, sums);
  } catch (err) {
    if (!existsSync(sumsFile)) throw new Error(`Node.js 확인값(SHASUMS256.txt)을 받지 못했습니다: ${err.message}`);
    log(`확인값을 새로 받지 못해(${err.message}) 보관본을 씁니다.`);
    sums = readFileSync(sumsFile);
  }
  const expected = new RegExp(`^([0-9a-f]{64})\\s+${zipName.replace(/\./g, '\\.')}$`, 'm').exec(sums.toString('utf8'))?.[1];
  if (!expected) throw new Error(`SHASUMS256.txt 에 ${zipName} 이(가) 없습니다`);
  const zipFile = join(cacheDir, zipName);
  let zip = existsSync(zipFile) ? readFileSync(zipFile) : null;
  if (!zip || sha256(zip) !== expected) {
    log(`Node.js v${version}(Windows 64비트)를 내려받습니다: ${NODE_DIST}/v${version}/${zipName}`);
    zip = await download(`${NODE_DIST}/v${version}/${zipName}`);
    if (sha256(zip) !== expected) throw new Error(`내려받은 ${zipName} 의 SHA-256 이 공식 확인값과 다릅니다. 파일이 손상됐거나 바뀌었습니다`);
    writeFileSync(zipFile, zip);
  }
  log(`Node.js ${zipName} SHA-256 확인: ${expected}`);
  const want = { exe: `node-v${version}-win-x64/node.exe`, license: `node-v${version}-win-x64/LICENSE` };
  const got = unzip(zip, { only: (name) => name === want.exe || name === want.license });
  const exe = got[want.exe];
  const license = got[want.license];
  if (!exe || !license) throw new Error(`${zipName} 안에 node.exe 또는 LICENSE 가 없습니다`);

  // 꺼낸 실행 파일이 실제로 돌고 버전이 맞는지, 디지털 서명이 있는지 본다(Windows 에서만)
  if (process.platform === 'win32') {
    const exeFile = join(cacheDir, `node-v${version}-win-x64.exe`);
    writeFileSync(exeFile, exe);
    const reported = execFileSync(exeFile, ['--version'], { encoding: 'utf8', windowsHide: true }).trim();
    if (reported !== `v${version}`) throw new Error(`꺼낸 node.exe 가 다른 버전을 알립니다: ${reported}`);
    let sig = '';
    try {
      sig = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        '$s = Get-AuthenticodeSignature -LiteralPath $env:MONITOR_SIG_PATH; "$($s.Status)|$($s.SignerCertificate.Subject)"'], {
        encoding: 'utf8', windowsHide: true, env: { ...process.env, MONITOR_SIG_PATH: exeFile }, timeout: 60000,
      }).trim();
    } catch (err) {
      log(`node.exe 서명을 확인하지 못했습니다(SHA-256 확인은 마침): ${err.message.split('\n')[0]}`);
    }
    if (sig) {
      const [status, subject] = sig.split('|');
      if (status === 'NotSigned' || status === 'HashMismatch') throw new Error(`node.exe 서명 상태가 ${status} 입니다`);
      log(`node.exe 디지털 서명: ${status} — ${subject}`);
    }
  }
  return { exe, license, version, zipSha256: expected };
}

// ------------------------------------------------------------------ 묶기·확인

/** 같은 이름의 zip 을 탐색기·백신이 잠깐 붙잡고 있으면 몇 초 기다리며 다시 시도한다 */
function writeOver(file, buf) {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, buf);
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(tmp, file);
      return;
    } catch (err) {
      if (!['EBUSY', 'EPERM', 'EACCES'].includes(err.code) || attempt >= 40) {
        rmSync(tmp, { force: true });
        throw err;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
    }
  }
}

/** 만든 zip 을 다시 읽어, 넣으려던 것과 같은지·금지 파일·키 섞임·꼭 필요한 파일을 본다 */
function verifyPackage(file, entries, { top, key }) {
  const got = unzip(readFileSync(file));
  if (Object.keys(got).length !== entries.length) throw new Error(`항목 수가 다릅니다(${Object.keys(got).length} ≠ ${entries.length})`);
  const keyEntry = `${top}/${DATA}/${KEY_IMPORT_FILE}`;
  const probes = key ? [key, key.slice(7, 31)] : [];
  for (const e of entries) {
    const data = got[e.name];
    if (!data) throw new Error(`묶음에 없습니다: ${e.name}`);
    if (!data.equals(e.data)) throw new Error(`내용이 다릅니다: ${e.name}`);
    const rel = e.name.slice(top.length + 1);
    if (!e.name.startsWith(`${top}/`) || FORBIDDEN.some((re) => re.test(rel))) throw new Error(`넣으면 안 되는 파일입니다: ${e.name}`);
    if (probes.length && e.name !== keyEntry && !rel.startsWith('runtime/')) {
      const text = data.toString('latin1');
      if (probes.some((p) => text.includes(p))) throw new Error(`API 키가 다른 파일에 섞였습니다: ${rel}`);
    }
  }
  for (const req of ['news-monitor.bat', ENTRY, 'src/monitor/run.mjs', `${PUBLIC_DIR}/index.html`, ...FONT_FILES.map((f) => `${FONT_DIR}/${f}`), `${FONT_DIR}/${FONT_LICENSE}`, 'config.json', 'package.json', `${SDK}/package.json`, README]) {
    if (!got[`${top}/${req}`]) throw new Error(`꼭 필요한 파일이 없습니다: ${req}`);
  }
  if (key ? parseKeyImport(got[keyEntry]?.toString('utf8')) !== key : got[keyEntry]) throw new Error('담은 API 키 파일이 예상과 다릅니다');
}

/**
 * 배포판 zip 을 만들고 다시 읽어 확인한다.
 * @param {object} o
 * @param {string} o.outDir 결과 폴더
 * @param {string} [o.root] 저장소 폴더
 * @param {string} [o.dataDir] 설정·키를 읽을 모니터 폴더(기본: 저장소의 local/monitor)
 * @param {boolean} [o.includeSettings] 설정(settings.json)을 담을지
 * @param {boolean} [o.includeKey] 저장한 Claude API 키를 담을지
 * @param {boolean} [o.includeBrand] 화면 로고·보고서 회사 양식(모니터 폴더의 brand/)을 담을지
 * @param {() => Promise<string|null>} [o.loadKey] 키 읽기(기본: 이 PC 의 Windows 암호화를 푼다)
 * @param {{exe: Buffer, license: Buffer, version: string} | null} [o.runtime] 함께 넣을 Node.js(없으면 받는 PC 에 Node.js 필요)
 * @param {Date} [o.now]
 * @param {Function} [o.log]
 */
export async function buildMonitorPackage({ outDir, root = REPO, dataDir, includeSettings = true, includeKey = true, includeBrand = true, loadKey, runtime = null, now = new Date(), log = console.log }) {
  const dir = dataDir ?? join(root, DATA);
  const top = `news-monitor-${MONITOR_VERSION}`;
  const files = [];
  const addFile = (rel) => {
    const abs = join(root, rel);
    files.push({ rel, data: readFileSync(abs), mtime: statSync(abs).mtime });
  };
  const addData = (rel, data) => files.push({ rel, data: Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8'), mtime: now });

  // 프로그램: 시작 파일에서 import 를 따라간 소스, 화면 파일, 뉴스 출처 설정(config.json)
  const graph = moduleGraph(root, ENTRY);
  for (const rel of graph.files) addFile(rel);
  const unknown = (rel) => new Error(`${rel}: 묶음에 넣을지 정해지지 않은 파일입니다(tools/package-monitor.mjs 확인)`);
  for (const d of readdirSync(join(root, PUBLIC_DIR), { withFileTypes: true }).sort(byName)) {
    if (d.isDirectory() && d.name === 'fonts') {
      // 화면 글꼴: 서버가 주는 이름(FONT_FILES)과 사용권만
      const want = new Set([...FONT_FILES, FONT_LICENSE]);
      for (const f of readdirSync(join(root, FONT_DIR), { withFileTypes: true }).sort(byName)) {
        if (!f.isFile() || !want.has(f.name)) throw unknown(`${FONT_DIR}/${f.name}`);
        addFile(`${FONT_DIR}/${f.name}`);
      }
      for (const f of want) if (!existsSync(join(root, FONT_DIR, f))) throw new Error(`화면 글꼴 파일이 없습니다: ${FONT_DIR}/${f}`);
      continue;
    }
    if (!d.isFile() || !/\.(html|css|js)$/.test(d.name)) throw unknown(`${PUBLIC_DIR}/${d.name}`);
    addFile(`${PUBLIC_DIR}/${d.name}`);
  }
  // 뉴스 출처 설정. 받는 PC 에는 저장소가 없어 일일 브리핑 웹 주소를 알 수 없으므로 여기서 적어 준다(기본 설정으로 묶을 때는 그대로)
  const cfg = JSON.parse(readFileSync(join(root, 'config.json'), 'utf8').replace(/^\uFEFF/, ''));
  const site = cfg.site?.url || (includeSettings ? pagesUrl(root) : '');
  if (site && !cfg.site?.url) addData('config.json', `${JSON.stringify({ ...cfg, site: { ...cfg.site, url: site } }, null, 2)}\n`);
  else addFile('config.json');
  // 외부 패키지(Claude SDK 와 그것이 쓰는 것)
  const deps = {};
  for (const p of packageClosure(root, graph.packages)) {
    for (const rel of packageFiles(root, p)) addFile(rel);
    const name = p.slice(p.lastIndexOf('node_modules/') + 'node_modules/'.length);
    if (graph.packages.includes(name)) deps[name] = JSON.parse(readFileSync(join(root, p, 'package.json'), 'utf8')).version;
  }
  addData('package.json', `${JSON.stringify({ name: 'news-monitor', version: MONITOR_VERSION, private: true, description: '보안뉴스 모니터(배포판)', type: 'module', engines: { node: '>=22' }, dependencies: deps }, null, 2)}\n`);
  addData('news-monitor.bat', batText(root));

  // 만든 PC 의 설정과 키
  let rules = 0;
  let settings = false;
  if (includeSettings) {
    const p = join(dir, 'settings.json');
    if (existsSync(p)) {
      let s;
      try {
        s = validateSettings(migrateSettings(JSON.parse(readFileSync(p, 'utf8'))).settings); // 옛 판 설정도 지금 판으로(옛 기본 긴급 소리 → 사이렌)
      } catch (err) {
        throw new Error(`모니터 설정(${p})을 읽지 못했습니다: ${err.message}`);
      }
      s.muteUntil = 0; // '잠시 끄기'는 만든 PC 에서의 일
      addData(`${DATA}/settings.json`, `${JSON.stringify(s, null, 2)}\n`);
      settings = true;
      rules = s.rules.length;
    } else log(`모니터 설정 파일이 없어 기본 설정으로 묶습니다: ${p}`);
  }
  let key = null;
  if (includeKey) {
    key = await (loadKey ?? (() => keyStore(dir).load()))();
    if (key && !validKey(key)) throw new Error('저장된 API 키의 모양이 올바르지 않습니다');
    // 저장한 때를 함께 적는다: 받는 PC 의 이전 버전에 더 나중에 저장한 키가 있으면 그 키를 이어 쓴다(adopt.mjs)
    if (key) addData(`${DATA}/${KEY_IMPORT_FILE}`, keyImportText(key, keyStore(dir).info().savedAt));
    else log('저장된 Claude API 키가 없어 키 없이 묶습니다(받는 PC 의 화면 [설정]에서 등록).');
  }
  // 회사 표시: 화면 로고(쓸 수 있는 PNG 일 때), 보고서 양식(다시 읽어 쓸 수 있는 정리본일 때)과 그 등록 정보
  const brand = [];
  if (includeBrand) {
    const logo = brandLogo(dir);
    if (logo) {
      addData(`${BRAND}/logo.png`, logo.data);
      brand.push('logo');
    } else if (existsSync(join(dir, 'brand', 'logo.png'))) log('brand/logo.png 가 쓸 수 있는 PNG(1MB 안)가 아니어서 넣지 않습니다.');
    const tpl = join(dir, ...TEMPLATE_FILE);
    if (existsSync(tpl)) {
      let frame = null;
      try {
        frame = readTemplateFile(tpl);
      } catch (err) {
        log(`등록한 보고서 양식을 읽지 못해 넣지 않습니다: ${err.message}`);
      }
      if (frame && usableTemplate(frame)) {
        addData(`${BRAND}/report-template.pptx`, readFileSync(tpl));
        const info = tpl.replace(/\.pptx$/i, '.json');
        if (existsSync(info)) addData(`${BRAND}/report-template.json`, readFileSync(info));
        brand.push('template');
      } else if (frame) log('등록한 보고서 양식의 슬라이드 크기가 A4 가로(780×540pt)가 아니어서 넣지 않습니다.');
    }
  }
  if (runtime) {
    addData('runtime/node.exe', runtime.exe);
    addData('runtime/LICENSE', runtime.license);
  }
  const keyHint = key ? key.slice(-4) : '';
  addData(README, readmeText({ version: MONITOR_VERSION, nodeVersion: runtime?.version || '', keyHint, settings, rules, brand, site }));

  for (const f of files) if (FORBIDDEN.some((re) => re.test(f.rel))) throw new Error(`넣으면 안 되는 파일입니다: ${f.rel}`);
  const entries = files.map((f) => ({ name: `${top}/${f.rel}`, data: f.data, mtime: f.mtime }));
  mkdirSync(outDir, { recursive: true });
  const file = join(outDir, `news-monitor-${MONITOR_VERSION}-windows${runtime ? '-x64' : ''}${key ? '-키포함' : ''}.zip`);
  const buf = zipToBuffer(entries);
  writeOver(file, buf);
  verifyPackage(file, entries, { top, key });
  return { file, top, count: entries.length, bytes: buf.length, sha256: sha256(buf), keyHint, settings, rules, brand, runtime: runtime?.version || '' };
}

// ------------------------------------------------------------------ 명령줄

async function main(argv) {
  const flags = new Set(['--no-key', '--no-settings', '--no-runtime', '--no-brand']);
  const valued = new Set(['--node', '--out']);
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    if (flags.has(argv[i])) opts[argv[i]] = true;
    else if (valued.has(argv[i]) && argv[i + 1] !== undefined) opts[argv[i]] = argv[++i];
    else throw new Error(`알 수 없는 옵션입니다: ${argv[i]} (쓸 수 있는 것: --no-key, --no-settings, --no-brand, --no-runtime, --node 버전, --out 폴더)`);
  }
  const outDir = resolve(opts['--out'] ?? join(REPO, 'dist'));
  const runtime = opts['--no-runtime'] ? null : await nodeRuntime(String(opts['--node'] ?? DEFAULT_NODE).replace(/^v/, ''), join(outDir, '.cache'));
  const r = await buildMonitorPackage({ outDir, includeKey: !opts['--no-key'], includeSettings: !opts['--no-settings'], includeBrand: !opts['--no-brand'], runtime });
  const what = [
    r.settings ? `모니터 설정(알림 규칙 ${r.rules}개)` : '기본 설정',
    r.keyHint ? `Claude API 키(끝 ${r.keyHint})` : 'API 키 없음',
    r.brand.length ? [r.brand.includes('logo') && '화면 로고', r.brand.includes('template') && '보고서 회사 양식'].filter(Boolean).join('·') : '회사 표시 없음',
    r.runtime ? `Node.js v${r.runtime}` : 'Node.js 없음(받는 PC 에 설치 필요)',
  ];
  console.log(`\n보안뉴스 모니터 배포판을 만들고 다시 읽어 확인했습니다(버전 ${MONITOR_VERSION}):`);
  console.log(`  ${r.file}`);
  console.log(`  ${mb(r.bytes)} · 파일 ${r.count}개 · SHA-256 ${r.sha256}`);
  console.log(`  담긴 것: ${what.join(' · ')}`);
  if (r.keyHint) console.log('  주의: 이 zip 에는 API 키가 평문으로 들어 있습니다. 비밀번호처럼 다루세요(메일·메신저·공유 폴더에 올리지 말 것).');
}

const isMain = () => {
  if (!process.argv[1]) return false;
  const a = resolve(process.argv[1]);
  const b = fileURLToPath(import.meta.url);
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
};
if (isMain()) {
  main(process.argv.slice(2)).catch((err) => {
    console.error(`배포판을 만들지 못했습니다: ${err.message}`);
    process.exitCode = 1;
  });
}
