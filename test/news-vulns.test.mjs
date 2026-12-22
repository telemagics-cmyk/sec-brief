import assert from 'node:assert/strict';
import { test } from 'node:test';
import { arrangeNews, clusterItems, selectNews } from '../src/news.mjs';
import { cleanProduct, cleanVendor, impactText, kevTitleKo, nameOf, productFromDescription, productTokens, selectCritical, selectExploited } from '../src/vulns.mjs';

const NOW = new Date('2026-10-23T06:30:00Z');
const at = (h) => new Date(NOW.getTime() - h * 3600 * 1000);
const item = (title, outlet, extra = {}) => ({
  title,
  link: `https://news.example/${encodeURIComponent(outlet)}/${encodeURIComponent(title).slice(0, 40)}`,
  outlet,
  lang: /[가-힣]/.test(title) ? 'ko' : 'en',
  kind: 'security',
  published: at(3),
  description: '',
  ...extra,
});

test('같은 사건은 매체가 달라도 한 묶음, 흔한 낱말만 겹치면 따로', () => {
  const items = [
    item('놀유니버스, 시스템 취약점 뚫려 임직원 개인정보 유출', '보안뉴스'),
    item('놀유니버스 임직원 개인정보 유출…"비정상 접근 차단"', '연합뉴스TV'),
    item('놀유니버스, 해킹으로 임직원 정보 유출 확인', '매일일보'),
    item('연세대 포털 해킹으로 개인정보 유출…학번·연락처 포함', '서울신문'),
    item('LiteLLM release pipeline hacked to distribute info-stealer malware', 'BleepingComputer'),
    item('LiteLLM Suspects GitHub Token Leak Behind Malicious Package Release', 'The Hacker News'),
    item('Capcom confirms data breach affecting 11.7 million accounts', 'BleepingComputer'),
  ];
  const groups = clusterItems(items).map((g) => g.map((i) => i.outlet).sort().join('+'));
  assert.ok(groups.includes('매일일보+보안뉴스+연합뉴스TV'), groups.join(' | '));
  assert.ok(groups.includes('서울신문'), '연세대 기사는 따로');
  assert.ok(groups.includes('BleepingComputer+The Hacker News'), 'LiteLLM 은 드문 고유명사로 묶임');
  assert.ok(groups.some((g) => g === 'BleepingComputer'), 'Capcom 은 따로');
});

test('표현만 비슷한 다른 사건(한전·놀유니버스·롯데케미칼·학회)은 따로, 같은 주어(한전)는 한 묶음', () => {
  const items = [
    item('한전, 개인정보 유출 1만1천명 추가 확인…퇴직자·협력사 직원도', '연합뉴스TV'),
    item('한전, 개인정보 유출 1만1천명 추가…퇴직자·협력사 직원 포함', '연합뉴스'),
    item('한전 개인정보 유출 규모 퇴직자·협력사 직원 포함 3만5천 명', '중앙뉴스'),
    item('[국감이슈] 한전 개인정보 유출 3만5528명으로 확대…퇴직자·협력사 직원도 포함', '인더스트리뉴스'),
    item('한전, 개인정보 유출 1만1000명 추가 “조사 과정서 발견”', '국제신문'),
    item('한전 개인정보 유출 3만5528명으로 확대···1만명 추가 확인', '서울파이낸스'),
    item('놀유니버스, 해킹에 임직원 정보 유출…8년 전 퇴직자도 포함', '매일일보'),
    item('놀유니버스, 외부 공격에 개인정보 유출…이용자·임직원 등 피해', 'EBN'),
    item('손명수 의원, 롯데케미칼 퇴직자 5,022명 정보 유출 지적…일부 통지도 누락', '데일리시큐'),
    item('국내 학회·협회도 해킹 피해…개인정보 유출 규모 3만~5만명 추정', '매일일보'),
    item('[PHP 파장] 금융권, PHP 취약점 긴급 보안권고... “금융사 웹 API 즉각 점검해야”', '보안뉴스'),
    item('위드네트웍스, 서비스·SBOM·API 연계한 ‘취약점 조합 상관분석’ 제시', '데일리시큐'),
  ];
  const groups = clusterItems(items).map((g) => g.map((i) => i.outlet).sort().join('+'));
  assert.ok(groups.includes('국제신문+서울파이낸스+연합뉴스+연합뉴스TV+인더스트리뉴스+중앙뉴스'), groups.join(' | '));
  assert.ok(groups.includes('EBN+매일일보'), '놀유니버스 두 건');
  assert.ok(groups.includes('데일리시큐') && groups.filter((g) => g === '데일리시큐').length === 2, '롯데케미칼·위드네트웍스는 각자');
  assert.ok(groups.includes('매일일보'), '학회 기사는 따로');
  assert.ok(groups.includes('보안뉴스'), 'API 만 겹치는 기사는 묶지 않음');
});

test('제목 주어 뽑기', async () => {
  const { subjectOf } = await import('../src/news.mjs');
  assert.equal(subjectOf('[국감이슈] 한전 개인정보 유출 확대'), '한전');
  assert.equal(subjectOf('서울중수청, 금융기관 AI 해킹 사건 수사 않기로'), '서울중수청');
  assert.equal(subjectOf('[속보] 정부, 사이버위기 경보 상향'), '', '일반 주어는 쓰지 않음');
  assert.equal(subjectOf('“북한 인터넷 마비, 디도스 공격 때문”'), '', '북한은 일반 주어');
  assert.equal(subjectOf('LGU+ 홍범식 "해킹 은폐 사실로 확인되면"'), 'LGU+');
});

test('일반 낱말(code execution)만 겹치는 다른 사건은 묶지 않고, 같은 회사 이름(Railway)은 묶는다', () => {
  const items = [
    item('Node.js Brotli Decoder Bug Could Allow Remote Code Execution in All Supported Versions', 'The Hacker News'),
    item('GitLab warns of new max severity code execution vulnerability', 'BleepingComputer'),
    item('Railway Says Intruder May Have Accessed Customer Secrets, Urges Credential Rotation', 'The Hacker News'),
    item('Railway warns devs to rotate secrets after potential breach', 'BleepingComputer'),
    item('Capcom confirms data breach affecting 11.7 million accounts', 'BleepingComputer'),
  ];
  const groups = clusterItems(items).map((g) => g.map((i) => i.title.split(' ')[0]).sort().join('+'));
  assert.ok(groups.includes('Node.js'), groups.join(' | '));
  assert.ok(groups.includes('GitLab'), groups.join(' | '));
  assert.ok(groups.includes('Railway+Railway'), groups.join(' | '));
});

test('선별: 여러 매체 보도가 위로, 홍보·행사·모음 기사는 빠짐, 이미 다룬 주소는 제외', () => {
  const items = [
    item('놀유니버스, 시스템 취약점 뚫려 임직원 개인정보 유출', '보안뉴스'),
    item('놀유니버스 임직원 개인정보 유출…"비정상 접근 차단"', '연합뉴스TV'),
    item('쿠도커뮤니케이션 창립 26주년 기념행사 개최', '데일리시큐'),
    item('랜섬웨어 대응 세미나 개최', '보안뉴스'),
    item('ThreatsDay: AI Secrets Leak, Signal Flaw + 21 More', 'The Hacker News'),
    item('Arista Warns of Critical VeloCloud SQL Injection Zero-Day Exploited in Attacks', 'The Hacker News'),
    item('오래된 해킹 사고 기사', '보안뉴스', { published: at(50) }),
    item('이미 실린 랜섬웨어 기사', '보안뉴스', { link: 'https://news.example/seen' }),
  ];
  const history = { seenUrls: new Set(['https://news.example/seen']), recentNewsTitles: [] };
  const r = selectNews(items, { now: NOW, windowHours: 30, history });
  const titles = [...r.domestic, ...r.international].map((n) => n.title);
  assert.equal(r.domestic[0].outlets.length, 2);
  assert.match(r.domestic[0].title, /놀유니버스/);
  assert.ok(titles.some((t) => /VeloCloud/.test(t)));
  for (const bad of ['창립', '세미나', 'ThreatsDay', '오래된', '이미 실린']) assert.ok(!titles.some((t) => t.includes(bad)), bad);
});

test('일반 IT 매체는 보안 기사만', () => {
  const items = [
    item('삼성 갤럭시핏 4, 3개 색상으로 나온다', '지디넷코리아', { kind: 'general' }),
    item('국내 학회 해킹 피해…개인정보 유출 3만명 추정', '지디넷코리아', { kind: 'general' }),
  ];
  const r = selectNews(items, { now: NOW, windowHours: 30, history: { seenUrls: new Set(), recentNewsTitles: [] } });
  assert.deepEqual(r.domestic.map((n) => n.title), ['국내 학회 해킹 피해…개인정보 유출 3만명 추정']);
});

test('제품 이름 추출(NVD 설명)', () => {
  const cases = [
    ['An issue has been discovered in GitLab CE/EE affecting all versions from 7.0 before 18.11.13', 'GitLab CE/EE'],
    ['VeloCloud Orchestrator (VCO) on-prem has a security issue', 'VeloCloud Orchestrator'],
    ['Wasmtime 39.0.0 before 48.0.4 contains a stack buffer overflow', 'Wasmtime'],
    ['The system control service on affected Kiloview E3 NDI encoder firmware fails', 'Kiloview E3 NDI'],
    ['Improper authentication in AAD App Proxy allows an unauthorized attacker', 'AAD App Proxy'],
    ['Authentication Bypass by Spoofing vulnerability in Brainstorm Force SureCart surecart allows Authentication Abuse.', 'Brainstorm Force SureCart'],
    ['No description provided', ''],
    // 문장 첫머리의 In 은 떼고, 다음 문장까지 이어진 것은 앞 문장만, 문장을 여는 낱말은 제품이 아님
    ['In Eclipse Ditto versions 3.0 to 3.6, an attacker may', 'Eclipse Ditto'],
    ['A flaw was found in VMware Directory Service. Affected versions are', 'VMware Directory Service'],
    ['Multiple issues before 1.2', ''],
  ];
  for (const [d, want] of cases) assert.equal(productFromDescription(d), want, d);
});

// 2026-12: 브리핑 당일의 고위험 CVE 는 NVD 분석 전이라 이름이 없다(15일치 872묶음 중 314묶음) → CVE.org 의 제조사 기록으로
test('취약점 이름: NVD 의 CPE → 설명(기록과 같은 것을 가리킬 때) → CVE.org 의 제조사 기록', () => {
  const row = (cna, description, extra = {}) => ({ id: 'CVE-2026-1', cna, description, cpe: null, ...extra });
  const label = (r, names) => nameOf(r, names).label;
  const cases = [
    // 설명에 이름이 없는 것
    [row('disclosure@vulncheck.com', 'An OS command injection vulnerability in the mailbox component allows a remote attacker'), [{ vendor: 'Zimbra', product: 'Collaboration' }], 'Zimbra Collaboration'],
    [row('50a63c94-1ea7-4568-8c11-eb79e7c5a2b5', 'Memory overflow leading to unintended control flow'), [{ vendor: 'NetScaler', product: 'ADC' }], 'NetScaler ADC'],
    // 함수·부품 이름을 제품으로 잘못 뽑은 것은 기록으로
    [row('security@vmware.com', 'A flaw in VMware Directory Service. Affected versions are'), [{ vendor: 'VMware', product: 'vCenter' }], 'VMware vCenter'],
    // 마이크로소프트의 기록은 플랫폼('Windows 10 Version 1607')이라 설명 쪽
    [row('secure@microsoft.com', 'Use after free in Windows Kernel allows an authorized attacker'), [{ vendor: 'Microsoft', product: 'Windows 10 Version 1607' }], 'Microsoft Windows Kernel'],
    // 회사 이름이 겹쳐 두 번 나오지 않게, 회사 꼴은 뗌
    [row('security@apache.org', 'Improper Input Validation'), [{ vendor: 'Apache Software Foundation', product: 'Apache Tomcat' }], 'Apache Tomcat'],
    [row('chrome-cve-admin@google.com', 'Use after free in Media'), [{ vendor: 'Google', product: 'Chrome' }], 'Google Chrome'],
    [row('support@hackerone.com', 'A flaw in the permission model'), [{ vendor: 'nodejs', product: 'node' }], 'Node.js'],
    [row('psirt@arista.com', 'On affected platforms running'), [{ vendor: 'Arista Networks', product: 'EOS' }], 'Arista EOS'],
    // 시스코가 번호를 준 Splunk 취약점은 Splunk
    [row('psirt@cisco.com', 'In Splunk Enterprise versions below 10.0'), [{ vendor: 'Splunk', product: 'Splunk Enterprise' }], 'Splunk Enterprise'],
    // 조정 기관의 기록은 회사 칸이 저장소 주인 이름 — 설명의 이름을 쓰되 주인 이름은 붙이지 않음
    [row('security-advisories@github.com', 'Open WebUI is a self-hosted platform. Prior to 0.6.35'), [{ vendor: 'open-webui', product: 'open-webui' }], 'Open WebUI'],
    // 기록에 빈 말만 있으면 설명, 아무것도 없으면 빈 이름
    [row('cve@mitre.org', 'An issue was discovered in Foo Bar 1.2'), [{ vendor: 'n/a', product: 'n/a' }], 'Foo Bar'],
    [row('cve@mitre.org', '** RESERVED **'), [], ''],
    [row('x@y', '', { cpe: { vendor: 'apache', product: 'tomcat' } }), [{ vendor: 'Other', product: 'Thing' }], 'Apache Tomcat'],
  ];
  for (const [r, names, want] of cases) assert.equal(label(r, names), want, r.description);
  // 너무 긴 이름은 낱말 사이에서 자르고, 온전한 제품 이름은 따로 남는다
  const long = nameOf(row('psirt@cisco.com', 'A vulnerability in the web server allows'), [{ vendor: 'Cisco', product: 'Cisco Secure Firewall Adaptive Security Appliance (ASA) Software' }]);
  assert.equal(long.label, 'Cisco Secure Firewall Adaptive Security…');
  assert.match(long.product, /Appliance Software$/);
  assert.deepEqual(['SAP_SE', 'Progress Software Corporation', 'Hewlett Packard Enterprise (HPE)', 'The Linux Foundation', 'hiroaki.com', 'n/a', 'Software'].map(cleanVendor), ['SAP', 'Progress', 'HPE', 'Linux Foundation', '', '', 'Software']);
  assert.deepEqual(['Firefox 146.0.1', 'FireBox – WooCommerce Popup Builder, Exit Intent Popups', 'n/a', 'Chrome™'].map(cleanProduct), ['Firefox', 'FireBox', '', 'Chrome']);
});

test('KEV 제목 한국어화', () => {
  assert.equal(
    kevTitleKo({ vendor: 'Plex', product: 'Media Server', name: 'Plex Media Server External Control of File Name or Path Vulnerability' }),
    'Plex Media Server 파일 이름·경로 외부 제어 취약점',
  );
  assert.equal(
    kevTitleKo({ vendor: 'Microsoft', product: 'Windows', name: 'Microsoft Windows Some Unusual Weird Thing Vulnerability', cwes: ['CWE-416'] }),
    'Microsoft Windows 해제 후 사용(UAF) 취약점',
  );
});

test('영향 설명', () => {
  assert.equal(
    impactText({ vector: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H' }),
    '원격에서 인증 없이 사용자 개입 없이 공격 가능 — 시스템 장악 우려',
  );
  assert.match(impactText({ vector: 'CVSS:4.0/AV:N/AC:L/AT:N/PR:L/UI:N/VC:H/VI:N/VA:N/SC:N/SI:N/SA:N' }), /중요 정보 노출 우려/);
});

const nvd = (id, score, extra = {}) => ({
  id,
  published: '2026-10-22T10:00:00',
  status: 'Received',
  cna: 'security@example.org',
  description: 'Example product before 1.2 allows remote code execution.',
  cvss: { score, version: '3.1', vector: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H' },
  ssvc: null,
  cwes: [],
  refs: [],
  cpe: null,
  kev: null,
  ...extra,
});

test('고위험: 같은 공지 주소의 CVE 는 한 묶음, 벤더당 2묶음까지, 오래된 번호는 뒤로', () => {
  const hpeRef = [{ url: 'https://support.hpe.com/hpesc/public/docDisplay?docId=hpesbnw05162en_us&docLocale=en_US', tags: [] }];
  const rows = [
    ...Array.from({ length: 5 }, (_, i) => nvd(`CVE-2026-7984${i}`, 10, { cna: 'security-alert@hpe.com', description: 'No description provided', refs: hpeRef })),
    nvd('CVE-2026-1', 9.8, { cna: 'secure@microsoft.com', description: 'Missing authentication in Exchange Server allows', refs: [{ url: 'https://msrc.microsoft.com/a', tags: [] }] }),
    nvd('CVE-2026-2', 9.8, { cna: 'secure@microsoft.com', description: 'Use after free in Windows Kernel allows', refs: [{ url: 'https://msrc.microsoft.com/b', tags: [] }] }),
    nvd('CVE-2026-3', 9.8, { cna: 'secure@microsoft.com', description: 'Improper authentication in SharePoint Server allows', refs: [{ url: 'https://msrc.microsoft.com/c', tags: [] }] }),
    nvd('CVE-2021-48014', 9.8, { cna: 'disclosure@vulncheck.com', description: 'FineReport 9.0 contains a path traversal vulnerability' }),
    nvd('CVE-2026-4', 8.0),
  ];
  const r = selectCritical({ nvdRows: rows, watch: ['HPE', 'Microsoft'], today: '2026-10-23', limit: 5 });
  assert.equal(r.total, 9, '9.0 이상만');
  const hpe = r.shown.find((g) => g.vendor === 'HPE');
  assert.equal(hpe.ids.length, 5);
  assert.match(hpe.ko.title, /HPE 공지 hpesbnw05162/);
  assert.equal(r.shown.filter((g) => g.vendor === 'Microsoft').length, 2, '벤더당 2묶음');
  assert.ok(r.shown.findIndex((g) => g.id === 'CVE-2021-48014') === -1 || r.shown.at(-1).id === 'CVE-2021-48014');
});

test('고위험: 관심 제품·KISA 권고는 제품 이름으로만 맞춘다(설명 속 PHP 로 Joomla 를 잡지 않음)', () => {
  const rows = [
    nvd('CVE-2026-102785', 10, { cna: 'security@joomla.org', description: 'An unrestricted file upload in Joomla allows uploading PHP files.' }),
    nvd('CVE-2026-110264', 10, { cna: 'cve@gitlab.com', description: 'An issue has been discovered in GitLab CE/EE affecting all versions before 18.11.13' }),
  ];
  const advisories = [
    { title: 'PHP 보안취약점(PHP2Shell) 관련 기업 보안 대응 수칙', url: 'https://www.boho.or.kr/1' },
    { title: 'GitLab 제품 보안 업데이트 권고', url: 'https://www.boho.or.kr/2' },
  ];
  const r = selectCritical({ nvdRows: rows, advisories, watch: ['PHP', 'GitLab'], today: '2026-10-23' });
  const joomla = r.shown.find((g) => g.id === 'CVE-2026-102785');
  const gitlab = r.shown.find((g) => g.id === 'CVE-2026-110264');
  assert.equal(joomla.flags.kisa, '');
  assert.equal(joomla.flags.watch, '');
  assert.match(gitlab.flags.kisa, /GitLab/);
  assert.equal(gitlab.flags.watch, 'GitLab');
  assert.equal(r.shown[0].id, 'CVE-2026-110264');
});

test('고위험: 제조사 기록의 이름으로 관심 제품·KISA 권고·뉴스 보도를 맞추고, 저장소 이름(mcp-atlassian)은 관심 제품이 아님', () => {
  const rows = [
    nvd('CVE-2026-201', 9.8, { cna: 'disclosure@vulncheck.com', description: 'An OS command injection vulnerability in the mailbox component allows' }),
    nvd('CVE-2026-202', 9.8, { cna: 'security-advisories@github.com', description: 'mcp-atlassian before 0.12 allows remote code execution' }),
    // NVD 는 CNA 주소에 대문자를 섞어 주기도 한다
    nvd('CVE-2026-203', 9.8, { cna: 'PSIRT@sonicwall.com', description: 'A stack overflow in the management interface allows' }),
  ];
  const cna = new Map([
    ['CVE-2026-201', { names: [{ vendor: 'Zimbra', product: 'Collaboration' }], affected: [{ vendor: 'Zimbra', product: 'Collaboration', ranges: [{ ee: '10.1.13' }] }] }],
    ['CVE-2026-202', { names: [{ vendor: 'sooperset', product: 'mcp-atlassian' }], affected: [] }],
  ]);
  const watch = ['Zimbra', 'Atlassian', 'SonicWall'];
  const byId = (r) => Object.fromEntries(r.shown.map((g) => [g.id, g]));
  const g = byId(selectCritical({ nvdRows: rows, cna, watch, newsText: 'Zimbra 메일 서버 노린 공격 확산', advisories: [{ title: 'Zimbra 제품 보안 업데이트 권고', url: 'https://www.boho.or.kr/z' }], today: '2026-12-22' }));
  assert.equal(g['CVE-2026-201'].label, 'Zimbra Collaboration');
  assert.equal(g['CVE-2026-201'].flags.watch, 'Zimbra');
  assert.match(g['CVE-2026-201'].flags.kisa, /Zimbra/);
  assert.match(g['CVE-2026-201'].ko.title, /^Zimbra Collaboration /);
  assert.deepEqual(g['CVE-2026-201'].affected, [{ vendor: 'Zimbra', product: 'Collaboration', ranges: [{ ee: '10.1.13' }] }], 'NVD 에 구간이 없으면 제조사 기록의 구간');
  assert.equal(g['CVE-2026-202'].flags.watch, '', '저장소 이름 속의 회사 이름');
  assert.equal(g['CVE-2026-203'].flags.watch, 'SonicWall');
  // 기록이 없으면(CVE.org 가 안 되는 날) 전과 같이 번호나 설명의 이름으로
  assert.equal(byId(selectCritical({ nvdRows: rows, watch, today: '2026-12-22' }))['CVE-2026-201'].flags.watch, '');
  // 뉴스에서 찾을 낱말: 흔한 말(package·extension·secrets)은 빼고
  assert.deepEqual(productTokens('Zimbra Collaboration', 'Zimbra'), []);
  assert.deepEqual(productTokens('Mitel MiCollab', 'Mitel'), ['MiCollab']);
  assert.deepEqual(productTokens('Browser Extension Package Secrets', 'Acme'), []);
});

test('고위험: 한 공지에 제품이 여럿이면 제품 이름들을 넘기고, 한 취합처에서 쏟아진 것은 2묶음까지', () => {
  const adv = [{ url: 'https://www.fortiguard.com/psirt/FG-IR-26-1', tags: [] }];
  const rows = [
    nvd('CVE-2026-301', 9.9, { cna: 'psirt@fortinet.com', description: 'An improper authentication vulnerability', refs: adv }),
    nvd('CVE-2026-302', 9.8, { cna: 'psirt@fortinet.com', description: 'A heap overflow', refs: adv }),
    nvd('CVE-2026-303', 9.8, { cna: 'psirt@fortinet.com', description: 'A path traversal', refs: adv }),
    ...['Tenda', 'TOTOLINK', 'Edimax', 'D-Link'].map((v, i) => nvd(`CVE-2026-31${i}`, 9.8, { cna: 'cna@vuldb.com', description: `A vulnerability was found in ${v} AC${i}0 1.0. This affects the function x` })),
    nvd('CVE-2026-320', 9.1, { cna: 'security@apache.org', description: 'Apache Tomcat before 11.0 allows' }),
  ];
  const cna = new Map([
    ['CVE-2026-301', { names: [{ vendor: 'Fortinet', product: 'FortiOS' }], affected: [] }],
    ['CVE-2026-302', { names: [{ vendor: 'Fortinet', product: 'FortiWeb' }], affected: [] }],
    ['CVE-2026-303', { names: [{ vendor: 'Fortinet', product: 'FortiOS' }], affected: [] }],
  ]);
  const r = selectCritical({ nvdRows: rows, cna, today: '2026-12-22', limit: 5 });
  const forti = r.shown.find((g) => g.vendor === 'Fortinet');
  assert.deepEqual(forti.products, ['Fortinet FortiOS', 'Fortinet FortiWeb']);
  assert.equal(forti.ko.target, 'Fortinet FortiOS 외 1개 제품');
  assert.equal(r.shown.filter((g) => g.cna === 'cna@vuldb.com').length, 2, '가정용 공유기 넷 중 둘만');
  assert.ok(r.shown.some((g) => g.id === 'CVE-2026-320'), '남은 자리는 다른 제조사로');
  assert.equal(r.shown.find((g) => g.id === 'CVE-2026-320').products, undefined, '제품이 하나면 넣지 않음');
});

test('고위험: 가정용 공유기·카메라는 감점(빼지는 않음), 관심 제품이거나 뉴스에 나오면 그대로 위로', () => {
  const rows = () => [
    nvd('CVE-2026-401', 9.8, { cna: 'cna@vuldb.com', description: 'A vulnerability was found in Tenda AX9 1.0. This affects the function x' }),
    nvd('CVE-2026-402', 9.1, { cna: 'cve@mitre.org', description: 'Webmin before 2.6 allows' }),
  ];
  const top = (over) => selectCritical({ nvdRows: rows(), today: '2026-12-22', ...over }).shown.map((g) => g.id);
  assert.deepEqual(top({}), ['CVE-2026-402', 'CVE-2026-401']);
  assert.deepEqual(top({ watch: ['Tenda'] }), ['CVE-2026-401', 'CVE-2026-402'], '관심 제품으로 넣었으면 감점하지 않음');
  assert.deepEqual(top({ newsText: 'CVE-2026-401 악용한 봇넷 확산' }), ['CVE-2026-401', 'CVE-2026-402']);
  // 비슷한 글자가 든 다른 제품은 감점하지 않음
  const flags = selectCritical({ nvdRows: [nvd('CVE-2026-403', 9.8, { description: 'Extended Linkage before 2.0 allows' }), nvd('CVE-2026-404', 9.8, { description: 'D-Link DIR-600L before 2.0 allows' })], today: '2026-12-22' }).shown.map((g) => g.flags.homeDevice);
  assert.deepEqual(flags, [false, true]);
});

test('악용 확인: 이미 다룬 CVE 는 빼고, 최근 등재 순', () => {
  const kevItems = [
    { id: 'CVE-1', vendor: 'A', product: 'Alpha', name: 'A Alpha SQL Injection Vulnerability', dateAdded: '2026-10-21', due: '2026-11-11', ransomware: 'Known', description: 'x', cwes: ['CWE-89'], vendorLinks: [] },
    { id: 'CVE-2', vendor: 'B', product: 'Beta', name: 'B Beta Path Traversal Vulnerability', dateAdded: '2026-10-22', due: '2026-11-12', ransomware: 'Unknown', description: 'y', cwes: [], vendorLinks: ['https://b.example/adv'] },
    { id: 'CVE-3', vendor: 'C', product: 'Gamma', name: 'C Gamma Vulnerability', dateAdded: '2026-10-22', due: '', ransomware: 'Unknown', description: 'z', cwes: [], vendorLinks: [] },
  ];
  const r = selectExploited({ kevItems, seenIds: new Set(['CVE-3']) });
  assert.deepEqual(r.shown.map((v) => v.id), ['CVE-2', 'CVE-1']);
  assert.equal(r.shown[1].ransomware, true);
  assert.equal(r.shown[0].ko.title, 'B Beta 경로 조작 취약점');
  assert.deepEqual(r.shown[0].links, ['https://b.example/adv']);
});

test('뉴스 배치: 국내·해외는 언론사(언어)로, 중요한 순서 위 10건 중 국내가 5건보다 많으면 통합 7:3, 아니면 5:5', () => {
  const mk = (ids) => ids.map((id) => ({ id, region: id[0] === 'd' ? 'domestic' : 'international' }));
  // 국내 언론이 많은 날: 위 10건 중 국내 8건 → 통합, 순서 그대로 국내 7 : 해외 3
  const a = arrangeNews(mk(['d1', 'd2', 'i1', 'd3', 'd4', 'd5', 'i2', 'd6', 'd7', 'd8', 'i3', 'i4', 'd9']));
  assert.equal(a.merged, true);
  assert.deepEqual(a.order, ['d1', 'd2', 'i1', 'd3', 'd4', 'd5', 'i2', 'd6', 'd7', 'i3']);
  assert.deepEqual([a.domestic.length, a.international.length], [7, 3]);
  // 해외가 모자라면 남은 국내로 채워 10건
  const b = arrangeNews(mk(['d1', 'd2', 'd3', 'd4', 'd5', 'd6', 'i1', 'd7', 'd8', 'd9']));
  assert.equal(b.merged, true);
  assert.deepEqual(b.order, ['d1', 'd2', 'd3', 'd4', 'd5', 'd6', 'i1', 'd7', 'd8', 'd9']);
  // 국내가 많지 않은 날: 국내 5 | 해외 5, 각자 중요한 순서
  const c = arrangeNews(mk(['i1', 'd1', 'i2', 'd2', 'i3', 'd3', 'i4', 'd4', 'i5', 'd5', 'd6', 'i6']));
  assert.equal(c.merged, false);
  assert.deepEqual(c.domestic.map((x) => x.id), ['d1', 'd2', 'd3', 'd4', 'd5']);
  assert.deepEqual(c.international.map((x) => x.id), ['i1', 'i2', 'i3', 'i4', 'i5']);
  // 비율은 설정으로
  const d = arrangeNews(mk(['d1', 'd2', 'd3', 'i1', 'd4', 'i2']), { domesticLimit: 2, internationalLimit: 2, mergedDomestic: 3, mergedInternational: 1 });
  assert.equal(d.merged, true);
  assert.deepEqual(d.order, ['d1', 'd2', 'd3', 'i1']);
});
