'use strict';

const $ = (id) => document.getElementById(id);

const el = {
  linkInput: $('linkInput'),
  resolveBtn: $('resolveBtn'),
  pasteBtn: $('pasteBtn'),
  inputHint: $('inputHint'),
  statusDot: $('statusDot'),
  statusText: $('statusText'),
  loginBtn: $('loginBtn'),
  logoutBtn: $('logoutBtn'),
  previewCard: $('previewCard'),
  coverBox: $('coverBox'),
  coverImg: $('coverImg'),
  pvTitle: $('pvTitle'),
  pvAuthor: $('pvAuthor'),
  pvTags: $('pvTags'),
  pvNotice: $('pvNotice'),
  saveDir: $('saveDir'),
  changeDirBtn: $('changeDirBtn'),
  openDirBtn: $('openDirBtn'),
  downloadBtn: $('downloadBtn'),
  hevcCheck: $('hevcCheck'),
  progressCard: $('progressCard'),
  pgText: $('pgText'),
  pgPct: $('pgPct'),
  pgBar: $('pgBar'),
  pgSize: $('pgSize'),
  pgSpeed: $('pgSpeed'),
  pgEta: $('pgEta'),
  pgError: $('pgError'),
  pgActions: $('pgActions'),
  playBtn: $('playBtn'),
  showBtn: $('showBtn'),
  againBtn: $('againBtn'),
  historyList: $('historyList'),
  historyEmpty: $('historyEmpty'),
  openAllBtn: $('openAllBtn'),
  toast: $('toast'),
};

let state = { loggedIn: false, saveDir: '' };
let currentLink = '';
let currentInfo = null;
let es = null;
let pollTimer = null;

// ---------------------------------------------------------------- helpers

function fmtBytes(n) {
  if (!Number.isFinite(n) || n <= 0) return '—';
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0, v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(i === 0 ? 0 : 1)} ${u[i]}`;
}

function fmtSpeed(bps) {
  if (!Number.isFinite(bps) || bps <= 0) return '';
  return `${fmtBytes(bps)}/s`;
}

function fmtDuration(sec) {
  if (!sec) return '';
  const m = Math.floor(sec / 60), s = Math.round(sec % 60);
  return m ? `${m}:${String(s).padStart(2, '0')}` : `${s} 秒`;
}

let toastTimer = null;
function toast(msg, ms = 2600) {
  el.toast.textContent = msg;
  el.toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.toast.classList.add('hidden'), ms);
}

async function api(path, opts = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...opts,
  });
  return res.json();
}

// ---------------------------------------------------------------- state

async function refreshState() {
  const s = await api('/api/state');
  if (!s.ok) return;
  state = s;
  el.saveDir.textContent = s.saveDir || '—';
  el.saveDir.title = s.saveDir || '';
  el.hevcCheck.checked = Boolean(s.preferHevc);
  updateLoginUI();
  renderHistory(s.history || []);
  return s;
}

function updateLoginUI() {
  const on = state.loggedIn;
  el.statusDot.className = `dot ${on ? 'on' : 'off'}`;
  el.statusText.textContent = state.loginPending ? '等待扫码…' : on ? '已登录' : '未登录';
  el.loginBtn.classList.toggle('hidden', on);
  el.logoutBtn.classList.toggle('hidden', !on);
  el.loginBtn.disabled = Boolean(state.loginPending);
}

function renderHistory(list) {
  el.historyList.innerHTML = '';
  el.historyEmpty.classList.toggle('hidden', list.length > 0);
  for (const item of list.slice(0, 30)) {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.className = 'hname';
    name.textContent = item.name || '—';
    name.title = item.file || '';

    const size = document.createElement('span');
    size.className = 'hsize';
    size.textContent = fmtBytes(item.size);

    const openBtn = document.createElement('button');
    openBtn.className = 'hbtn';
    openBtn.textContent = '播放';
    openBtn.onclick = async () => {
      const r = await api('/api/open-file', { method: 'POST', body: JSON.stringify({ path: item.file }) });
      if (!r.ok) toast(r.error || '找不到文件');
    };

    const dirBtn = document.createElement('button');
    dirBtn.className = 'hbtn';
    dirBtn.textContent = '目录';
    dirBtn.onclick = () => api('/api/open-folder', { method: 'POST', body: JSON.stringify({ path: item.file }) });

    li.append(name, size, openBtn, dirBtn);
    el.historyList.appendChild(li);
  }
}

// ---------------------------------------------------------------- preview

function showPreview(info, notice) {
  const hasTitle = info.nickname || info.desc;
  el.previewCard.classList.remove('hidden');
  el.pvTitle.textContent = info.desc || (info.hasVideo ? '视频号视频' : '未获取到视频信息');
  el.pvAuthor.textContent = info.nickname ? `@${info.nickname}` : '';

  el.pvTags.innerHTML = '';
  const tags = [];
  if (info.quality && info.quality !== 'default') tags.push(String(info.quality).toUpperCase());
  if (info.source === 'yuanbao') tags.push('已获取直链');
  if (info.source === 'direct') tags.push('直链下载');
  if (info.duration) tags.push(fmtDuration(info.duration));
  if (info.decodeKey) tags.push('可解密');
  for (const t of tags) {
    const s = document.createElement('span');
    s.className = 'tag';
    s.textContent = t;
    el.pvTags.appendChild(s);
  }
  if (info.stats?.like) {
    const s = document.createElement('span');
    s.className = 'tag gray';
    s.textContent = `赞 ${info.stats.like}`;
    el.pvTags.appendChild(s);
  }
  if (!hasTitle) el.pvTags.appendChild(Object.assign(document.createElement('span'), { className: 'tag gray', textContent: '未知内容' }));

  if (info.cover) {
    el.coverImg.src = info.cover;
    el.coverBox.classList.add('has');
    el.coverImg.onerror = () => el.coverBox.classList.remove('has');
  } else {
    el.coverBox.classList.remove('has');
    el.coverImg.removeAttribute('src');
  }

  if (notice) {
    el.pvNotice.textContent = notice;
    el.pvNotice.classList.remove('hidden');
  } else {
    el.pvNotice.classList.add('hidden');
  }

  const ready = Boolean(info.videoUrl);
  el.downloadBtn.disabled = !ready;
  el.downloadBtn.textContent = ready ? '开始下载' : '需要登录后下载';
}

// ---------------------------------------------------------------- actions

async function doResolve() {
  const raw = el.linkInput.value.trim();
  if (!raw) { toast('请先粘贴视频号链接'); el.linkInput.focus(); return; }

  el.resolveBtn.disabled = true;
  el.resolveBtn.textContent = '解析中…';
  el.inputHint.textContent = '正在解析…';

  try {
    const r = await api('/api/resolve', { method: 'POST', body: JSON.stringify({ url: raw }) });
    if (r.ok) {
      currentLink = raw;
      currentInfo = r.info;
      showPreview(r.info, '');
      el.inputHint.textContent = '解析完成';
    } else {
      currentLink = raw;
      currentInfo = r.partial || null;
      if (r.partial) {
        showPreview(r.partial, r.code === 'LOGIN_REQUIRED'
          ? '已拿到标题和封面。下载原视频需要先登录一次（点右上角「登录」扫码，之后就会记住）'
          : (r.error || '解析失败'));
      } else {
        el.previewCard.classList.add('hidden');
        toast(r.error || '解析失败', 4200);
      }
      el.inputHint.textContent = r.error || '解析失败';
      if (r.code === 'LOGIN_REQUIRED') {
        await refreshState();
      }
    }
  } catch (e) {
    toast('解析出错：' + e.message, 4200);
  } finally {
    el.resolveBtn.disabled = false;
    el.resolveBtn.textContent = '解析链接';
  }
}

async function doDownload() {
  if (!currentLink) { toast('请先解析链接'); return; }
  el.downloadBtn.disabled = true;
  el.downloadBtn.textContent = '下载中…';
  el.progressCard.classList.remove('hidden');
  el.pgError.classList.add('hidden');
  el.pgActions.classList.add('hidden');
  el.pgBar.style.width = '0%';
  el.pgPct.textContent = '0%';
  el.pgText.textContent = '正在解析链接…';
  el.pgSize.textContent = '';
  el.pgSpeed.textContent = '';
  el.pgEta.textContent = '';

  const r = await api('/api/download', {
    method: 'POST',
    body: JSON.stringify({ url: currentLink, info: currentInfo }),
  });
  if (!r.ok) {
    el.pgText.textContent = '启动失败';
    el.pgError.textContent = r.error || '未知错误';
    el.pgError.classList.remove('hidden');
    el.downloadBtn.disabled = false;
    el.downloadBtn.textContent = '开始下载';
    return;
  }
  subscribe(r.job.id);
}

function subscribe(jobId) {
  if (es) { es.close(); es = null; }
  es = new EventSource(`/api/progress?job=${encodeURIComponent(jobId)}`);

  es.onmessage = (ev) => {
    let d;
    try { d = JSON.parse(ev.data); } catch { return; }

    if (d.info) {
      el.pgText.textContent = d.info.desc ? d.info.desc.slice(0, 60) : '正在下载…';
    }

    if (d.status === 'downloading' || d.status === 'resolving') {
      el.pgBar.style.width = `${Math.max(1, d.percent || 0)}%`;
      el.pgPct.textContent = d.percent ? `${d.percent.toFixed(1)}%` : '0%';
      el.pgSize.textContent = d.total ? `${fmtBytes(d.downloaded)} / ${fmtBytes(d.total)}` : fmtBytes(d.downloaded);
      el.pgSpeed.textContent = fmtSpeed(d.speed);
      el.pgEta.textContent = d.eta ? `剩余 ${d.eta}` : '';
    }

    if (d.type === 'done' || d.status === 'done') {
      el.pgBar.style.width = '100%';
      el.pgPct.textContent = '100%';
      el.pgText.textContent = '下载完成';
      el.pgSize.textContent = fmtBytes(d.total || d.downloaded);
      el.pgSpeed.textContent = '';
      el.pgEta.textContent = '';
      el.pgActions.classList.remove('hidden');
      el.playBtn.onclick = () => api('/api/open-file', { method: 'POST', body: JSON.stringify({ path: d.file }) });
      el.showBtn.onclick = () => api('/api/open-folder', { method: 'POST', body: JSON.stringify({ path: d.file }) });
      el.againBtn.onclick = () => { el.pgActions.classList.add('hidden'); doDownload(); };
      el.downloadBtn.disabled = false;
      el.downloadBtn.textContent = '开始下载';
      refreshState();
      es.close(); es = null;
    }

    if (d.type === 'error' || d.status === 'error') {
      el.pgText.textContent = '下载失败';
      el.pgError.textContent = d.error || '未知错误';
      el.pgError.classList.remove('hidden');
      el.downloadBtn.disabled = false;
      el.downloadBtn.textContent = '开始下载';
      if (d.code === 'LOGIN_REQUIRED') refreshState();
      es.close(); es = null;
    }
  };

  es.onerror = () => {
    // EventSource 会自动重连；如果是终态已关闭则无需处理
  };
}

async function doLogin() {
  const r = await api('/api/login', { method: 'POST' });
  if (!r.ok) { toast(r.error || '无法打开登录窗口'); return; }
  toast('请在弹出的窗口里用微信扫码登录', 4000);
  state.loginPending = true;
  updateLoginUI();
  clearInterval(pollTimer);
  pollTimer = setInterval(async () => {
    const s = await refreshState();
    if (s && s.loggedIn) {
      clearInterval(pollTimer);
      pollTimer = null;
      toast('登录成功');
      // 如果刚才因为没有登录而停在"需要登录"状态，自动重新解析
      const pending = !el.pvNotice.classList.contains('hidden') || !el.previewCard.classList.contains('hidden');
      if (pending && el.linkInput.value.trim()) {
        el.downloadBtn.disabled = true;
        doResolve();
      }
    } else if (s && !s.loginPending) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }, 2000);
}

// ---------------------------------------------------------------- wiring

el.resolveBtn.onclick = doResolve;
el.downloadBtn.onclick = doDownload;
el.loginBtn.onclick = doLogin;

el.logoutBtn.onclick = async () => {
  await api('/api/logout', { method: 'POST' });
  await refreshState();
  toast('已退出登录');
};

el.pasteBtn.onclick = async () => {
  try {
    const text = await navigator.clipboard.readText();
    if (!text) { toast('剪贴板是空的'); return; }
    el.linkInput.value = text.trim();
    doResolve();
  } catch {
    el.linkInput.focus();
    toast('请按 Ctrl+V 粘贴');
  }
};

el.changeDirBtn.onclick = async () => {
  const r = await api('/api/choose-dir', { method: 'POST' });
  if (r.saveDir) {
    el.saveDir.textContent = r.saveDir;
    el.saveDir.title = r.saveDir;
    state.saveDir = r.saveDir;
    if (r.changed) toast('保存位置已更新');
  }
};

el.openDirBtn.onclick = () => api('/api/open-folder', { method: 'POST', body: JSON.stringify({ path: state.saveDir }) });
el.openAllBtn.onclick = () => api('/api/open-folder', { method: 'POST', body: JSON.stringify({ path: state.saveDir }) });

el.hevcCheck.onchange = async () => {
  await api('/api/settings', { method: 'POST', body: JSON.stringify({ preferHevc: el.hevcCheck.checked }) });
  toast(el.hevcCheck.checked ? '将优先下载 H.265 画质' : '将优先下载 H.264 画质');
};

el.linkInput.addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) {
    ev.preventDefault();
    doResolve();
  }
});

el.linkInput.addEventListener('paste', () => {
  setTimeout(() => {
    const v = el.linkInput.value.trim();
    if (/^https?:\/\//.test(v)) doResolve();
  }, 60);
});

refreshState().then((s) => {
  if (s && !s.loggedIn) {
    el.inputHint.textContent = '首次使用请点右上角「登录」扫码';
  }
});
