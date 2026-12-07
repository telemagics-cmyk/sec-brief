#!/usr/bin/env node
// 사이버 보안 일일 브리핑
//
//   node src/cli.mjs run            수집 → 이력 저장 → 웹 페이지 생성 → 카카오톡·메일 발송
//   node src/cli.mjs collect        수집하고 data/briefs 에 저장만 (--force: 오늘 것을 다시 만들기)
//   node src/cli.mjs build          data/briefs → _site/ 웹 페이지
//   node src/cli.mjs send           오늘(또는 --date) 브리핑을 카카오톡·메일로 (--test: 연결 확인, --only kakao|mail)
//   node src/cli.mjs preview        카카오톡으로 보낼 메시지를 화면에만 출력 (--mail: 메일 HTML 을 파일로)
//   node src/cli.mjs kakao-login    처음 한 번: 카카오 로그인으로 리프레시 토큰 받기
//   node src/cli.mjs mail-login     처음 한 번: Outlook.com 계정(예: @outlook.kr)으로 로그인해 메일 발송 토큰 받기
//   node src/cli.mjs import <폴더>  이전 도구의 브리핑 파일(daily-brief-*.md)을 웹 이력으로 옮기기
//   node src/cli.mjs serve          _site/ 를 http://localhost:8080 으로 열람
//   node src/cli.mjs workday        오늘 할지: 정시·예약 실행(--scheduled)은 주말·공휴일에 쉼 (워크플로의 첫 단계)
//   node src/cli.mjs holidays [연도] 그해 공휴일 목록 (src/holidays.mjs + config.json 의 임시공휴일)
//   node src/cli.mjs monitor        보안뉴스 모니터(이 PC): 10분마다 뉴스를 보고 조건에 맞으면 소리로 알림 — 화면 http://127.0.0.1:4840
//                                   (--port 번호, --no-open: 브라우저를 열지 않음). news-monitor.bat 으로도 켠다
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { buildKakaoTemplate } from './brief.mjs';
import { collectBrief } from './collect.mjs';
import { loadConfig } from './config.mjs';
import { dayOff, holidaysKnown, holidaysOf } from './holidays.mjs';
import { kakaoConfigured, kakaoLogin, sendBrief } from './kakao.mjs';
import { importLegacy } from './legacy.mjs';
import { fetchMailNews } from './mail-news.mjs';
import { assetUrlOf, mailConfigured, mailOrg, mailSubject, mailTitle, renderEmailHtml, sendBriefMail, testMail } from './mail.mjs';
import { outlookLogin } from './outlook.mjs';
import { buildSite } from './site.mjs';
import { listBriefDates, loadBrief, writeAtomic } from './store.mjs';
import { isYmd, kstDate, kstStamp, msUntilKst, publicError, shortDay, weekdayKo } from './util.mjs';

const HELP = readFileSync(new URL(import.meta.url), 'utf8')
  .split(/\r?\n/)
  .slice(1)
  .filter((l, i, all) => all.slice(0, i + 1).every((x) => x.startsWith('//')))
  .map((l) => l.replace(/^\/\/ ?/, ''))
  .join('\n');

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=');
      if (v !== undefined) args[k] = v;
      else if (argv[i + 1] && !argv[i + 1].startsWith('--') && ['date', 'port', 'template', 'only'].includes(k)) args[k] = argv[++i];
      else args[k] = true;
    } else args._.push(a);
  }
  return args;
}

const inActions = process.env.GITHUB_ACTIONS === 'true';
function notice(msg) {
  console.log(inActions ? `::notice::${msg}` : msg);
}
function warn(msg) {
  console.log(inActions ? `::warning::${msg}` : `경고: ${msg}`);
}
function fail(msg) {
  console.error(inActions ? `::error::${msg}` : `오류: ${msg}`);
  process.exitCode = 1;
}

function pickBrief(cfg, date) {
  if (date) {
    if (!isYmd(date)) throw new Error(`날짜 형식은 YYYY-MM-DD 입니다: ${date}`);
    const b = loadBrief(cfg.dataDir, date);
    if (!b) throw new Error(`${date} 브리핑이 없습니다.`);
    return b;
  }
  const today = kstDate();
  const b = loadBrief(cfg.dataDir, today);
  if (b) return b;
  const dates = listBriefDates(cfg.dataDir);
  if (!dates.length) throw new Error('저장된 브리핑이 없습니다. 먼저 collect 를 실행하세요.');
  return loadBrief(cfg.dataDir, dates[dates.length - 1]);
}

/** 정시·예약 실행이 쉬는 날이면 그 이유('토요일'·'추석' 등), 하는 날이면 '' (schedule.workdays_only 가 꺼져 있으면 늘 '') */
function offReason(cfg, date) {
  if (!cfg.schedule?.workdays_only) return '';
  const r = dayOff(date, cfg.schedule.extra_holidays || {});
  return r.off ? r.reason : '';
}

/**
 * 오늘 브리핑을 만들고 보낼지 — 워크플로의 첫 단계. 정시·예약 실행(--scheduled)은 주말·공휴일에 쉬고,
 * 직접 실행은 언제든 한다. GitHub Actions 에서는 proceed=true|false 를 GITHUB_OUTPUT 에 남긴다.
 */
function cmdWorkday(cfg, args) {
  const date = typeof args.date === 'string' ? args.date : kstDate();
  if (!isYmd(date)) throw new Error(`날짜 형식은 YYYY-MM-DD 입니다: ${date}`);
  for (const k of Object.keys(cfg.schedule?.extra_holidays || {})) {
    if (!isYmd(k)) warn(`config.json 의 schedule.extra_holidays 날짜 형식이 잘못돼 무시됩니다(YYYY-MM-DD): ${k}`);
  }
  if (cfg.schedule?.workdays_only && !holidaysKnown(date.slice(0, 4))) {
    warn(`${date.slice(0, 4)}년 공휴일 자료가 없어 올해는 주말만 쉽니다. src/holidays.mjs 에 그해 월력요항의 공휴일을 더하세요(README '쉬는 날').`);
  }
  // GitHub 예약(예비, 06:55·07:25 KST)은 하루 가까이 밀려 다음 날 새벽에 도는 일이 있다(2026-12-03 02:04, 12-04 06:13 —
  // 19~23시간 지연). 그 실행이 정시 호출(07:00)보다 먼저 수집하면 기사가 오래되고 정시 실행은 취소된다 →
  // 가장 이른 예약 시각 전에 도는 예약 실행은 지난 예약으로 보고 쉰다(정시 호출·직접 실행은 그대로).
  if (args.scheduled && process.env.GITHUB_EVENT_NAME === 'schedule' && typeof args.date !== 'string') {
    const hhmm = kstStamp().slice(11, 16);
    if (hhmm < SCHEDULE_EARLIEST) {
      notice(`지난 예약 실행이 늦게(${hhmm} KST) 돌았습니다 — 오늘 브리핑은 정시 호출(07:00)이 만듭니다. 이번 실행은 쉽니다.`);
      if (inActions && process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'proceed=false\n');
      return;
    }
  }
  const reason = offReason(cfg, date);
  const run = !reason || !args.scheduled;
  if (!reason) console.log(`${shortDay(date)}은 평일입니다. 브리핑을 만들고 보냅니다.`);
  else if (args.scheduled) notice(`${shortDay(date)}은 쉬는 날(${reason})이라 브리핑을 만들지도 보내지도 않습니다.`);
  else notice(`${shortDay(date)}은 쉬는 날(${reason})이지만 직접 실행이라 만듭니다.`);
  if (inActions && process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `proceed=${run}\n`);
}

function cmdHolidays(cfg, args) {
  const year = Number(args._[1]) || Number(kstDate().slice(0, 4));
  const extra = cfg.schedule?.extra_holidays || {};
  if (!holidaysKnown(year)) console.log(`${year}년 공휴일 자료가 없습니다(src/holidays.mjs). 아래는 config.json 에서 더한 날만입니다.`);
  const list = holidaysOf(year, extra);
  const weekend = (d) => ['토', '일'].includes(weekdayKo(d));
  for (const { date, name } of list) {
    console.log(`${date} (${weekdayKo(date)}) ${name}${weekend(date) ? '  — 주말과 겹침' : ''}${Object.hasOwn(extra, date) ? '  — config.json 에서 더함' : ''}`);
  }
  const days = list.filter((x) => !weekend(x.date)).length;
  console.log(
    `\n${year}년 평일에 걸린 공휴일 ${days}일. ${cfg.schedule?.workdays_only ? '정시·예약 실행은 이날과 주말에 쉽니다.' : 'schedule.workdays_only 가 꺼져 있어 지금은 매일 실행합니다.'}`,
  );
}

async function cmdCollect(cfg, args) {
  const opts = { force: Boolean(args.force) };
  if (args.date) {
    if (!isYmd(args.date)) throw new Error(`날짜 형식은 YYYY-MM-DD 입니다: ${args.date}`);
    opts.date = args.date;
  }
  if (args.scheduled) {
    const day = opts.date || kstDate();
    const reason = offReason(cfg, day);
    if (reason) {
      notice(`${shortDay(day)}은 쉬는 날(${reason})이라 브리핑을 만들지 않습니다.`);
      return null;
    }
  }
  const { brief, skipped } = await collectBrief(cfg, opts);
  if (skipped && inActions) {
    notice(
      args.scheduled
        ? `앞선 실행이 ${brief.date} 브리핑을 이미 만들어, 이번 실행은 수집을 건너뜁니다.`
        : `${brief.date} 브리핑이 이미 있어 새로 만들지 않았습니다. 다시 만들려면 Run workflow 에서 '오늘 브리핑이 이미 있어도 다시 만들기'를 체크하세요.`,
    );
  }
  if (!skipped) {
    const bad = brief.sources.filter((s) => !s.ok);
    console.log(
      `저장: data/briefs/${brief.date.slice(0, 4)}/${brief.date}.json: 악용 ${brief.exploited.length} · 고위험 ${brief.critical.length}묶음(전체 ${brief.critical_total}) · KISA ${brief.advisories.length} · 뉴스 ${brief.news.domestic.length + brief.news.international.length} · 요약 ${brief.engine}`,
    );
    for (const s of bad) warn(`수집 실패: ${s.name}: ${s.error}`);
    if (brief.summarizer?.error) warn(`Claude 요약 실패(규칙 기반으로 대체): ${brief.summarizer.error}`);
  }
  if (inActions && process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `date=${brief.date}\n`);
  }
  return brief;
}

/** 예약 실행이 발송 시각까지 기다리는 최대 시간 — 워크플로 deliver 작업의 시간 제한(120분) 안에서 */
const MAX_WAIT_MS = 110 * 60 * 1000;
/** GitHub 예약의 가장 이른 시각(cron '55 21 * * *' = 06:55 KST)보다 조금 앞. 이보다 이르게 도는 예약 실행은 전날 것이 밀린 것 */
const SCHEDULE_EARLIEST = '06:50';

/**
 * 카카오톡·메일 발송. 설정된 수단마다 따로 보내고(하나가 실패해도 다른 하나는 보냄), 실패가 있으면 종료 코드 1.
 * --scheduled: 정시·예약 실행 — delivery.not_before(KST) 전이면 그때까지 기다렸다 보낸다.
 *   MAX_WAIT_MS 보다 더 이르면(밤중에 손으로 부른 경우 등) 기다리지 않고 이번에는 보내지 않는다.
 */
async function cmdSend(cfg, args, brief) {
  if (args.scheduled && !args.test) {
    const day = typeof args.date === 'string' ? args.date : kstDate();
    const reason = offReason(cfg, day);
    if (reason) {
      notice(`${shortDay(day)}은 쉬는 날(${reason})이라 보내지 않습니다.`);
      return;
    }
  }
  const only = typeof args.only === 'string' ? args.only : '';
  if (only && !['kakao', 'mail'].includes(only)) throw new Error('--only 는 kakao 또는 mail 입니다.');
  const channels = [
    { key: 'kakao', name: '카카오톡', on: kakaoConfigured(), hint: 'KAKAO_REST_API_KEY·KAKAO_REFRESH_TOKEN' },
    { key: 'mail', name: '메일', on: mailConfigured(), hint: 'SMTP_HOST·SMTP_USER·SMTP_PASS·MAIL_TO 또는 OUTLOOK_CLIENT_ID·OUTLOOK_REFRESH_TOKEN' },
  ].filter((c) => !only || c.key === only);
  for (const c of channels.filter((x) => !x.on)) notice(`${c.name} 설정이 없어 건너뜁니다 (${c.hint}, README 참고).`);
  const active = channels.filter((c) => c.on);
  if (!active.length) return;
  const b = args.test ? null : brief || pickBrief(cfg, args.date);

  const notBefore = cfg.delivery?.not_before;
  if (args.scheduled && notBefore && !args.test) {
    let ms = 0;
    try {
      ms = msUntilKst(notBefore);
    } catch (err) {
      warn(`config.json 의 delivery.not_before 값이 잘못돼 기다리지 않고 보냅니다: ${err.message}`);
    }
    if (ms > MAX_WAIT_MS) {
      notice(`발송 시각(${notBefore} KST)까지 ${Math.ceil(ms / 60000)}분 남아 이번 실행에서는 보내지 않습니다. 다음 정시·예약 실행이 보냅니다.`);
      return;
    }
    if (ms > 0) {
      console.log(`발송 시각(${notBefore} KST)까지 ${Math.ceil(ms / 60000)}분 기다립니다.`);
      await sleep(ms);
    }
  }

  const opts = { test: Boolean(args.test), force: Boolean(args.force) };
  const what = b ? b.date : '연결 확인';
  let delivered = 0;
  for (const c of active) {
    try {
      if (c.key === 'kakao') {
        const r = await sendBrief(cfg, b, opts);
        if (r.skipped) notice(r.reason);
        else {
          delivered += 1;
          console.log(`카카오톡 발송 완료 (${r.template}${r.rotated ? ', 리프레시 토큰 갱신됨' : ''}): ${what}`);
          if (!cfg.site.url) warn('site.url(또는 SITE_URL)이 비어 있어 카카오 메시지에 웹 이력 버튼이 없습니다.');
        }
      } else {
        const r = await sendBriefMail(cfg, b, opts);
        if (r.skipped) notice(r.reason);
        else {
          delivered += 1;
          if (r.fallback) warn(`메일을 SMTP(Gmail)로 보내지 못해 예비(Outlook)로 보냈습니다 — Outlook 은 접수 뒤 반송할 수 있으니 받았는지 확인하세요: ${publicError(r.fallback, 600)}`);
          console.log(`메일 발송 완료 (${r.via}, 받는 사람 ${r.accepted}명${r.rejected ? `, 거부 ${r.rejected}명` : ''}): ${what}`);
        }
      }
    } catch (err) {
      fail(`${c.name} 발송 실패: ${publicError(err, 600)}`);
    }
  }
  // 정시 실행(외부 호출)이 보냈다면 GitHub 예약은 건너뛰었을 것이다 — 예비가 보냈다면 늦게 간 것
  if (delivered && !args.test && process.env.GITHUB_EVENT_NAME === 'schedule') {
    warn('GitHub 예비 예약 실행이 보냈습니다(늦은 발송). 정시 호출(cron-job.org)이 오지 않았거나 그 실행이 보내지 못했습니다 — cron-job.org 실행 기록과 실행 토큰 만료일을 확인하세요(README 정시에 받기).');
  }
}

async function cmdPreview(cfg, args) {
  const b = pickBrief(cfg, args.date);
  if (args.mail) {
    const out = join(cfg.siteDir, 'mail-preview.html');
    const title = mailTitle(cfg);
    const extraNews = await fetchMailNews(b);
    writeAtomic(out, renderEmailHtml(b, { siteUrl: cfg.site.url, title, org: mailOrg(), extraNews, assetUrl: assetUrlOf() }));
    console.log(`제목: ${mailSubject(b, title)}\n본문: ${out}`);
    if (extraNews) console.log(`맨 아래 관심 뉴스: ${extraNews.error || `${extraNews.items.length}건(전체 ${extraNews.total}묶음)`}`);
    return;
  }
  const tpl = buildKakaoTemplate(b, { siteUrl: cfg.site.url, template: args.template || cfg.kakao.template });
  console.log(JSON.stringify(tpl, null, 2));
}

async function cmdLogin(cfg, args) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const r = await kakaoLogin(cfg, { port: Number(args.port) || 8765, ask: (q) => rl.question(q), open: !args['no-browser'] });
    const days = r.refreshExpiresIn ? Math.round(r.refreshExpiresIn / 86400) : '?';
    console.log('');
    console.log(`로그인 성공 (동의 범위: ${r.scopes || '확인 불가'}${r.sent ? ', 나와의 채팅으로 확인 메시지를 보냈습니다' : ''})`);
    if (!/talk_message/.test(r.scopes)) warn('동의 범위에 talk_message 가 없습니다. [카카오 로그인] > [동의항목] 에서 카카오톡 메시지 전송을 설정한 뒤 다시 로그인하세요.');
    console.log('');
    console.log(`GitHub 저장소 > Settings > Secrets and variables > Actions 에 아래 값을 넣으세요 (리프레시 토큰 유효기간 약 ${days}일, 이후에는 자동 갱신).`);
    console.log(`  KAKAO_REST_API_KEY   ${r.clientId}`);
    console.log(`  KAKAO_CLIENT_SECRET  ${r.clientSecret ? '(입력한 클라이언트 시크릿)' : '(사용 안 함, 넣지 않아도 됨)'}`);
    console.log(`  KAKAO_REFRESH_TOKEN  ${r.refreshToken}`);
    console.log('');
    console.log('이 토큰은 비밀번호처럼 다루세요. 화면 기록을 공유하지 마세요.');
    if (args.save) {
      appendFileSync(join(cfg.root, '.env'), `\nKAKAO_REST_API_KEY=${r.clientId}\n${r.clientSecret ? `KAKAO_CLIENT_SECRET=${r.clientSecret}\n` : ''}KAKAO_REFRESH_TOKEN=${r.refreshToken}\n`);
      console.log('.env 에도 저장했습니다(로컬 실행용, 저장소에는 올라가지 않음).');
    }
  } finally {
    rl.close();
  }
}

/** 긴 토큰을 터미널에서 긁어 복사하다 끊기지 않게 클립보드로 */
function copyToClipboard(text) {
  const cmd = process.platform === 'win32' ? 'clip' : process.platform === 'darwin' ? 'pbcopy' : '';
  if (!cmd) return false;
  try {
    return spawnSync(cmd, [], { input: text, stdio: ['pipe', 'ignore', 'ignore'], timeout: 10000 }).status === 0;
  } catch {
    return false;
  }
}

async function cmdMailLogin(cfg, args) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const r = await outlookLogin({ port: Number(args.port) || 8766, ask: (q) => rl.question(q), open: !args['no-browser'], message: testMail(cfg) });
    console.log('');
    console.log(`로그인 성공: ${r.account.address}${r.sent ? ' — 이 주소로 확인 메일을 보냈습니다(받은 편지함과 정크 메일함을 보세요)' : ''}`);
    if (!/Mail\.Send/i.test(r.scopes)) warn(`동의 범위에 Mail.Send 가 없습니다(${r.scopes || '확인 불가'}). 앱 등록의 API 사용 권한을 확인하고 다시 로그인하세요.`);
    const copied = !args.show && copyToClipboard(r.refreshToken);
    console.log('');
    console.log('GitHub 저장소 > Settings > Secrets and variables > Actions 에 아래 값을 넣으세요.');
    console.log(`  OUTLOOK_CLIENT_ID      ${r.clientId}`);
    console.log(`  OUTLOOK_REFRESH_TOKEN  ${copied ? `클립보드에 복사했습니다(${r.refreshToken.length}자) — 바로 붙여 넣으세요. 화면에 보려면 --show` : r.refreshToken}`);
    console.log(`  MAIL_TO                (선택) 받을 주소. 여러 개면 쉼표로. 비우면 ${r.account.address} 자신에게 보냅니다.`);
    console.log('');
    console.log('리프레시 토큰은 비밀번호처럼 다루세요(채팅·메신저에 붙여 넣지 마세요). 이후에는 매일 실행 때 자동으로 갱신됩니다.');
    if (args.save) {
      appendFileSync(join(cfg.root, '.env'), `\nOUTLOOK_CLIENT_ID=${r.clientId}\nOUTLOOK_REFRESH_TOKEN=${r.refreshToken}\n`);
      console.log('.env 에도 저장했습니다(로컬 실행용, 저장소에는 올라가지 않음).');
    }
  } finally {
    rl.close();
  }
}

function cmdImport(cfg, args) {
  const folder = args._[1];
  if (!folder) throw new Error('옮길 폴더를 주세요: node src/cli.mjs import <폴더>');
  if (!existsSync(folder) || !statSync(folder).isDirectory()) throw new Error(`폴더가 없습니다: ${folder}`);
  const r = importLegacy(cfg, folder, { overwrite: Boolean(args.overwrite) });
  console.log(`옮김 ${r.imported.length}건, 건너뜀 ${r.skipped.length}건`);
  for (const s of r.skipped) console.log(`  건너뜀 ${s}`);
  if (r.imported.length) console.log('웹 페이지에 반영하려면 build 를 실행하세요.');
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.xml': 'application/xml; charset=utf-8' };

function cmdServe(cfg, args) {
  const root = resolve(cfg.siteDir);
  if (!existsSync(join(root, 'index.html'))) throw new Error('_site/index.html 이 없습니다. 먼저 build 를 실행하세요.');
  const port = Number(args.port) || 8080;
  createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.endsWith('/')) p += 'index.html';
    const file = normalize(join(root, p));
    if (!file.startsWith(root + sep) || !existsSync(file) || !statSync(file).isFile()) {
      res.writeHead(404, { 'content-type': TYPES['.html'] }).end(existsSync(join(root, '404.html')) ? readFileSync(join(root, '404.html')) : 'not found');
      return;
    }
    res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' }).end(readFileSync(file));
  }).listen(port, '127.0.0.1', () => console.log(`http://localhost:${port}/ (끝내려면 Ctrl+C)`));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0] || 'run';
  if (cmd === 'help' || args.help) {
    console.log(HELP);
    return;
  }
  const cfg = loadConfig();
  switch (cmd) {
    case 'collect':
      await cmdCollect(cfg, args);
      break;
    case 'build':
      buildSite(cfg);
      break;
    case 'send':
      await cmdSend(cfg, args);
      break;
    case 'preview':
      await cmdPreview(cfg, args);
      break;
    case 'kakao-login':
      await cmdLogin(cfg, args);
      break;
    case 'mail-login':
      await cmdMailLogin(cfg, args);
      break;
    case 'import':
      cmdImport(cfg, args);
      break;
    case 'serve':
      cmdServe(cfg, args);
      break;
    case 'monitor': {
      const { runMonitor, MONITOR_PORT } = await import('./monitor/run.mjs');
      const port = Number(args.port) || MONITOR_PORT;
      if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('--port 는 1024~65535 사이 번호입니다.');
      await runMonitor(cfg, { port, open: !args['no-open'] });
      break;
    }
    case 'workday':
      cmdWorkday(cfg, args);
      break;
    case 'holidays':
      cmdHolidays(cfg, args);
      break;
    case 'run': {
      const brief = await cmdCollect(cfg, args);
      if (!brief) break; // 쉬는 날
      buildSite(cfg);
      await cmdSend(cfg, args, brief);
      break;
    }
    default:
      console.log(HELP);
      process.exitCode = 2;
  }
}

main().catch((err) => fail(publicError(err, 600)));
