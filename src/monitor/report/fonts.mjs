// 보고서(HTML)와 인포그래픽에 함께 넣는 글꼴: 화면과 같은 Pretendard(SIL OFL 1.1, public/fonts/LICENSE.txt).
// 받는 사람 PC 에 글꼴이 없어도 같은 모양으로 보이게 파일 안에 넣는다. 글꼴 파일이 없으면 맑은 고딕으로 보인다.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'fonts');
const FILES = { 400: 'Pretendard-Regular.woff2', 500: 'Pretendard-Medium.woff2', 600: 'Pretendard-SemiBold.woff2', 700: 'Pretendard-Bold.woff2' };
export const FONT_STACK = "Pretendard,'Malgun Gothic','맑은 고딕','Apple SD Gothic Neo','Noto Sans KR',sans-serif";

const cache = new Map();
/** 굵기 목록 → @font-face 글(데이터 주소) */
export function fontFaces(weights = [400, 700]) {
  return weights
    .map((w) => {
      if (!cache.has(w)) {
        try {
          const b64 = readFileSync(join(DIR, FILES[w])).toString('base64');
          cache.set(w, `@font-face{font-family:Pretendard;font-weight:${w};font-style:normal;src:url(data:font/woff2;base64,${b64}) format('woff2')}`);
        } catch {
          cache.set(w, '');
        }
      }
      return cache.get(w);
    })
    .filter(Boolean)
    .join('\n');
}
