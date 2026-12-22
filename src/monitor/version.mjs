/** 모니터 배포판 버전(tools/package-monitor.mjs 가 묶음 이름에, 화면이 '모니터 상태'에 쓴다) */
export const MONITOR_VERSION = '1.5.0';

/** '1.5.0' 끼리 견주기: a 가 새 버전이면 양수, 같으면 0, 옛 버전이면 음수(모양이 이상하면 0.0.0 으로 본다) */
export function compareVersions(a, b) {
  const parts = (v) => (/^(\d+)\.(\d+)\.(\d+)$/.exec(String(v ?? '')) || [0, 0, 0, 0]).slice(1).map(Number);
  const [x, y] = [parts(a), parts(b)];
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}
