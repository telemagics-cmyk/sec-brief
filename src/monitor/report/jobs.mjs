// 보고서 만들기 일감: 한 번에 하나씩(기다리는 것 포함 최대 5건), 취소할 수 있고 진행 상황을 화면에 알린다.
// 결과는 local/monitor/reports/<YYYY-MM-DD_HHMM>_<번호>/ 에 Word·PowerPoint·HTML·한 장 인포그래픽(PNG)·조사 메모·내용(JSON)으로 남기고
// reports/index.json 에 목록(최근 200건)을 둔다. 파일 열기는 이 목록에 있는 보고서만 받는다.
// PowerPoint 는 local/monitor/brand/report-template.pptx(tools/set-report-template.mjs 로 등록한 회사 양식 정리본)가 있으면 그 양식으로 만든다.
// 인포그래픽은 이 PC 의 Edge 로 그린다(infographic.mjs). 그리지 못해도 보고서는 남기고, 목록의 [인포그래픽]을 누르면 다시 그린다
// (그림이 없는 옛 보고서도 같은 방법으로 — 저장해 둔 report.json 으로 그리므로 Claude 비용이 들지 않는다).
// HTML 보고서가 없는 옛 보고서(1.3.0 까지)도 [HTML]을 누르면 report.json 으로 만들어 연다.
// 모델은 계열(opus·sonnet)로만 정해 두고, 만들 때마다 그 계열에서 가장 새 모델을 찾아 쓴다(models.mjs). 거절되면 바로 앞 버전으로 만든다.
// 보고서 파일·조사 메모에는 작성에 쓴 도구(Claude·모델 이름)를 적지 않는다(모델·비용은 화면 목록과 report.json 에만).
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { writeAtomic } from '../../store.mjs';
import { brandLogo } from '../brand.mjs';
import { buildDocx } from './docx.mjs';
import { buildHtml } from './html.mjs';
import { infographicHtml, screenshot } from './infographic.mjs';
import { buildModel, kstText, scopeText } from './model.mjs';
import { cleanText } from './ooxml.mjs';
import { buildPptx, usableTemplate } from './pptx.mjs';
import { readTemplateFile } from './template.mjs';
import { DEFAULT_LINE, LINES, chooseModels, defaultModel, lineOf, modelName } from './models.mjs';
import { ReportError, errorText, explainError, hasProfile, research as defaultResearch, trimUrl, urlKey } from './research.mjs';

const QUEUE_MAX = 5;
const KEEP_FINISHED = 10; // 화면에 남겨 둘 끝난 일감
const INDEX_MAX = 200;
const ID_RE = /^\d{4}-\d{2}-\d{2}_\d{4}_[0-9a-f]{8}$/;
const FILE_RE = /^[^\\/:*?"<>|\u0000-\u001f]{1,120}\.(?:docx|pptx)$/;
const MEMO_FILE = '조사메모.txt';
export const TEMPLATE_FILE = ['brand', 'report-template.pptx']; // 모니터 저장 폴더 안 위치

/** 인포그래픽 파일 이름: Word 파일 이름에서 '날짜 제목 인포그래픽.png'(옛 보고서도 같은 규칙으로 찾는다) */
export const imageName = (e) => String(e.docx).replace(/\.docx$/i, ' 인포그래픽.png');
/** HTML 보고서 파일 이름: Word 파일 이름의 확장자만 바꾼 것(옛 보고서도 같은 규칙) */
export const htmlName = (e) => String(e.docx).replace(/\.docx$/i, '.html');

/** 파일 이름: 글자·숫자·공백·._()·- 만, 40자 안, Windows 예약 이름 피함 */
export function safeFileName(s, max = 40) {
  let t = String(s ?? '').normalize('NFC').replace(/[^\p{L}\p{N} ._()·-]+/gu, ' ').replace(/\s+/g, ' ').trim();
  t = [...t].slice(0, max).join('').replace(/^[\s.]+|[\s.]+$/g, '');
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(t)) t = `_${t}`;
  return t || '보안 이슈';
}

function defaultOpen(target, { select = false } = {}) {
  try {
    // /select 는 탐색기가 직접 따옴표를 읽는다 → 명령줄을 그대로 넘긴다(이름에 따옴표는 safeFileName 이 막음)
    const child = select
      ? spawn('explorer.exe', [`/select,"${target}"`], { detached: true, stdio: 'ignore', windowsVerbatimArguments: true })
      : spawn('explorer.exe', [target], { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

async function defaultLoadSdk() {
  try {
    return await import('@anthropic-ai/sdk');
  } catch {
    throw new ReportError('@anthropic-ai/sdk 가 설치되지 않았습니다(이 폴더에서 npm ci)', 'sdk');
  }
}

const alertSnapshot = (a) => ({
  id: a.id,
  title: String(a.title || ''),
  url: String(a.url || ''),
  outlet: String(a.outlet || ''),
  lang: a.lang || 'ko',
  snippet: String(a.snippet || ''),
  published: Number(a.published) || 0,
  rule: a.rule,
  ruleName: String(a.ruleName || ''),
  level: a.level,
  matched: Array.isArray(a.matched) ? a.matched.slice(0, 6) : [],
  others: Array.isArray(a.others) ? a.others.slice(-40).map((o) => ({ outlet: String(o.outlet || ''), url: String(o.url || ''), title: String(o.title || '') })) : [],
});

/** 걸린 시간 글: '45초', '3분 5초', '1시간 2분' */
export function durationText(ms) {
  const s = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  if (s < 60) return `${s}초`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}분${s % 60 ? ` ${s % 60}초` : ''}`;
  return `${Math.floor(m / 60)}시간${m % 60 ? ` ${m % 60}분` : ''}`;
}

const STAGE_KO = { related: '관련 보도', research: '조사', write: '작성' };

/** 단계별 걸린 시간 한 줄(research.mjs 의 stats.stages): '관련 보도 4초 · 조사 3분 12초 · 작성 1분 30초'. 기록이 없으면 '' */
export function stagesText(stages) {
  const st = stages && typeof stages === 'object' ? stages : {};
  return Object.keys(STAGE_KO).filter((k) => Number.isFinite(st[k]?.ms)).map((k) => `${STAGE_KO[k]} ${durationText(st[k].ms)}`).join(' · ');
}

// 단계별 걸린 시간 + 모두 걸린 시간(기록이 없으면 '')
function timingText(stats) {
  const t = stagesText(stats?.stages);
  return t && Number.isFinite(stats.ms) ? `${t} · 모두 ${durationText(stats.ms)}` : t;
}

/** 새 모델이 거절돼 앞 버전으로 만들었을 때의 안내 한 줄(research.mjs 의 stats.skipped). 없으면 '' */
export function skippedText(stats) {
  const list = Array.isArray(stats?.skipped) ? stats.skipped : [];
  if (!list.length) return '';
  const used = stats.modelName || modelName(stats.model);
  return `새 모델(${list.map((x) => x.name).join(', ')})을 쓸 수 없어 ${used} 모델로 만들었습니다${list[0].reason ? `(까닭: ${list[0].reason})` : ''}`;
}

/** 보고서 목록의 한 줄로 쓸 수 있는지(폴더·파일 이름 모양까지) */
export const validEntry = (e) => e && typeof e === 'object' && ID_RE.test(e.id) && FILE_RE.test(e.docx) && FILE_RE.test(e.pptx);

// 글 보기 프로그램이 링크로 바꿔도 아무것도 열지 않게 바꿀 주소 형식(괄호 뒤에 / 나 \ 가 없어도 프로그램을 여는 것들)
const RISKY_SCHEME = /^(?:ms-[a-z0-9-]+|search(?:-ms)?|javascript|vbscript|data|shell|mhtml|mk|its|res|jar|file|mailto|tel|callto|sip|onenote|microsoft-edge|teams)$/i;

/**
 * 조사 메모를 사람이 읽을 글 파일로 바꾼다. 메모에는 Claude 가 읽은 웹 페이지의 글이 섞일 수 있으므로
 * 보이지 않는 글자·방향 제어 글자를 지우고, 확인한 출처(allowed: urlKey 집합)가 아닌 주소는 눌러도 열리지 않게 바꾼다:
 * 웹 주소 https:// → hxxps://, 다른 형식 file: 등 → file[:], 네트워크 경로 \\서버\ → [\\]서버\.
 */
export function memoText(text, allowed = new Set()) {
  return cleanText(text)
    .replace(/https?:\/\/[^\s<>"'|]+/gi, (raw) => {
      const u = trimUrl(raw);
      return (allowed.has(urlKey(u)) ? u : u.replace(/^http/i, 'hxxp')) + raw.slice(u.length);
    })
    .replace(/\b([A-Za-z][A-Za-z0-9+.-]{1,40}):(?=[/\\]|\S)/g, (m, scheme, at, s) => {
      if (/^(?:https?|hxxps?)$/i.test(scheme)) return m;
      const next = s[at + m.length] || '';
      return next === '/' || next === '\\' || RISKY_SCHEME.test(scheme) ? `${scheme}[:]` : m;
    })
    .replace(/\\\\(?=[^\s\\/])/g, '[\\\\]');
}

/**
 * @param {object} o
 * @param {string} o.dir 모니터 저장 폴더(local/monitor) — 보고서는 그 안 reports/
 * @param {() => object} o.getSettings
 * @param {(id:string) => object|undefined} o.findAlert
 * @param {object} o.keystore keyStore(dir)
 * @param {(kind:string) => void} [o.onChange] 화면에 알리기(진행 중에는 1.5초에 한 번)
 */
export function createReportJobs({
  dir,
  getSettings,
  findAlert,
  keystore,
  env = process.env,
  profileExists = () => hasProfile(env),
  loadSdk = defaultLoadSdk,
  research = defaultResearch,
  open = defaultOpen,
  now = () => Date.now(),
  onChange = () => {},
  log = console.log,
  throttleMs = 1500,
  templateFile = join(dir, ...TEMPLATE_FILE),
  readTemplate = readTemplateFile,
  drawPng = screenshot,
  logo = () => brandLogo(dir),
  pickModels = chooseModels,
}) {
  const root = join(dir, 'reports');
  const indexPath = join(root, 'index.json');
  let reports = [];
  try {
    const x = JSON.parse(readFileSync(indexPath, 'utf8'));
    reports = (Array.isArray(x?.reports) ? x.reports : []).filter(validEntry).slice(0, INDEX_MAX);
  } catch {
    reports = [];
  }
  const jobs = [];
  let current = null;
  const newest = new Map(); // 계열 → 마지막으로 찾은 최신 모델 이름(화면에 보여 줄 것)

  let timer = null;
  let pending = false;
  function emit(now_ = false) {
    if (now_) {
      clearTimeout(timer);
      timer = null;
      pending = false;
      onChange('report');
      return;
    }
    pending = true;
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      if (pending) {
        pending = false;
        onChange('report');
      }
    }, throttleMs);
    timer.unref?.();
  }

  let profileCache = { at: 0, ok: false };
  function credential() {
    const k = keystore.info();
    if (k.stored) return { source: 'stored', hint: k.hint || '' };
    if (env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN) return { source: 'env' };
    if (now() - profileCache.at > 10000) profileCache = { at: now(), ok: Boolean(profileExists()) };
    if (profileCache.ok) return { source: 'profile' };
    return { source: 'none', ...(k.broken ? { broken: true } : {}) };
  }

  const active = () => jobs.filter((j) => j.status === 'queued' || j.status === 'running');

  function saveIndex() {
    writeAtomic(indexPath, `${JSON.stringify({ version: 1, reports }, null, 2)}\n`);
  }

  function progress(job, p) {
    if (job.status !== 'running' || !p) return;
    if (['related', 'research', 'write'].includes(p.stage)) job.stage = p.stage;
    for (const k of ['searches', 'fetches', 'chars']) if (Number.isFinite(p[k])) job[k] = p[k];
    if (p.modelName) job.modelName = String(p.modelName).slice(0, 60);
    if (p.detail !== undefined) job.detail = String(p.detail).replace(/\s+/g, ' ').slice(0, 80);
    emit(false);
  }

  function notesFile(job, out, m) {
    const a = job.alert;
    const head = [
      `# 조사 메모 — ${m.meta.article.title || a.title}`,
      '',
      `- 출발 기사: ${a.title} (${a.outlet || '-'}) ${a.url}`,
      `- 만든 때: ${kstText(m.meta.createdAt)} (한국 시각)`,
      `- 조사 범위: ${scopeText(m)} · 대략 비용 $${out.stats.costUsd.toFixed(2)}`,
      ...(timingText(out.stats) ? [`- 걸린 시간: ${timingText(out.stats)}`] : []),
      ...(out.unverified.length ? [`- 받은 자료에서 확인하지 못해 보고서에서 뺀 출처 번호: ${out.unverified.map((n) => `[${n}]`).join(' ')}`] : []),
      '- 이 메모는 웹 검색으로 모은 조사 자료입니다. 보고서의 출처 번호는 다시 매겨져 이 메모의 번호와 다를 수 있습니다.',
      '- 확인한 출처가 아닌 주소는 눌러도 열리지 않게 바꿔 두었습니다(hxxps://…, file[:]…). 그런 주소는 열지 마세요.',
      '',
      '---',
      '',
    ];
    return memoText(`${head.join('\n')}${out.notes}\n`, allowedUrls(job, out));
  }

  // 메모에서 눌러 열 수 있게 둘 주소: 출발 기사·관련 보도·보고서에 남은 출처
  const allowedUrls = (job, out) => new Set([job.alert.url, ...(job.alert.others || []).map((o) => o.url), ...out.sources.map((s) => s.url)].map(urlKey).filter(Boolean));

  // 등록한 회사 양식(정리본). 없으면 null, 읽을 수 없거나 크기가 맞지 않으면 기록을 남기고 내장 모양으로
  function reportFrame() {
    try {
      const frame = readTemplate(templateFile);
      if (!frame) return null;
      if (usableTemplate(frame)) return frame;
      log('! 등록한 보고서 양식의 슬라이드 크기가 A4 가로(780×540pt)가 아니어서 기본 모양으로 만듭니다');
    } catch (err) {
      log(`! 등록한 보고서 양식을 읽지 못해 기본 모양으로 만듭니다: ${err.message}`);
    }
    return null;
  }

  // 화면에 보일 양식 상태: 등록한 회사 양식이 있으면 등록 때 적은 이름·시각(tools/set-report-template.mjs 의 .json), 없으면 null
  function templateInfo() {
    if (!existsSync(templateFile)) return null;
    let info = {};
    try {
      info = JSON.parse(readFileSync(templateFile.replace(/\.pptx$/i, '.json'), 'utf8')) || {};
    } catch {
      info = {};
    }
    return { name: typeof info.name === 'string' ? cleanText(info.name).slice(0, 120) : '', registeredAt: Number.isFinite(info.registeredAt) ? info.registeredAt : 0 };
  }

  // 보고서 머리 정보(출발 기사·규칙·모델·조사량·비용). 저장한 report.json 으로 그림을 다시 그릴 때도 같은 모양으로
  function metaOf(alert, stats, createdAt, settings) {
    const st = stats && typeof stats === 'object' ? stats : {};
    const served = st.servedBy && st.servedBy !== st.model ? modelName(st.servedBy) : '';
    const name = st.modelName || modelName(st.model);
    return {
      createdAt,
      article: { title: alert.title, outlet: alert.outlet, url: alert.url, published: alert.published },
      rule: alert.ruleName,
      level: alert.level,
      matched: alert.matched,
      model: st.model,
      modelName: served ? `${name}(일부 ${served})` : name,
      related: st.related,
      searches: st.searches,
      fetches: st.fetches,
      costUsd: st.costUsd,
      author: settings?.report?.author || '',
    };
  }

  function writeReport(job, out, settings) {
    const createdAt = now();
    const stamp = kstText(createdAt).replace(' ', '_').replace(':', '');
    const id = `${stamp}_${randomBytes(4).toString('hex')}`;
    const meta = metaOf(job.alert, out.stats, createdAt, settings);
    const m = buildModel(out.report, { sources: out.sources, meta });
    const base = `${kstText(createdAt).slice(0, 10)} ${safeFileName(m.title)}`;
    const folder = join(root, id);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, `${base}.docx`), buildDocx(m, { now: createdAt }));
    writeFileSync(join(folder, `${base}.pptx`), buildPptx(m, { now: createdAt, frame: reportFrame() }));
    writeFileSync(join(folder, `${base}.html`), buildHtml(m), 'utf8');
    writeFileSync(join(folder, MEMO_FILE), notesFile(job, out, m), 'utf8');
    // 내용(JSON). version 1: 1.0.0, 2: 1.1.x(교차 점검 초안·결과 포함), 3: 1.2.0(교차 점검 없음, stats.stages 에 단계별 시간),
    // 4: 1.3.0~(report.infographic 에 인포그래픽용 짧은 글), 5: 1.5.1~(facts·조치 단계, stats.facts 에 메모 사실 수·덧붙인 수)
    const saved = { version: 5, createdAt, alert: job.alert, stats: out.stats, sources: out.sources, unverified: out.unverified, report: out.report };
    writeFileSync(join(folder, 'report.json'), `${JSON.stringify(saved, null, 2)}\n`, 'utf8');
    const entry = {
      id,
      alertId: job.alertId,
      title: m.title,
      articleTitle: m.meta.article.title,
      outlet: m.meta.article.outlet,
      createdAt,
      risk: m.risk.level,
      relevance: m.relevance.level,
      model: out.stats.model,
      modelName: meta.modelName,
      costUsd: out.stats.costUsd,
      searches: out.stats.searches,
      fetches: out.stats.fetches,
      sources: m.sources.length,
      docx: `${base}.docx`,
      pptx: `${base}.pptx`,
    };
    return { entry, m, folder };
  }

  // ---- 인포그래픽: 브라우저는 한 번에 하나만 띄우고, 같은 보고서를 두 번 그리지 않는다
  const drawing = new Map(); // 보고서 번호 → 그리는 중인 Promise
  const imageCtrls = new Set(); // 목록에서 눌러 그리는 중인 것(모니터를 끌 때 멈춤)
  let lane = Promise.resolve();

  function drawImage(id, folder, file, m, signal) {
    if (drawing.has(id)) return drawing.get(id);
    const task = lane.then(async () => {
      const html = infographicHtml(m, { logo: logo(), company: Boolean(reportFrame()) });
      const png = await drawPng(html, { signal });
      writeAtomic(join(folder, file), png);
    });
    lane = task.catch(() => {});
    const done = task.finally(() => drawing.delete(id));
    drawing.set(id, done);
    return done;
  }

  // 저장해 둔 report.json 으로 보고서 내용을 다시 만든다(옛 보고서의 인포그래픽·HTML, 그리기 실패한 보고서). what: 오류 문구에 넣을 것
  function savedModel(e, folder, what) {
    let saved;
    try {
      saved = JSON.parse(readFileSync(join(folder, 'report.json'), 'utf8'));
    } catch {
      throw new ReportError(`보고서 내용 파일(report.json)을 읽지 못해 ${what}`, 'missing');
    }
    if (!saved?.report || !saved.alert) throw new ReportError(`보고서 내용 파일(report.json)이 비어 있어 ${what}`, 'missing');
    const createdAt = Number(saved.createdAt) || e.createdAt;
    return buildModel(saved.report, { sources: Array.isArray(saved.sources) ? saved.sources : [], meta: metaOf(saved.alert, saved.stats, createdAt, getSettings()) });
  }

  // 저장해 둔 report.json 으로 그림만 다시 그린다(옛 보고서·그리기 실패한 보고서)
  async function redrawImage(e, folder, file) {
    const m = savedModel(e, folder, '인포그래픽을 그릴 수 없습니다');
    const ctrl = new AbortController();
    imageCtrls.add(ctrl);
    try {
      await drawImage(e.id, folder, file, m, ctrl.signal);
    } finally {
      imageCtrls.delete(ctrl);
    }
  }

  async function run(job) {
    current = job;
    const ctrl = new AbortController();
    job.ctrl = ctrl;
    Object.assign(job, { status: 'running', stage: 'related', startedAt: now(), detail: '' });
    emit(true);
    let sdk = null;
    try {
      const cred = credential();
      if (cred.source === 'none') throw new ReportError('Claude API 키가 없습니다', 'no-key', '설정에서 API 키를 등록하세요');
      const key = cred.source === 'stored' ? await keystore.load() : null;
      sdk = await loadSdk();
      const Anthropic = sdk.default || sdk.Anthropic;
      const client = key ? new Anthropic({ apiKey: key }) : new Anthropic();
      const settings = getSettings();
      // 이 계열에서 지금 가장 새 모델(무료 목록 조회). 거절되면 research 가 다음 것으로 넘어간다
      const { models, listed } = await pickModels(client, job.model, { signal: ctrl.signal });
      if (listed) newest.set(job.model, models[0].name);
      job.modelName = models[0].name;
      emit(false);
      const out = await research(job.alert, {
        client,
        sdk,
        settings,
        models,
        org: settings.report?.org || '',
        signal: ctrl.signal,
        onProgress: (p) => progress(job, p),
        now: now(),
      });
      if (ctrl.signal.aborted) throw new ReportError('취소했습니다', 'canceled');
      job.stage = 'files';
      job.detail = '';
      emit(true);
      const { entry, m, folder } = writeReport(job, out, settings);
      // 한 장 인포그래픽(PNG). 그리지 못해도 보고서는 남긴다(목록의 [인포그래픽]으로 다시 그림)
      job.stage = 'image';
      emit(true);
      try {
        await drawImage(entry.id, folder, imageName(entry), m, ctrl.signal);
      } catch (err) {
        const e = err instanceof ReportError ? err : new ReportError(err.message || String(err), 'image-failed');
        job.imageError = e.code === 'canceled' ? '취소해 그리지 않았습니다' : errorText(e);
        log(`! 인포그래픽을 그리지 못했습니다(보고서는 만들었습니다): ${job.imageError}`);
      }
      const before = reports;
      reports = [entry, ...reports.filter((r) => r.id !== entry.id)].slice(0, INDEX_MAX);
      try {
        saveIndex();
      } catch (err) {
        reports = before; // 목록 파일에 못 적었으면 화면 목록도 그대로(다시 켜면 사라지는 보고서가 없게)
        throw err;
      }
      Object.assign(job, { status: 'done', reportId: entry.id, costUsd: entry.costUsd, modelName: entry.modelName, note: skippedText(out.stats) });
      if (job.note) log(`! ${job.note}`);
      log(`보고서를 만들었습니다: ${join(root, entry.id)}`);
      if (timingText(out.stats)) log(`  걸린 시간: ${timingText(out.stats)}`);
    } catch (err) {
      const e = ctrl.signal.aborted ? new ReportError('취소했습니다', 'canceled') : explainError(err, sdk);
      Object.assign(job, { status: e.code === 'canceled' ? 'canceled' : 'error', error: e.code === 'canceled' ? '' : errorText(e), errorCode: e.code });
      if (e.code !== 'canceled') log(`! 보고서를 만들지 못했습니다: ${errorText(e)}`);
    } finally {
      job.endedAt = now();
      delete job.ctrl;
      current = null;
      emit(true);
      pump();
    }
  }

  function pump() {
    if (current) return;
    const next = jobs.find((j) => j.status === 'queued');
    if (next) run(next);
  }

  function trimFinished() {
    const done = jobs.filter((j) => j.status !== 'queued' && j.status !== 'running');
    for (const j of done.slice(0, Math.max(0, done.length - KEEP_FINISHED))) jobs.splice(jobs.indexOf(j), 1);
  }

  const lineName = (id) => LINES.find((l) => l.id === id)?.name || modelName(id);
  const view = (j) => ({
    id: j.id,
    alertId: j.alertId,
    title: j.alert.title,
    outlet: j.alert.outlet,
    model: j.model,
    modelName: j.modelName || lineName(j.model),
    note: j.note || '',
    status: j.status,
    stage: j.stage || '',
    detail: j.detail || '',
    searches: j.searches || 0,
    fetches: j.fetches || 0,
    chars: j.chars || 0,
    queuedAt: j.queuedAt,
    startedAt: j.startedAt || 0,
    endedAt: j.endedAt || 0,
    error: j.error || '',
    errorCode: j.errorCode || '',
    reportId: j.reportId || '',
    imageError: j.imageError || '',
    costUsd: j.costUsd || 0,
    position: j.status === 'queued' ? active().filter((x) => x.status === 'queued').indexOf(j) + 1 : 0,
  });

  function entryPath(id, kind) {
    const e = reports.find((r) => r.id === id);
    if (!e) throw new ReportError('보고서를 찾지 못했습니다', 'not-found');
    const folder = resolve(root, e.id);
    if (!folder.startsWith(resolve(root) + sep)) throw new ReportError('보고서 위치가 이상합니다', 'path');
    const file = kind === 'pptx' ? e.pptx : kind === 'png' ? imageName(e) : kind === 'html' ? htmlName(e) : e.docx;
    const target = resolve(folder, file);
    if (!target.startsWith(folder + sep)) throw new ReportError('보고서 위치가 이상합니다', 'path');
    return { e, folder, target };
  }

  return {
    root,
    credential,
    /** 보고서 만들기 요청. 같은 알림이 이미 진행 중이면 그 일감 번호를 돌려준다 */
    start(alertId, { model } = {}) {
      const alert = findAlert(String(alertId || ''));
      if (!alert) throw new ReportError('알림을 찾지 못했습니다(오래돼 목록에서 지워졌을 수 있음)', 'not-found');
      const same = active().find((j) => j.alertId === alert.id);
      if (same) return { id: same.id, existing: true };
      if (credential().source === 'none') throw new ReportError('Claude API 키가 없습니다', 'no-key', '설정에서 API 키를 등록하세요');
      if (active().length >= QUEUE_MAX) throw new ReportError(`기다리는 보고서가 많습니다(최대 ${QUEUE_MAX}건)`, 'busy', '앞의 보고서가 끝난 뒤 다시 요청하세요');
      const s = getSettings();
      const pick = lineOf(model) || lineOf(s.report?.model) || DEFAULT_LINE;
      const job = { id: randomBytes(6).toString('hex'), alertId: alert.id, alert: alertSnapshot(alert), model: pick, status: 'queued', queuedAt: now() };
      jobs.push(job);
      trimFinished();
      emit(true);
      pump();
      return { id: job.id, existing: false };
    },
    cancel(jobId) {
      const job = jobs.find((j) => j.id === jobId);
      if (!job) return false;
      if (job.status === 'queued') {
        Object.assign(job, { status: 'canceled', endedAt: now() });
        emit(true);
        return true;
      }
      if (job.status === 'running' && job.ctrl) {
        job.ctrl.abort();
        job.detail = '취소하는 중…';
        emit(true);
        return true;
      }
      return false;
    },
    /** 화면에 보일 상태 */
    view() {
      const s = getSettings();
      return {
        credential: credential(),
        // now: 그 계열에서 지금 가장 새 모델(보고서를 만들 때 찾은 것, 아직 없으면 이 프로그램이 아는 것)
        models: LINES.map((l) => ({ ...l, now: newest.get(l.id) || defaultModel(l.id).name })),
        model: lineOf(s.report?.model) || DEFAULT_LINE,
        jobs: jobs.map(view),
        // image·html: 인포그래픽·HTML 파일이 있는지(없으면 화면 단추가 '만들어 엽니다'로), drawing: 지금 그리는 중인지
        reports: reports.slice(0, 30).map((r) => ({ ...r, image: existsSync(join(root, r.id, imageName(r))), html: existsSync(join(root, r.id, htmlName(r))), drawing: drawing.has(r.id) })),
        total: reports.length,
        dir: root,
        template: templateInfo(),
      };
    },
    /** 보고서 파일·폴더 열기: kind = docx | pptx | html | png(HTML·인포그래픽은 없으면 저장한 내용으로 만든 뒤) | folder */
    async open(id, kind) {
      if (!['docx', 'pptx', 'html', 'png', 'folder'].includes(kind)) throw new ReportError('열 수 없는 종류입니다', 'kind');
      const { e, target, folder } = entryPath(String(id || ''), kind === 'folder' ? 'docx' : kind);
      if (kind === 'png') {
        if (!existsSync(folder)) throw new ReportError('보고서 폴더가 없습니다(옮기거나 지웠을 수 있음)', 'missing');
        if (!existsSync(target)) {
          const p = redrawImage(e, folder, imageName(e));
          emit(true); // 화면에 '그리는 중' 표시(drawing)
          try {
            await p;
          } finally {
            emit(true);
          }
        }
        return open(target);
      }
      if (kind === 'html' && existsSync(folder) && !existsSync(target)) {
        writeAtomic(target, buildHtml(savedModel(e, folder, 'HTML 보고서를 만들 수 없습니다')));
        emit(true);
      }
      if (!existsSync(kind === 'folder' ? folder : target)) throw new ReportError('파일이 없습니다(옮기거나 지웠을 수 있음)', 'missing');
      return kind === 'folder' ? open(existsSync(target) ? target : folder, { select: existsSync(target) }) : open(target);
    },
    /** 진행 중인 일감을 모두 멈춘다(모니터를 끌 때) */
    stopAll() {
      for (const j of jobs) {
        if (j.status === 'queued') Object.assign(j, { status: 'canceled', endedAt: now() });
        if (j.status === 'running') j.ctrl?.abort();
      }
      for (const c of imageCtrls) c.abort();
    },
  };
}
