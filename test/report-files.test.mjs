// 보고서 파일(Word·PowerPoint·HTML): 까다로운 글(XML 기호·제어 문자·한자·방향 바꿈 문자·위험한 주소·아주 긴 글)로 만들어도
// 묶음 안 XML 이 올바르고, 연결·관계가 맞고, 보이지 않는 글자·한자·위험한 주소가 들어가지 않는지 본다.
// (실제 Word·PowerPoint 로 여는 확인은 개발 PC 에서 따로 했다 — 이 시험은 파일 구조만)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildDocx } from '../src/monitor/report/docx.mjs';
import { buildHtml, HTML_CSP } from '../src/monitor/report/html.mjs';
import { buildModel, scopeText } from '../src/monitor/report/model.mjs';
import { buildPptx, measure, usableTemplate } from '../src/monitor/report/pptx.mjs';
import { exportTemplate, parseTemplate } from '../src/monitor/report/template.mjs';
import { crc32, unzip, zipToBuffer } from '../src/monitor/report/zip.mjs';

const NAUGHTY = `<b>&amp;"'</b> \u0001\u0008\u000b \u{6F22}\u{5B57}표기 \uD800 끝 \u{202E}거꾸로\u{202C} \u{200B}숨김 😀 \u{FEFF}`;
const LONG = '아주 긴 문장입니다 '.repeat(80);

/** 새 형식(1.5.1~, report.json 5판) */
function rawReport(n = 1) {
  const rep = (s) => Array.from({ length: n }, () => s).join(' ');
  return {
    kind: '침해사고',
    title: `가나다전지 ${NAUGHTY}`,
    headline: rep(`동종업계 제조사가 랜섬웨어에 감염됐습니다. ${NAUGHTY}`),
    risk: { level: '높음', reason: rep('같은 VPN 장비를 씁니다.') },
    summary: [{ label: '무슨 일', text: NAUGHTY }, { label: '피해', text: LONG }, { label: NAUGHTY, text: '세 번째 요점' }, '꼬리표 없는 요점'],
    facts: [
      { category: '피해 대상', items: [{ text: NAUGHTY, sources: [2], memo: [1] }, { text: LONG, sources: [], memo: [2] }] },
      { category: NAUGHTY, items: Array.from({ length: 8 * n }, (_, i) => ({ text: `{F${i + 3}} 확인된 사실 ${i} ${rep('생산 차질')}`, sources: [3, 99], memo: [i + 3] })) },
      { category: '빈 분류', items: [] },
    ],
    timeline: Array.from({ length: 12 }, (_, i) => ({ date: `2026-12-0${(i % 9) + 1} 10:00`, event: i === 0 ? NAUGHTY : rep(`사건 ${i}`), sources: [1, 2, 99], memo: [] })),
    relevance: { level: '중간', points: [NAUGHTY, LONG] },
    actions: [
      { term: '즉시', title: NAUGHTY, why: LONG, target: NAUGHTY, steps: [NAUGHTY, LONG, ...Array.from({ length: 4 }, (_, i) => rep(`단계 ${i}`))], done: NAUGHTY, owner: '네트워크 담당' },
      { term: '중장기', title: '훈련', why: '', target: '', steps: [rep('모의훈련')], done: '', owner: '' },
      { term: '없는기간', title: '단기로 바뀜', why: '-', target: '-', steps: [], done: '-', owner: NAUGHTY },
    ],
    unknowns: [NAUGHTY],
    infographic: { figures: [{ value: '14개', label: NAUGHTY }, { value: '없음', label: '숫자 없음' }], facts: {}, flow: [], impact: [], open: [] },
  };
}

/** 1.5.0 까지의 형식(report.json 4판): 개요·분석·점검 목록 */
function oldReport(n = 1) {
  const rep = (s) => Array.from({ length: n }, () => s).join(' ');
  return {
    title: `가나다전지 ${NAUGHTY}`,
    headline: rep(`동종업계 제조사가 랜섬웨어에 감염됐습니다. ${NAUGHTY}`),
    risk: { level: '높음', reason: rep('같은 VPN 장비를 씁니다.') },
    summary: [NAUGHTY, LONG, '세 번째 요점'],
    overview: { who: NAUGHTY, when: '2026-12-06', where: '', what: LONG, how: '추정', why: '' },
    timeline: Array.from({ length: 12 }, (_, i) => ({ date: `2026-12-0${(i % 9) + 1} 10:00`, event: i === 0 ? NAUGHTY : rep(`사건 ${i}`), sources: [1, 2, 99] })),
    analysis: [
      { heading: NAUGHTY, points: [{ text: NAUGHTY, sources: [2], confirmed: false }, { text: LONG, sources: [], confirmed: true }] },
      { heading: '피해', points: [{ text: rep('생산 차질'), sources: [3], confirmed: true }] },
    ],
    relevance: { level: '중간', points: [NAUGHTY, LONG] },
    actions: [
      { term: '즉시', title: NAUGHTY, detail: LONG, owner: '네트워크 담당' },
      { term: '중장기', title: '훈련', detail: rep('모의훈련'), owner: '' },
      { term: '없는기간', title: '단기로 바뀜', detail: '-', owner: NAUGHTY },
    ],
    checklist: [NAUGHTY, LONG],
    unknowns: [NAUGHTY],
  };
}

function sources(count = 4) {
  return [
    { n: 1, title: `출발 기사 ${NAUGHTY}`, outlet: '보안뉴스', date: '2026-12-07', url: 'https://news.example.com/a?x=1&y=<2>' },
    { n: 2, title: '위험한 주소', outlet: 'x', date: '', url: 'javascript:alert(1)' },
    { n: 3, title: '아주 긴 주소', outlet: 'y', date: '', url: `https://long.example.com/${'a'.repeat(2100)}` },
    ...Array.from({ length: count }, (_, i) => ({ n: 10 + i, title: `참고 ${i} ${LONG.slice(0, 120)}`, outlet: 'z', date: '2026-12-01', url: `https://ref.example.com/${i}` })),
  ];
}

const META = {
  createdAt: Date.UTC(2026, 11, 7, 5, 30),
  article: { title: `출발 기사 ${NAUGHTY}`, outlet: '보안뉴스', url: 'https://news.example.com/a?x=1&y=<2>', published: Date.UTC(2026, 11, 7, 1, 0) },
  rule: '동종업계 보안 이슈',
  level: 'high',
  matched: ['가나다전지', NAUGHTY],
  model: 'claude-opus-5-5',
  modelName: 'Claude Opus 5.5',
  related: 3,
  searches: 5,
  fetches: 2,
  costUsd: 0.84,
  author: NAUGHTY,
};

/** XML 1.0 이 허용하는 글자만, 태그 짝, 엔티티 */
function checkXml(name, xml) {
  assert.ok(xml.startsWith('<?xml '), `${name}: XML 선언`);
  for (const ch of xml) {
    const c = ch.codePointAt(0);
    const ok = c === 9 || c === 10 || c === 13 || (c >= 0x20 && c <= 0xd7ff) || (c >= 0xe000 && c <= 0xfffd) || c >= 0x10000;
    assert.ok(ok, `${name}: XML 에 쓸 수 없는 글자 U+${c.toString(16)}`);
  }
  const text = (t, where) => {
    assert.ok(!t.includes('<'), `${name}: ${where}에 '<'`);
    assert.ok(!/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/.test(t), `${name}: ${where}에 엔티티가 아닌 '&' — ${t.slice(0, 60)}`);
  };
  const re = /<(\/?)([A-Za-z_][\w.:-]*)((?:\s+[\w.:-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>|<\?xml[^?]*\?>/g;
  const stack = [];
  let last = 0;
  let m;
  while ((m = re.exec(xml))) {
    text(xml.slice(last, m.index), '글');
    last = re.lastIndex;
    if (m[0].startsWith('<?')) continue;
    for (const a of m[3].matchAll(/=\s*(?:"([^"]*)"|'([^']*)')/g)) text(a[1] ?? a[2], `<${m[2]}> 속성`);
    if (m[1]) assert.equal(stack.pop(), m[2], `${name}: 닫는 태그 </${m[2]}> 짝`);
    else if (!m[4]) stack.push(m[2]);
  }
  text(xml.slice(last), '끝');
  assert.deepEqual(stack, [], `${name}: 닫히지 않은 태그`);
}

const visible = (xml) => [...xml.matchAll(/<(?:w|a):t(?:\s[^>]*)?>([^<]*)<\/(?:w|a):t>/g)].map((x) => x[1]).join('\n');
const HANJA = /[\u{3400}-\u{4DBF}\u{4E00}-\u{9FFF}\u{F900}-\u{FAFF}]/u;
const INVISIBLE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u{200B}-\u{200F}\u{202A}-\u{202E}\u{2060}-\u{2069}\u{FEFF}]/u;

function checkPackage(kind, buf) {
  const files = unzip(buf);
  const names = Object.keys(files);
  assert.ok(names.includes('[Content_Types].xml'), `${kind}: [Content_Types].xml`);
  const types = files['[Content_Types].xml'].toString('utf8');
  for (const n of names) {
    if (!/\.(xml|rels)$/.test(n)) continue;
    const xml = files[n].toString('utf8');
    checkXml(`${kind}:${n}`, xml);
    if (n.endsWith('.xml') && !n.startsWith('[')) {
      const ext = n.split('.').pop();
      assert.ok(types.includes(`PartName="/${n}"`) || types.includes(`Extension="${ext}"`), `${kind}: ${n} 의 형식 선언`);
    }
    if (n.endsWith('.rels')) {
      const base = n.replace(/_rels\/[^/]*\.rels$/, '');
      for (const r of xml.matchAll(/<Relationship ([^>]*)\/>/g)) {
        const target = r[1].match(/Target="([^"]*)"/)[1].replace(/&amp;/g, '&');
        if (/TargetMode="External"/.test(r[1])) {
          assert.match(target, /^https?:\/\//, `${kind}: 바깥 연결은 http(s)만 — ${target.slice(0, 40)}`);
          assert.ok(target.length <= 2000, `${kind}: 너무 긴 연결 주소`);
          continue;
        }
        const parts = `${base}${target}`.split('/');
        const out = [];
        for (const p of parts) (p === '..' ? out.pop() : out.push(p));
        const resolved = target.startsWith('/') ? target.slice(1) : out.join('/');
        assert.ok(names.includes(resolved), `${kind}: ${n} 의 대상 ${resolved} 없음`);
      }
    }
  }
  return files;
}

test('보고서 묶음(zip): 만든 것을 다시 풀면 같고, 경로·이름 겹침을 막는다', () => {
  const entries = [
    { name: 'a.xml', data: '<?xml version="1.0"?><a/>' },
    { name: 'b/c.bin', data: Buffer.from([0, 1, 2, 255]) },
    { name: '빈.txt', data: '' },
    { name: 'big.txt', data: 'x'.repeat(100000) },
  ];
  const out = unzip(zipToBuffer(entries));
  for (const e of entries) assert.deepEqual(out[e.name], Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data));
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926, 'CRC-32 표준 값');
  for (const bad of ['../x', '/x', 'a\\b', 'a//b', 'a/./b']) assert.throws(() => zipToBuffer([{ name: bad, data: 'x' }]));
  assert.throws(() => zipToBuffer([{ name: 'A.xml', data: '1' }, { name: 'a.xml', data: '2' }]), /두 번/);
});

test('보고서 내용 정리: 한자·보이지 않는 글자 제거, 길이·개수 제한, 없는 출처 번호는 빼고 쓰인 차례로 다시 번호', () => {
  const m = buildModel(rawReport(), { sources: sources(), meta: META });
  const all = JSON.stringify(m);
  assert.ok(!HANJA.test(all), '한자 없음');
  assert.ok(!INVISIBLE.test(all), '보이지 않는 글자 없음');
  assert.ok(!/\p{Cs}/u.test(all), '짝 없는 서로게이트 없음');
  assert.equal(m.timeline.length, 12);
  assert.deepEqual(m.timeline[0].refs, [1, 2], '99번(없는 출처)은 뺌');
  assert.deepEqual(m.facts[0].items[0].refs, [2]);
  assert.deepEqual(m.facts.map((f) => f.items.length), [2, 8], '빈 분류는 뺌');
  assert.ok(!all.includes('{F'), '메모의 사실 번호 표시는 보고서 글에 남지 않는다');
  assert.deepEqual(m.summary.at(-1), { label: '', text: '꼬리표 없는 요점' });
  assert.deepEqual(m.infographic.figures.map((f) => f.value), ['14개']);
  assert.equal(m.sources[1].title, '위험한 주소');
  assert.equal(m.sources[1].url, '', 'javascript: 주소는 연결하지 않음');
  assert.equal(m.sources[2].url, '', '2000자 넘는 주소는 연결하지 않음(Word·PowerPoint 가 못 엶)');
  assert.equal(m.actions.map((a) => a.term).join(','), '즉시,단기,중장기', '기간 순서, 모르는 기간은 단기');
  assert.deepEqual(m.actions.map((a) => a.no), [1, 2, 3]);
  assert.equal(m.actions[0].steps.length, 6, '조치 단계는 버리지 않는다');
  assert.ok([...m.headline].length <= 220);
  assert.match(scopeText(m), /^관련 보도 3건 · 웹 검색 5회 · 읽은 웹 페이지 2개 · 참고 자료 \d+건$/);
});

test('보고서 내용 정리: 글 속 [n] 표시도 새 번호로 바꾸고, 확인한 출처에 없는 번호는 지운다', () => {
  const src = [
    { n: 1, title: '출발 기사', outlet: 'a', date: '', url: 'https://a.example/1' },
    { n: 2, title: '제조사 공지', outlet: 'b', date: '', url: 'https://b.example/2' },
    { n: 5, title: 'KISA 공지', outlet: 'c', date: '', url: 'https://c.example/5' },
  ];
  const raw = {
    title: '제목',
    headline: '패치가 나왔습니다 [2].',
    risk: { level: '높음', reason: '같은 장비 [5][8].' },
    summary: [{ label: '무슨 일', text: '제조사가 긴급 패치를 냈습니다 [2].' }, { label: '출처', text: '없는 출처 [8] 는 지움.' }, { label: '여럿', text: '여러 개 [2, 5] · 범위 [1-2]' }],
    facts: [{ category: '패치', items: [{ text: '공지 [5]', sources: [5], memo: [1] }] }],
    timeline: [{ date: '2026-12-06', event: '패치 [2]', sources: [2], memo: [] }],
    relevance: { level: '중간', points: [] },
    actions: [{ term: '즉시', title: '패치 적용', why: '공지 [2]', target: '', steps: ['공지 [2] 대로'], done: '', owner: '' }],
    unknowns: [],
  };
  const m = buildModel(raw, { sources: src, meta: META });
  // 쓰인 차례: 1(출발 기사) → 5(확인된 내용) → 2(경과) → 새 번호 1·2·3
  assert.deepEqual(m.sources.map((s) => [s.n, s.title]), [[1, '출발 기사'], [2, 'KISA 공지'], [3, '제조사 공지']]);
  assert.equal(m.headline, '패치가 나왔습니다 [3].');
  assert.equal(m.risk.reason, '같은 장비 [2].');
  assert.deepEqual(m.summary.map((x) => x.text), ['제조사가 긴급 패치를 냈습니다 [3].', '없는 출처 는 지움.', '여러 개 [2][3] · 범위 [1][3]']);
  assert.deepEqual([m.timeline[0].event, m.timeline[0].refs], ['패치 [3]', [3]]);
  assert.deepEqual([m.facts[0].items[0].text, m.facts[0].items[0].refs], ['공지 [2]', [2]]);
  assert.deepEqual([m.actions[0].why, m.actions[0].steps], ['공지 [3]', ['공지 [3] 대로']]);
});

test('옛 보고서(4판까지)도 새 짜임으로: 개요·분석은 확인된 내용으로, 한 문장 조치와 점검 목록도 남긴다', () => {
  const m = buildModel(oldReport(), { sources: sources(), meta: META });
  assert.equal(m.facts[0].category, '사건 개요');
  assert.ok(m.facts[0].items.some((x) => x.text === '언제: 2026-12-06'));
  assert.equal(m.facts.length, 3, '개요 + 분석 두 주제');
  assert.equal(m.facts[1].items[0].confirmed, false);
  assert.ok(m.summary.every((x) => x.label === ''));
  assert.ok(m.actions[0].detail && !m.actions[0].steps.length);
  assert.equal(m.checklist.length, 2);
  const TITLES = ['한눈에 보기', '확인된 내용', '경과', '우리와의 관련성', '조치사항', '점검 목록', '확인 중이거나 엇갈리는 내용', '참고 자료'];
  const heads = [...buildHtml(m).matchAll(/<h2 id="s\d+">\d+\. ([^<]*)<\/h2>/g)].map((x) => x[1]);
  assert.deepEqual(heads, TITLES);
  const docx = visible(checkPackage('docx', buildDocx(m, { now: META.createdAt }))['word/document.xml'].toString('utf8'));
  TITLES.forEach((t, i) => assert.ok(docx.includes(`${i + 1}. ${t}`), t));
  assert.ok(docx.includes('(확인 안 됨)'), '확인되지 않은 분석 표시');
  const titles = slideTexts(checkPackage('pptx', buildPptx(m, { now: META.createdAt }))).map((s) => titleOf(s.xml).replace(/ \(\d+\/\d+\)$/, ''));
  assert.deepEqual([...new Set(titles.slice(1))], TITLES.map((t, i) => `${i + 1}. ${t}`));
});

test('확인된 내용은 자르지 않는다: 사실 40개가 Word·PowerPoint·HTML 에 모두 있고, 이어지는 분류에는 (계속)', () => {
  const raw = rawReport(1);
  const words = Array.from({ length: 40 }, (_, i) => `사실번호${String(i).padStart(2, '0')}끝`);
  raw.facts = [{ category: '유출된 정보', items: words.map((w) => ({ text: `${w} ${'개인정보 항목을 하나도 줄이지 않고 적습니다 '.repeat(5)}`, sources: [1], memo: [] })) }];
  raw.actions[0].steps = Array.from({ length: 6 }, (_, i) => `단계번호${i}끝 ${'확인할 로그와 기간을 적습니다 '.repeat(8)}`);
  const m = buildModel(raw, { sources: sources(), meta: META });
  const slides = slideTexts(unzip(buildPptx(m, { now: META.createdAt })));
  const shown = { Word: visible(unzip(buildDocx(m, { now: META.createdAt }))['word/document.xml'].toString('utf8')), PowerPoint: slides.map((s) => s.text).join('\n'), HTML: buildHtml(m) };
  for (const [k, text] of Object.entries(shown)) {
    for (const w of [...words, ...raw.actions[0].steps.map((x) => x.split(' ')[0])]) assert.ok(text.includes(w), `${k}: ${w}`);
    assert.ok(!text.includes('이하 생략'), `${k}: 줄인 곳 없음`);
  }
  assert.ok(shown.PowerPoint.includes('(계속)'));
});

test('Word 보고서: XML·관계·형식 선언이 올바르고, 글에 한자·보이지 않는 글자·위험한 주소가 없다', () => {
  for (const n of [1, 4]) {
    const m = buildModel(rawReport(n), { sources: sources(n * 6), meta: META });
    const files = checkPackage('docx', buildDocx(m, { now: META.createdAt }));
    const doc = files['word/document.xml'].toString('utf8');
    const shown = visible(doc);
    assert.ok(shown.includes('가나다전지'), '제목');
    assert.ok(shown.includes('&lt;b&gt;&amp;amp;&quot;&apos;&lt;/b&gt;'), '기호는 글자 그대로(이스케이프)');
    assert.ok(!HANJA.test(shown), '한자 없음');
    assert.ok(!INVISIBLE.test(doc), '보이지 않는 글자 없음');
    const rels = files['word/_rels/document.xml.rels'].toString('utf8');
    assert.ok(!rels.includes('javascript:'));
    assert.ok(rels.includes('Target="https://news.example.com/a?x=1&amp;y=%3C2%3E"'), '출발 기사 연결(주소 기호 이스케이프)');
    for (const id of doc.matchAll(/r:id="([^"]+)"/g)) assert.ok(rels.includes(`Id="${id[1]}"`), `관계 ${id[1]}`);
    for (const a of doc.matchAll(/w:anchor="([^"]+)"/g)) assert.ok(doc.includes(`w:name="${a[1]}"`), `책갈피 ${a[1]}`);
    assert.match(files['word/styles.xml'].toString('utf8'), /<w:lang w:val="en-US" w:eastAsia="ko-KR"/, '영문은 영문 글꼴, 한글은 한글 글꼴로 그리게');
  }
});

test('PowerPoint 보고서: XML·관계·슬라이드 목록이 맞고, 쪽 수가 내용 양에 따라 늘며 글이 상자를 넘지 않게 나눈다', () => {
  let prev = 0;
  for (const n of [1, 4]) {
    const m = buildModel(rawReport(n), { sources: sources(n * 6), meta: META });
    const files = checkPackage('pptx', buildPptx(m, { now: META.createdAt }));
    const slides = Object.keys(files).filter((x) => /^ppt\/slides\/slide\d+\.xml$/.test(x));
    const pres = files['ppt/presentation.xml'].toString('utf8');
    assert.equal([...pres.matchAll(/<p:sldId /g)].length, slides.length, 'presentation.xml 의 슬라이드 목록');
    assert.match(pres, /<p:sldSz cx="9906000" cy="6858000"/, 'A4 가로');
    assert.ok(slides.length > prev, `내용이 많으면 슬라이드가 늘어남(${prev} → ${slides.length})`);
    prev = slides.length;
    for (const s of slides) {
      const xml = files[s].toString('utf8');
      assert.ok(!HANJA.test(visible(xml)), `${s}: 한자 없음`);
      assert.ok(!INVISIBLE.test(xml), `${s}: 보이지 않는 글자 없음`);
      const rels = files[s.replace('slides/', 'slides/_rels/').replace('.xml', '.xml.rels')].toString('utf8');
      for (const id of xml.matchAll(/r:id="([^"]+)"/g)) assert.ok(rels.includes(`Id="${id[1]}"`), `${s}: 관계 ${id[1]}`);
      assert.ok(!rels.includes('javascript:'));
    }
  }
  // 줄 수 계산: 좁은 상자는 줄이 늘고, 잘라 낸 글은 상자에 들어간다
  const t = '한국어 문장이 상자 폭을 넘으면 다음 줄로 넘어갑니다 '.repeat(6);
  assert.ok(measure.countLines([{ t }], 200, 12, false) > measure.countLines([{ t }], 600, 12, false));
  const clipped = measure.clipText(t, 300, 12, false, 2);
  assert.ok(measure.countLines([{ t: clipped }], 300, 12, false) <= 2 && clipped.endsWith('…'));
});

// ------------------------------------------------------------------ 작성 줄·구성·회사 양식

const OLD_NOTICE = /초안입니다|사실관계는 원문으로 확인하세요|AI\(Claude\)로/;
const slideTexts = (files) => Object.keys(files)
  .filter((x) => /^ppt\/slides\/slide\d+\.xml$/.test(x))
  .sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]))
  .map((n) => ({ name: n, xml: files[n].toString('utf8'), text: visible(files[n].toString('utf8')) }));
const titleOf = (xml) => visible(xml.match(/<p:sp><p:nvSpPr><p:cNvPr id="2" name="제목"\/>[\s\S]*?<\/p:sp>/)?.[0] ?? '');
// 슬라이드 도형의 세로 자리(pt): [이름, 위, 아래] (도형 묶음 머리 id 1 은 뺀다)
const boxesOf = (xml) => [...xml.matchAll(/<p:cNvPr id="(\d+)" name="([^"]*)"\/>[\s\S]*?<a:off x="(-?\d+)" y="(-?\d+)"\/><a:ext cx="(\d+)" cy="(\d+)"\/>/g)]
  .filter((x) => x[1] !== '1')
  .map((x) => [x[2], Number(x[4]) / 12700, (Number(x[4]) + Number(x[6])) / 12700]);

// 보고서 파일에 작성 도구(Claude·모델 이름)를 적지 않는다(1.4.0) — 머리 정보에 모델 이름이 있어도
const TOOL = /Claude|Opus|Sonnet|조사·작성/;

test('구성(1.5.1~)·작성 도구 이름 없음(1.4.0): 교차 점검 쪽·줄 없음, 참고 자료가 마지막 장, 예전 안내 문구(AI 초안)·Claude·모델 이름 없음', () => {
  const m = buildModel(rawReport(1), { sources: sources(6), meta: META });
  assert.equal(m.check, undefined, '보고서 내용에 교차 점검 칸은 없다');
  // 1.1.x 의 머리 정보·점검 결과를 넘겨도 쓰지 않는다
  const old = buildModel(rawReport(1), { sources: sources(6), meta: { ...META, checkModelName: 'Claude Sonnet 5.5', checkEffort: 'max', applyEffort: 'medium' }, check: { status: 'done', verdict: '크게 고침' } });
  assert.ok(old.check === undefined && !('checkModelName' in old.meta) && !('checkEffort' in old.meta));

  const docxFiles = checkPackage('docx', buildDocx(m, { now: META.createdAt }));
  const docx = visible(docxFiles['word/document.xml'].toString('utf8'));
  assert.ok(!OLD_NOTICE.test(docx), 'Word: 예전 안내 문구 없음');
  assert.ok(docx.includes(`조사 범위: ${scopeText(m)}`), 'Word: 조사 범위는 참고 자료 아래');
  for (const [n, b] of Object.entries(docxFiles)) if (/\.xml$/.test(n)) assert.ok(!TOOL.test(b.toString('utf8')), `Word ${n}: 작성 도구 이름 없음`);
  assert.ok(!docx.includes('교차 점검') && !docx.includes('작성·검증'), 'Word: 교차 점검 글 없음');
  assert.ok(docx.includes('7. 참고 자료') && !docx.includes('점검 목록'), 'Word: 확인 중인 내용(6) 다음 참고 자료(7)가 마지막 장');

  const slides = slideTexts(checkPackage('pptx', buildPptx(m, { now: META.createdAt })));
  for (const s of slides) {
    assert.ok(!OLD_NOTICE.test(s.text), `${s.name}: 예전 안내 문구 없음`);
    assert.ok(!s.text.includes('교차 점검'), `${s.name}: 교차 점검 글 없음`);
  }
  const titles = slides.map((s) => titleOf(s.xml));
  assert.ok(titles[titles.length - 1].startsWith('7. 참고 자료'), `참고 자료가 마지막: ${titles.join(' | ')}`);
  assert.ok(!titles.some((x) => x.startsWith('8.')), '8번 장은 없다');
  assert.ok(slides.some((s) => s.text.includes(`조사 범위: ${scopeText(m)}`) && !s.text.includes(`${scopeText(m)} ·`)), '참고 자료의 조사 범위 줄(작성 도구 없이)');
  const pptxFiles = unzip(buildPptx(m, { now: META.createdAt }));
  for (const [n, b] of Object.entries(pptxFiles)) if (/\.xml$/.test(n)) assert.ok(!TOOL.test(b.toString('utf8')), `PowerPoint ${n}: 작성 도구 이름 없음`);
  const html = buildHtml(m);
  assert.ok(!TOOL.test(html) && !OLD_NOTICE.test(html), 'HTML: 작성 도구 이름·예전 안내 문구 없음');
});

test('HTML 보고서: Word 와 같은 차례, 스크립트·바깥 불러오기 없음, 글은 이스케이프, 연결은 확인한 http(s) 주소만, 출처 번호는 참고 자료로', () => {
  const m = buildModel(rawReport(2), { sources: sources(6), meta: META });
  const html = buildHtml(m);
  assert.ok(html.startsWith('<!doctype html>\n<html lang="ko">'));
  assert.ok(html.includes(`<meta http-equiv="Content-Security-Policy" content="${HTML_CSP}">`));
  assert.match(HTML_CSP, /default-src 'none'/);
  assert.ok(!/script-src/.test(HTML_CSP), '스크립트는 하나도 허용하지 않는다');
  // 태그 안의 글(속성 포함)에 날 것의 < > 가 없다 — NAUGHTY 의 <b> 는 &lt;b&gt; 로
  assert.ok(!/<script|<iframe|<object|<embed|<form|<img|<link|\son\w+=|javascript:/i.test(html), '실행·불러오기 요소 없음');
  assert.ok(html.includes('&lt;b&gt;&amp;amp;&quot;&apos;&lt;/b&gt;'), '글의 기호는 이스케이프');
  assert.ok(!HANJA.test(html) && !INVISIBLE.test(html), '한자·보이지 않는 글자 없음');
  // 바깥 연결: http(s) 만, 새 창·리퍼러 없음
  const hrefs = [...html.matchAll(/href="([^"]*)"/g)].map((x) => x[1]);
  for (const h of hrefs) assert.ok(/^#(s\d+|src-\d+|act-\d+)$/.test(h) || /^https?:\/\//.test(h), `연결 주소: ${h}`);
  for (const a of html.matchAll(/<a href="https?:[^>]*>/g)) assert.ok(a[0].includes('target="_blank" rel="noopener noreferrer"'), a[0]);
  assert.ok(!hrefs.some((h) => h.includes('long.example.com')), '아주 긴 주소는 연결하지 않는다(Word 와 같음)');
  // 출처 번호 연결은 참고 자료에 있는 번호로만
  const ids = new Set([...html.matchAll(/<li id="src-(\d+)">/g)].map((x) => x[1]));
  assert.equal(ids.size, m.sources.length);
  for (const x of html.matchAll(/href="#src-(\d+)"/g)) assert.ok(ids.has(x[1]), `없는 출처로 가는 연결: [${x[1]}]`);
  // 차례: Word 와 같은 장
  const heads = [...html.matchAll(/<h2 id="s\d+">([^<]*)<\/h2>/g)].map((x) => x[1]);
  assert.deepEqual(heads, ['1. 한눈에 보기', '2. 확인된 내용', '3. 경과', '4. 우리와의 관련성', '5. 조치사항', '6. 확인 중이거나 엇갈리는 내용', '7. 참고 자료']);
  assert.equal([...html.matchAll(/<a href="#s\d+">/g)].length, heads.length, '차례 연결');
  // 조치마다 까닭·대상·할 일·완료 기준·담당
  for (const k of ['까닭', '대상', '할 일', '완료 기준', '담당(제안)']) assert.ok(html.includes(`<dt>${k}</dt>`), k);
  assert.ok(html.includes('font-family:Pretendard') && html.includes('data:font/woff2;base64,'), '글꼴을 파일 안에 넣어 어느 PC 에서나 같은 모양');
  assert.ok(html.includes('@media print') && html.includes('size:A4'), '인쇄는 A4');
  // 빈 보고서도 만들 수 있다(안내 문구)
  const empty = buildHtml(buildModel({}, { sources: [], meta: { createdAt: META.createdAt } }));
  assert.ok(empty.includes('참고 자료가 없습니다.') && empty.includes('조치사항을 만들지 못했습니다.') && !empty.includes('확인 중이거나 엇갈리는 내용'));
});

test('회사 양식(정리본) PowerPoint: 양식의 마스터·레이아웃·그림을 쓰고, 글은 양식의 본문 구역 안, 맺음 레이아웃이 있으면 맺음 슬라이드', () => {
  const m = buildModel(rawReport(3), { sources: sources(18), meta: META });
  // 시험용 양식: 내장 모양으로 만든 PPTX 를 양식으로 읽는다(회사 양식 파일은 저장소에 두지 않는다)
  const parsed = parseTemplate(buildPptx(buildModel(rawReport(1), { sources: sources(), meta: META }), { now: META.createdAt }));
  assert.equal(parsed.source, 'template');
  assert.ok(usableTemplate(parsed), 'A4 가로 양식');
  const frame0 = parseTemplate(exportTemplate(parsed, { now: META.createdAt }));
  assert.deepEqual(Object.keys(frame0.layouts).filter((k) => frame0.layouts[k]), Object.keys(parsed.layouts).filter((k) => parsed.layouts[k]), '정리본을 다시 읽어도 같은 레이아웃');
  const frame = { ...frame0, layouts: { ...frame0.layouts, closing: frame0.layouts.cover }, closingColor: 'bg1', coverColor: '0070C0' };

  const builtin = slideTexts(checkPackage('pptx', buildPptx(m, { now: META.createdAt })));
  const files = checkPackage('pptx', buildPptx(m, { now: META.createdAt, frame }));
  const slides = slideTexts(files);
  assert.equal(slides.length, builtin.length + 1, '내용 슬라이드 수는 같고 맺음 한 장이 더 붙는다');
  const last = slides[slides.length - 1];
  assert.equal(titleOf(last.xml), '감사합니다.');
  assert.match(last.xml, /<a:schemeClr val="bg1"\/>/, '맺음 글자색은 양식에서 읽은 색');
  const lastRels = files[last.name.replace('slides/', 'slides/_rels/').replace('.xml', '.xml.rels')].toString('utf8');
  assert.ok(lastRels.includes(`Target="../../${frame.layouts.closing}"`), '맺음 슬라이드는 맺음 레이아웃');
  assert.match(slides[0].xml, /<a:srgbClr val="0070C0"\/>/, '표지 제목은 양식의 표지 글자색');
  const pres = files['ppt/presentation.xml'].toString('utf8');
  assert.equal([...pres.matchAll(/<p:sldMasterId /g)].length, frame.masters.length, '양식의 마스터를 그대로');
  // 본문 슬라이드: 제목 글자색은 양식을 따르고(색 지정 없음) 제목 글꼴은 양식의 제목 글꼴, 글은 본문 구역 안
  const top = frame.area.top + 6 - 0.01;
  const bottom = frame.area.bottom - 4 + 0.01;
  for (const s of slides.slice(1, -1)) {
    const title = s.xml.match(/<p:sp><p:nvSpPr><p:cNvPr id="2" name="제목"\/>[\s\S]*?<\/p:sp>/)[0];
    assert.ok(!title.includes('<a:solidFill>') && title.includes('typeface="+mj-ea"'), `${s.name}: 제목은 양식의 글자색·제목 글꼴`);
    for (const [name, y0, y1] of boxesOf(s.xml)) {
      if (name === '제목' || name === '쪽 번호') continue;
      assert.ok(y0 >= top && y1 <= bottom, `${s.name}: '${name}' ${y0.toFixed(1)}~${y1.toFixed(1)}pt 가 본문 구역(${top.toFixed(1)}~${bottom.toFixed(1)}) 밖`);
    }
  }
  // 크기가 다른 양식(16:9)은 쓰지 않고 내장 모양으로
  const wide = { ...frame, cx: 12192000, cy: 6858000 };
  assert.equal(usableTemplate(wide), false);
  assert.equal(slideTexts(unzip(buildPptx(m, { now: META.createdAt, frame: wide }))).length, builtin.length);
});

test('내장 모양 PowerPoint: 글은 본문 구역(74~498pt) 안, 표지·쪽 번호도 슬라이드 안', () => {
  const m = buildModel(rawReport(4), { sources: sources(24), meta: META });
  for (const s of slideTexts(unzip(buildPptx(m, { now: META.createdAt }))).slice(1)) {
    for (const [name, y0, y1] of boxesOf(s.xml)) {
      if (name === '제목') continue;
      if (name === '쪽 번호') assert.ok(y1 <= 540, `${s.name}: 쪽 번호`);
      else assert.ok(y0 >= 74 - 0.01 && y1 <= 498 + 0.01, `${s.name}: '${name}' ${y0.toFixed(1)}~${y1.toFixed(1)}pt`);
    }
  }
});
