#!/usr/bin/env node
// 보안뉴스 모니터만 켜는 시작 파일 — 배포판의 news-monitor.bat 이 이것으로 켠다(일일 브리핑의 수집·발송 코드는 읽지 않는다).
//   node src/monitor/main.mjs [--port 번호] [--no-open]
import { loadConfig } from '../config.mjs';
import { monitorArgs, runMonitor } from './run.mjs';

try {
  await runMonitor(loadConfig(), monitorArgs(process.argv.slice(2)));
} catch (err) {
  console.error(`오류: ${err.message}`);
  process.exitCode = 1;
}
