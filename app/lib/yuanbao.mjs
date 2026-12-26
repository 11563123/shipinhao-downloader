// 元宝（yuanbao.tencent.com）登录态 + 视频号分享链接解析
// 流程：getuserinfo -> POST /api/weixin/get_parse_result -> { playable_url, wx_export_id }
// playable_url 里带 token 与 eid，用于请求 finder-preview 的 get_feed_info。

const YUANBAO = 'https://yuanbao.tencent.com';
const AGENT_ID = 'naQivTmsDa/cf4d0079-ed1b-4c55-a3f3-2ca1379727d1';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export class ResolveError extends Error {
  constructor(code, stage, message) {
    super(message);
    this.code = code;
    this.stage = stage;
  }
}

function cookieHeader(cookies) {
  if (!Array.isArray(cookies) || !cookies.length) return '';
  const seen = new Set();
  const parts = [];
  for (const c of cookies) {
    const domain = c.domain || '';
    if (!/tencent\.com|yuanbao|qq\.com/.test(domain)) continue;
    const name = c.name;
    if (!name || seen.has(name)) continue;
    seen.add(name);
    parts.push(`${name}=${c.value ?? ''}`);
  }
  return parts.join('; ');
}

function baseHeaders(cookie, extra = {}) {
  return {
    'Accept': 'application/json, text/plain, */*',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    'Origin': YUANBAO,
    'Referer': `${YUANBAO}/chat/${AGENT_ID}`,
    'User-Agent': UA,
    'X-Requested-With': 'XMLHttpRequest',
    'X-Source': 'web',
    'X-Platform': 'darwin',
    'Cookie': cookie,
    ...extra,
  };
}

export async function getUserId(cookies, { timeout = 15000 } = {}) {
  const cookie = cookieHeader(cookies);
  if (!cookie) throw new ResolveError('AUTH_MISSING', 'auth', '还没有登录元宝');
  const res = await fetch(`${YUANBAO}/api/getuserinfo`, {
    headers: baseHeaders(cookie),
    signal: AbortSignal.timeout(timeout),
  });
  if (res.status === 401 || res.status === 403) {
    throw new ResolveError('AUTH_EXPIRED', 'auth', '元宝登录态已失效，请重新登录');
  }
  const text = await res.text();
  if (!res.ok) throw new ResolveError('AUTH_HTTP', 'auth', `getuserinfo 失败：HTTP ${res.status}`);
  let parsed;
  try { parsed = JSON.parse(text); } catch { throw new ResolveError('AUTH_HTTP', 'auth', 'getuserinfo 返回异常'); }
  const data = parsed?.data && typeof parsed.data === 'object' ? parsed.data : parsed;
  for (const k of ['userId', 'userid', 'user_id', 'id']) {
    if (data?.[k]) return String(data[k]);
  }
  return '';
}

export async function parseShareUrl(shareUrl, cookies, userId = '', { timeout = 25000 } = {}) {
  const cookie = cookieHeader(cookies);
  const extra = { 'Content-Type': 'application/json', 'X-AgentID': AGENT_ID };
  if (userId) { extra['T-UserID'] = userId; extra['X-ID'] = userId; }

  const res = await fetch(`${YUANBAO}/api/weixin/get_parse_result`, {
    method: 'POST',
    headers: baseHeaders(cookie, extra),
    body: JSON.stringify({ type: 'video_channel_url', url: shareUrl, scene: 1 }),
    signal: AbortSignal.timeout(timeout),
  });
  const text = await res.text();
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      throw new ResolveError('AUTH_EXPIRED', 'auth', '元宝登录态已失效，请重新登录');
    }
    throw new ResolveError('PARSE_HTTP', 'parse', `元宝解析失败：HTTP ${res.status} ${text.slice(0, 160)}`);
  }
  let parsed;
  try { parsed = JSON.parse(text); } catch {
    throw new ResolveError('PARSE_HTTP', 'parse', `元宝解析返回非 JSON：${text.slice(0, 160)}`);
  }
  if (parsed.code != null && parsed.code !== 0) {
    throw new ResolveError('PARSE_FAILED', 'parse', `元宝解析失败：${parsed.msg || parsed.message || parsed.code}`);
  }
  const data = parsed.data || parsed;
  if (!data?.playable_url && !data?.wx_export_id) {
    throw new ResolveError(
      'PARSE_EMPTY', 'parse',
      '元宝没有返回播放地址，可能是链接失效、内容受限或该链接不是视频号视频',
    );
  }
  return data;
}

export function tokenAndEid(parsed) {
  const playable = parsed?.playable_url || '';
  let token = '';
  let eid = '';
  try {
    const u = new URL(playable);
    token = u.searchParams.get('token') || '';
    eid = u.searchParams.get('eid') || u.searchParams.get('exportId') || '';
  } catch { /* not a url */ }
  if (!token) {
    for (const s of [playable, parsed?.wx_export_id || '', JSON.stringify(parsed)]) {
      const m = s.match(/[?&]token=([^&#"']+)/);
      if (m) { token = decodeURIComponent(m[1]); break; }
    }
  }
  if (!eid) {
    const m = playable.match(/[?&](?:eid|exportId)=([^&#"']+)/);
    if (m) eid = decodeURIComponent(m[1]);
    else if (parsed?.wx_export_id) eid = String(parsed.wx_export_id);
  }
  return { token, eid };
}

export function resolveFromLongLink(input) {
  // 有些分享长链本身就带 token + eid，可以直接查详情，无需登录元宝
  try {
    const u = new URL(input);
    const token = u.searchParams.get('token') || '';
    const eid = u.searchParams.get('eid') || u.searchParams.get('exportId') || '';
    if (token && eid) return { token, eid };
  } catch { /* ignore */ }
  return null;
}
