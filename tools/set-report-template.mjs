#!/usr/bin/env node
// tools/set-report-template.mjs — 보안 이슈 보고서(PowerPoint)에 쓸 회사 양식을 등록한다.
//   node tools/set-report-template.mjs "C:\경로\양식.pptx"   양식에서 마스터·레이아웃·테마·그림만 골라 정리본으로 저장한다(.potx 도 됨)
//   node tools/set-report-template.mjs --status              등록한 양식 확인
//   node tools/set-report-template.mjs --remove              등록한 양식을 지우고 기본 모양으로 되돌린다
//   --dir <폴더>                                             모니터 저장 폴더(기본: 이 저장소의 local/monitor)
// 정리본은 이 PC 의 local/monitor/brand/report-template.pptx 에만 둔다(local/ 은 저장소에 올리지 않는다).
// 원래 슬라이드의 내용·문서 속성(작성자·민감도 표시)·미리 보기 그림은 정리본에 들어가지 않는다.
// 보고서는 A4 가로(780×540pt) 좌표로 만들므로 그 크기의 양식만 받는다. 모니터를 다시 켜지 않아도 다음 보고서부터 쓴다.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { TEMPLATE_FILE } from '../src/monitor/report/jobs.mjs';
import { usableTemplate } from '../src/monitor/report/pptx.mjs';
import { cleanTemplatePath, exportTemplate, parseTemplate, TemplateError } from '../src/monitor/report/template.mjs';
import { MONITOR_DIR } from '../src/monitor/run.mjs';

const pt = (emu) => Math.round((emu / 12700) * 10) / 10;

/** 등록한 양식의 위치: { file, info } */
export function templatePaths(dir = MONITOR_DIR) {
  const file = join(dir, ...TEMPLATE_FILE);
  return { file, info: file.replace(/\.pptx$/i, '.json') };
}

/**
 * 양식 파일을 읽어 정리본으로 저장한다.
 * @returns {{file:string, info:object}}
 */
export function registerTemplate(input, { dir = MONITOR_DIR, now = Date.now() } = {}) {
  const src = cleanTemplatePath(input);
  if (!existsSync(src)) throw new TemplateError(`파일이 없습니다: ${src}`);
  const frame = parseTemplate(readFileSync(src));
  if (!usableTemplate(frame)) {
    throw new TemplateError(`슬라이드 크기가 A4 가로(780×540pt)인 양식만 쓸 수 있습니다(이 양식: ${pt(frame.cx)}×${pt(frame.cy)}pt). PowerPoint 의 [디자인 > 슬라이드 크기]에서 A4 용지로 맞춘 양식을 등록하세요`);
  }
  const out = exportTemplate(frame, { now });
  const again = parseTemplate(out); // 정리본을 다시 읽어 같은 틀이 되는지 확인
  if (!usableTemplate(again) || again.layouts.closing !== frame.layouts.closing) throw new TemplateError('정리본을 다시 읽지 못했습니다');
  const { file, info: infoFile } = templatePaths(dir);
  mkdirSync(resolve(file, '..'), { recursive: true });
  const info = {
    version: 1,
    name: basename(src).slice(0, 120),
    registeredAt: now,
    layouts: { cover: true, body: true, closing: Boolean(frame.layouts.closing) },
    area: { top: Math.round(frame.area.top), bottom: Math.round(frame.area.bottom) },
    coverColor: frame.coverColor,
    bytes: out.length,
  };
  writeFileSync(`${file}.tmp`, out);
  renameSync(`${file}.tmp`, file);
  writeFileSync(infoFile, `${JSON.stringify(info, null, 2)}\n`, 'utf8');
  return { file, info };
}

export function removeTemplate({ dir = MONITOR_DIR } = {}) {
  const { file, info } = templatePaths(dir);
  const had = existsSync(file);
  rmSync(file, { force: true });
  rmSync(info, { force: true });
  return had;
}

export function templateStatus({ dir = MONITOR_DIR } = {}) {
  const { file, info } = templatePaths(dir);
  if (!existsSync(file)) return null;
  let meta = {};
  try {
    meta = JSON.parse(readFileSync(info, 'utf8'));
  } catch {
    meta = {};
  }
  return { file, ...meta };
}

function main(argv) {
  let dir = MONITOR_DIR;
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dir') dir = resolve(argv[++i] || '');
    else rest.push(argv[i]);
  }
  const [cmd] = rest;
  if (!cmd || cmd === '--help' || cmd === '-h') {
    console.log('사용법: node tools/set-report-template.mjs "<양식.pptx>" | --status | --remove');
    return 0;
  }
  if (cmd === '--remove') {
    console.log(removeTemplate({ dir }) ? '등록한 보고서 양식을 지웠습니다. 다음 보고서부터 기본 모양으로 만듭니다.' : '등록한 보고서 양식이 없습니다.');
    return 0;
  }
  if (cmd === '--status') {
    const s = templateStatus({ dir });
    if (!s) console.log('등록한 보고서 양식이 없습니다(기본 모양으로 만듭니다).');
    else console.log(`등록한 보고서 양식: ${s.name || '(이름 모름)'}${s.registeredAt ? ` · 등록 ${new Date(s.registeredAt).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' })}` : ''}\n  ${s.file}`);
    return 0;
  }
  const { file, info } = registerTemplate(cmd, { dir });
  const pages = ['표지', '본문', ...(info.layouts.closing ? ['맺음'] : [])].join('·');
  console.log(`보고서 양식을 등록했습니다: ${info.name} (${pages} 레이아웃, 본문 구역 ${info.area.top}~${info.area.bottom}pt)`);
  console.log(`  정리본: ${file}`);
  console.log('  다음에 만드는 PowerPoint 보고서부터 이 양식을 씁니다(모니터를 다시 켤 필요 없음).');
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (err) {
    console.error(`! ${err instanceof TemplateError ? err.message : err.stack || err.message}`);
    process.exitCode = 1;
  }
}
