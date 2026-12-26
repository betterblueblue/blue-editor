'use strict';

const $ = selector => document.querySelector(selector);
const $$ = selector => document.querySelectorAll(selector);
const root = document.documentElement;
let toastTimer;
function notify(text) {
  clearTimeout(toastTimer);
  $('#notice').textContent = text;
  toastTimer = setTimeout(() => { $('#notice').textContent = ''; }, 1800);
}

// 与桌面版 skins.ts 的纸张、桌面和点墨颜色保持一致。
const skins = [
  ['porcelain', '青瓷', '#FCFEFF', '#E1EEF2', '#1954BC'],
  ['paper', '笺纸', '#FFF4DB', '#EDDBBA', '#9F3021'],
  ['editorial', '刊物', '#F5F6EC', '#D8E2D6', '#005B40'],
  ['midnight', '深靛', '#182740', '#0D172C', '#7DCFFF'],
  ['obsidian', '玄石', '#1C1E1B', '#10110F', '#B7D77D'],
  ['dusk', '松烟', '#201C18', '#161311', '#D4A36A'],
];
function setSkin(id) {
  const [skin, name] = skins.find(item => item[0] === id) || skins[0];
  root.dataset.skin = skin;
  $('#skin-name').textContent = name;
  for (const button of $$('[data-theme]')) button.setAttribute('aria-pressed', button.dataset.theme === skin);
  document.dispatchEvent(new Event('skinchange'));
}
function renderSkins(parent) {
  for (const [id, name, page, panel, accent] of skins) {
    const button = document.createElement('button');
    button.dataset.theme = id;
    button.setAttribute('aria-label', name);
    button.title = name;
    if (parent.id === 'palette') {
      button.style.setProperty('--dot', accent);
    } else {
      const label = document.createElement('span');
      label.textContent = name;
      button.append(label);
      button.style.setProperty('--panel', panel);
      button.style.setProperty('--page', page);
      button.style.setProperty('--dye', accent);
    }
    button.addEventListener('click', () => {
      setSkin(id);
      try { localStorage.setItem('blue-editor:skin', id); } catch { /* 禁用存储时仅本页生效。 */ }
    });
    parent.append(button);
  }
}
for (const parent of $$('#palette, #swatches, #try-skins')) renderSkins(parent);
try { setSkin(localStorage.getItem('blue-editor:skin')); } catch { setSkin('porcelain'); }

const commands = {
  scoop: 'scoop bucket add betterblueblue https://github.com/betterblueblue/scoop-bucket\nscoop install betterblueblue/blue-editor',
  brew: 'brew tap betterblueblue/tap\nbrew install --cask blue-editor',
};
for (const button of $$('[data-copy]')) {
  button.addEventListener('click', async () => {
    const text = commands[button.dataset.copy];
    try {
      await navigator.clipboard.writeText(text);
      notify('已复制安装命令');
    } catch {
      $('dialog textarea').value = text;
      $('dialog').showModal();
      $('dialog textarea').select();
    }
  });
}

// 无法判断芯片的 Mac 优先展示 Apple Silicon，Intel 下载始终在同页可选。
const platform = navigator.userAgentData?.platform || navigator.platform || '';
let recommended;
function showQuickDownload() {
  if (!recommended) return;
  const quick = $('#quick');
  const windows = recommended === 'windows';
  quick.href = $(`#${recommended}`).href;
  quick.querySelector('use').setAttribute('href', windows ? '#win' : '#apple');
  quick.querySelector('span').textContent = windows ? '下载 Windows 版' :
    `下载 Mac 版 · ${recommended === 'intel' ? 'Intel' : 'Apple Silicon'}`;
}
if (/^Win/i.test(platform)) recommended = 'windows';
if (platform === 'macOS' || (/^Mac/i.test(platform) && navigator.maxTouchPoints < 2)) {
  recommended = 'silicon';
  navigator.userAgentData?.getHighEntropyValues?.(['architecture']).then(({ architecture }) => {
    if (architecture === 'x86') {
      recommended = 'intel';
      showQuickDownload();
    }
  }).catch(() => {});
}
showQuickDownload();

const repo = 'betterblueblue/blue-editor';
const cacheKey = 'blue-editor:latest';
const fallback = $('#version').textContent;
function applyRelease(release) {
  const { tag_name: tag, published_at: date, assets } = release || {};
  if (!/^v\d+\.\d+\.\d+$/.test(tag) || tag.localeCompare(fallback, 'en', { numeric: true }) < 0 ||
      typeof date !== 'string' || !/^\d{4}-\d\d-\d\dT/.test(date) || !Number.isFinite(Date.parse(date)) || !Array.isArray(assets)) return false;
  const v = tag.slice(1);
  const names = {
    windows: `Blue-Editor_${v}_x64-setup.exe`,
    portable: `Blue-Editor-${v}-portable.exe`,
    silicon: `Blue-Editor_${v}_aarch64.dmg`,
    intel: `Blue-Editor_${v}_x64.dmg`,
  };
  // 仅在本次发布的四个官方安装包全部可用后，才替换整组链接和体积。
  const files = [];
  for (const [id, name] of Object.entries(names)) {
    const url = `https://github.com/${repo}/releases/download/${tag}/${name}`;
    const asset = assets.find(item => item?.name === name && item.browser_download_url === url);
    if (!asset || !Number.isSafeInteger(asset.size) || asset.size <= 0) return false;
    files.push({id, url, size: `${(asset.size / 1048576).toFixed(2)} MB`});
  }
  for (const {id, url, size} of files) {
    $(`#${id}`).href = url;
    for (const el of $$(`[data-size="${id}"]`)) el.textContent = size;
  }
  $('#version').textContent = tag;
  $('time').textContent = date.slice(0, 10);
  showQuickDownload();
  return true;
}
async function syncRelease() {
  try {
    if (Number(sessionStorage.getItem('blue-editor:retry-after')) > Date.now()) return;
    const cached = JSON.parse(sessionStorage.getItem(cacheKey));
    if (cached && Date.now() - cached.saved < 900000 && applyRelease(cached.release)) return;
  } catch { /* 存储不可用或数据损坏时重新请求。 */ }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);
  try {
    const response = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
      signal: controller.signal, credentials: 'omit', referrerPolicy: 'no-referrer',
    });
    if (response.status === 403 || response.status === 429) {
      const now = Date.now();
      const reset = Number(response.headers.get('x-ratelimit-reset')) * 1000;
      const retry = reset > now ? Math.min(reset, now + 3600000) : now + 300000;
      sessionStorage.setItem('blue-editor:retry-after', String(retry));
      return;
    }
    if (!response.ok) return;
    const {tag_name, published_at, assets} = await response.json();
    const release = { tag_name, published_at, assets: assets.map(({name, size, browser_download_url}) => ({ name, size, browser_download_url })) };
    if (applyRelease(release)) sessionStorage.setItem(cacheKey, JSON.stringify({saved: Date.now(), release}));
  } catch { /* 断网、限流或超时，保留 HTML 自带的下载信息。 */ }
  finally { clearTimeout(timer); }
}
syncRelease();
