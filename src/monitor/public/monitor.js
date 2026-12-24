'use strict';
// 보안뉴스 모니터 화면: 알림 목록·상태·보고서·설정. 기사 글은 모두 textContent 로만 넣는다(외부 글을 HTML 로 해석하지 않음).
(() => {
  // 접속 열쇠: 모니터가 연 주소(?k=…)에서 받아 이 브라우저(이 주소·포트)에만 기억하고 주소창에서는 지운다.
  // 같은 PC 의 다른 Windows 계정이나 다른 웹사이트는 이 열쇠를 모르므로 알림·설정을 읽거나 바꾸지 못한다.
  const TOKEN_KEY = 'sec-brief-monitor-token';
  const token = (() => {
    const q = new URLSearchParams(location.search).get('k') || '';
    if (location.search) history.replaceState(null, '', location.pathname);
    let t = /^[0-9a-f]{48}$/.test(q) ? q : '';
    try {
      if (t) localStorage.setItem(TOKEN_KEY, t);
      else t = localStorage.getItem(TOKEN_KEY) || '';
    } catch {
      // 저장소를 못 쓰면 이 창에서만 쓴다
    }
    return t;
  })();
  const $ = (id) => document.getElementById(id);
  const LEVELS = ['urgent', 'high', 'info'];
  const LV_KO = { urgent: '긴급', high: '주의', info: '참고' };
  let data = null;
  let level = 'all';
  let onlyUnread = false; // '읽지 않음'만 보기
  const held = new Set(); // '읽지 않음'만 보는 동안 보인 알림(열어 봐서 읽음이 돼도 그 자리에 남긴다)
  let lost = false; // 모니터에 연결하지 못하는 중
  let known = null; // 이 화면이 이미 본 알림(새로 온 것만 깜빡이고 바탕화면 알림)
  let draft = null; // 편집 중인 설정
  let snapshot = ''; // 설정을 열었을 때(또는 저장했을 때)의 입력 내용 — 닫을 때 바뀐 것이 있는지 본다
  let painted = false; // 목록을 한 번이라도 그렸는지(처음에만 차례로 나타나게)
  const jobSeen = new Map(); // 보고서 일감의 지난 상태(끝났을 때 화면 낭독기에 알린다)
  const baseTitle = document.title;
  const sheet = $('settings');

  async function api(path, body) {
    const headers = { 'x-monitor-token': token };
    const opts = body === undefined ? { headers } : { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) };
    const res = await fetch(path, opts);
    if (!res.ok) {
      let msg = '';
      try {
        msg = (await res.json()).message || '';
      } catch {
        // 문구 없음
      }
      throw Object.assign(new Error(msg || `HTTP ${res.status}`), { status: res.status });
    }
    return res.json();
  }

  function el(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k === 'text') e.textContent = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) e.append(c instanceof Node ? c : document.createTextNode(String(c)));
    return e;
  }

  /**
   * 목록에서 바뀐 칸만 다시 그린다. 화면은 1분마다(보고서를 만드는 동안은 1.5초마다) 새로 읽는데, 그때마다 모두 새로 만들면
   * 누르던 단추, 끌어서 선택한 글, 키보드 초점이 사라진다. 내용 요약(sig)이 같은 칸은 있던 것을 그대로 쓴다.
   */
  const sigs = new WeakMap();
  function patch(box, list, keyOf, sigOf, make) {
    const old = new Map();
    for (const n of [...box.children]) {
      if (n.dataset.key === undefined) n.remove(); // '알림이 없습니다' 같은 안내
      else old.set(n.dataset.key, n);
    }
    const nodes = list.map((x) => {
      const key = String(keyOf(x));
      const sig = sigOf(x);
      const before = old.get(key);
      if (before && sigs.get(before) === sig) {
        old.delete(key);
        return before;
      }
      const n = make(x);
      n.dataset.key = key;
      sigs.set(n, sig);
      return n;
    });
    for (const n of old.values()) n.remove();
    nodes.forEach((n, i) => {
      if (box.children[i] !== n) box.insertBefore(n, box.children[i] || null);
    });
  }

  const clone = (x) => JSON.parse(JSON.stringify(x));
  const safe = (u) => (/^https?:\/\//i.test(String(u || '')) ? String(u) : null);
  const say = (text) => {
    $('announce').textContent = '';
    setTimeout(() => ($('announce').textContent = text), 50);
  };

  // ---------------------------------------------------------------- 시각(한국 시각)

  const KST = { timeZone: 'Asia/Seoul' };
  const dayOf = (ms) => new Date(ms).toLocaleDateString('ko-KR', KST);
  const clock = (ms) => new Date(ms).toLocaleTimeString('ko-KR', { ...KST, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const monthDay = (ms) => new Date(ms).toLocaleDateString('ko-KR', { ...KST, month: '2-digit', day: '2-digit' }).replace(/\s/g, '').replace(/\.$/, '');
  const today = (ms) => dayOf(ms) === dayOf(Date.now());
  /** 오늘이면 14:05, 아니면 12.07 14:05 */
  const fmt = (ms) => (!ms ? '' : today(ms) ? clock(ms) : `${monthDay(ms)} ${clock(ms)}`);

  function elapsed(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    return s >= 60 ? `${Math.floor(s / 60)}분 ${s % 60}초` : `${s}초`;
  }

  // ---------------------------------------------------------------- 상태

  function soundName(file) {
    if (!file) return '없음';
    const b = (data.builtinSounds || []).find((x) => x.id === file);
    return b ? b.name : file.replace(/\.wav$/i, '');
  }

  function renderStatus() {
    const s = data.status;
    const ok = s.sources.filter((x) => x.ok).length;
    const bad = s.sources.length - ok;
    const muted = Boolean(s.muted);
    const until = muted && s.muteUntil > Date.now() ? `${fmt(s.muteUntil)}까지` : '';

    // 머리글의 한 줄 상태
    const line = [];
    if (s.running) line.push(el('span', { text: '확인하는 중' }));
    else line.push(el('span', { text: s.lastCheck ? `${fmt(s.lastCheck)} 확인` : '첫 확인 준비 중' }));
    if (s.nextCheck && !s.running) line.push(el('span', { text: `다음 ${fmt(s.nextCheck)}` }));
    if (s.sources.length) line.push(el('span', { class: bad ? 'err' : '', text: bad ? `출처 ${bad}곳 읽지 못함` : `출처 ${ok}곳 정상` }));
    if (muted) line.push(el('span', { class: 'mute', text: `소리 꺼짐${until ? ` ${until}` : ''}` }));
    const active = (data.report?.jobs || []).filter((j) => j.status === 'queued' || j.status === 'running').length;
    if (active) {
      line.push(el('button', { type: 'button', class: 'jobs-link', text: `보고서 ${active}건 진행 중`, onclick: () => $('reportsBox').scrollIntoView({ behavior: 'smooth', block: 'start' }) }));
    }
    const lineSig = line.map((n) => `${n.className}:${n.textContent}`).join('|');
    if (sigs.get($('status')) !== lineSig) {
      $('status').replaceChildren(...line);
      sigs.set($('status'), lineSig);
    }

    const mute = $('muteBtn');
    mute.textContent = muted ? '소리 켜기' : '소리 끄기';
    mute.classList.toggle('alert', muted);
    mute.title = muted ? '알림 소리를 다시 켭니다' : '1시간 동안 알림 소리를 끕니다';
    $('checkNow').disabled = s.running;

    // 오른쪽 칸: 모니터 상태
    $('factLast').textContent = s.lastCheck ? `${fmt(s.lastCheck)}${s.lastMs ? ` (${(s.lastMs / 1000).toFixed(1)}초 걸림)` : ''}` : '아직 없음';
    $('factNext').textContent = s.running ? '지금 확인하는 중' : s.nextCheck ? `${fmt(s.nextCheck)} (${s.intervalMinutes}분마다)` : '-';
    const urgent = data.settings.sounds?.urgent;
    $('factSound').replaceChildren(
      muted ? el('span', { class: 'off', text: `꺼짐${until ? ` (${until})` : ''}` }) : `켜짐, 긴급은 ${urgent?.file ? soundName(urgent.file) : '소리 없음'}`,
    );
    $('sources').replaceChildren(
      ...s.sources.map((x) => el('li', { class: x.ok ? '' : 'bad' }, el('span', { text: x.name }), el('span', { class: 'cnt', text: x.ok ? `${x.count}건` : x.error || '읽지 못함' }))),
    );
    $('srcSummary').replaceChildren(
      '뉴스 출처 ',
      s.sources.length ? el('span', { class: bad ? 'bad' : '', text: `${ok}/${s.sources.length} 정상` }) : '',
    );
    $('factVersion').textContent = s.version || '-';
    const brief = safe(data.briefUrl);
    $('briefLink').hidden = !brief;
    if (brief) $('briefLink').href = brief;

    // 위쪽 경고
    const msgs = [];
    let needSettings = false;
    if (s.settingsBroken) {
      msgs.push('설정 파일을 읽지 못해 기본 설정으로 동작하고 있습니다. 설정에서 다시 저장하세요.');
      needSettings = true;
    }
    if (s.sources.length && !ok) msgs.push('뉴스 출처를 하나도 읽지 못했습니다. 인터넷 연결을 확인하세요.');
    const named = data.settings.rules.some((r) => r.enabled && r.type === 'terms' && r.terms.length);
    if (!named) {
      msgs.push('알림 조건에 회사나 업계 이름이 없습니다. 설정에서 넣어 주세요.');
      needSettings = true;
    }
    $('warn').hidden = !msgs.length;
    $('warnText').textContent = msgs.join(' ');
    $('warnSettings').hidden = !needSettings;
    renderCycle();
  }

  // 위쪽 안내(이전 버전에서 이어받은 것, 오래 꺼져 있던 기간). 닫으면 이 브라우저에서는 다시 보이지 않는다
  const CLOSED_KEY = 'sec-brief-monitor-closed';
  const closed = new Set(
    (() => {
      try {
        const x = JSON.parse(localStorage.getItem(CLOSED_KEY) || '[]');
        return Array.isArray(x) ? x : [];
      } catch {
        return [];
      }
    })(),
  );
  function renderNotices() {
    const brief = safe(data.briefUrl);
    patch(
      $('notices'),
      (data.notices || []).filter((n) => !closed.has(n.id)),
      (n) => n.id,
      (n) => `${n.text}|${brief}`,
      (n) =>
        el(
          'div',
          { class: 'notice' },
          el('p', {}, n.text, n.brief && brief ? [' ', el('a', { href: brief, target: '_blank', rel: 'noopener noreferrer', text: '최근 보안 브리핑 열기' })] : null),
          el('button', {
            type: 'button',
            class: 'btn small quiet',
            text: '닫기',
            onclick: () => {
              closed.add(n.id);
              try {
                localStorage.setItem(CLOSED_KEY, JSON.stringify([...closed].slice(-20)));
              } catch {
                // 저장소를 못 쓰면 이 창에서만 닫힌다
              }
              renderNotices();
            },
          }),
        ),
    );
  }

  /** 머리글 아래 막대: 다음 확인까지 얼마나 남았는지 */
  function renderCycle() {
    const box = $('cycle');
    const s = lost ? null : data?.status;
    box.classList.toggle('running', Boolean(s?.running));
    box.classList.toggle('off', !s || (!s.running && !s.nextCheck));
    if (!s || s.running || !s.nextCheck) return;
    const total = s.intervalMinutes * 60e3;
    const p = Math.min(1, Math.max(0, 1 - (s.nextCheck - Date.now()) / total));
    $('cycleBar').style.transform = `scaleX(${p.toFixed(4)})`;
  }

  // ---------------------------------------------------------------- 알림 목록

  function whenCol(ms) {
    if (!ms) return el('div', { class: 'when' });
    return el('div', { class: 'when', title: '감지한 시각' }, el('span', { class: 'clock', text: clock(ms) }), today(ms) ? null : el('span', { class: 'day', text: monthDay(ms) }));
  }

  /** 함께 보도한 다른 언론사(언론사마다 하나) — '외 N곳'과 '같은 소식' 링크에 쓴다 */
  function otherOutlets(a) {
    const name = (s) => String(s || '').replace(/\s+/g, '').toLowerCase();
    const seen = new Set([name(a.outlet)]);
    return (a.others || []).filter((o) => {
      const k = name(o.outlet) || o.url;
      if (!safe(o.url) || seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }

  function item(a, isNew) {
    const url = safe(a.url);
    const others = otherOutlets(a);
    return el(
      'article',
      { class: `item ${a.level}${a.read ? '' : ' unread'}${isNew ? ' new' : ''}`, 'data-id': a.id },
      whenCol(a.detectedAt),
      el(
        'div',
        { class: 'body' },
        el(
          'p',
          { class: 'kicker' },
          el('span', { class: `lv ${a.level}`, text: data.levels[a.level] || a.level }),
          el('span', { class: 'rule', text: a.ruleName }),
          a.also?.length ? el('span', { title: '함께 맞은 규칙', text: `+ ${a.also.join(', ')}` }) : null,
          a.related ? el('span', { class: 'tag', title: "특정 회사·기관의 사고 소식이 아니라 해설·전망·통계·증시·정책 기사로 보여 '참고'로 낮췄습니다. 설정의 알림 규칙에서 끌 수 있습니다", text: '관련 기사' }) : null,
          a.first ? el('span', { class: 'tag', title: '모니터를 켠 뒤 첫 확인에서 찾은, 그전에 나온 기사입니다', text: '켜기 전 기사' }) : null,
          a.read ? null : el('span', { class: 'vh', text: '읽지 않음' }),
        ),
        el('h3', { class: 'title' }, url ? el('a', { href: url, target: '_blank', rel: 'noopener noreferrer', text: a.title, onclick: () => markRead([a.id]) }) : a.title),
        a.snippet ? el('p', { class: 'snippet', text: a.snippet }) : null,
        el(
          'p',
          { class: 'sub' },
          el('span', { class: 'outlet', text: `${a.outlet}${others.length ? ` 외 ${others.length}곳` : ''}` }),
          a.published ? el('span', { class: 'pub', title: '기사 시각', text: `기사 ${fmt(a.published)}` }) : null,
          a.matched?.length ? el('span', { class: 'hits', title: '알림 조건에 맞은 말' }, a.matched.map((m) => el('mark', { text: m }))) : null,
        ),
        others.length
          ? el('p', { class: 'others' }, '같은 소식: ', ...others.slice(0, 6).flatMap((o, i) => [i ? ', ' : '', el('a', { href: o.url, target: '_blank', rel: 'noopener noreferrer', text: o.outlet || '기사' })]))
          : null,
      ),
      cardActions(a),
    );
  }

  /** 카드에 보이는 것이 바뀌었는지 견줄 요약: 알림 내용, 이 알림의 보고서 상태, 오늘 날짜(시각 옆 날짜 표시) */
  function itemSig(a) {
    const rep = data.report;
    const job = rep?.jobs.find((j) => j.alertId === a.id && isActive(j));
    const done = rep?.reports.find((r) => r.alertId === a.id);
    return JSON.stringify([a, job && [job.status, job.stage], done && [done.id, done.image, done.html, done.drawing], Boolean(rep), dayOf(Date.now())]);
  }

  function renderList() {
    const alerts = data.alerts;
    const counts = { all: alerts.length, urgent: 0, high: 0, info: 0 };
    for (const a of alerts) counts[a.level] = (counts[a.level] || 0) + 1;
    for (const b of document.querySelectorAll('.tabs button')) {
      b.setAttribute('aria-selected', String(b.dataset.level === level));
      const n = b.querySelector('.n');
      n.textContent = String(counts[b.dataset.level] || 0);
      n.classList.toggle('hot', b.dataset.level === 'urgent' && counts.urgent > 0);
    }
    const unread = alerts.filter((a) => !a.read).length;
    if (!unread && onlyUnread && !alerts.some((a) => held.has(a.id))) onlyUnread = false;
    $('unread').hidden = !unread && !onlyUnread;
    $('unread').textContent = `읽지 않음 ${unread}건`;
    $('unread').setAttribute('aria-pressed', String(onlyUnread));
    $('unread').title = onlyUnread ? '모든 알림을 다시 봅니다' : '읽지 않은 알림만 봅니다';
    $('readAll').hidden = !unread;
    document.title = unread ? `(${unread}) ${baseTitle}` : baseTitle;
    // 최근에 감지한 것부터. 같은 확인에서 찾은 것은 급한 것(긴급 → 주의 → 참고) → 규칙 순서(알림 조건의 위에서부터)
    // → 함께 보도한 곳이 많은 것 → 최근 기사 순
    const rank = { urgent: 0, high: 1, info: 2 };
    const order = new Map(data.settings.rules.map((r, i) => [r.id, i]));
    const sorted = [...alerts].sort(
      (a, b) =>
        b.detectedAt - a.detectedAt ||
        rank[a.level] - rank[b.level] ||
        (order.get(a.rule) ?? 99) - (order.get(b.rule) ?? 99) ||
        (b.others?.length || 0) - (a.others?.length || 0) ||
        (b.published || 0) - (a.published || 0),
    );
    const inLevel = level === 'all' ? sorted : sorted.filter((a) => a.level === level);
    const shown = onlyUnread ? inLevel.filter((a) => !a.read || held.has(a.id)) : inLevel;
    if (onlyUnread) for (const a of shown) held.add(a.id);
    const list = $('list');
    if (!shown.length) {
      list.replaceChildren(
        onlyUnread
          ? el('p', { class: 'empty' }, el('strong', { text: `읽지 않은 ${LV_KO[level] ? `${LV_KO[level]} ` : ''}알림이 없습니다.` }), "위의 '읽지 않음'을 다시 누르면 모든 알림이 보입니다.")
          : alerts.length
            ? el('p', { class: 'empty' }, el('strong', { text: `${LV_KO[level] || ''} 알림이 없습니다.` }), '다른 단계를 눌러 보세요.')
            : el('p', { class: 'empty' }, el('strong', { text: '아직 알림이 없습니다.' }), `${data.status.intervalMinutes}분마다 새 기사를 확인합니다. 알림 조건은 설정에서 바꿉니다.`),
      );
      return;
    }
    const first = !painted;
    painted = true;
    list.classList.toggle('enter', first);
    patch(list, shown, (a) => a.id, itemSig, (a) => item(a, known && !known.has(a.id)));
    if (first) [...list.children].slice(0, 14).forEach((n, i) => n.style.setProperty('--i', String(i)));
  }

  function notifyNew() {
    const fresh = data.alerts.filter((a) => known && !known.has(a.id) && !a.first);
    known = new Set(data.alerts.map((a) => a.id));
    if (!fresh.length) return;
    say(`새 알림 ${fresh.length}건`);
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    const top = fresh.find((a) => a.level === 'urgent') || fresh.find((a) => a.level === 'high');
    if (!top) return;
    const n = new Notification(`[${data.levels[top.level]}] ${top.ruleName}`, { body: `${top.title}${fresh.length > 1 ? ` 외 ${fresh.length - 1}건` : ''}`, tag: 'sec-monitor' });
    n.onclick = () => window.focus();
  }

  async function load() {
    try {
      data = await api('/api/state');
    } catch (err) {
      const msg =
        err.status === 403
          ? '이 화면을 열 접속 열쇠가 없습니다. news-monitor.bat 을 다시 실행하세요. 모니터가 이미 켜져 있으면 열쇠가 담긴 주소로 화면만 다시 엽니다.'
          : '모니터가 꺼져 있어 새 기사를 확인하지 않습니다. news-monitor.bat 을 실행하면 이 화면이 다시 이어집니다.';
      lost = true;
      sigs.delete($('status'));
      $('status').replaceChildren(el('span', { class: 'err', text: err.status === 403 ? '접속 열쇠 없음' : '모니터 꺼짐' }));
      $('factNext').textContent = '-';
      renderCycle();
      // 켜 둔 탭만 보고 감시 중이라고 여기지 않게 위쪽 경고와 탭 제목에도 적는다
      $('warnText').textContent = msg;
      $('warnSettings').hidden = true;
      $('warn').hidden = false;
      document.title = `(${err.status === 403 ? '열쇠 없음' : '꺼짐'}) ${baseTitle}`;
      // 알림을 한 번도 못 읽었으면 빈 목록이 '알림 없음'으로 보이지 않게 본문에도 적는다
      if (err.status === 403 || !data) {
        $('readAll').hidden = true;
        $('list').replaceChildren(el('p', { class: 'empty' }, el('strong', { text: '알림을 불러오지 못했습니다.' }), msg));
      }
      return;
    }
    lost = false;
    if (!known) known = new Set(data.alerts.map((a) => a.id));
    renderStatus();
    renderNotices();
    renderReports();
    renderList();
    notifyNew();
    if (sheet.open) renderKey();
    $('notifyBtn').hidden = !('Notification' in window) || Notification.permission !== 'default';
  }

  async function markRead(ids) {
    try {
      await api('/api/read', { ids });
    } catch {
      // 다음 새로고침에 다시
    }
    load();
  }

  // ---------------------------------------------------------------- 보고서(Claude API)

  const STAGES = [
    ['related', '관련 보도 찾는 중'],
    ['research', '자료 조사 중'],
    ['write', '보고서 쓰는 중'],
    ['files', '파일 만드는 중'],
    ['image', '인포그래픽 그리는 중'],
  ];
  const STAGE_KO = Object.fromEntries(STAGES);
  const JOB_KO = { queued: '기다리는 중', running: '만드는 중', done: '완료', error: '실패', canceled: '취소함' };
  // 모델은 버전을 고정하지 않고 계열로 고른다. now 는 그 계열에서 지금 가장 새 모델 이름(서버가 알려 줌)
  const MODEL_NOTE = { opus: '기본', sonnet: '더 저렴함' };
  const modelLabel = (m) => `${m.name}${m.now ? ` (지금 ${m.now.replace(/^Claude \S+ /, '')})` : ''}`;
  // 보고서 1건의 대략 비용·시간(조사 + 작성, 추정). 실제 실행의 조사·작성 몫(모두 Opus): 비용 1.0.0 $0.77 · 1.1.0 $0.82 ·
  // 1.1.1 $0.84·$0.75, 시간(관련 보도·조사·작성) 1.1.1 2분 57초·2분 48초. 1.5.1 은 확인된 내용·조치 단계를 더 자세히 써서
  // 그만큼 늘려 어림한 값(실제 실행 기록은 아직 없음) — 기사마다 검색·읽기 양이 달라 넉넉히 잡는다.
  // 실제 단계별 시간은 보고서 폴더의 조사메모.txt 머리에 남는다
  const COST_HINT = { opus: '약 $0.7~1.7', sonnet: '약 $0.4~0.9' };
  const TIME_HINT = '4~6분쯤';
  const RISK_CLASS = { 긴급: 'urgent', 높음: 'high', 보통: 'mid', 낮음: 'low' };
  const isActive = (j) => j.status === 'queued' || j.status === 'running';
  const money = (v) => `약 $${Number(v || 0).toFixed(2)}`;

  async function openReport(id, kind) {
    try {
      await api('/api/report-open', { id, kind });
    } catch (err) {
      window.alert(`열지 못했습니다. ${err.message}`);
    }
  }

  // 인포그래픽: 있으면 열고, 없으면(옛 보고서·그리기 실패) 저장한 보고서 내용으로 그린 뒤 연다 — Claude 비용 없음, 몇 초
  async function openImage(btn, r) {
    if (!r.image) {
      btn.disabled = true;
      btn.textContent = '그리는 중…';
    }
    await openReport(r.id, 'png');
    load();
  }

  function reportButtons(r) {
    const image = el('button', {
      type: 'button',
      class: 'btn small',
      text: r.drawing ? '그리는 중…' : '인포그래픽',
      title: r.image ? '한 장짜리 인포그래픽(PNG 그림)을 엽니다' : '한 장짜리 인포그래픽(PNG 그림)을 그려서 엽니다. 저장한 보고서 내용으로 그려 비용이 들지 않습니다',
    });
    image.disabled = Boolean(r.drawing);
    image.onclick = () => openImage(image, r);
    return [
      el('button', { type: 'button', class: 'btn small', text: 'Word', title: 'Word 보고서를 엽니다', onclick: () => openReport(r.id, 'docx') }),
      el('button', { type: 'button', class: 'btn small', text: 'PowerPoint', title: 'PowerPoint 보고서를 엽니다', onclick: () => openReport(r.id, 'pptx') }),
      el('button', {
        type: 'button',
        class: 'btn small',
        text: 'HTML',
        title: r.html ? 'HTML 보고서를 브라우저로 엽니다' : 'HTML 보고서를 만들어 브라우저로 엽니다. 저장한 보고서 내용으로 만들어 비용이 들지 않습니다',
        onclick: () => openReport(r.id, 'html').then(load),
      }),
      image,
      el('button', { type: 'button', class: 'btn small quiet', text: '폴더', title: '보고서 폴더를 탐색기로 엽니다', onclick: () => openReport(r.id, 'folder') }),
    ];
  }

  /** 보고서 만들기 확인 창. 만들기를 누르면 true */
  function confirmReport(a, model) {
    return new Promise((resolve) => {
      const d = $('reportDialog');
      $('rdArticle').textContent = a.title || '';
      $('rdModel').textContent = `${modelLabel(model)}. 관련 자료를 웹에서 더 찾아 정리합니다.`;
      $('rdTime').textContent = `${TIME_HINT} (기사에 따라 다름)`;
      $('rdCost').textContent = `보고서 1건에 ${COST_HINT[model.id] || COST_HINT.opus} (Claude API 사용료 추정)`;
      let settled = false;
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        if (d.open) d.close();
        resolve(ok);
      };
      $('rdOk').onclick = () => finish(true);
      $('rdCancel').onclick = () => finish(false);
      d.oncancel = (e) => {
        e.preventDefault();
        finish(false);
      };
      d.showModal();
      $('rdOk').focus();
    });
  }

  async function makeReport(a) {
    const rep = data.report;
    if (!rep) return;
    if (rep.credential.source === 'none') {
      openSettings('report');
      const title = String(a.title || '');
      $('keyMsg').className = 'save-msg';
      $('keyMsg').textContent = `키를 저장한 다음 '${title.slice(0, 30)}${title.length > 30 ? '…' : ''}' 알림에서 [보고서 만들기]를 다시 누르세요.`;
      $('apiKey').focus();
      return;
    }
    const model = rep.models.find((m) => m.id === rep.model) || rep.models[0];
    if (!(await confirmReport(a, model))) return;
    try {
      await api('/api/report', { id: a.id });
    } catch (err) {
      window.alert(`보고서를 시작하지 못했습니다. ${err.message}`);
    }
    load();
  }

  function cardActions(a) {
    const rep = data.report;
    if (!rep) return null;
    const job = rep.jobs.find((j) => j.alertId === a.id && isActive(j));
    const done = rep.reports.find((r) => r.alertId === a.id);
    return el(
      'div',
      { class: `card-actions${done ? ' has-report' : ''}` },
      job
        ? el('span', { class: 'job-chip', text: job.status === 'queued' ? '보고서 차례를 기다리는 중' : `보고서 ${STAGE_KO[job.stage] || '만드는 중'}` })
        : el('button', { type: 'button', class: 'btn small', text: done ? '보고서 다시 만들기' : '보고서 만들기', onclick: () => makeReport(a) }),
      done ? el('span', { class: 'done-note', text: `${fmt(done.createdAt)} 보고서` }) : null,
      done ? reportButtons(done) : null,
    );
  }

  function steps(stage) {
    const at = STAGES.findIndex(([k]) => k === stage);
    return el('ol', { class: 'steps', 'aria-hidden': 'true' }, STAGES.map(([k, label], i) => el('li', { class: i < at ? 'done' : i === at ? 'now' : '', title: label })));
  }

  function jobRow(j, rep) {
    const cancel = () => el('button', { type: 'button', class: 'btn small', text: '취소', onclick: () => api('/api/report-cancel', { jobId: j.id }).catch(() => {}).then(load) });
    const time = el('span', { class: 'job-time' });
    const info = el('p', { class: 'job-info' });
    if (j.status === 'running') {
      // 진행 중인 칸은 틀(제목·취소 단추)을 그대로 두고 fillRunning 이 글자만 바꾼다
      time.dataset.started = String(j.startedAt);
      return el(
        'div',
        { class: 'job running' },
        el('div', { class: 'job-top' }, el('span', { class: 'job-state' }), time),
        el('p', { class: 'job-title', text: j.title, title: j.title }),
        steps(j.stage),
        info,
        el('span', { class: 'job-detail', hidden: true }),
        el('div', { class: 'job-btns' }, cancel()),
      );
    }
    const btns = el('div', { class: 'job-btns' });
    const parts = [];
    const state = JOB_KO[j.status] || j.status;
    let extra = null;
    if (j.status === 'queued') {
      parts.push(`${j.position || 1}번째 차례`, j.modelName);
      btns.append(cancel());
    } else if (j.status === 'done') {
      const r = rep.reports.find((x) => x.id === j.reportId);
      time.textContent = elapsed(j.endedAt - j.startedAt);
      parts.push(j.modelName, `비용 ${money(j.costUsd)}`);
      if (r) parts.push(`위험 ${r.risk}`, `출처 ${r.sources}건`);
      if (r) btns.append(...reportButtons(r));
      const notes = [j.note && `${j.note}.`, j.imageError && `인포그래픽을 그리지 못했습니다: ${j.imageError} [인포그래픽]을 누르면 다시 그립니다.`].filter(Boolean);
      if (notes.length) extra = el('span', { class: 'job-detail wrap', text: notes.join(' ') });
    } else {
      parts.push(j.status === 'error' ? j.error || '알 수 없는 오류' : '취소했습니다.');
      if (['no-key', 'auth', 'credit'].includes(j.errorCode)) btns.append(el('button', { type: 'button', class: 'btn small', text: '키 설정 열기', onclick: () => openSettings('report') }));
      btns.append(el('button', { type: 'button', class: 'btn small', text: '다시 만들기', onclick: () => makeReport({ id: j.alertId, title: j.title }) }));
    }
    info.append(...parts.map((p) => el('span', { text: p })));
    return el(
      'div',
      { class: `job ${j.status}` },
      el('div', { class: 'job-top' }, el('span', { class: 'job-state', text: state }), time),
      el('p', { class: 'job-title', text: j.title, title: j.title }),
      info,
      extra,
      btns,
    );
  }

  /** 진행 중인 일감 칸의 글자(단계·걸린 시간·검색 수)를 지금 것으로 */
  function fillRunning(node, j) {
    const at = (c) => node.querySelector(c);
    at('.job-state').textContent = STAGE_KO[j.stage] || '준비 중';
    at('.job-time').textContent = elapsed(Date.now() - j.startedAt);
    at('.steps').replaceWith(steps(j.stage));
    const parts = [
      j.modelName,
      j.searches && `웹 검색 ${j.searches}회`,
      j.fetches && `페이지 ${j.fetches}개 읽음`,
      j.stage === 'write' && j.chars && `${j.chars.toLocaleString('ko-KR')}자`,
    ].filter(Boolean);
    at('.job-info').replaceChildren(...parts.map((p) => el('span', { text: p })));
    at('.job-detail').textContent = j.detail || '';
    at('.job-detail').hidden = !j.detail;
  }

  function renderReports() {
    const rep = data.report;
    const box = $('reportsBox');
    if (!rep || (!rep.jobs.length && !rep.reports.length)) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    // 끝난 일감을 화면 낭독기에 알린다(이 화면을 연 뒤 바뀐 것만)
    for (const j of rep.jobs) {
      const before = jobSeen.get(j.id);
      if (before && before !== j.status) {
        if (j.status === 'done') say(`보고서를 만들었습니다. ${j.title}`);
        else if (j.status === 'error') say(`보고서를 만들지 못했습니다. ${j.error || ''}`);
      }
      jobSeen.set(j.id, j.status);
    }
    const rank = (j) => (j.status === 'running' ? 0 : j.status === 'queued' ? 1 : 2);
    const jobs = [...rep.jobs].sort((a, b) => rank(a) - rank(b) || (a.status === 'queued' ? a.position - b.position : (b.endedAt || 0) - (a.endedAt || 0)));
    patch(
      $('jobs'),
      jobs,
      (j) => j.id,
      (j) => {
        if (j.status === 'running') return 'running';
        const r = rep.reports.find((x) => x.id === j.reportId);
        return JSON.stringify([j.status, j.position, j.error, j.errorCode, j.imageError, j.note, j.costUsd, r && [r.image, r.html, r.drawing]]);
      },
      (j) => jobRow(j, rep),
    );
    jobs.forEach((j, i) => {
      if (j.status === 'running') fillRunning($('jobs').children[i], j);
    });
    const running = rep.jobs.filter(isActive).length;
    $('reportsInfo').textContent = running ? `진행 ${running}건` : '';
    $('reportList').hidden = !rep.reports.length;
    $('reportListSummary').textContent = `만든 보고서 ${rep.total}건${rep.total > rep.reports.length ? ` (최근 ${rep.reports.length}건)` : ''}`;
    patch(
      $('reportItems'),
      rep.reports,
      (r) => r.id,
      (r) => JSON.stringify([r, dayOf(Date.now())]),
      (r) =>
        el(
          'li',
          { class: 'report-item' },
          el(
            'div',
            { class: 'ri-top' },
            el('span', { text: fmt(r.createdAt) }),
            el('span', { class: `risk ${RISK_CLASS[r.risk] || ''}`, text: `위험 ${r.risk}` }),
          ),
          el('p', { class: 'ri-title', text: r.title, title: r.articleTitle }),
          el('p', { class: 'ri-meta' }, r.outlet ? el('span', { text: r.outlet }) : null, el('span', { text: `출처 ${r.sources}건` }), r.modelName ? el('span', { text: r.modelName }) : null, el('span', { text: money(r.costUsd) })),
          el('div', { class: 'ri-btns' }, ...reportButtons(r)),
        ),
    );
    $('reportDir').textContent = `저장 위치: ${rep.dir}`;
  }

  function renderKey() {
    const rep = data.report;
    $('reportGroup').hidden = !rep;
    if (!rep) return;
    const c = rep.credential;
    const text = {
      stored: `등록한 API 키를 씁니다 (끝 4자리 ${c.hint || '????'}).`,
      env: 'ANTHROPIC_API_KEY 환경 변수의 키를 씁니다.',
      profile: "'ant auth login' 으로 로그인한 계정을 씁니다.",
      none: '아직 키가 없습니다. 보고서를 만들려면 키를 등록하세요.',
    }[c.source];
    $('keyStatus').textContent = `${text}${c.broken ? ' 저장된 키 파일을 읽지 못했습니다. 다시 등록하세요.' : ''}`;
    $('keyStatus').className = `key-status ${c.source}`;
    $('deleteKey').hidden = c.source !== 'stored';
    renderReportNote();
    const t = rep.template;
    $('templateNote').textContent = t
      ? `PowerPoint 양식: 등록한 회사 양식${t.name ? ` '${t.name}'` : ''}${t.registeredAt ? ` (${monthDay(t.registeredAt)} 등록)` : ''}으로 만듭니다.`
      : 'PowerPoint 양식: 기본 모양으로 만듭니다. 회사 양식을 쓰려면 명령 창에서 node tools/set-report-template.mjs "양식 파일.pptx" 를 실행하세요.';
  }

  function renderReportNote() {
    const rep = data.report;
    if (!rep) return;
    const id = $('reportModel').value || rep.model;
    $('reportNote').textContent = `보고서 1건에 ${TIME_HINT} 걸리고, 비용은 ${COST_HINT[id] || COST_HINT.opus}입니다(추정). 보고서를 만들 때마다 가장 새 버전을 찾아 쓰고, 새 버전을 쓸 수 없으면 바로 앞 버전으로 만듭니다.`;
  }

  async function saveKey() {
    const input = $('apiKey');
    const msg = $('keyMsg');
    const key = input.value.trim();
    if (!key) {
      msg.className = 'save-msg err';
      msg.textContent = 'API 키를 붙여 넣으세요.';
      return;
    }
    try {
      const r = await api('/api/api-key', { key });
      input.value = '';
      msg.className = 'save-msg';
      msg.textContent = `저장했습니다 (끝 4자리 ${r.hint}).`;
    } catch (err) {
      msg.className = 'save-msg err';
      msg.textContent = `저장하지 못했습니다. ${err.message}`;
    }
    await load();
    renderKey();
  }

  // 1초마다: 진행 중인 보고서의 걸린 시간, 다음 확인까지 남은 막대
  setInterval(() => {
    for (const e of document.querySelectorAll('[data-started]')) e.textContent = elapsed(Date.now() - Number(e.dataset.started));
    renderCycle();
  }, 1000);

  // ---------------------------------------------------------------- 설정

  const lines = (v) => String(v || '').split(/[\n,]/).map((s) => s.trim()).filter(Boolean);

  function soundSelect(lv, current) {
    const builtins = data.builtinSounds || [];
    const files = data.sounds || [];
    const known_ = builtins.some((s) => s.id === current) || files.includes(current);
    const winOpts = files.map((f) => el('option', { value: f, text: f.replace(/\.wav$/i, ''), selected: f === current }));
    // 이 PC 에 없는 소리(다른 PC 에서 옮겨 온 설정 등)도 그대로 두어, 저장할 때 '소리 없음'으로 바뀌지 않게
    if (current && !known_) winOpts.unshift(el('option', { value: current, text: `${current.replace(/\.wav$/i, '')} (이 PC 에 없음)`, selected: true }));
    return el(
      'select',
      { 'data-lv': lv, 'aria-label': `${LV_KO[lv]} 알림 소리` },
      el('option', { value: '', text: '소리 없음', selected: !current }),
      builtins.length ? el('optgroup', { label: '내장 소리' }, builtins.map((s) => el('option', { value: s.id, text: `${s.name} (${s.hint})`, selected: s.id === current }))) : null,
      winOpts.length ? el('optgroup', { label: 'Windows 소리' }, winOpts) : null,
    );
  }

  function soundRows() {
    $('soundRows').replaceChildren(
      ...LEVELS.map((lv) => {
        const v = draft.sounds[lv] || { file: '', times: 0 };
        const sel = soundSelect(lv, v.file);
        const times = el('input', { type: 'number', min: '1', max: '5', step: '1', value: String(Math.max(1, v.times || 1)), 'data-times': lv, 'aria-label': `${LV_KO[lv]} 소리 횟수` });
        const test = el('button', { type: 'button', class: 'btn small', text: '들어 보기', onclick: () => api('/api/sound-test', { file: sel.value, times: 1 }).catch(() => {}) });
        const sync = () => {
          times.disabled = !sel.value;
          test.disabled = !sel.value;
        };
        sel.addEventListener('change', sync);
        sync();
        return el('div', { class: 'sound-row' }, el('span', { class: 'lvname', text: `${LV_KO[lv]} 알림` }), sel, times, el('span', { class: 'unit', text: '번' }), test);
      }),
    );
  }

  function ruleCard(r, i) {
    const idp = `r${i}`;
    const field = (label, input) => el('label', { class: 'f' }, el('span', { class: 'lab', text: label }), input);
    const name = el('input', { type: 'text', class: 'name', value: r.name, maxlength: '40', 'aria-label': '규칙 이름', 'data-k': 'name' });
    const enabled = el('input', { type: 'checkbox', id: `${idp}-on`, checked: r.enabled, 'data-k': 'enabled' });
    const levelSel = el('select', { 'data-k': 'level' }, ...LEVELS.map((lv) => el('option', { value: lv, text: LV_KO[lv], selected: lv === r.level })));
    const typeSel = el(
      'select',
      { 'data-k': 'type' },
      el('option', { value: 'terms', text: '이 말이 들어간 기사', selected: r.type === 'terms' }),
      el('option', { value: 'incident', text: '해킹사고 기사(해킹사고 말)', selected: r.type === 'incident' }),
    );
    const terms = el('textarea', { rows: '4', 'data-k': 'terms' });
    terms.value = r.terms.join('\n');
    const incident = el('input', { type: 'checkbox', id: `${idp}-inc`, checked: r.incident, 'data-k': 'incident' });
    const scope = el('select', { 'data-k': 'scope' }, el('option', { value: 'all', text: '제목과 요약', selected: r.scope === 'all' }), el('option', { value: 'title', text: '제목만', selected: r.scope === 'title' }));
    const langs = el('select', { 'data-k': 'langs' }, ...[['all', '모든 기사'], ['ko', '한국어 기사만'], ['en', '영어 기사만']].map(([v, t]) => el('option', { value: v, text: t, selected: r.langs === v })));
    const search = el('input', { type: 'checkbox', id: `${idp}-search`, checked: r.search, 'data-k': 'search' });
    const lower = el('input', { type: 'checkbox', id: `${idp}-lower`, checked: r.lowerRelated, 'data-k': 'lowerRelated' });
    const exclude = el('textarea', { rows: '2', 'data-k': 'exclude' });
    exclude.value = (r.exclude || []).join('\n');
    const termsField = field('이 말 중 하나라도 있으면 알림 (한 줄에 하나. 같은 회사의 다른 이름은 / 로 묶기: 가나다전자/가나다/GND)', terms);
    const card = el(
      'fieldset',
      { class: `rule-card${r.enabled ? '' : ' off'}`, 'data-i': String(i) },
      el('legend', { text: `규칙 ${i + 1}` }),
      el(
        'div',
        { class: 'rule-head' },
        name,
        el('label', { class: 'on', for: `${idp}-on` }, enabled, '켜기'),
        el('button', {
          type: 'button',
          class: 'btn small quiet',
          text: '삭제',
          onclick: () => {
            if (!window.confirm(`'${r.name}' 규칙을 지울까요?`)) return;
            collect();
            draft.rules.splice(i, 1);
            renderRules();
          },
        }),
      ),
      el('div', { class: 'grid' }, field('알림 단계', levelSel), field('종류', typeSel), field('보는 곳', scope), field('언어', langs)),
      termsField,
      el('div', { class: 'checks' }, el('label', { for: `${idp}-inc` }, incident, '해킹사고 말도 함께 있어야 함'), el('label', { for: `${idp}-search` }, search, 'Google 뉴스 검색으로도 찾기'),
        el('label', { for: `${idp}-lower`, title: "제목으로 가립니다. 피해 규모·정황·수사 같은 표시가 있거나 가리기 어려우면 낮추지 않습니다" }, lower, "특정 사고 소식이 아닌 기사(해설·전망·통계·증시·정책)는 '참고'로 낮추고 소리 내지 않기"),
      ),
      field('이 말이 있으면 빼기 (한 줄에 하나, 선택)', exclude),
    );
    const sync = () => {
      const t = typeSel.value === 'terms';
      termsField.hidden = !t;
      incident.disabled = !t;
      search.disabled = !t;
      lower.disabled = (t && !incident.checked) || levelSel.value === 'info'; // 해킹사고 말로 찾는 규칙에서만, 이미 참고면 소용없음
    };
    for (const c of [typeSel, incident, levelSel]) c.addEventListener('change', sync);
    enabled.addEventListener('change', () => card.classList.toggle('off', !enabled.checked));
    sync();
    return card;
  }

  function renderRules() {
    $('rules').replaceChildren(...draft.rules.map(ruleCard));
  }

  /** 화면 입력 → draft */
  function collect() {
    draft.intervalMinutes = Number($('interval').value) || draft.intervalMinutes;
    const cd = Number($('cooldown').value);
    if (Number.isFinite(cd) && $('cooldown').value !== '') draft.cooldownMinutes = cd;
    draft.incidentTerms = lines($('incidentTerms').value);
    for (const sel of document.querySelectorAll('#soundRows select')) {
      const lv = sel.dataset.lv;
      const times = Number(document.querySelector(`#soundRows [data-times="${lv}"]`).value) || 1;
      draft.sounds[lv] = { file: sel.value, times: sel.value ? Math.min(5, Math.max(1, times)) : 0 };
    }
    for (const card of document.querySelectorAll('#rules .rule-card')) {
      const r = draft.rules[Number(card.dataset.i)];
      const get = (k) => card.querySelector(`[data-k="${k}"]`);
      r.name = get('name').value.trim() || r.name;
      r.enabled = get('enabled').checked;
      r.level = get('level').value;
      r.type = get('type').value;
      r.terms = lines(get('terms').value);
      r.incident = r.type === 'incident' ? true : get('incident').checked;
      r.scope = get('scope').value;
      r.langs = get('langs').value;
      r.search = r.type === 'terms' && get('search').checked;
      r.lowerRelated = get('lowerRelated').checked;
      r.exclude = lines(get('exclude').value);
    }
    if (data.report) {
      draft.report = { model: $('reportModel').value || draft.report?.model, org: $('reportOrg').value, author: $('reportAuthor').value.trim() };
    }
  }

  /** 지금 입력(설정 + 자동으로 켜기) — 닫을 때 바뀐 것이 있는지 견준다 */
  const formState = () => {
    collect();
    return JSON.stringify([draft, $('autostart').checked]);
  };
  const takeSnapshot = () => {
    snapshot = formState();
  };

  /** 자동으로 켜기: 실제 시작 파일이 있는지를 보여 준다(설정 파일에 적지 않음) */
  function renderAutostart() {
    const a = data.autostart;
    $('autostartRow').hidden = !a?.supported;
    $('autostartNote').hidden = !a?.supported;
    $('autostart').checked = Boolean(a?.on);
    $('autostartNote').textContent = a?.other
      ? `지금은 다른 폴더의 모니터가 켜지게 되어 있습니다(${a.other}). 켜고 저장하면 이 폴더로 바꿉니다.`
      : "시작프로그램 폴더에 작은 실행 파일('보안뉴스 모니터.cmd') 하나를 만듭니다. 끄고 저장하면 지웁니다.";
  }

  function openSettings(focus) {
    if (!data) return; // 아직 모니터에서 읽은 설정이 없음(접속 열쇠 없음 등) — 상태 줄에 이유가 있다
    // 이미 열려 있으면 고치던 내용을 그대로 두고 그 자리로만 옮긴다
    if (!sheet.open) {
      draft = clone(data.settings);
      $('interval').value = String(draft.intervalMinutes);
      $('cooldown').value = String(draft.cooldownMinutes ?? 30);
      $('incidentTerms').value = draft.incidentTerms.join('\n');
      soundRows();
      renderRules();
      renderAutostart();
      const r = draft.report || {};
      $('reportModel').replaceChildren(...(data.report?.models || []).map((m) => el('option', { value: m.id, text: `${modelLabel(m)}${MODEL_NOTE[m.id] ? ` · ${MODEL_NOTE[m.id]}` : ''}`, selected: m.id === r.model })));
      $('reportOrg').value = r.org || '';
      $('reportAuthor').value = r.author || '';
      $('saveMsg').textContent = '';
      $('keyMsg').textContent = '';
      renderKey();
      sheet.querySelector('.sheet-body').scrollTop = 0;
      sheet.showModal();
      takeSnapshot();
    } else {
      renderKey();
    }
    if (focus === 'report') {
      // 설정 칸 안에서만 굴린다(창 자체나 뒤 화면이 따라 움직이지 않게)
      const body = sheet.querySelector('.sheet-body');
      body.scrollTop += $('reportGroup').getBoundingClientRect().top - body.getBoundingClientRect().top;
    }
  }

  /** 닫기: 저장하지 않은 변경이 있으면 묻는다 */
  function closeSettings() {
    if (!sheet.open) return;
    if (formState() !== snapshot && !window.confirm('저장하지 않은 변경 내용이 있습니다. 저장하지 않고 닫을까요?')) return;
    sheet.close();
  }

  // ---------------------------------------------------------------- 이벤트

  $('checkNow').addEventListener('click', async () => {
    $('checkNow').disabled = true;
    await api('/api/check', {}).catch(() => {});
    setTimeout(load, 800);
  });
  $('muteBtn').addEventListener('click', async () => {
    const muted = data?.status.muted;
    await api('/api/mute', muted ? { muted: false, minutes: 0 } : { muted: false, minutes: 60 }).catch(() => {});
    load();
  });
  $('notifyBtn').addEventListener('click', async () => {
    await Notification.requestPermission();
    load();
  });
  $('settingsBtn').addEventListener('click', () => openSettings());
  $('warnSettings').addEventListener('click', () => openSettings());
  $('closeSettings').addEventListener('click', closeSettings);
  sheet.addEventListener('cancel', (e) => {
    e.preventDefault(); // Esc: 바뀐 내용이 있으면 먼저 묻는다
    closeSettings();
  });
  $('reportModel').addEventListener('change', renderReportNote);
  $('saveKey').addEventListener('click', saveKey);
  $('apiKey').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault(); // 설정 저장(form 제출)이 아니라 키 저장
      saveKey();
    }
  });
  $('deleteKey').addEventListener('click', async () => {
    if (!window.confirm('저장한 API 키를 이 PC 에서 지울까요?')) return;
    await api('/api/api-key-delete', {}).catch(() => {});
    $('keyMsg').className = 'save-msg';
    $('keyMsg').textContent = '지웠습니다.';
    await load();
    renderKey();
  });
  $('addRule').addEventListener('click', () => {
    collect();
    draft.rules.push({ id: `rule-${Date.now().toString(36)}`, name: '새 규칙', type: 'terms', level: 'high', terms: [], incident: true, scope: 'all', langs: 'all', search: true, exclude: [], lowerRelated: false, enabled: true });
    renderRules();
    const cards = document.querySelectorAll('#rules .rule-card');
    cards[cards.length - 1]?.querySelector('.name')?.focus();
  });
  $('settingsForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    collect();
    const msg = $('saveMsg');
    try {
      await api('/api/settings', draft);
      msg.className = 'save-msg';
      msg.textContent = '저장했습니다. 다음 확인부터 적용됩니다.';
      if (data.autostart?.supported && $('autostart').checked !== data.autostart.on) {
        const on = $('autostart').checked;
        try {
          await api('/api/autostart', { on });
          msg.textContent = on ? '저장했습니다. 다음 로그인부터 모니터가 자동으로 켜집니다.' : '저장했습니다. 이제 자동으로 켜지지 않습니다.';
        } catch (err) {
          msg.className = 'save-msg err';
          msg.textContent = `설정은 저장했지만 자동으로 켜기를 바꾸지 못했습니다. ${err.message}`;
        }
      }
      await load();
      renderAutostart();
      draft = clone(data.settings);
      takeSnapshot();
    } catch (err) {
      msg.className = 'save-msg err';
      msg.textContent = `저장하지 못했습니다 (${err.message}). 모니터 창이 켜져 있는지 확인하세요.`;
    }
  });
  for (const b of document.querySelectorAll('.tabs button')) {
    b.addEventListener('click', () => {
      level = b.dataset.level;
      renderList();
    });
  }
  $('unread').addEventListener('click', () => {
    onlyUnread = !onlyUnread;
    held.clear();
    renderList();
  });
  $('readAll').addEventListener('click', () => markRead('all'));

  // 머리글 높이(줄이 바뀌면 달라짐)를 오른쪽 칸 고정 위치에 쓴다
  const mast = document.querySelector('.mast');
  const setMast = () => document.documentElement.style.setProperty('--mast-h', `${mast.offsetHeight}px`);
  if ('ResizeObserver' in window) new ResizeObserver(setMast).observe(mast);
  setMast();

  // 모니터가 알림을 만들면 바로 다시 읽는다(연결이 끊기면 1분마다라도)
  const es = new EventSource(`/api/events?k=${encodeURIComponent(token)}`);
  es.addEventListener('update', () => load());
  // 모니터가 꺼지거나 다시 켜지면 1분을 기다리지 않고 바로 화면에 알린다
  es.addEventListener('error', () => {
    if (!lost) load();
  });
  es.addEventListener('open', () => {
    if (lost) load();
  });
  setInterval(load, 60000);
  load();
})();
