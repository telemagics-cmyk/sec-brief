// 확인된 내용을 빠뜨리지 않기(1.5.1): 메모의 사실에 번호를 붙이고, 보고서에 담기지 않은 사실을 찾아낸다.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { marksIn, markFacts, missingFacts, numbersIn, stripMarks } from '../src/monitor/report/coverage.mjs';

const MEMO = `## 사건 요약
가나다전지가 침해됐습니다 [1].

## 확인된 사실
- 가나다전지 고객 약 570만 명의 정보가 유출됐습니다 [2].
- **유출된 정보**
  - 이름, 휴대전화번호, 계좌번호 [2]
  - 생년월일은 암호화되지 않았습니다 [2][3]
- 공격자는 10.20.30.40 주소에서 접속했습니다 [3].

## 경과
- 2026-12-05 침해가 발생했습니다 [2].

## 공격 수법과 관련 취약점
- VPN 장비의 CVE-2026-12345 취약점을 썼습니다 [9].

## 대응 현황
- 회사는 개인정보보호위원회에 신고했습니다 [3]. 과징금 규모는 확인되지 않았습니다.

## 확인되지 않은 내용
- 공격 조직은 알려지지 않았습니다.`;

test('메모의 사실에 번호 붙이기: 확인된 사실·경과·수법·대응 칸만, 묶음 이름은 아래 사실의 앞말', () => {
  const { text, facts } = markFacts(MEMO);
  assert.deepEqual(facts.map((f) => [f.id, f.refs]), [[1, [2]], [2, [2]], [3, [2, 3]], [4, [3]], [5, [2]], [6, [9]], [7, [3]]]);
  assert.equal(facts[1].context, '유출된 정보');
  assert.ok(text.includes('- {F1} 가나다전지 고객 약 570만 명'));
  assert.ok(!/\{F\d+\} 공격 조직은/.test(text), '확인되지 않은 내용에는 붙이지 않는다');
  assert.equal(stripMarks(text), MEMO, '표시만 더하고 글은 바꾸지 않는다');
});

test('숫자·표시 뽑기: 우리말 단위는 값으로 견주고, 날짜·시각·출처 번호는 뺀다', () => {
  assert.deepEqual([...numbersIn('약 570만 명, 1만 2,000건 [12], 2026-12-05 23:10, 30% 증가')], [5700000, 12000, 30]);
  assert.deepEqual([...numbersIn('5,700,000명')], [5700000], '쓰는 방법이 달라도 같은 수');
  assert.deepEqual([...marksIn('CVE-2026-12345, evil[.]example[.]com, 7.4.2, 10.20.30.40')].sort(), ['10.20.30.40', '7.4.2', 'cve-2026-12345', 'evil.example.com']);
});

const reportWith = (items, over = {}) => ({ kind: '침해사고', headline: '', summary: [], facts: [{ category: '확인된 내용', items }], timeline: [], unknowns: [], ...over });

test('빠진 사실 찾기: 번호를 적은 사실은 수치가 남았는지만, 적지 않은 사실은 내용으로 견준다', () => {
  const { facts } = markFacts(MEMO);
  const verified = new Set([1, 2, 3]);
  const full = reportWith([
    { text: '고객 약 570만 명 정보 유출', sources: [2], memo: [1] },
    { text: '이름, 휴대전화번호, 계좌번호 유출. 생년월일은 암호화되지 않음', sources: [2], memo: [2, 3] },
    { text: '공격 접속 주소 10.20.30[.]40', sources: [3], memo: [4] },
    { text: '개인정보보호위원회에 신고', sources: [3], memo: [7] },
  ], { timeline: [{ date: '2026-12-05', event: '침해 발생', sources: [2], memo: [5] }] });
  assert.deepEqual(missingFacts(facts, full, { verified }), [], '다 담았으면 덧붙일 것이 없다(확인 못 한 출처 9번뿐인 사실은 넣지 않는다)');

  // 번호는 적었지만 수치를 빠뜨린 경우, 통째로 빠뜨린 경우
  const lossy = structuredClone(full);
  lossy.facts[0].items[0].text = '고객 정보 다수 유출';
  lossy.facts[0].items.splice(2, 1);
  const lost = missingFacts(facts, lossy, { verified });
  assert.deepEqual(lost.map((x) => x.memo), [[1], [4]]);
  assert.equal(lost[0].text, '가나다전지 고객 약 570만 명의 정보가 유출됐습니다.');
  assert.deepEqual(lost[0].sources, [2]);
  assert.ok(lost[1].text.includes('10.20.30.40'));

  // 아무것도 담지 않은 보고서: 묶음 이름을 앞말로 붙이고, '확인되지 않았다'는 문장은 빼고 덧붙인다
  const none = missingFacts(facts, reportWith([]), { verified });
  assert.deepEqual(none.map((x) => x.memo[0]), [1, 2, 3, 4, 5, 7]);
  assert.ok(none[1].text.startsWith('유출된 정보: 이름'));
  assert.equal(none.at(-1).text, '회사는 개인정보보호위원회에 신고했습니다.');
  // 그림용 짧은 글에만 있는 수치는 담은 것으로 치지 않는다
  assert.ok(missingFacts(facts, { ...reportWith([{ text: '유출', sources: [], memo: [1] }]), infographic: { figures: [{ value: '570만 명', label: '유출' }] } }, { verified }).some((x) => x.memo[0] === 1));
});
