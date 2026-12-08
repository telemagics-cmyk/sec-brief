// 보고서 만들기 일감: 한 번에 하나씩(기다리는 것 포함 최대 5건), 취소할 수 있고 진행 상황을 화면에 알린다.
// 결과는 local/monitor/reports/<YYYY-MM-DD_HHMM>_<번호>/ 에 Word·PowerPoint·조사 메모·교차 점검 메모·내용(JSON)으로 남기고
// reports/index.json 에 목록(최근 200건)을 둔다. 파일 열기는 이 목록에 있는 보고서만 받는다.
// PowerPoint 는 local/monitor/brand/report-template.pptx(tools/set-report-template.mjs 로 등록한 회사 양식 정리본)가 있으면 그 양식으로 만든다.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { writeAtomic } from '../../store.mjs';
import { buildDocx } from './docx.mjs';
import { buildModel, checkEffortText, checkLine, kstText, scopeText } from './model.mjs';
import { cleanText } from './ooxml.mjs';
import { buildPptx, usableTemplate } from './pptx.mjs';
import { readTemplateFile } from './template.mjs';
import { APPLY_EFFORT, CHECK_EFFORT, CHECK_MODEL, DEFAULT_MODEL, MODELS, ReportError, errorText, explainError, hasProfile, modelName, research as defaultResearch, trimUrl, urlKey } from './research.mjs';

const QUEUE_MAX = 5;
const KEEP_FINISHED = 10; // 화면에 남겨 둘 끝난 일감
const INDEX_MAX = 200;
const ID_RE = /^\d{4}-\d{2}-\d{2}_\d{4}_[0-9a-f]{8}$/;
const FILE_RE = /^[^\\/:*?"<>|\u0000-\u001f]{1,120}\.(?:docx|pptx)$/;
const MEMO_FILE = '조사메모.txt';
const CHECK_MEMO_FILE = '교차점검메모.txt';
export const TEMPLATE_FILE = ['brand', 'report-template.pptx']; // 모니터 저장 폴더 안 위치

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

const STAGE_KO = { related: '관련 보도', research: '조사', write: '작성', verify: '사실 확인', apply: '점검 반영' };

/** 단계별 걸린 시간 한 줄(research.mjs 의 stats.stages): '관련 보도 4초 · 조사 3분 12초 · …'. 기록이 없으면 '' */
export function stagesText(stages, keys = Object.keys(STAGE_KO)) {
  const st = stages && typeof stages === 'object' ? stages : {};
  return keys.filter((k) => Number.isFinite(st[k]?.ms)).map((k) => `${STAGE_KO[k]} ${durationText(st[k].ms)}`).join(' · ');
}

// 단계별 걸린 시간 + 모두 걸린 시간(기록이 없으면 '')
function timingText(stats) {
  const t = stagesText(stats?.stages);
  return t && Number.isFinite(stats.ms) ? `${t} · 모두 ${durationText(stats.ms)}` : t;
}

// 교차 점검 모델 이름(일부를 다른 모델이 대신 답했으면 함께 적는다)
function checkModelName(s) {
  if (!s?.modelName) return '';
  const served = s.servedBy && s.servedBy !== s.model ? modelName(s.servedBy) : '';
  return served ? `${s.modelName}(일부 ${served})` : s.modelName;
}

const validEntry = (e) => e && typeof e === 'object' && ID_RE.test(e.id) && FILE_RE.test(e.docx) && FILE_RE.test(e.pptx);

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
    if (['related', 'research', 'write', 'verify'].includes(p.stage)) job.stage = p.stage;
    for (const k of ['searches', 'fetches', 'chars']) if (Number.isFinite(p[k])) job[k] = p[k];
    if (p.detail !== undefined) job.detail = String(p.detail).replace(/\s+/g, ' ').slice(0, 80);
    emit(false);
  }

  function notesFile(job, out, m) {
    const a = job.alert;
    const head = [
      `# 조사 메모 — ${m.meta.article.title || a.title}`,
      '',
      `- 출발 기사: ${a.title} (${a.outlet || '-'}) ${a.url}`,
      `- 만든 때: ${kstText(m.meta.createdAt)} (한국 시각) · 모델: ${m.meta.modelName}`,
      `- 조사 범위: ${scopeText(m)} · 대략 비용 $${out.stats.costUsd.toFixed(2)}`,
      ...(timingText(out.stats) ? [`- 걸린 시간: ${timingText(out.stats)}`] : []),
      ...(out.unverified.length ? [`- 받은 자료에서 확인하지 못해 보고서에서 뺀 출처 번호: ${out.unverified.map((n) => `[${n}]`).join(' ')}`] : []),
      ...(m.check.status !== 'none' ? [`- 교차 점검: ${checkLine(m)}${out.checkMemo ? ` (기록은 ${CHECK_MEMO_FILE})` : ''}`] : []),
      '- 이 메모는 Claude 가 웹 검색으로 모은 자료입니다. 보고서의 출처 번호는 다시 매겨져 이 메모의 번호와 다를 수 있습니다.',
      '- 확인한 출처가 아닌 주소는 눌러도 열리지 않게 바꿔 두었습니다(hxxps://…, file[:]…). 그런 주소는 열지 마세요.',
      '',
      '---',
      '',
    ];
    return memoText(`${head.join('\n')}${out.notes}\n`, allowedUrls(job, out));
  }

  // 메모에서 눌러 열 수 있게 둘 주소: 출발 기사·관련 보도·보고서에 남은 출처
  const allowedUrls = (job, out) => new Set([job.alert.url, ...(job.alert.others || []).map((o) => o.url), ...out.sources.map((s) => s.url)].map(urlKey).filter(Boolean));

  function checkMemoFile(job, out, m) {
    const s = out.stats.check || {};
    const head = [
      `# 교차 점검 메모 — ${m.title}`,
      '',
      `- 점검: ${m.meta.checkModelName || 'Claude Sonnet 5.5'} · ${checkEffortText(m.meta, ' · ')} · 웹 검색 ${Number(s.searches) || 0}회 · 읽은 웹 페이지 ${Number(s.fetches) || 0}개 · 대략 비용 $${(Number(s.costUsd) || 0).toFixed(2)}`,
      ...(stagesText(out.stats.stages, ['verify', 'apply']) ? [`- 걸린 시간: ${stagesText(out.stats.stages, ['verify', 'apply'])}`] : []),
      `- 결과: ${checkLine(m)}`,
      '- 작성 단계의 보고서를 출처 원문과 따로 맞춰 본 기록입니다. 보고서의 출처 번호는 다시 매겨져 이 메모의 번호와 다를 수 있습니다.',
      '- 확인한 출처가 아닌 주소는 눌러도 열리지 않게 바꿔 두었습니다(hxxps://…, file[:]…). 그런 주소는 열지 마세요.',
      '',
      '---',
      '',
    ];
    return memoText(`${head.join('\n')}${out.checkMemo}\n`, allowedUrls(job, out));
  }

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

  function writeReport(job, out, settings) {
    const createdAt = now();
    const stamp = kstText(createdAt).replace(' ', '_').replace(':', '');
    const id = `${stamp}_${randomBytes(4).toString('hex')}`;
    const served = out.stats.servedBy && out.stats.servedBy !== out.stats.model ? modelName(out.stats.servedBy) : '';
    const meta = {
      createdAt,
      article: { title: job.alert.title, outlet: job.alert.outlet, url: job.alert.url, published: job.alert.published },
      rule: job.alert.ruleName,
      level: job.alert.level,
      matched: job.alert.matched,
      model: out.stats.model,
      modelName: served ? `${out.stats.modelName}(일부 ${served})` : out.stats.modelName,
      related: out.stats.related,
      searches: out.stats.searches,
      fetches: out.stats.fetches,
      costUsd: out.stats.costUsd,
      author: settings.report?.author || '',
      checkModelName: checkModelName(out.stats.check),
      checkEffort: out.stats.check?.effort || '',
      applyEffort: out.stats.check?.applyEffort || '',
    };
    const m = buildModel(out.report, { sources: out.sources, meta, check: out.check });
    const base = `${kstText(createdAt).slice(0, 10)} ${safeFileName(m.title)}`;
    const folder = join(root, id);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, `${base}.docx`), buildDocx(m, { now: createdAt }));
    writeFileSync(join(folder, `${base}.pptx`), buildPptx(m, { now: createdAt, frame: reportFrame() }));
    writeFileSync(join(folder, MEMO_FILE), notesFile(job, out, m), 'utf8');
    if (out.checkMemo) writeFileSync(join(folder, CHECK_MEMO_FILE), checkMemoFile(job, out, m), 'utf8');
    // 내용(JSON): 고친 보고서(report)와 교차 점검 전 초안(draft)·점검 결과를 함께 남긴다
    const saved = { version: 2, createdAt, alert: job.alert, stats: out.stats, sources: out.sources, unverified: out.unverified, report: out.report, draft: out.draft ?? null, check: out.check ?? null };
    writeFileSync(join(folder, 'report.json'), `${JSON.stringify(saved, null, 2)}\n`, 'utf8');
    return {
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
      check: m.check.status === 'none' ? '' : m.check.verdict,
      docx: `${base}.docx`,
      pptx: `${base}.pptx`,
    };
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
      const out = await research(job.alert, {
        client,
        sdk,
        settings,
        model: job.model,
        org: settings.report?.org || '',
        signal: ctrl.signal,
        onProgress: (p) => progress(job, p),
        now: now(),
      });
      if (ctrl.signal.aborted) throw new ReportError('취소했습니다', 'canceled');
      job.stage = 'files';
      job.detail = '';
      emit(true);
      const entry = writeReport(job, out, settings);
      const before = reports;
      reports = [entry, ...reports.filter((r) => r.id !== entry.id)].slice(0, INDEX_MAX);
      try {
        saveIndex();
      } catch (err) {
        reports = before; // 목록 파일에 못 적었으면 화면 목록도 그대로(다시 켜면 사라지는 보고서가 없게)
        throw err;
      }
      Object.assign(job, { status: 'done', reportId: entry.id, costUsd: entry.costUsd });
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

  const view = (j) => ({
    id: j.id,
    alertId: j.alertId,
    title: j.alert.title,
    outlet: j.alert.outlet,
    model: j.model,
    modelName: modelName(j.model),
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
    costUsd: j.costUsd || 0,
    position: j.status === 'queued' ? active().filter((x) => x.status === 'queued').indexOf(j) + 1 : 0,
  });

  function entryPath(id, kind) {
    const e = reports.find((r) => r.id === id);
    if (!e) throw new ReportError('보고서를 찾지 못했습니다', 'not-found');
    const folder = resolve(root, e.id);
    if (!folder.startsWith(resolve(root) + sep)) throw new ReportError('보고서 위치가 이상합니다', 'path');
    const file = kind === 'pptx' ? e.pptx : e.docx;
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
      const pick = [model, s.report?.model].find((m) => MODELS.some((x) => x.id === m)) || DEFAULT_MODEL;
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
        models: MODELS,
        model: MODELS.some((x) => x.id === s.report?.model) ? s.report.model : DEFAULT_MODEL,
        jobs: jobs.map(view),
        reports: reports.slice(0, 30),
        total: reports.length,
        dir: root,
        checkModelName: modelName(CHECK_MODEL),
        checkMode: checkEffortText({ checkEffort: CHECK_EFFORT, applyEffort: APPLY_EFFORT }),
        template: templateInfo(),
      };
    },
    /** 보고서 파일·폴더 열기: kind = docx | pptx | folder */
    open(id, kind) {
      if (!['docx', 'pptx', 'folder'].includes(kind)) throw new ReportError('열 수 없는 종류입니다', 'kind');
      const { target, folder } = entryPath(String(id || ''), kind === 'folder' ? 'docx' : kind);
      if (!existsSync(kind === 'folder' ? folder : target)) throw new ReportError('파일이 없습니다(옮기거나 지웠을 수 있음)', 'missing');
      return kind === 'folder' ? open(existsSync(target) ? target : folder, { select: existsSync(target) }) : open(target);
    },
    /** 진행 중인 일감을 모두 멈춘다(모니터를 끌 때) */
    stopAll() {
      for (const j of jobs) {
        if (j.status === 'queued') Object.assign(j, { status: 'canceled', endedAt: now() });
        if (j.status === 'running') j.ctrl?.abort();
      }
    },
  };
}
