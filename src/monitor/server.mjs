// 보안뉴스 모니터 화면(이 PC 의 브라우저에서 http://127.0.0.1:포트). 이 PC 안에서만 열리고(127.0.0.1),
// 설정을 바꾸는 요청은 화면에 심은 1회용 토큰이 있어야 받는다(다른 웹사이트가 몰래 바꾸지 못하게).
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { briefUrl } from '../brief.mjs';
import { kstDate } from '../util.mjs';
import { LEVEL_KO, saveSettings, validateSettings } from './rules.mjs';
import { listSounds, playSound } from './sound.mjs';

const PUBLIC = join(dirname(fileURLToPath(import.meta.url)), 'public');
const STATIC = {
  '/monitor.js': ['monitor.js', 'text/javascript; charset=utf-8'],
  '/monitor.css': ['monitor.css', 'text/css; charset=utf-8'],
};
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
export const APP_ID = 'sec-brief-monitor';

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
 */
export function startServer({ monitor, dir, cfg, getSettings, setSettings, schedule, port = 4840, host = '127.0.0.1', now = () => Date.now(), play = playSound }) {
  const token = randomBytes(24).toString('hex');
  const clients = new Set();
  let allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const html = () => readFileSync(join(PUBLIC, 'index.html'), 'utf8').split('__TOKEN__').join(token);

  const tokenOk = (req) => {
    const got = Buffer.from(String(req.headers['x-monitor-token'] || ''));
    const want = Buffer.from(token);
    return got.length === want.length && timingSafeEqual(got, want);
  };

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
      levels: LEVEL_KO,
      briefUrl: cfg.site?.url ? briefUrl(cfg.site.url, day) : '',
    };
  }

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
        if (path === '/api/ping') return send(res, 200, { app: APP_ID });
        if (path === '/api/state') return send(res, 200, stateBody());
        if (path === '/api/events') {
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
        // 저장 전에 고른 소리를 들어 볼 수 있게 파일 이름을 받는다(소리 폴더의 .wav 이름만 — playSound 가 검사)
        const s = getSettings();
        const lv = ['urgent', 'high', 'info'].includes(x.level) ? x.level : 'urgent';
        const file = typeof x.file === 'string' ? x.file : s.sounds[lv]?.file;
        return send(res, 200, { ok: play(file, 1) });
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
