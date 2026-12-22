// 화면의 '최근 보안 브리핑 열기'가 열 주소: 일일 브리핑 웹(GitHub Pages).
// config.json 의 site.url 은 비워 두고 GitHub Actions 가 채우므로 이 PC 에서는 값이 없다 → 저장소의 origin 주소에서 알아낸다.
// 배포판에는 저장소가 없어, 묶을 때(tools/package-monitor.mjs) config.json 에 적어 준다.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** 저장소(root)의 GitHub Pages 주소(끝 / 없이). 저장소가 아니거나 GitHub 가 아니면 '' */
export function pagesUrl(root) {
  let text;
  try {
    text = readFileSync(join(root, '.git', 'config'), 'utf8');
  } catch {
    return '';
  }
  const origin = /\[remote "origin"\][^[]*?\n\s*url\s*=\s*(\S+)/.exec(text)?.[1] || '';
  const m = /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])([\w-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(origin);
  if (!m) return '';
  const host = `${m[1].toLowerCase()}.github.io`;
  return m[2].toLowerCase() === host ? `https://${host}` : `https://${host}/${m[2]}`;
}
