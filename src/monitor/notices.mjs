// 화면 위쪽에 한 번 보여 줄 안내(닫으면 그 브라우저에서는 다시 나오지 않는다): 이전 버전에서 이어받은 것, 모니터가 오래 꺼져 있던 기간
import { FRESH } from './watch.mjs';

const DAY = 24 * 3600e3;
const ADOPT_SHOW = 7 * DAY; // 이어받은 뒤 이만큼만 보인다
const GAP_SHOW = 3 * DAY;

/** '12.09 21:06'(한국 시각) */
function when(ms) {
  const d = new Date(ms + 9 * 3600e3);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getUTCMonth() + 1)}.${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

/**
 * @param {{adopted?: object|null, gap?: {from:number, to:number}|null, moved?: boolean, now: number}} o
 *   adopted: adoptedInfo() 결과, gap: 모니터 기록의 state.gap, moved: 자동 시작이 이 폴더를 켜도록 이번에 바꿨는지
 * @returns {{id:string, text:string, brief?:boolean}[]} brief: 오늘 브리핑 링크를 함께 보일지
 */
export function monitorNotices({ adopted = null, gap = null, moved = false, now }) {
  const out = [];
  if (gap && now - gap.to < GAP_SHOW) {
    out.push({
      id: `gap-${gap.to}`,
      text: `${when(gap.from)}부터 ${when(gap.to)}까지 뉴스를 확인하지 못했습니다(PC 나 모니터가 꺼져 있었거나 인터넷이 끊김). 그 사이 기사는 최근 ${Math.round(FRESH / DAY)}일 치만 목록에 넣었습니다.`,
      brief: true,
    });
  }
  if (adopted && now - adopted.at < ADOPT_SHOW) {
    const got = [adopted.settings && '설정', adopted.alerts && `알림 ${adopted.alerts}건`, adopted.reports && `보고서 ${adopted.reports}건`, adopted.key && 'API 키'].filter(Boolean);
    if (got.length) {
      out.push({
        id: `adopted-${adopted.at}`,
        text: `이전 버전${adopted.version ? `(${adopted.version})` : ''}에서 ${got.join(', ')}${got.at(-1) === 'API 키' ? '를' : '을'} 이어받았습니다. 이전 폴더는 그대로 두었습니다.${moved ? ' 자동으로 켜기도 이 버전으로 바꿨습니다.' : ''}`,
      });
    }
  }
  return out;
}
