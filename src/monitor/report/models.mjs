// 보고서를 만들 Claude 모델 고르기(1.5.1): 버전을 고정하지 않고 'Opus 최신'처럼 계열만 정해 두고,
// 보고서를 만들 때마다 Models API(무료, 1초 안팎)로 그 계열에서 가장 최근에 나온 모델을 찾는다.
// 새 모델이 이 키에서 거절되면(권한·데이터 보관 조건 등) 바로 앞 버전으로 넘어가 보고서는 만들어지게 한다.

export const LINES = [
  { id: 'opus', name: 'Claude Opus 최신 버전' },
  { id: 'sonnet', name: 'Claude Sonnet 최신 버전' },
];
export const DEFAULT_LINE = 'opus';

// 이 프로그램을 만든 때(2026-12)에 알던 모델, 새것부터. 목록 조회가 안 될 때와 새 모델이 거절됐을 때 쓴다
const KNOWN = {
  opus: ['claude-opus-5-6', 'claude-opus-5-5'],
  sonnet: ['claude-sonnet-5-6', 'claude-sonnet-5-5'],
};

const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

// 100만 토큰당 달러(2026-12 가격표). 거절 뒤 대신 답한 모델은 그 모델 값으로 센다
const OPUS_55 = { input: 4, write5m: 5, write1h: 8, read: 0.2, output: 20 };
const SONNET_55 = { input: 2, write5m: 2.5, write1h: 4, read: 0.1, output: 10 };
const OPUS_5 = { input: 5, write5m: 6.25, write1h: 10, read: 0.5, output: 25 };
const PRICES = {
  'claude-opus-5-6': OPUS_55,
  'claude-opus-5-5': OPUS_55,
  'claude-sonnet-5-6': SONNET_55,
  'claude-sonnet-5-5': SONNET_55,
  'claude-opus-5': OPUS_5,
  'claude-opus-4-8': OPUS_5,
  'claude-sonnet-5': { input: 2, write5m: 2.5, write1h: 4, read: 0.2, output: 10 },
};

const ID_RE = /^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?:-\d{8})?$/;

/** 설정 값 → 계열('opus'·'sonnet'). 1.5.0 까지의 모델 번호(claude-opus-5-5 등)도 그 계열로 읽는다. 모르는 값이면 '' */
export function lineOf(v) {
  const s = String(v ?? '');
  if (LINES.some((l) => l.id === s)) return s;
  const line = s.match(/^claude-(opus|sonnet)-\d/)?.[1];
  return line || '';
}

/** 모델 번호 → 화면에 보일 이름: claude-opus-5-6 → Claude Opus 5.6 */
export function modelName(id) {
  const m = String(id ?? '').match(ID_RE);
  if (!m) return String(id ?? '');
  return `Claude ${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ''}`;
}

/** 100만 토큰 값. 가격표에 없는 새 모델은 같은 계열에서 아는 가장 새 모델 값으로 어림한다 */
export function priceOf(id, requested = '') {
  for (const x of [id, requested]) {
    if (PRICES[x]) return PRICES[x];
    const line = lineOf(x);
    if (line) return PRICES[KNOWN[line][0]];
  }
  return PRICES[KNOWN[DEFAULT_LINE][0]];
}

// 안전 분류기가 거절하면 서버가 다른 모델로 대신 답하게 할 수 있는지. 목록 조회로 알면 그 값으로, 모르면 아는 모델만
const knownFallback = (id) => /^claude-(?:opus-5|sonnet-5-[56])(?:-|$)/.test(id);

/** 요청에 붙일 값(대신 답하기) */
export const fallbackParams = (model) => (model.fallbacks ? { betas: [FALLBACK_BETA], fallbacks: 'default' } : {});

/** 모델 번호만 알 때의 모양 */
export const asModel = (id) => ({ id, name: modelName(id), fallbacks: knownFallback(id) });

/** 목록 조회 없이 쓸 모델(아는 것 중 가장 새것) */
export const defaultModel = (line = DEFAULT_LINE) => asModel(KNOWN[lineOf(line) || DEFAULT_LINE][0]);

const supported = (cap) => cap?.supported !== false; // 모르면(값 없음) 되는 것으로 본다

/** 목록에서 그 계열의 쓸 수 있는 모델을 새것부터(출시일이 비어 있으면 목록의 차례 — API 가 새것부터 준다) */
export function newestOf(list, line) {
  const usable = (list || []).filter((m) => {
    if (typeof m?.id !== 'string') return false;
    // line 칸이 없는 답(옛 API·프록시)만 번호로 짐작한다. null 은 '어느 계열도 아님'
    const same = m.line === undefined ? m.id.match(ID_RE)?.[1] === line : m.line === line;
    if (!same || (m.lifecycle && m.lifecycle !== 'active')) return false;
    const c = m.capabilities || {};
    return supported(c.structured_outputs) && supported(c.server_tools?.web_search);
  });
  const at = usable.map((m) => Date.parse(m.created_at || '') || 0);
  for (let i = usable.length - 1; i >= 0; i--) if (!at[i]) at[i] = at[i + 1] || 0;
  return usable
    .map((m, i) => ({ m, i }))
    .sort((a, b) => at[b.i] - at[a.i] || a.i - b.i)
    .map(({ m }) => ({
      id: m.id,
      name: modelName(m.id) === m.id && m.display_name ? String(m.display_name).slice(0, 60) : modelName(m.id),
      fallbacks: Array.isArray(m.allowed_fallback_models) ? m.allowed_fallback_models.length > 0 : knownFallback(m.id),
    }));
}

/**
 * 이번 보고서에 쓸 모델 차례: 가장 새 모델 → (거절되면) 아는 모델.
 * 목록을 받지 못하면(시간 초과·권한 없음 등) 아는 모델로 만든다. 키가 틀린 경우(401)와 취소는 그대로 던진다.
 * @returns {Promise<{models:{id,name,fallbacks}[], listed:boolean}>}
 */
export async function chooseModels(client, line, { signal, timeoutMs = 15000 } = {}) {
  const key = lineOf(line) || DEFAULT_LINE;
  let list = null;
  try {
    const got = [];
    for await (const m of client.beta.models.list({ limit: 100, betas: [FALLBACK_BETA] }, { timeout: timeoutMs, maxRetries: 1, ...(signal ? { signal } : {}) })) {
      got.push(m);
      if (got.length >= 300) break;
    }
    list = got;
  } catch (err) {
    if (err?.status === 401 || signal?.aborted || /Could not resolve authentication method/i.test(err?.message || '')) throw err;
  }
  const newest = newestOf(list, key);
  const known = KNOWN[key].map((id) => newest.find((m) => m.id === id) || asModel(id));
  const models = [];
  for (const m of [...newest.slice(0, 1), ...known]) if (!models.some((x) => x.id === m.id)) models.push(m);
  return { models, listed: Boolean(newest.length) };
}
