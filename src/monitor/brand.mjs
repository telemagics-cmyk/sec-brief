// 회사 표시: 모니터 저장 폴더의 brand/logo.png(이 PC 에만 두고 저장소에는 넣지 않는다 — 배포판에는 담긴다).
// 화면 왼쪽 위 로고와 보고서 인포그래픽 머리에 쓴다.
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const LOGO_MAX = 1024 * 1024;
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** 쓸 수 있는 PNG(1MB 안, 가로세로 4096 안)면 {data, width, height}, 아니면 null */
export function brandLogo(dir) {
  try {
    const path = join(dir, 'brand', 'logo.png');
    const st = statSync(path);
    if (!st.isFile() || st.size < 33 || st.size > LOGO_MAX) return null;
    const data = readFileSync(path);
    if (!data.subarray(0, 8).equals(PNG_SIG) || data.toString('latin1', 12, 16) !== 'IHDR') return null;
    const width = data.readUInt32BE(16);
    const height = data.readUInt32BE(20);
    if (!width || !height || width > 4096 || height > 4096) return null;
    return { data, width, height };
  } catch {
    return null;
  }
}
