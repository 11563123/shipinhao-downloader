// 下载 + 边下边解密（视频号只加密文件前 131072 字节）
import fs from 'node:fs';
import path from 'node:path';
import { decryptionArray, KEYSTREAM_SIZE } from './isaac64.mjs';
import { UA } from './feed.mjs';

function fmtDuration(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return `${m}m${String(s % 60).padStart(2, '0')}s`;
}

/**
 * 下载视频到 destPath，并就地解密头部。
 * @returns {Promise<{bytes:number, decrypted:number, contentType:string}>}
 */
export async function downloadAndDecrypt({
  url,
  destPath,
  decodeKey = '',
  referer = 'https://channels.weixin.qq.com/',
  onProgress = () => {},
  signal,
}) {
  const tmpPath = `${destPath}.part`;
  await fs.promises.mkdir(path.dirname(destPath), { recursive: true });

  const keystream = decodeKey ? decryptionArray(decodeKey, KEYSTREAM_SIZE) : null;

  // 允许从断点续传（.part 已存在时）
  let startAt = 0;
  try {
    const st = await fs.promises.stat(tmpPath);
    if (st.size > 0 && st.size < 4 * 1024 * 1024) startAt = 0; // 太小则重来
    else if (st.size >= 4 * 1024 * 1024) startAt = st.size;
  } catch { /* no partial */ }

  const headers = {
    'Accept': '*/*',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    'Referer': referer,
    'User-Agent': UA,
    'Range': startAt > 0 ? `bytes=${startAt}-` : 'bytes=0-',
  };

  const started = Date.now();
  let res = await fetch(url, { headers, signal, redirect: 'follow' });

  if (startAt > 0 && res.status !== 206) {
    // 服务器不支持 Range，从头来
    startAt = 0;
    res = await fetch(url, {
      headers: { ...headers, Range: 'bytes=0-' },
      signal,
      redirect: 'follow',
    });
  }

  if (!res.ok) {
    throw new Error(`下载失败：HTTP ${res.status} ${res.statusText}`);
  }

  const totalHeader = Number(res.headers.get('content-length') || 0);
  const total = startAt + (totalHeader || 0);
  const contentType = res.headers.get('content-type') || '';
  if (/text\/html/i.test(contentType)) {
    const peek = await res.text();
    throw new Error(`服务器返回了网页而不是视频（链接可能已过期）：${peek.slice(0, 120)}`);
  }

  const fh = await fs.promises.open(tmpPath, startAt > 0 ? 'r+' : 'w');
  let written = startAt;
  let lastReport = 0;
  try {
    await fh.truncate(startAt);
    let pos = startAt;
    for await (const chunk of res.body) {
      if (signal?.aborted) throw new Error('已取消');
      const buf = Buffer.from(chunk);
      if (keystream) {
        const from = pos;
        const to = pos + buf.length;
        if (from < KEYSTREAM_SIZE) {
          const end = Math.min(to, KEYSTREAM_SIZE);
          for (let i = from; i < end; i++) buf[i - from] ^= keystream[i];
        }
      }
      await fh.write(buf, 0, buf.length, pos);
      pos += buf.length;
      written = pos;
      const now = Date.now();
      if (now - lastReport > 120) {
        lastReport = now;
        const speed = written / Math.max(0.001, (now - started) / 1000);
        onProgress({
          downloaded: written,
          total,
          percent: total > 0 ? Math.min(100, (written / total) * 100) : 0,
          speed,
          eta: total > 0 && speed > 0 ? fmtDuration(((total - written) / speed) * 1000) : '',
        });
      }
    }
  } finally {
    await fh.close();
  }

  if (written < 1024) throw new Error('下载到的文件过小，链接可能已失效');

  // 校验并落地
  const head = Buffer.alloc(12);
  const rf = await fs.promises.open(tmpPath, 'r');
  try { await rf.read(head, 0, 12, 0); } finally { await rf.close(); }

  const isMp4 = head.toString('ascii', 4, 8) === 'ftyp' ||
    head.toString('ascii', 4, 8) === 'moov' ||
    head.toString('ascii', 4, 8) === 'mdat' ||
    head.toString('ascii', 4, 8) === 'free' ||
    head.toString('ascii', 4, 8) === 'skip';

  await fs.promises.rename(tmpPath, destPath);
  return {
    bytes: written,
    contentType,
    isMp4,
    head: head.toString('hex'),
    decryptApplied: Boolean(keystream),
  };
}

export { fmtDuration };
