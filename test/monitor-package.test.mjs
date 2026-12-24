// 보안뉴스 모니터 배포판: 키 옮기기(가짜 암호화)·명령줄·배포판 만들기(Node.js 없이, 가짜 키).
// 실제 DPAPI·Node.js 내려받기·실제 키는 쓰지 않는다.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { pagesUrl } from '../src/monitor/brief-site.mjs';
import { KEY_IMPORT_FILE, importSavedAt, keyImportText, keyStore, parseKeyImport } from '../src/monitor/report/keystore.mjs';
import { buildModel } from '../src/monitor/report/model.mjs';
import { buildPptx } from '../src/monitor/report/pptx.mjs';
import { exportTemplate, parseTemplate } from '../src/monitor/report/template.mjs';
import { unzip } from '../src/monitor/report/zip.mjs';
import { DEFAULT_SETTINGS, validateSettings } from '../src/monitor/rules.mjs';
import { MONITOR_PORT, MONITOR_VERSION, monitorArgs } from '../src/monitor/run.mjs';
import { FONT_FILES } from '../src/monitor/server.mjs';
import { README, REPO, buildMonitorPackage, moduleGraph } from '../tools/package-monitor.mjs';

// 시험용 회사 표시(진짜 로고·양식은 저장소에 두지 않는다): 1×1 PNG, 내장 모양 PPTX 를 양식으로 읽어 만든 정리본
const PNG_1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const RAW = {
  title: '가나다전지 랜섬웨어',
  headline: '동종업계 제조사가 랜섬웨어에 감염됐습니다.',
  risk: { level: '높음', reason: '같은 VPN 장비' },
  summary: ['요점 하나 [1]'],
  overview: { who: '가나다전지', when: '2026-12-06', where: '', what: '랜섬웨어', how: '', why: '' },
  timeline: [],
  analysis: [],
  relevance: { level: '중간', points: ['같은 장비'] },
  actions: [],
  checklist: [],
  unknowns: [],
};

const KEY = `sk-ant-api03-${'Zx9_'.repeat(20)}pQr7`;
/** 시험용 암호화: 뒤집어 base64 */
const fakeCrypto = {
  protect: async (s) => Buffer.from([...s].reverse().join('')).toString('base64'),
  unprotect: async (b) => [...Buffer.from(b, 'base64').toString()].reverse().join(''),
};

test('키 옮기기 파일: 주석·빈 줄·BOM·CRLF 는 건너뛰고 키만, 키 모양이 아니면 빈 값', () => {
  assert.equal(parseKeyImport(keyImportText(KEY)), KEY);
  assert.ok(keyImportText(KEY).includes('\r\n'), '메모장에서 줄이 나뉘게 CRLF');
  assert.equal(parseKeyImport(`${String.fromCharCode(0xfeff)}${KEY}\n`), KEY);
  assert.equal(parseKeyImport(`# 설명\r\n\r\n  ${KEY}  \r\n`), KEY);
  assert.equal(parseKeyImport('# 설명만\n'), '');
  assert.equal(parseKeyImport('sk-ant-짧음\n'), '');
  assert.equal(parseKeyImport(`잘못된 줄\n${KEY}\n`), '', '주석이 아닌 첫 줄이 키여야 한다');
  assert.equal(parseKeyImport(undefined), '');
  assert.throws(() => keyImportText('abc'));
});

test('키 옮기기: 처음 켤 때 이 PC 의 암호화로 저장하고 평문 파일을 지운다, 키가 틀리거나 저장에 실패하면 파일을 남긴다', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-import-'));
  try {
    const ks = keyStore(dir, { crypto: fakeCrypto });
    assert.equal(await ks.importPending(), null, '파일이 없으면 할 일이 없다');
    const importPath = join(dir, KEY_IMPORT_FILE);
    writeFileSync(importPath, keyImportText(KEY));
    assert.deepEqual(await ks.importPending(1234), { ok: true, hint: KEY.slice(-4), removed: true });
    assert.ok(!existsSync(importPath), '평문 파일을 지웠다');
    assert.equal(await ks.load(), KEY);
    assert.equal(ks.info().savedAt, 1234);
    assert.ok(!readFileSync(join(dir, 'api-key.json'), 'utf8').includes(KEY), '저장 파일에 키가 그대로 없다');
    // 키 모양이 아니면 저장하지 않고 파일을 남긴다(이전 키 그대로)
    writeFileSync(importPath, '# 설명\nsk-ant-짧음\n');
    assert.deepEqual(await ks.importPending(), { ok: false });
    assert.ok(existsSync(importPath));
    assert.equal(await ks.load(), KEY);
    // 암호화(저장)에 실패하면 예외 — 파일은 남겨 다음에 켤 때 다시 한다
    writeFileSync(importPath, keyImportText(KEY));
    const failing = keyStore(dir, {
      crypto: {
        protect: async () => {
          throw new Error('DPAPI 실패');
        },
        unprotect: fakeCrypto.unprotect,
      },
    });
    await assert.rejects(failing.importPending(), /DPAPI 실패/);
    assert.ok(existsSync(importPath));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('모니터 명령줄: --port 번호·--port=번호·--no-open, 잘못된 값과 모르는 옵션은 오류', () => {
  assert.deepEqual(monitorArgs([]), { port: MONITOR_PORT, open: true });
  assert.deepEqual(monitorArgs(['--port', '4851', '--no-open']), { port: 4851, open: false });
  assert.deepEqual(monitorArgs(['--port=4852']), { port: 4852, open: true });
  for (const bad of [['--port'], ['--port', '80'], ['--port', 'abc'], ['--port=70000'], ['--open'], ['monitor']]) {
    assert.throws(() => monitorArgs(bad), undefined, JSON.stringify(bad));
  }
});

test('배포판 시작 파일: 모니터만 읽고 일일 브리핑(수집·발송) 코드와 nodemailer 는 읽지 않는다', () => {
  const g = moduleGraph(REPO);
  assert.ok(g.files.includes('src/monitor/main.mjs') && g.files.includes('src/monitor/run.mjs') && g.files.includes('src/monitor/report/jobs.mjs'));
  for (const f of ['src/cli.mjs', 'src/mail.mjs', 'src/kakao.mjs', 'src/outlook.mjs', 'src/collect.mjs', 'src/site.mjs']) assert.ok(!g.files.includes(f), f);
  assert.deepEqual(g.packages, ['@anthropic-ai/sdk']);
});

test('배포판 만들기: 설정·키를 담고 기록·접속 열쇠·암호화된 키 파일은 빼며, 풀면 바로 실행할 수 있다', async () => {
  const work = mkdtempSync(join(tmpdir(), 'sb-pkg-'));
  try {
    const data = join(work, 'data');
    mkdirSync(join(data, 'reports'), { recursive: true });
    const s = validateSettings(structuredClone(DEFAULT_SETTINGS));
    s.rules.find((r) => r.id === 'company').terms = ['OO회사'];
    s.report.org = '가나다전지 협력사, OO 업종';
    s.muteUntil = Date.now() + 3600e3;
    writeFileSync(join(data, 'settings.json'), JSON.stringify(s));
    for (const f of ['state.json', 'ui-token', 'adopted.json', 'reports/index.json']) writeFileSync(join(data, f), '{}');
    writeFileSync(join(data, 'api-key.json'), JSON.stringify({ version: 1, blob: 'x', hint: KEY.slice(-4), savedAt: 1700000005000 }));
    // 회사 표시: 로고·양식 정리본·등록 정보는 담고, brand 폴더의 다른 파일은 담지 않는다
    mkdirSync(join(data, 'brand'), { recursive: true });
    writeFileSync(join(data, 'brand', 'logo.png'), PNG_1x1);
    const tpl = exportTemplate(parseTemplate(buildPptx(buildModel(RAW, { sources: [], meta: {} }), { now: 0 })), { now: 0 });
    writeFileSync(join(data, 'brand', 'report-template.pptx'), tpl);
    writeFileSync(join(data, 'brand', 'report-template.json'), JSON.stringify({ version: 1, name: '시험 양식.pptx', registeredAt: 1 }));
    writeFileSync(join(data, 'brand', '원본 양식.pptx'), 'x');
    const out = join(work, 'out');
    const r = await buildMonitorPackage({ outDir: out, dataDir: data, loadKey: async () => KEY, runtime: null, log: () => {} });
    assert.equal(r.keyHint, KEY.slice(-4));
    assert.equal(r.rules, s.rules.length);
    assert.deepEqual(r.brand, ['logo', 'template']);
    assert.ok(r.file.endsWith(`news-monitor-${MONITOR_VERSION}-windows-키포함.zip`), r.file);

    const z = unzip(readFileSync(r.file));
    const top = `news-monitor-${MONITOR_VERSION}/`;
    const names = Object.keys(z).map((n) => {
      assert.ok(n.startsWith(top), n);
      return n.slice(top.length);
    });
    const fonts = [...FONT_FILES, 'LICENSE.txt'].map((f) => `src/monitor/public/fonts/${f}`);
    const brand = ['local/monitor/brand/logo.png', 'local/monitor/brand/report-template.pptx', 'local/monitor/brand/report-template.json'];
    for (const req of ['news-monitor.bat', 'src/monitor/main.mjs', 'src/monitor/public/index.html', 'src/monitor/public/monitor.js', 'src/monitor/public/monitor.css', ...fonts, 'config.json', 'package.json', 'node_modules/@anthropic-ai/sdk/package.json', README, 'local/monitor/settings.json', `local/monitor/${KEY_IMPORT_FILE}`, ...brand]) {
      assert.ok(names.includes(req), req);
    }
    assert.ok(z[`${top}local/monitor/brand/report-template.pptx`].equals(tpl));
    assert.ok(!names.includes('local/monitor/brand/원본 양식.pptx'), 'brand 폴더의 다른 파일은 담지 않는다');
    for (const n of names) {
      assert.ok(!/^local\/monitor\/(state\.json|ui-token|adopted\.json|api-key\.json|reports)/.test(n), n);
      assert.ok(!/^(src\/(cli|mail|kakao|outlook)\.mjs|test\/|data\/|tools\/|\.git|\.dual-brain|node_modules\/nodemailer)/.test(n), n);
      assert.ok(!/\.map$|\.d\.[cm]?ts$/.test(n) && !n.startsWith('node_modules/@anthropic-ai/sdk/src/'), n);
      if (n !== `local/monitor/${KEY_IMPORT_FILE}`) assert.ok(!z[top + n].toString('latin1').includes(KEY), `키가 섞임: ${n}`);
    }
    assert.ok(!names.some((n) => n.startsWith('runtime/')), 'Node.js 없이 만들었다');
    // 설정은 그대로, '잠시 끄기' 시각만 0 / 키는 옮기기 파일에
    const packed = JSON.parse(z[`${top}local/monitor/settings.json`].toString('utf8'));
    assert.equal(packed.muteUntil, 0);
    assert.deepEqual(packed.rules, s.rules);
    assert.equal(packed.report.org, s.report.org);
    const keyText = z[`${top}local/monitor/${KEY_IMPORT_FILE}`].toString('utf8');
    assert.equal(parseKeyImport(keyText), KEY);
    assert.equal(importSavedAt(keyText), 1700000005000, '받는 PC 의 이전 버전 키와 어느 쪽이 나중인지 견줄 수 있게');
    // 뉴스 출처는 그대로, 브리핑 웹 주소만 채운다(받는 PC 에는 저장소가 없다)
    const cfg = JSON.parse(z[`${top}config.json`].toString('utf8'));
    const repoCfg = JSON.parse(readFileSync(join(REPO, 'config.json'), 'utf8'));
    assert.equal(cfg.site.url, repoCfg.site.url || pagesUrl(REPO));
    assert.deepEqual({ ...cfg, site: null }, { ...repoCfg, site: null });
    // 실행 파일: 영문만·CRLF, 안내 파일: BOM·키는 끝 4자리만
    const bat = z[`${top}news-monitor.bat`];
    assert.ok(bat.every((b) => b < 0x80), '영문만');
    assert.ok(!/[^\r]\n/.test(bat.toString('ascii')), 'CRLF');
    assert.match(bat.toString('ascii'), /src\\monitor\\main\.mjs/);
    const readme = z[top + README];
    assert.deepEqual([...readme.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
    assert.ok(readme.toString('utf8').includes(`끝 ${KEY.slice(-4)}`));
    assert.ok(readme.toString('utf8').includes('회사 로고') && readme.toString('utf8').includes('회사 양식'));
    assert.ok(readme.toString('utf8').includes('4~6분쯤') && readme.toString('utf8').includes('교차 점검 단계는 없습니다') && readme.toString('utf8').includes('사이렌'));
    assert.ok(readme.toString('utf8').includes('가장 새 Claude Opus'), '1.5.1: 모델을 스스로 고른다는 안내');
    for (const f of ['Pretendard-Regular.woff2', 'Pretendard-Medium.woff2', 'Pretendard-SemiBold.woff2', 'Pretendard-Bold.woff2', 'LICENSE.txt']) {
      assert.ok(z[`${top}src/monitor/public/fonts/${f}`]?.length > 1000, `글꼴 파일: ${f}`);
    }
    assert.ok(!readme.toString('utf8').includes('교차점검메모'), '1.2.0: 교차 점검 메모 안내는 없다');
    for (const t of ['이 PC 에서 이전 버전을 쓰고 있었다면', '모니터를 자동으로 켜기', '[관련 기사]']) assert.ok(readme.toString('utf8').includes(t), t);
    assert.ok(!readme.toString('utf8').includes('shell:startup'), '1.5.0: 바로 가기를 직접 만들 필요가 없다');
    const pkg = JSON.parse(z[`${top}package.json`].toString('utf8'));
    assert.deepEqual(Object.keys(pkg.dependencies), ['@anthropic-ai/sdk']);

    // 풀어서: 모든 import 가 풀린 폴더 안에서 해결된다(SDK 와 그것이 쓰는 패키지 포함)
    const ex = join(work, 'ex');
    for (const [name, buf] of Object.entries(z)) {
      mkdirSync(dirname(join(ex, name)), { recursive: true });
      writeFileSync(join(ex, name), buf);
    }
    const code = "await import('./src/monitor/run.mjs'); const sdk = await import('@anthropic-ai/sdk'); " +
      "if (typeof sdk.default !== 'function') throw new Error('SDK'); new sdk.default({ apiKey: 'x' }); console.log('ok')";
    const res = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: join(ex, top), encoding: 'utf8' });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stdout.trim(), 'ok');

    // 키·설정·회사 표시 없이: 키를 읽지 않고, local 폴더도 없다
    const r2 = await buildMonitorPackage({
      outDir: out, dataDir: data, includeKey: false, includeSettings: false, includeBrand: false, runtime: null, log: () => {},
      loadKey: async () => {
        throw new Error('키를 읽으면 안 된다');
      },
    });
    assert.ok(r2.file.endsWith(`news-monitor-${MONITOR_VERSION}-windows.zip`), r2.file);
    const z2 = unzip(readFileSync(r2.file));
    assert.ok(!Object.keys(z2).some((n) => n.includes('/local/')));
    assert.ok(z2[`${top}config.json`].equals(readFileSync(join(REPO, 'config.json'))), '기본 설정으로 묶을 때는 이 저장소의 주소도 넣지 않는다');
    assert.deepEqual(r2.brand, []);

    // 로고가 PNG 가 아니거나 양식이 망가졌으면 담지 않는다(만들기는 계속)
    writeFileSync(join(data, 'brand', 'logo.png'), 'not a png');
    writeFileSync(join(data, 'brand', 'report-template.pptx'), 'not a pptx');
    const logs = [];
    const r3 = await buildMonitorPackage({ outDir: out, dataDir: data, includeKey: false, runtime: null, log: (m) => logs.push(m) });
    assert.deepEqual(r3.brand, []);
    assert.ok(!Object.keys(unzip(readFileSync(r3.file))).some((n) => n.includes('/brand/')));
    assert.ok(logs.some((m) => m.includes('logo.png')) && logs.some((m) => m.includes('양식')), logs.join('\n'));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
