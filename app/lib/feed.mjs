// finder-preview 的 get_feed_info：拿到封面/标题/时长，以及可播放的视频直链与 decodeKey。
const API = 'https://channels.weixin.qq.com/finder-preview/api/feed/get_feed_info';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export function randomRid() {
  const ts = Math.floor(Date.now() / 1000).toString(16);
  let tail = '';
  for (let i = 0; i < 8; i++) tail += '0123456789abcdef'[Math.floor(Math.random() * 16)];
  return `${ts}-${tail}`;
}

function buildReferer({ token, eid, page }) {
  const base = `https://channels.weixin.qq.com${page}`;
  if (!token && !eid) return base;
  const q = [];
  if (token) q.push(`token=${encodeURIComponent(token)}`);
  if (eid) q.push(`eid=${encodeURIComponent(eid)}`);
  return `${base}?entry_card_type=48&comment_scene=39&appid=0&${q.join('&')}&entry_scene=0`;
}

export async function getFeedInfo({ token = '', eid = '', shortUri = '', timeout = 30000 } = {}) {
  const page = token || eid ? '/finder-preview/pages/feed' : '/finder-preview/pages/sph';
  const url = `${API}?_rid=${randomRid()}&_pageUrl=${encodeURIComponent(`https://channels.weixin.qq.com${page}`)}`;

  const body = token || eid
    ? { baseReq: { generalToken: token }, exportId: eid }
    : { baseReq: { generalToken: '' }, shortUri };

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Accept': 'application/json, text/plain, */*',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      'Content-Type': 'application/json',
      'Origin': 'https://channels.weixin.qq.com',
      'Referer': buildReferer({ token, eid, page }),
      'User-Agent': UA,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`视频号详情接口返回 HTTP ${res.status}：${text.slice(0, 160)}`);
  let json;
  try { json = JSON.parse(text); } catch {
    throw new Error(`视频号详情接口返回非 JSON：${text.slice(0, 160)}`);
  }
  if (json.errCode != null && json.errCode !== 0) {
    throw new Error(`视频号详情接口报错：${json.errMsg || json.errCode}`);
  }
  return json;
}

function findKeyDeep(root, names, depth = 0) {
  if (!root || typeof root !== 'object' || depth > 8) return undefined;
  for (const [k, v] of Object.entries(root)) {
    if (names.includes(k) && v != null && (typeof v === 'string' || typeof v === 'number')) return v;
  }
  for (const v of Object.values(root)) {
    if (v && typeof v === 'object') {
      const hit = findKeyDeep(v, names, depth + 1);
      if (hit !== undefined) return hit;
    }
  }
  return undefined;
}

function pickVideoUrl(feedInfo, preferHevc) {
  const h264 = feedInfo?.h264VideoInfo?.videoUrl || '';
  const h265 = feedInfo?.h265VideoInfo?.videoUrl || '';
  const plain = feedInfo?.videoUrl || '';
  const order = preferHevc ? [h265, h264, plain] : [h264, plain, h265];
  const url = order.find((u) => typeof u === 'string' && /^https?:\/\//.test(u)) || '';
  const quality = url === h265 && h265 ? 'h265' : url === h264 && h264 ? 'h264' : 'default';
  return { url, quality };
}

export function extractFeed(feed, { preferHevc = false } = {}) {
  const data = feed?.data || {};
  const feedInfo = data.feedInfo || {};
  const author = data.authorInfo || {};

  const { url: videoUrl, quality } = pickVideoUrl(feedInfo, preferHevc);
  const cover = feedInfo.coverUrl || findKeyDeep(data, ['coverUrl', 'cover_url']) || '';
  const desc = feedInfo.description || '';
  const nickname = author.nickname || '';

  let decodeKey = findKeyDeep(feed, ['decodeKey', 'decode_key', 'decodekey']);
  if (decodeKey != null) decodeKey = String(decodeKey).trim();
  if (decodeKey && !/^\d+$/.test(decodeKey)) decodeKey = '';

  const h265 = feedInfo?.h265VideoInfo?.videoUrl || '';
  const h264 = feedInfo?.h264VideoInfo?.videoUrl || '';

  return {
    videoUrl,
    h264,
    h265,
    quality,
    decodeKey: decodeKey || '',
    cover,
    desc,
    nickname,
    duration: Number(feedInfo.videoPlayLen || feedInfo.duration || 0) || 0,
    stats: {
      like: feedInfo.likeCountFmt || '',
      fav: feedInfo.favCountFmt || '',
      forward: feedInfo.forwardCountFmt || '',
      comment: feedInfo.commentCountFmt || '',
    },
    hasVideo: Boolean(videoUrl || h264 || h265),
  };
}

export { UA };
