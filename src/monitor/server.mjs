// 보안뉴스 모니터 화면(이 PC 의 브라우저에서 http://127.0.0.1:포트). 이 PC 안에서만 열린다(127.0.0.1).
// 화면 파일(GET /)은 열쇠 없이 받지만, 알림·설정을 읽는 요청과 바꾸는 요청은 모두 접속 열쇠(토큰)가 있어야 받는다.
// 열쇠는 이 PC 의 이 사용자만 읽을 수 있는 local/monitor/ui-token 에 있고, 모니터를 켤 때 화면 주소(?k=)로 넘긴다 —
// 다른 웹사이트도, 같은 PC 의 다른 Windows 계정도 열쇠를 모르므로 알림·설정·API 키·보고서(비용)를 건드리지 못한다.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { briefUrl } from '../brief.mjs';
import { writeAtomic } from '../store.mjs';
import { kstDate } from '../util.mjs';
import { LEVEL_KO, saveSettings, validateSettings } from './rules.mjs';
import { BUILTIN_SOUNDS, listSounds, playSound } from './sound.mjs';

const PUBLIC = join(dirname(fileURLToPath(import.meta.url)), 'public');
const STATIC = {
  '/monitor.js': ['monitor.js', 'text/javascript; charset=utf-8'],
  '/monitor.css': ['monitor.css', 'text/css; charset=utf-8'],
};
// 화면 글꼴(IBM Plex Sans KR·Mono, SIL OFL 1.1 — public/fonts/LICENSE.txt). 정해 둔 이름만 준다
export const FONT_FILES = ['IBMPlexSansKR-Regular.woff2', 'IBMPlexSansKR-Medium.woff2', 'IBMPlexSansKR-Bold.woff2', 'IBMPlexMono-Medium.woff2'];
for (const f of FONT_FILES) STATIC[`/fonts/${f}`] = [join('fonts', f), 'font/woff2'];
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
export const APP_ID = 'sec-brief-monitor';

const LOGO_MAX = 1024 * 1024;
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * 화면 왼쪽 위 로고: 모니터 저장 폴더의 brand/logo.png(이 PC 에만 두고 저장소에는 넣지 않는다 — 배포판에는 담긴다).
 * 쓸 수 있는 PNG(1MB 안, 가로세로 4096 안)면 {data, width, height}, 아니면 null
 */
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

function send(res, status, body, type = 'application/json; charset=utf-8', extra = {}) {
  res.writeHead(status, {
    'content-type': type,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'content-security-policy': CSP,
    'x-frame-options': 'DENY',
    ...extra,
  });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

const TOKEN_RE = /^[0-9a-f]{48}$/;

/**
 * 화면 접속 열쇠: dir/ui-token 에 두고 다시 켜도 같은 열쇠를 쓴다(열어 둔 화면·즐겨찾기가 계속 되게).
 * 파일이 없거나 이상하면 새로 만든다.
 */
export function loadUiToken(dir) {
  const path = join(dir, 'ui-token');
  try {
    const t = readFileSync(path, 'utf8').trim();
    if (TOKEN_RE.test(t)) return t;
  } catch {
    // 없음
  }
  const t = randomBytes(24).toString('hex');
  writeAtomic(path, `${t}\n`);
  return t;
}

function readBody(req, max = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > max) {
        reject(Object.assign(new Error('too large'), { status: 413 }));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/**
 * 모니터 화면·API 서버를 연다.
 * @param {object} o
 * @param {object} o.monitor createMonitor() 결과
 * @param {() => object} o.getSettings
 * @param {(s:object) => void} o.setSettings 저장된 설정을 바꾼 뒤(주기 바뀌면 다시 예약)
 * @param {() => object} o.schedule 다음 확인 시각 등({nextCheck})
 * @param {object} [o.reports] createReportJobs() 결과(보고서 만들기)
 * @param {object} [o.keystore] keyStore() 결과(Claude API 키 보관)
 */
export function startServer({ monitor, dir, cfg, getSettings, setSettings, schedule, reports = null, keystore = null, token: givenToken = '', port = 4840, host = '127.0.0.1', now = () => Date.now(), play = playSound }) {
  const token = TOKEN_RE.test(givenToken) ? givenToken : randomBytes(24).toString('hex');
  const clients = new Set();
  let allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  // 로고가 있으면 제목 왼쪽 자리(<!--brand-logo-->)에 넣는다(크기를 미리 적어 화면이 밀리지 않게)
  const html = () => {
    const page = readFileSync(join(PUBLIC, 'index.html'), 'utf8');
    const logo = brandLogo(dir);
    return logo ? page.replace('<!--brand-logo-->', `<img class="brand-logo" src="/brand/logo.png" alt="회사 로고" width="${logo.width}" height="${logo.height}">`) : page;
  };

  const sameToken = (v) => {
    const got = Buffer.from(String(v || ''));
    const want = Buffer.from(token);
    return got.length === want.length && timingSafeEqual(got, want);
  };
  const tokenOk = (req) => sameToken(req.headers['x-monitor-token']);

  function stateBody() {
    const s = getSettings();
    const st = monitor.state;
    const day = kstDate(new Date(now()));
    return {
      app: APP_ID,
      now: now(),
      status: {
        lastCheck: st.lastCheck,
        lastMs: st.lastMs || 0,
        nextCheck: schedule().nextCheck,
        running: monitor.running,
        intervalMinutes: s.intervalMinutes,
        muted: s.muted || s.muteUntil > now(),
        muteUntil: s.muteUntil,
        sources: st.sources,
        settingsBroken: Boolean(s.broken),
      },
      alerts: st.alerts.slice(0, 400),
      settings: s,
      sounds: listSounds(),
      builtinSounds: BUILTIN_SOUNDS,
      levels: LEVEL_KO,
      briefUrl: cfg.site?.url ? briefUrl(cfg.site.url, day) : '',
      report: reports ? reports.view() : null,
    };
  }

  /** 보고서·키 요청의 실패: 화면에 보일 문구와 함께 400 */
  const fail = (res, err) => send(res, err.code === 'not-found' || err.code === 'missing' ? 404 : 400, { error: err.code || 'error', message: String(err.hint ? `${err.message}. ${err.hint}` : err.message || '').slice(0, 200) });

  function broadcast(data) {
    const msg = `event: update\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of clients) res.write(msg);
  }

  const server = createServer(async (req, res) => {
    try {
      // 다른 주소 이름으로 들어온 요청(DNS 재바인딩)은 받지 않는다
      if (!allowedHosts.has(String(req.headers.host || '').toLowerCase())) return send(res, 421, { error: 'host' });
      const url = new URL(req.url, `http://${host}:${port}`);
      const path = url.pathname;
      if (req.method === 'GET') {
        if (path === '/' || path === '/index.html') return send(res, 200, html(), 'text/html; charset=utf-8');
        if (STATIC[path]) return send(res, 200, readFileSync(join(PUBLIC, STATIC[path][0])), STATIC[path][1]);
        if (path === '/brand/logo.png') {
          const logo = brandLogo(dir);
          return logo ? send(res, 200, logo.data, 'image/png') : send(res, 404, { error: 'not found' });
        }
        if (path === '/api/ping') return send(res, 200, { app: APP_ID });
        if (path === '/api/state') return tokenOk(req) ? send(res, 200, stateBody()) : send(res, 403, { error: 'token' });
        if (path === '/api/events') {
          // EventSource 는 머리글을 못 붙인다 → 열쇠를 주소(?k=)로
          if (!sameToken(url.searchParams.get('k'))) return send(res, 403, { error: 'token' });
          res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
          res.write(': ok\n\n');
          clients.add(res);
          req.on('close', () => clients.delete(res));
          return undefined;
        }
        return send(res, 404, { error: 'not found' });
      }
      if (req.method !== 'POST') return send(res, 405, { error: 'method' });
      if (!tokenOk(req)) return send(res, 403, { error: 'token' });
      const body = await readBody(req);
      let x = {};
      try {
        x = body ? JSON.parse(body) : {};
      } catch {
        return send(res, 400, { error: 'json' });
      }
      if (path === '/api/check') {
        monitor.check().catch(() => {});
        broadcast({ running: true });
        return send(res, 202, { ok: true });
      }
      if (path === '/api/read') {
        monitor.markRead(x.ids === 'all' ? 'all' : Array.isArray(x.ids) ? x.ids.slice(0, 1000).map(String) : []);
        broadcast({ read: true });
        return send(res, 200, { ok: true });
      }
      if (path === '/api/mute') {
        const s = getSettings();
        const minutes = Number(x.minutes);
        const next = validateSettings({ ...s, muted: Boolean(x.muted), muteUntil: minutes > 0 ? now() + Math.min(minutes, 24 * 60) * 60e3 : 0 }, s);
        saveSettings(dir, next);
        setSettings(next);
        broadcast({ settings: true });
        return send(res, 200, { ok: true });
      }
      if (path === '/api/settings') {
        const next = validateSettings(x, getSettings());
        saveSettings(dir, next);
        setSettings(next);
        broadcast({ settings: true });
        return send(res, 200, { ok: true, settings: next });
      }
      if (path === '/api/sound-test') {
        // 저장 전에 고른 소리를 들어 볼 수 있게 이름을 받는다(내장 소리 번호나 소리 폴더의 .wav 이름만 — playSound 가 검사)
        const s = getSettings();
        const lv = ['urgent', 'high', 'info'].includes(x.level) ? x.level : 'urgent';
        const file = typeof x.file === 'string' ? x.file : s.sounds[lv]?.file;
        return send(res, 200, { ok: play(file, 1, { cacheDir: join(dir, 'sounds') }) });
      }
      if (reports && path === '/api/report') {
        try {
          const r = reports.start(String(x.id || ''), { model: typeof x.model === 'string' ? x.model : undefined });
          return send(res, 202, { ok: true, jobId: r.id, existing: r.existing });
        } catch (err) {
          return fail(res, err);
        }
      }
      if (reports && path === '/api/report-cancel') return send(res, 200, { ok: reports.cancel(String(x.jobId || '')) });
      if (reports && path === '/api/report-open') {
        try {
          return send(res, 200, { ok: reports.open(String(x.id || ''), String(x.kind || '')) });
        } catch (err) {
          return fail(res, err);
        }
      }
      if (keystore && path === '/api/api-key') {
        // 키는 응답·기록에 다시 싣지 않는다(끝 4자리만)
        try {
          const info = await keystore.save(typeof x.key === 'string' ? x.key.trim() : '');
          broadcast({ report: true });
          return send(res, 200, { ok: true, hint: info.hint });
        } catch (err) {
          return fail(res, { code: err.code || 'save', message: err.code ? err.message : '키를 저장하지 못했습니다(Windows 암호화 실패)', hint: err.code ? err.hint : '' });
        }
      }
      if (keystore && path === '/api/api-key-delete') {
        keystore.remove();
        broadcast({ report: true });
        return send(res, 200, { ok: true });
      }
      return send(res, 404, { error: 'not found' });
    } catch (err) {
      return send(res, err.status || 500, { error: err.status ? 'request' : 'server' });
    }
  });

  // 연결이 오래 놀면 끊기지 않게 30초마다 빈 줄
  const keepAlive = setInterval(() => {
    for (const res of clients) res.write(': keep-alive\n\n');
  }, 30000);
  keepAlive.unref();
  server.on('close', () => clearInterval(keepAlive));

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      const real = server.address().port; // port 0(시험)이면 받은 포트로
      allowedHosts = new Set([`127.0.0.1:${real}`, `localhost:${real}`]);
      resolve({ server, token, broadcast, port: real, url: `http://${host}:${real}/` });
    });
  });
}
