'use strict';
// 보안뉴스 모니터 화면: 알림 목록·상태·알림 조건 편집. 기사 글은 모두 textContent 로만 넣는다(외부 글을 HTML 로 해석하지 않음).
(() => {
  const token = document.querySelector('meta[name="monitor-token"]').content;
  const $ = (id) => document.getElementById(id);
  const LEVELS = ['urgent', 'high', 'info'];
  let data = null;
  let level = 'all';
  let known = null; // 이 화면이 이미 본 알림(새로 온 것만 깜빡이고 바탕화면 알림)
  let draft = null; // 편집 중인 설정
  const baseTitle = document.title;

  async function api(path, body) {
    const opts = body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json', 'x-monitor-token': token }, body: JSON.stringify(body) };
    const res = await fetch(path, opts);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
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

  const safe = (u) => (/^https?:\/\//i.test(String(u || '')) ? String(u) : null);
  const KST = { timeZone: 'Asia/Seoul' };
  function fmt(ms) {
    if (!ms) return '';
    const d = new Date(ms);
    const t = d.toLocaleTimeString('ko-KR', { ...KST, hour: '2-digit', minute: '2-digit', hour12: false });
    const sameDay = d.toLocaleDateString('ko-KR', KST) === new Date().toLocaleDateString('ko-KR', KST);
    if (sameDay) return t;
    const md = d.toLocaleDateString('ko-KR', { ...KST, month: '2-digit', day: '2-digit' }).replace(/\s/g, '').replace(/\.$/, '');
    return `${md} ${t}`;
  }

  // ---------------------------------------------------------------- 상태·목록

  function renderStatus() {
    const s = data.status;
    const box = $('status');
    box.replaceChildren();
    const ok = s.sources.filter((x) => x.ok).length;
    const bad = s.sources.length - ok;
    const parts = [];
    if (s.running) parts.push('확인 중…');
    else if (s.lastCheck) parts.push(`마지막 확인 ${fmt(s.lastCheck)}`);
    else parts.push('첫 확인 준비 중');
    if (s.nextCheck && !s.running) parts.push(`다음 확인 ${fmt(s.nextCheck)} (${s.intervalMinutes}분마다)`);
    if (s.sources.length) parts.push(`출처 ${ok}/${s.sources.length} 정상`);
    box.append(parts.join(' · '));
    if (bad) box.append(' · ', el('span', { class: 'err', text: `읽지 못한 출처 ${bad}곳` }));
    const mute = $('muteBtn');
    mute.setAttribute('aria-pressed', String(s.muted));
    mute.textContent = s.muted ? (s.muteUntil > Date.now() ? `소리 꺼짐(${fmt(s.muteUntil)}까지)` : '소리 꺼짐') : '소리 켜짐';
    mute.title = s.muted ? '누르면 소리를 다시 켭니다' : '누르면 1시간 동안 소리를 끕니다';
    $('checkNow').disabled = s.running;

    const warn = $('warn');
    const msgs = [];
    if (s.settingsBroken) msgs.push('설정 파일을 읽지 못해 기본 설정으로 동작 중입니다. 알림 조건을 다시 저장하세요.');
    if (s.sources.length && !ok) msgs.push('뉴스 출처를 하나도 읽지 못했습니다. 인터넷 연결을 확인하세요.');
    const named = data.settings.rules.some((r) => r.enabled && r.type === 'terms' && r.terms.length);
    if (!named) msgs.push('알림 조건에 회사·업계 이름이 없습니다. [알림 조건]에서 넣어 주세요.');
    warn.hidden = !msgs.length;
    warn.textContent = msgs.join(' ');

    const ul = $('sources');
    ul.replaceChildren(...s.sources.map((x) => el('li', { class: x.ok ? '' : 'bad' }, `${x.ok ? '정상' : '실패'} · ${x.name} ${x.ok ? `${x.count}건` : `— ${x.error || ''}`}`)));
    $('srcSummary').textContent = s.sources.length ? `출처 상태 (${ok}/${s.sources.length} 정상)` : '출처 상태';
    const brief = safe(data.briefUrl);
    $('briefLink').hidden = !brief;
    if (brief) $('briefLink').href = brief;
  }

  function item(a, isNew) {
    const url = safe(a.url);
    const lv = data.levels[a.level] || a.level;
    const others = (a.others || []).filter((o) => safe(o.url));
    return el(
      'article',
      { class: `item ${a.level}${a.read ? '' : ' unread'}${isNew ? ' new' : ''}`, 'data-id': a.id },
      el(
        'div',
        { class: 'meta' },
        el('span', { class: `badge ${a.level}`, text: lv }),
        el('span', { class: 'rule', text: a.ruleName }),
        a.also?.length ? el('span', { text: `+ ${a.also.join(', ')}` }) : null,
        el('span', { text: `감지 ${fmt(a.detectedAt)}${a.published ? ` · 기사 ${fmt(a.published)}` : ''}${a.first ? ' · 켜기 전 기사' : ''}` }),
        a.read ? null : el('span', { class: 'dot', title: '읽지 않음', 'aria-label': '읽지 않음' }),
      ),
      el('h3', { class: 'title' }, url ? el('a', { href: url, target: '_blank', rel: 'noopener noreferrer', text: a.title, onclick: () => markRead([a.id]) }) : a.title),
      el(
        'p',
        { class: 'sub' },
        `${a.outlet}${others.length ? ` 외 ${others.length}곳` : ''}`,
        a.matched?.length ? ' · 맞은 말 ' : '',
        a.matched?.length ? el('span', { class: 'chips' }, a.matched.map((m) => el('span', { class: 'chip', text: m }))) : null,
      ),
      a.snippet ? el('p', { class: 'snippet', text: a.snippet }) : null,
      others.length
        ? el('p', { class: 'others' }, '함께 보도: ', ...others.slice(0, 6).flatMap((o, i) => [i ? ', ' : '', el('a', { href: o.url, target: '_blank', rel: 'noopener noreferrer', text: o.outlet || '기사' })]))
        : null,
    );
  }

  function renderList() {
    const alerts = data.alerts;
    const counts = { all: alerts.length, urgent: 0, high: 0, info: 0 };
    for (const a of alerts) counts[a.level] = (counts[a.level] || 0) + 1;
    for (const b of document.querySelectorAll('.tabs button')) {
      b.setAttribute('aria-selected', String(b.dataset.level === level));
      b.querySelector('.n').textContent = String(counts[b.dataset.level] || 0);
    }
    const unread = alerts.filter((a) => !a.read).length;
    $('unread').textContent = unread ? `읽지 않음 ${unread}건` : '';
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
    const shown = level === 'all' ? sorted : sorted.filter((a) => a.level === level);
    const list = $('list');
    if (!shown.length) {
      list.replaceChildren(el('p', { class: 'empty', text: alerts.length ? '이 단계의 알림이 없습니다.' : `아직 알림이 없습니다. ${data.status.intervalMinutes}분마다 확인합니다.` }));
      return;
    }
    list.replaceChildren(...shown.map((a) => item(a, known && !known.has(a.id))));
  }

  function notifyNew() {
    const fresh = data.alerts.filter((a) => known && !known.has(a.id) && !a.first);
    known = new Set(data.alerts.map((a) => a.id));
    if (!fresh.length || !('Notification' in window) || Notification.permission !== 'granted') return;
    const top = fresh.find((a) => a.level === 'urgent') || fresh.find((a) => a.level === 'high');
    if (!top) return;
    const n = new Notification(`[${data.levels[top.level]}] ${top.ruleName}`, { body: `${top.title}${fresh.length > 1 ? ` 외 ${fresh.length - 1}건` : ''}`, tag: 'sec-monitor' });
    n.onclick = () => window.focus();
  }

  async function load() {
    try {
      data = await api('/api/state');
    } catch {
      $('status').textContent = '모니터에 연결하지 못했습니다. 모니터 창(news-monitor.bat)이 켜져 있는지 확인하세요.';
      return;
    }
    if (!known) known = new Set(data.alerts.map((a) => a.id));
    renderStatus();
    renderList();
    notifyNew();
    const n = $('notifyBtn');
    n.hidden = !('Notification' in window) || Notification.permission !== 'default';
  }

  async function markRead(ids) {
    try {
      await api('/api/read', { ids });
    } catch {
      // 다음 새로고침에 다시
    }
    load();
  }

  // ---------------------------------------------------------------- 알림 조건

  const LV_KO = { urgent: '긴급', high: '주의', info: '참고' };
  const lines = (v) => String(v || '').split(/[\n,]/).map((s) => s.trim()).filter(Boolean);

  function soundRows() {
    const box = $('soundRows');
    box.replaceChildren(
      ...LEVELS.map((lv) => {
        const v = draft.sounds[lv] || { file: '', times: 0 };
        const sel = el('select', { 'data-lv': lv, 'aria-label': `${LV_KO[lv]} 알림 소리` }, el('option', { value: '', text: '소리 없음' }), ...data.sounds.map((f) => el('option', { value: f, text: f.replace(/\.wav$/i, ''), selected: f === v.file })));
        const times = el('input', { type: 'number', min: '1', max: '5', step: '1', value: String(Math.max(1, v.times || 1)), 'data-times': lv, 'aria-label': `${LV_KO[lv]} 소리 횟수` });
        const test = el('button', {
          type: 'button',
          class: 'btn',
          text: '들어 보기',
          onclick: () => api('/api/sound-test', { file: sel.value, times: 1 }).catch(() => {}),
        });
        return el('div', { class: 'row' }, el('strong', { text: `${LV_KO[lv]} 알림` }), sel, times, '번', test);
      }),
    );
  }

  function ruleCard(r, i) {
    const idp = `r${i}`;
    const field = (label, input) => el('label', { class: 'f' }, label, input);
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
    const exclude = el('textarea', { rows: '2', 'data-k': 'exclude' });
    exclude.value = (r.exclude || []).join('\n');
    const termsField = field('이 말 중 하나가 있으면(한 줄에 하나 — 같은 회사의 다른 이름은 / 로: 가나다전자/가나다/GND)', terms);
    const sync = () => {
      const t = typeSel.value === 'terms';
      termsField.hidden = !t;
      incident.disabled = !t;
      search.disabled = !t;
    };
    typeSel.addEventListener('change', sync);
    const card = el(
      'fieldset',
      { class: 'rule-card', 'data-i': String(i) },
      el('legend', { text: `규칙 ${i + 1}` }),
      el('div', { class: 'rule-head' }, name, el('label', { for: `${idp}-on` }, enabled, ' 켜기'), el('button', { type: 'button', class: 'link-btn', text: '삭제', onclick: () => { if (confirm(`'${r.name}' 규칙을 지울까요?`)) { collect(); draft.rules.splice(i, 1); renderRules(); } } })),
      el('div', { class: 'grid' }, field('알림 단계', levelSel), field('종류', typeSel), field('보는 곳', scope), field('언어', langs)),
      termsField,
      el('div', { class: 'checks' }, el('label', { for: `${idp}-inc` }, incident, ' 해킹사고 말도 함께 있어야 함'), el('label', { for: `${idp}-search` }, search, ' Google 뉴스 검색으로도 찾기')),
      field('이 말이 있으면 빼기(한 줄에 하나, 선택)', exclude),
    );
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
      r.exclude = lines(get('exclude').value);
    }
  }

  function openSettings() {
    draft = JSON.parse(JSON.stringify(data.settings));
    $('interval').value = String(draft.intervalMinutes);
    $('cooldown').value = String(draft.cooldownMinutes ?? 30);
    $('incidentTerms').value = draft.incidentTerms.join('\n');
    soundRows();
    renderRules();
    $('saveMsg').textContent = '';
    $('settings').hidden = false;
    $('settingsBtn').setAttribute('aria-expanded', 'true');
    $('settings').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function closeSettings() {
    $('settings').hidden = true;
    $('settingsBtn').setAttribute('aria-expanded', 'false');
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
  $('settingsBtn').addEventListener('click', () => ($('settings').hidden ? openSettings() : closeSettings()));
  $('cancelSettings').addEventListener('click', closeSettings);
  $('addRule').addEventListener('click', () => {
    collect();
    draft.rules.push({ id: `rule-${Date.now().toString(36)}`, name: '새 규칙', type: 'terms', level: 'high', terms: [], incident: true, scope: 'all', langs: 'all', search: true, exclude: [], enabled: true });
    renderRules();
  });
  $('settingsForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    collect();
    const msg = $('saveMsg');
    try {
      await api('/api/settings', draft);
      msg.className = 'save-msg';
      msg.textContent = '저장했습니다. 다음 확인부터 적용됩니다.';
      await load();
      draft = JSON.parse(JSON.stringify(data.settings));
    } catch (err) {
      msg.className = 'save-msg err';
      msg.textContent = `저장하지 못했습니다(${err.message}). 모니터 창이 켜져 있는지 확인하세요.`;
    }
  });
  for (const b of document.querySelectorAll('.tabs button')) {
    b.addEventListener('click', () => {
      level = b.dataset.level;
      renderList();
    });
  }
  $('readAll').addEventListener('click', () => markRead('all'));

  // 모니터가 알림을 만들면 바로 다시 읽는다(연결이 끊기면 1분마다라도)
  const es = new EventSource('/api/events');
  es.addEventListener('update', () => load());
  setInterval(load, 60000);
  load();
})();
