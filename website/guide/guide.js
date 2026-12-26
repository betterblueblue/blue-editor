'use strict';
const one = selector => document.querySelector(selector);
const all = selector => [...document.querySelectorAll(selector)];
const element = (tag, text) => {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
};
const query = one('#query'), results = one('#results'), statusLine = one('[role=status]');
const contents = one('#contents'), category = one('#category');
const compact = matchMedia('(max-width: 900px)');
const platformKey = 'blue-editor:guide-platform';
let platform = /Mac/i.test(navigator.userAgentData?.platform || navigator.platform || navigator.userAgent) ? 'mac' : 'windows';
try {
  const saved = localStorage.getItem(platformKey);
  if (['windows', 'mac'].includes(saved)) platform = saved;
} catch { /* 禁用存储时仍可在当前页面切换。 */ }
function filterKeys() {
  for (const cell of all('[data-platform]')) cell.hidden = cell.dataset.platform !== platform;
  for (const row of all('[data-group]')) row.hidden = !!category.value && row.dataset.group !== category.value;
}
for (const radio of all('[name=platform]')) {
  radio.checked = radio.value === platform;
  radio.onchange = () => {
    platform = radio.value;
    filterKeys();
    try { localStorage.setItem(platformKey, platform); } catch { /* 只在本页生效。 */ }
  };
}
category.onchange = filterKeys;
filterKeys();

// 记录每个规范化字符在原文中的起止位置，避免全角、组合字符和快捷键别名错位。
const segments = new Intl.Segmenter('zh', { granularity: 'grapheme' });
function normalize(raw) {
  let text = '';
  const positions = [];
  for (const { segment, index } of segments.segment(raw)) {
    const value = segment.normalize('NFKC').toLowerCase().replace(/\s/g, ' ');
    if (value === ' ' && text.endsWith(' ')) continue;
    text += value;
    for (let i = 0; i < value.length; i++) positions.push([index, index + segment.length]);
  }
  const spans = [];
  text = text.replace(/command|cmd|option|⌥|./gs, (part, i) => {
    spans.push([positions[i][0], positions[i + part.length - 1][1]]);
    return part === 'command' || part === 'cmd' ? '⌘' : part === 'option' ? '⌥' : part;
  });
  return { raw, text, spans };
}
let heading = '阅读提示';
const index = all('[data-search]').map(node => {
  if (node.matches('h2,h3')) heading = node.textContent;
  const title = node.querySelector('summary,h3,th')?.textContent || heading;
  const chords = node.matches('tr') ? [...node.querySelectorAll('kbd')].map(key => normalize(key.textContent).text) : [];
  const copy = node.cloneNode(true);
  if (node.matches('li')) for (const child of copy.querySelectorAll('ol,ul')) child.remove();
  if (node.matches('article')) for (const child of copy.querySelectorAll('div,a')) child.remove();
  const body = node.matches('tr,article,details')
    ? [...copy.children].map(child => child.textContent.trim()).filter(Boolean).join(' · ')
    : copy.textContent.trim();
  const label = node.querySelector('th')?.firstChild.textContent.trim() || title;
  return { id: node.id, title, chords, label: normalize(label).text,
    alias: normalize(node.dataset.searchAlias || '').text, ...normalize(body) };
});
function find(entry, word) {
  const start = entry.text.indexOf(word);
  if (start >= 0) {
    const rank = entry.chords.includes(word) ? 0 : entry.label === word ? 1 : entry.label.startsWith(word) ? 2
      : entry.label.includes(word) ? 3 : entry.chords.some(key => key.includes(word)) ? 4 : 5;
    return { rank, ranges: [[start, start + word.length - 1]] };
  }
  if (entry.alias.includes(word)) return { rank: 5, ranges: [] };
  if (!/^[\p{Script=Han}]{2,5}$/u.test(word)) return;
  for (let i = entry.text.indexOf(word[0]); i >= 0; i = entry.text.indexOf(word[0], i+1)) {
    const ranges = [[i,i]];
    let last = i;
    for (let j = 1; j < word.length; j++) {
      const next = entry.text.indexOf(word[j], last + 1);
      if (next < 0 || next - last > 5 || /[。！？；]/.test(entry.text.slice(last,next))) break;
      ranges.push([next,next]);
      last = next;
    }
    if (ranges.length === word.length) return { rank: 6, ranges };
  }
}
function resultLink({ entry, ranges }) {
  const link = element('a', '');
  link.append(element('strong', entry.title));
  link.href = '#' + entry.id;
  const snippet = element('span', '');
  const { raw, spans } = entry;
  const start = ranges.length ? Math.max(0, spans[ranges[0][0]][0] - 18) : 0;
  let cursor = start;
  const end = Math.min(raw.length, start + 64);
  if (start) snippet.append('…');
  for (const [a,b] of ranges) {
    const left = Math.max(cursor, spans[a][0]), right = spans[b][1];
    if (left >= end || right <= cursor) continue;
    snippet.append(raw.slice(cursor,left), element('mark', raw.slice(left,right)));
    cursor = right;
  }
  snippet.append(raw.slice(cursor,end), end < raw.length ? '…' : '');
  link.append(snippet);
  return link;
}
let composing = false;
function search(limit = 8) {
  if (composing) return;
  results.replaceChildren();
  results.hidden = true;
  statusLine.textContent = '';
  const value = normalize(query.value).text.trim();
  if (!value) return;
  const words = value.split(' ');
  const hits = [];
  for (const entry of index) {
    const matches = words.map(word => find(entry,word));
    if (matches.every(Boolean)) hits.push({ entry, rank: Math.max(...matches.map(m => m.rank)),
      ranges: matches.flatMap(m => m.ranges).sort((a,b) => a[0]-b[0]) });
  }
  hits.sort((a,b) => a.rank-b.rank);
  results.hidden = false;
  statusLine.textContent = `${hits.length} 条`;
  if (!hits.length) results.append('没找到，试试换个关键词。');
  results.append(...hits.slice(0,limit).map(resultLink));
  if (hits.length > limit) {
    const more = element('button','显示更多');
    more.onclick = () => { search(limit+8); results.children[limit].focus(); };
    results.append(more);
  }
}
query.addEventListener('compositionstart', () => { composing = true; });
query.addEventListener('compositionend', () => { composing = false; search(); });
query.oninput = event => { if (!event.isComposing) search(); };
query.onfocus = () => search();
document.addEventListener('keydown', event => {
  if (composing || event.isComposing || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || one('dialog[open]')) return;
  if (event.key === '/' && !event.target.matches('input,textarea,select') && !event.target.isContentEditable) {
    event.preventDefault();
    query.focus();
  } else if (event.key === 'Escape' && query.value) {
    event.preventDefault();
    query.value = '';
    query.focus();
    search();
  } else if (event.key === 'Enter' && event.target === query && !results.hidden) {
    event.preventDefault();
    one('#results a')?.click();
  }
});
document.addEventListener('focusin', event => {
  if (!one('#search').contains(event.target)) results.hidden = true;
});

function jump() {
  let id;
  try { id = decodeURIComponent(location.hash.slice(1)); } catch { return; }
  const target = document.getElementById(id);
  if (!target) return;
  if (target.hidden && target.matches('tr')) { category.value = ''; filterKeys(); }
  if (compact.matches) contents.open = false;
  results.hidden = true;
  const question = target.closest('#manual details');
  if (question) question.open = true;
  const focus = question?.querySelector('summary') || target;
  if (!question) focus.tabIndex = -1;
  focus.focus({ preventScroll: true });
  focus.scrollIntoView();
  track();
}
document.addEventListener('click', event => {
  const link = event.target.closest('a[href^="#"]');
  if (!link || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  if (link.hash !== location.hash) history.pushState(null, '', link.hash);
  jump();
});
window.addEventListener('hashchange', jump);
const nav = all('nav a').map(link => [link,document.getElementById(decodeURIComponent(link.hash.slice(1)))]);
let frame, offset;
function track() {
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = null;
    const atBottom = scrollY + innerHeight >= document.documentElement.scrollHeight - 4;
    const current = atBottom ? nav.at(-1) : nav.filter(([,target]) => target.getBoundingClientRect().top <= offset+12).at(-1) || nav[0];
    for (const [link] of nav) {
      if (link === current[0]) link.setAttribute('aria-current','location');
      else link.removeAttribute('aria-current');
    }
  });
}
window.addEventListener('scroll',track);
function measure() {
  offset = one('#search').offsetHeight + 16;
  document.body.style.setProperty('--offset',`${offset}px`);
  track();
}
for (const target of all('#manual h2,#manual details')) {
  const button = element('button','复制链接');
  button.setAttribute('aria-label', `复制链接 · ${target.querySelector('summary')?.textContent || target.textContent}`);
  target.append(button);
  button.onclick = async () => {
    const url = new URL('#'+target.id,location.href).href;
    try {
      await navigator.clipboard.writeText(url);
      statusLine.textContent = '已复制';
    } catch {
      const input = target.querySelector('input') || document.createElement('input');
      input.readOnly = true;
      input.setAttribute('aria-label','请手动复制链接');
      input.value = url;
      target.append(input);
      input.select();
      statusLine.textContent = '请手动复制';
    }
  };
}
contents.open = !compact.matches;
compact.onchange = () => { contents.open = !compact.matches; };
one('#filters').hidden = one('#search').hidden = false;
new ResizeObserver(measure).observe(one('#search'));
measure();
// 等浏览器完成初次锚点定位，再把焦点交给可按回车的问答标题。
if (location.hash) window.addEventListener('load', () => requestAnimationFrame(jump), { once: true });
