// 보안뉴스 모니터 1.5.0: 사고 소식과 관련 기사(해설·통계·증시·정책) 가르기, 낮춘 기사의 단계·소리,
// 같은 기사 두 번 세지 않기, 오래 꺼져 있던 기간, 알림이 많을 때 빼는 차례. 실제 뉴스·소리는 쓰지 않는다.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_SETTINGS, matchItem, validateSettings } from '../src/monitor/rules.mjs';
import { storyKind } from '../src/monitor/story.mjs';
import { createMonitor, loadState, trimAlerts } from '../src/monitor/watch.mjs';

const HOUR = 3600e3;

/** 시험용 설정: 회사 'OO회사', 동종업계 '가나다전지'. 참고에도 소리를 골라 둔다 */
function settings(over = {}) {
  const s = validateSettings(structuredClone(DEFAULT_SETTINGS));
  s.rules.find((r) => r.id === 'company').terms = ['OO회사'];
  s.rules.find((r) => r.id === 'peers').terms = ['가나다전지'];
  s.rules.find((r) => r.id === 'company-news').terms = ['OO회사'];
  s.sounds.info = { file: 'Windows Notify Email.wav', times: 1 };
  return validateSettings({ ...s, ...over });
}

/** 가짜 출처 하나로 도는 모니터. feed 를 바꿔 가며 check() 한다 */
function fakeMonitor(dir, s, start = Date.parse('2026-12-21T01:00:00Z')) {
  const x = { now: start, feed: [], search: [], fail: false, sounds: [] };
  x.monitor = createMonitor({
    cfg: { news: { feeds: [{ id: 'f1', name: '보안매체', url: 'https://f.example/rss', lang: 'ko', kind: 'security' }] } },
    dir,
    getSettings: () => s,
    alarm: (lv, a) => x.sounds.push([lv, a.title]),
    getFeed: async (src) => {
      if (x.fail) throw new Error('연결 실패');
      return (src.kind === 'aggregator' ? x.search : x.feed).map((i) => ({ ...i, published: new Date(i.published ?? x.now - HOUR) }));
    },
    now: () => x.now,
    log: () => {},
  });
  x.item = (n, title) => ({ title, link: `https://f.example/${n}`, description: '', published: x.now - HOUR });
  return x;
}

test('사고 소식 가르기: 피해 규모·정황·수사 같은 표시가 있거나 가리기 어려우면 사고 소식으로 둔다', () => {
  for (const t of [
    '가나다 병원 랜섬웨어 감염…진료 차질',
    '나다라몰, 고객 정보 유출…경찰 수사 착수',
    '[단독] 라마바전자 사내망 뚫렸다',
    '마바사도 해킹…이틀째 먹통',
    '사아자 은행 해킹 정황 포착',
    '아자차 대학 1만3927명 개인정보 유출',
    '자차카 물류 해킹에 570만건 유출…대책 마련 나서', // 정책 표시(대책)가 있어도 규모가 있으면 사고
    '차카타 대학 해킹 피해', // 표시가 없으면(모르면) 사고
    '카타파 공사, 홈페이지 해킹 의심…조사 착수',
  ]) assert.equal(storyKind(t), 'incident', t);
});

test('관련 기사 가르기: 칼럼·증시·통계·전망·정책·조언·제품 소개', () => {
  for (const t of [
    '[기자수첩] 해킹, 남의 일 아니다',
    '[특징주] 가나다보안, 570만명 유출 소식에 급등', // 코너 이름표가 규모보다 먼저
    '보안주 쑥…잇단 해킹에 수혜 기대',
    '정보보호\u682a 일제히 상승…해킹 여파',
    '랜섬웨어 공격 78% 급증',
    '잇단 해킹에 산업계 비상',
    '해킹 막으려면…꼭 지킬 5가지 수칙',
    '국회, 해킹 대책 법안 논의',
    '[OO 포커스] 해킹이 바꾼 풍경',
    '[보안을 묻다 \u2461] 해킹 이후',
    'AI 해킹 시대, 보안 투자 늘려야',
  ]) assert.equal(storyKind(t), 'related', t);
  assert.equal(storyKind(''), 'incident');
  assert.equal(storyKind(undefined), 'incident');
});

test('알림 규칙: 국내 해킹사고 규칙만 관련 기사를 참고로 낮추고, 회사·동종업계 규칙과 영어 기사는 그대로', () => {
  const s = settings();
  assert.deepEqual(s.rules.map((r) => [r.id, r.lowerRelated]), [['company', false], ['peers', false], ['incident', true], ['company-news', false]]);
  const hits = (title, x = s, lang = 'ko') => matchItem({ title, description: '', lang }, x).map((h) => [h.rule.id, h.level, h.related]);
  assert.deepEqual(hits('랜섬웨어 공격 78% 급증'), [['incident', 'info', true]]);
  assert.deepEqual(hits('나다라몰 고객 정보 유출'), [['incident', 'high', false]]);
  assert.deepEqual(hits('잇단 해킹에 OO회사 비상'), [['company', 'urgent', false], ['incident', 'info', true], ['company-news', 'info', false]], '회사 이름이 든 기사는 낮추지 않는다');
  assert.deepEqual(hits('가나다전지 해킹 우려 커지는 까닭')[0], ['peers', 'high', false]);
  const all = settings();
  all.rules.find((r) => r.id === 'incident').langs = 'all';
  assert.deepEqual(hits('Ransomware attacks up 78% this year', all, 'en'), [['incident', 'high', false]], '영어 제목은 가르지 않는다');
  // 1.4.0 까지의 설정에는 이 칸이 없다 → 해킹사고 규칙만 켬, 사용자가 끈 것은 그대로
  const old = structuredClone(s);
  for (const r of old.rules) delete r.lowerRelated;
  assert.deepEqual(validateSettings(old).rules.map((r) => r.lowerRelated), [false, false, true, false]);
  old.rules[2].lowerRelated = false;
  const off = validateSettings(old);
  assert.equal(off.rules[2].lowerRelated, false);
  assert.deepEqual(hits('랜섬웨어 공격 78% 급증', off), [['incident', 'high', false]], '끄면 모두 주의');
});

test('낮춘 관련 기사는 목록에만 넣고 소리 내지 않으며, 그 뒤에 온 사고 소식은 묻히지 않고 울린다', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-story-'));
  try {
    const x = fakeMonitor(dir, settings());
    x.feed = [x.item(0, '오늘의 날씨')];
    await x.monitor.check(); // 첫 확인(소리 없음)
    x.now += 10 * 60e3;
    x.feed.push(x.item(1, '나다라몰 해킹 공포 확산…유통업계 비상'));
    await x.monitor.check();
    const lowered = x.monitor.state.alerts[0];
    assert.deepEqual([lowered.level, lowered.related, lowered.rule], ['info', true, 'incident']);
    assert.deepEqual(x.sounds, [], "'참고'에 소리를 골라 두었어도 관련 기사는 울리지 않는다");
    // 같은 주어의 사고 소식: 참고 알림에 묶이면 소리 없이 지나간다 → 따로 알린다(관련 기사는 30분 간격도 쓰지 않는다)
    x.now += 10 * 60e3;
    x.feed.push(x.item(2, '나다라몰 해킹으로 고객 정보 유출 확인'));
    const r = await x.monitor.check();
    assert.deepEqual(r.added.map((a) => [a.level, a.title]), [['high', '나다라몰 해킹으로 고객 정보 유출 확인']]);
    assert.deepEqual(x.sounds, [['high', '나다라몰 해킹으로 고객 정보 유출 확인']]);
    // 거꾸로, 사고 알림 뒤에 온 같은 주어의 관련 기사는 그 알림에 보도로 더한다
    x.now += 10 * 60e3;
    x.feed.push(x.item(3, '나다라몰 해킹 과징금 전망'));
    const r3 = await x.monitor.check();
    assert.equal(r3.added.length, 0);
    assert.deepEqual(x.monitor.state.alerts[0].others.map((o) => o.title), ['나다라몰 해킹 과징금 전망']);
    // 회사 일반 기사(참고)는 고른 소리대로 울린다
    x.now += 10 * 60e3;
    x.feed.push(x.item(4, 'OO회사 신제품 공개'));
    await x.monitor.check();
    assert.deepEqual(x.sounds.at(-1), ['info', 'OO회사 신제품 공개']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('함께 보도한 곳: 같은 언론사의 같은 기사가 여러 주소로 들어와도 한 번만 세고, 옛 기록도 읽을 때 정리한다', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-cover-'));
  try {
    const x = fakeMonitor(dir, settings());
    x.feed = [x.item(0, '오늘의 날씨')];
    await x.monitor.check();
    x.now += 10 * 60e3;
    x.feed.push(x.item(1, '가나다전지, 랜섬웨어 감염…생산 중단'));
    x.search = [
      { title: '가나다전지, 랜섬웨어 감염...생산 중단 - 보안매체', link: 'https://news.google.com/rss/articles/a', description: '' }, // 위와 같은 기사
      { title: '가나다전지 공장 멈춰…랜섬웨어 탓 - 가신문', link: 'https://news.google.com/rss/articles/b', description: '' },
      { title: '가나다전지 공장 멈춰…랜섬웨어 탓 - 가신문', link: 'https://news.google.com/rss/articles/c', description: '' }, // 주소만 다름
      { title: '가나다전지 랜섬웨어 피해 복구 중 - 가신문', link: 'https://news.google.com/rss/articles/d', description: '' }, // 같은 언론사의 다른 기사
    ];
    await x.monitor.check();
    const a = x.monitor.state.alerts.find((y) => y.rule === 'peers');
    assert.deepEqual(a.others.map((o) => [o.outlet, o.title]), [
      ['가신문', '가나다전지 공장 멈춰…랜섬웨어 탓'],
      ['가신문', '가나다전지 랜섬웨어 피해 복구 중'],
    ]);
    // 1.4.0 까지의 기록: 겹친 보도가 들어 있다
    const o = (n, outlet, title) => ({ outlet, title, url: `https://x.example/${n}` });
    const old = { id: '1', rule: 'peers', level: 'high', title: '제목', outlet: '가신문', url: 'https://x.example/0', detectedAt: x.now, others: [o(1, '가신문', '제목'), o(2, '나신문', '둘째'), o(3, '나신문', '둘째!'), o(4, '다신문', '둘째')] };
    writeFileSync(join(dir, 'state.json'), JSON.stringify({ version: 1, seen: {}, alerts: [old, null, { id: '2', title: 'x', detectedAt: 1 }], lastCheck: 5 }));
    const st = loadState(dir);
    assert.deepEqual(st.alerts.map((y) => y.others?.map((z) => z.url) ?? null), [['https://x.example/2', 'https://x.example/4'], null]);
    assert.equal(st.lastOk, 5, '마지막 확인 기록이 없던 옛 판은 lastCheck 로');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('오래 꺼져 있었으면 그 기간을 남기고, 출처를 하나도 못 읽은 확인은 확인한 것으로 치지 않는다', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-gap-'));
  try {
    const x = fakeMonitor(dir, settings());
    const t0 = x.now;
    x.feed = [x.item(0, '오늘의 날씨')];
    await x.monitor.check();
    assert.equal(x.monitor.state.gap, undefined, '처음 켠 때는 빈 기간이 없다');
    x.now += 47 * HOUR;
    await x.monitor.check();
    assert.equal(x.monitor.state.gap, undefined, '이틀 안이면 놓친 기사가 없다');
    const t1 = x.now;
    x.now += 72 * HOUR;
    x.fail = true; // 켰지만 인터넷이 아직 안 된다
    await x.monitor.check();
    assert.equal(x.monitor.state.gap, undefined);
    assert.equal(x.monitor.state.lastOk, t1);
    assert.equal(x.monitor.state.lastCheck, x.now);
    x.fail = false;
    x.now += 60e3;
    await x.monitor.check();
    assert.deepEqual(x.monitor.state.gap, { from: t1, to: x.now });
    assert.deepEqual(loadState(dir).gap, { from: t1, to: x.now }, '다시 켜도 남는다');
    assert.ok(t0 < t1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('알림이 많으면 급하지 않은 것부터, 같은 단계에서는 오래된 것부터 뺀다', () => {
  const a = (id, level, detectedAt) => ({ id, level, detectedAt });
  const list = [a('i3', 'info', 9), a('h2', 'high', 8), a('i2', 'info', 7), a('u1', 'urgent', 1), a('h1', 'high', 2), a('i1', 'info', 3)];
  assert.equal(trimAlerts(list, 6), list);
  assert.deepEqual(trimAlerts(list, 5).map((x) => x.id), ['i3', 'h2', 'i2', 'u1', 'h1']);
  assert.deepEqual(trimAlerts(list, 3).map((x) => x.id), ['h2', 'u1', 'h1'], '차례는 그대로');
  assert.deepEqual(trimAlerts(list, 1).map((x) => x.id), ['u1'], '가장 오래됐어도 긴급이 남는다');
});
