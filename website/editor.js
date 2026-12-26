'use strict';

export function mountEditor(bench, { notify, guide = false }) {
const $ = selector => bench.querySelector(selector);
const $$ = selector => bench.querySelectorAll(selector);
const root = document.documentElement;
const sentence = '我用Markdown写了封信,想把山里的秋天寄给你。';
const distance = '今天走了6公里,拍了32张照片。';
const link = '回家后，再翻翻[中国植物志](https://www.iplant.cn/)，查一查那棵松树的名字。';
const draft = `# 山中来信

${guide ? `${sentence}\n\n${distance}\n\n` : ''}雨停了，山谷里还浮着薄雾。窗台上多了一枚松果，大概是昨夜的风送来的。

> 走得慢一点，才听得见竹叶上的雨，落了第二遍。

## 今天的手记

${guide ? link : distance + sentence}

- [x] 整理好渡口和茶亭的照片
- [ ] 画出从渡口到茶亭的路线图

## 沿途的风景

| 地点 | 时辰 | 所见 |
| --- | --- | --- |
| 渡口 | 清晨 | 小舟穿过薄雾 |
| 茶亭 | 午后 | 杯底映着树影 |

## 量一量山路

把曲折的山路分成一段段直线，地图上的距离和爬升高度，刚好是直角三角形的两条边。

$$ a^2 + b^2 = c^2 $$

\`\`\`js
const distance = Math.hypot(300, 400)
\`\`\`

## 下次进山

- 带上望远镜，去渡口看白鹭
- 捎两包春茶，送给开船的老师傅

${guide ? '' : link}`.trim();

const article = $('#article');
const source = $('#source');
const outline = $('#toggle-outline');
const divider = $('#divider');
const mobile = matchMedia('(max-width: 600px)');
const hints = {
  daily: '点击正文试写 · 刷新后重置', split: '右侧编辑源码 · 双击中线对半',
  immersive: '点击正文试写 · 退出请按 Esc', wechat: '外链已转为文末脚注', card: '摘自文中引句或首段',
};
source.value = draft;
let undoText = null;
let mode = 'daily', platform = 'wechat', composing = false;
bench.addEventListener('compositionstart', () => { composing = true; });
bench.addEventListener('compositionend', () => { composing = false; });
function stats() {
  const text = Array.from(article.children, block => block.textContent).join(' ');
  const han = text.match(/\p{Script=Han}/gu)?.length || 0;
  const words = text.replace(/\p{Script=Han}/gu, ' ').match(/[\p{L}\d]+/gu)?.length || 0;
  const count = han + words;
  $('#count').textContent = `${count} 字`;
  const minutes = Math.ceil(count / 350);
  $('#duration span').textContent = $('#duration').getAttribute('aria-pressed') === 'true' ? `预计阅读 ${minutes} 分钟` : '';
}
$('#duration').addEventListener('click', event => {
  const button = event.currentTarget;
  button.setAttribute('aria-pressed', button.getAttribute('aria-pressed') !== 'true');
  stats();
});
function resetUndo() {
  selectionText = '';
  undoText = null;
  if (guide) {
    cardText = '';
    $('#original').hidden = true;
    $('#comparison').hidden = true;
    CSS.highlights?.delete('corrections');
  }
  $('#typeset span').textContent = '一键排版';
}
function element(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}

// 只创建固定种类的节点，所有用户文字一律按纯文本插入。公众号不保留可点击的外链。
function render(target, wechat = false) {
  const lines = source.value.split('\n');
  const fragment = document.createDocumentFragment();
  const links = [];
  const headings = [];
  const previewing = target !== article;
  const editable = !previewing && mode !== 'split';
  function sync() {
    // 已合并的代码行保留原索引，保证后面的段落仍然写回对应位置。
    source.value = lines.filter(line => line !== null).join('\n');
    resetUndo();
    stats();
    refresh();
  }
  function edit(node, update) {
    if (!editable) return;
    node.setAttribute('contenteditable', 'plaintext-only');
    node.setAttribute('role', 'textbox');
    node.setAttribute('aria-label', '编辑这段文字');
    node.addEventListener('input', () => {
      update(node.innerText);
      sync();
    });
  }
  function inline(node, text, update) {
    const pattern = /\[([^\[\]\n]+)\]\((https?:\/\/[^\s)]+)\)|\*\*([^*]+)\*\*|`([^`]+)`/g;
    let last = 0;
    const parts = [];
    function part(tag, value, prefix = '', suffix = '') {
      const child = element(tag, value);
      const index = parts.push(prefix + value + suffix) - 1;
      edit(child, next => {
        parts[index] = prefix + next + suffix;
        update(parts.join(''));
      });
      node.append(child);
      return child;
    }
    for (const match of text.matchAll(pattern)) {
      if (match.index > last) part('span', text.slice(last, match.index));
      if (match[2]) {
        if (wechat) {
          links.push(match[2]);
          const marker = element('button', `[${links.length}]`);
          const index = links.length - 1;
          marker.onclick = () => reveal(target, target.querySelectorAll('ol li')[index]);
          const sup = element('sup');
          sup.append(marker);
          node.append(match[1], sup);
        } else {
          const anchor = element('a', match[1]);
          anchor.href = match[2];
          anchor.target = '_blank';
          anchor.rel = 'noopener noreferrer';
          parts.push(match[0]);
          node.append(anchor);
        }
      } else if (match[3]) part('strong', match[3], '**', '**');
      else part('code', match[4], '`', '`');
      last = match.index + match[0].length;
    }
    if (!last) {
      node.textContent = text;
      edit(node, update);
    } else if (last < text.length) part('span', text.slice(last));
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    const row = i;
    if (line.startsWith('```')) {
      const start = i + 1;
      while (++i < lines.length && !lines[i].startsWith('```')) { /* 找到代码块末尾。 */ }
      const end = i;
      const pre = element('pre', lines.slice(start, end).join('\n'));
      edit(pre, value => {
        lines[row] = [line, value, ...(end < lines.length ? ['```'] : [])].join('\n');
        lines.fill(null, start, end + 1);
      });
      fragment.append(pre);
      continue;
    }
    if (line.startsWith('|') && /^\|[\s:|-]+\|$/.test(lines[i + 1])) {
      const table = element('table');
      for (; i < lines.length && lines[i].startsWith('|'); i++) {
        if (i === row + 1) continue;
        const index = i;
        const fields = lines[index].replace(/^\||\|$/g, '').split('|').map(field => field.trim());
        const tr = element('tr');
        fields.forEach((field, n) => {
          const td = element(index === row ? 'th' : 'td');
          inline(td, field, value => {
            fields[n] = value;
            lines[index] = `| ${fields.join(' | ')} |`;
          });
          tr.append(td);
        });
        table.append(tr);
      }
      i--;
      fragment.append(table);
      continue;
    }
    const formula = line.match(/^\$\$(.+)\$\$$/);
    if (formula) {
      const block = element('div');
      block.className = 'formula';
      formula[1].split(/\^(\d+)/).forEach((text, n) => block.append(n % 2 ? element('sup', text) : text));
      fragment.append(block);
      continue;
    }
    const task = line.match(/^- \[([ xX])\] (.*)$/);
    if (task) {
      const item = element('div');
      item.className = 'todo';
      const checkbox = element('input');
      checkbox.type = 'checkbox';
      checkbox.checked = task[1] !== ' ';
      checkbox.disabled = previewing;
      checkbox.setAttribute('aria-label', task[2]);
      const label = element('span');
      const update = () => { lines[row] = `- [${checkbox.checked ? 'x' : ' '}] ${task[2]}`; };
      checkbox.addEventListener('change', () => { update(); sync(); });
      inline(label, task[2], value => { task[2] = value; update(); });
      item.append(checkbox, label);
      fragment.append(item);
      continue;
    }
    if (line.startsWith('- ')) {
      const list = element('ul');
      while (i < lines.length && /^- (?!\[[ xX]\] )/.test(lines[i])) {
        const index = i++;
        const item = element('li');
        inline(item, lines[index].slice(2), value => { lines[index] = `- ${value}`; });
        list.append(item);
      }
      i--;
      fragment.append(list);
      continue;
    }
    const image = line.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
    if (previewing && image) {
      fragment.append(element('p', /^https?:\/\//i.test(image[2]) ? `网络图片 · ${image[1]}（演示不加载）` : wechat ? '[本地图片，请在后台重新上传]' : image[1]));
      continue;
    }
    const prefix = line.match(/^(?:#{1,6}|>) /)?.[0] || '';
    const tag = prefix.startsWith('#') ? (prefix === '# ' ? 'h2' : 'h3') : prefix ? 'blockquote' : 'p';
    const block = element(tag);
    inline(block, line.slice(prefix.length), value => { lines[row] = prefix + value; });
    block.dataset.row = row;
    if (tag.startsWith('h')) headings.push(block);
    fragment.append(block);
  }
  if (guide && wechat) {
    const example = element('p', '本地插图示例');
    example.className = 'placeholder';
    example.append(element('strong', '[本地图片，请在后台重新上传]'));
    (fragment.querySelector('sup')?.parentElement || fragment.firstElementChild)?.after(example);
    if (!fragment.firstElementChild) fragment.append(example);
  }
  if (wechat && links.length) {
    const list = element('ol');
    links.forEach((link, index) => {
      const item = element('li', link);
      const back = element('button', '回到原句 ↑');
      back.onclick = () => reveal(target, target.querySelectorAll('sup button')[index]);
      item.append(back);
      list.append(item);
    });
    fragment.append(element('h3', '参考资料'), list);
  }
  if (!fragment.childElementCount && editable) {
    const blank = element('p');
    edit(blank, value => { lines[0] = value; });
    fragment.append(blank);
  }
  target.replaceChildren(fragment);
  if (target === article) syncScroll(source);
  if (!previewing) {
    stats();
    if (guide) article.querySelector('p')?.classList.add('sample-line');
    if (guide || mode === 'daily') updateOutline(headings);
  }
}
function reveal(pane, target) {
  if (!target) return;
  pane.scrollTop += target.getBoundingClientRect().top - pane.getBoundingClientRect().top - 36;
  target.classList.remove('flash');
  void target.offsetWidth;
  target.classList.add('flash');
  setTimeout(() => target.classList.remove('flash'), 2400);
}
function toggleOutline(visible) {
  outline.setAttribute('aria-expanded', visible);
}
outline.addEventListener('click', () => toggleOutline(outline.getAttribute('aria-expanded') !== 'true'));
mobile.addEventListener('change', () => toggleOutline(!guide && !mobile.matches));
function updateOutline(headings) {
  const links = headings.map(heading => {
    const button = element('button', heading.textContent || '未命名章节');
    if (heading.tagName === 'H2') button.className = 'title';
    button.addEventListener('click', () => {
      reveal(article, heading);
      if (mobile.matches) toggleOutline(false);
    });
    heading.addEventListener('input', () => { button.textContent = heading.textContent || '未命名章节'; });
    return button;
  });
  $('#headings').replaceChildren(...links);
  article.onscroll = () => {
    let active = 0;
    headings.forEach((heading, n) => { if (heading.offsetTop <= article.scrollTop + 55) active = n; });
    links.forEach((link, n) => link.setAttribute('aria-current', n === active));
  };
  article.onscroll();
}

function format(text) {
  let code = false;
  return text.split('\n').map(line => {
    if (line.startsWith('```')) code = !code;
    if (code || /^(?:```|\$\$)/.test(line)) return line;
    return line.split(/(`[^`]*`|https?:\/\/[^\s)]+|<[^>]*>)/g).map((part, n) => n % 2 ? part : part
      .replace(/(\p{Script=Han})([a-zA-Z0-9])/gu, '$1 $2')
      .replace(/([a-zA-Z0-9])(\p{Script=Han})/gu, '$1 $2')
      .replace(/(\p{Script=Han})[ \t]*([,.!?:;])(?=\p{Script=Han}|\s|$)/gu, (_, word, punctuation) => word + '，。！？：；'[',.!?:;'.indexOf(punctuation)])
    ).join('');
  }).join('\n');
}
$('#typeset').addEventListener('click', () => {
  if (composing) return;
  const before = guide ? textNodes().map(node => node.data) : [];
  if (undoText !== null) {
    source.value = undoText;
    resetUndo();
    notify('已撤回排版');
  } else {
    const formatted = format(source.value);
    if (formatted === source.value) return notify('标点和空格已经整齐');
    undoText = source.value;
    source.value = formatted;
    $('#typeset span').textContent = '撤回排版';
    notify('已整理标点和空格');
  }
  selectionText = '';
  render(article);
  refresh();
  if (guide && undoText !== null) highlight(before);
});
function textNodes() {
  const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  return nodes;
}
// 排版只会加空格或把半角标点连同前导空白换成全角标点。高亮独立于正文。
function highlight(before) {
  const changes = [];
  const pairs = [];
  textNodes().forEach((node, i) => {
    const old = before[i];
    if (old === undefined || old === node.data || format(old) !== node.data) return;
    const next = element('p');
    for (let j = 0, k = 0; j < node.length; j++) {
      const char = node.data[j];
      if (char === old[k]) { next.append(char); k++; continue; }
      if (char !== ' ') { while (/[ \t]/.test(old[k])) k++; k++; }
      const range = document.createRange();
      range.setStart(node,j);
      range.setEnd(node,j+1);
      changes.push(range);
      next.append(element('mark',char));
    }
    pairs.push(element('del', old),next);
  });
  $('#comparison').replaceChildren(...pairs);
  $('#original').hidden = !pairs.length;
  if (CSS.highlights) CSS.highlights.set('corrections',new Highlight(...changes));
  else $('#comparison').hidden = false;
}
function refresh() {
  if (mode === 'wechat') render($('#preview'), platform === 'wechat');
  if (guide) {
    drawCard();
    bench.dispatchEvent(new Event('draftchange'));
  }
}
source.addEventListener('input', () => {
  resetUndo();
  render(article);
  refresh();
});

let scrollFrame, expected;
function syncScroll(from) {
  if (mode !== 'split') return;
  cancelAnimationFrame(scrollFrame);
  scrollFrame = requestAnimationFrame(() => {
    const to = from === article ? source : article;
    const range = from.scrollHeight - from.clientHeight;
    const other = to.scrollHeight - to.clientHeight;
    if (range <= 0 || other <= 0) return;
    const top = Math.max(0, Math.min(1, from.scrollTop / range)) * other;
    expected = { to, top };
    to.scrollTop = top;
  });
}
for (const pane of [article, source]) pane.addEventListener('scroll', () => {
  if (expected?.to === pane && Math.abs(expected.top - pane.scrollTop) <= 1) {
    expected = null;
    return;
  }
  syncScroll(pane);
});
window.addEventListener('resize', () => syncScroll(source));
function resizeSplit(value) {
  syncScroll(source);
  const ratio = Math.round(Math.max(28, Math.min(72, value)));
  bench.style.setProperty('--split', `${ratio}%`);
  divider.setAttribute('aria-valuenow', ratio);
}
divider.addEventListener('pointerdown', event => {
  if (event.button !== 0) return;
  divider.setPointerCapture(event.pointerId);
});
divider.addEventListener('pointermove', event => {
  if (!divider.hasPointerCapture(event.pointerId)) return;
  const left = article.getBoundingClientRect().left;
  resizeSplit((event.clientX - left) * 100 / (source.getBoundingClientRect().right - left));
});
divider.addEventListener('dblclick', () => resizeSplit(50));
divider.addEventListener('keydown', event => {
  const current = Number(divider.getAttribute('aria-valuenow'));
  const next = { ArrowLeft: current - 2, ArrowRight: current + 2, Home: 28, End: 72, Enter: 50 }[event.key];
  if (next !== undefined) { event.preventDefault(); resizeSplit(next); }
});

let selectionText = '', cardText = '';
const cardButton = $('.modes [data-mode=card]');
function rememberSelection() {
  if (!guide && mode === 'card') return;
  const selection = window.getSelection();
  if (mode === 'split' && document.activeElement === source) {
    selectionText = source.value.slice(source.selectionStart, source.selectionEnd).trim();
  } else if (selection && !selection.isCollapsed) {
    selectionText = article.contains(selection.anchorNode) && article.contains(selection.focusNode)
      ? selection.toString().trim() : '';
  } else if (article.contains(document.activeElement)) selectionText = '';
  if (guide && selectionText) {
    cardText = selectionText.replace(/\s+/g, ' ');
    drawCard();
  }
}
document.addEventListener('selectionchange', rememberSelection);
source.addEventListener('select', rememberSelection);
cardButton.addEventListener('pointerdown', rememberSelection);
document.addEventListener('pointerdown', event => {
  if (!cardButton.contains(event.target)) selectionText = '';
});
const canvas = $('canvas');
function drawCard() {
  const style = getComputedStyle(root);
  const color = name => style.getPropertyValue(`--ui-${name}`).trim();
  const ctx = canvas.getContext('2d');
  ctx.setTransform(2, 0, 0, 2, 0, 0);
  ctx.fillStyle = color('bg');
  ctx.fillRect(0, 0, 360, 300);
  ctx.fillStyle = color('accent');
  if (guide) {
    // 三层淡墨山脊随纸张换色，只占用署名右侧的留白。
    ctx.save();
    for (const [index,points] of [
      [[126,300],[161,274],[197,268],[225,253],[248,248],[278,226],[315,240],[360,218]],
      [[151,300],[201,285],[235,266],[263,273],[295,252],[328,236],[360,253]],
      [[193,300],[224,289],[240,292],[271,281],[283,269],[304,264],[319,271],[360,246]],
    ].entries()) {
      ctx.globalAlpha = .062 + index * .032;
      ctx.beginPath();
      for (let n = 1; n < points.length; n++) {
        const [left,y0] = points[n-1], [right,y1] = points[n];
        for (let x=left; x<=right; x++) ctx.lineTo(x,y0+(y1-y0)*(x-left)/(right-left)+Math.sin(x*.35+index)*1.3+Math.sin(x*1.7)*.45);
      }
      ctx.lineTo(360,300);
      ctx.fill();
    }
    ctx.globalAlpha = .33;
    ctx.beginPath(); ctx.arc(238,228,8,0,Math.PI*2);ctx.fill();
    ctx.restore();
  }
  ctx.fillRect(297, 0, 20, 46);
  ctx.font = 'bold 62px Georgia';
  ctx.fillText('“', 32, 77);
  ctx.font = `600 21px ${style.getPropertyValue('--font-editor')}`;
  ctx.fillStyle = color('heading');
  const first = article.querySelector('p')?.textContent.trim();
  const excerpt = cardText || (guide ? first : '') || article.querySelector('blockquote')?.textContent || first || article.textContent.trim();
  if (guide) {
    $('#save').disabled = !excerpt;
    $('#example').textContent = cardText ? '换用首段' : '换用引句';
    $('#card-info').textContent = cardText ? '已取选中文字' : first ? '跟随第一段正文' : excerpt ? '首段为空，已取引句或余文' : '先写一句话';
  }
  if (!excerpt && guide) ctx.fillText('写一句话，或选一段文字',36,110);
  let visible = '', truncated = false;
  let line = '';
  let y = 110;
  for (const char of excerpt) {
    if (ctx.measureText(line + char).width > 288) {
      if (y >= 215) {
        while (line && ctx.measureText(line + '…').width > 288) line = [...line].slice(0, -1).join('');
        line += '…';
        truncated = true;
        break;
      }
      visible += line;
      ctx.fillText(line, 36, y);
      line = '';
      y += 35;
    }
    line += char;
  }
  ctx.fillText(line, 36, y);
  ctx.fillStyle = color('accent');
  ctx.fillRect(36, 241, 34, 2);
  ctx.font = `14px ${style.getPropertyValue('--font-ui')}`;
  ctx.fillText(article.querySelector('h2')?.textContent || 'Blue Editor', 36, 272, 285);
  canvas.setAttribute('aria-label', `金句卡片：${visible + line}`);
  if (truncated && guide) $('#card-info').textContent = '句子较长，只取前四行';
  else if (truncated) showNote('quote', '句子较长，图片只保留前四行。');
}
document.addEventListener('skinchange', () => { if (guide || mode === 'card') drawCard(); });
$('#save').addEventListener('click', () => {
  canvas.toBlob(blob => {
    if (!blob) return notify('未能生成图片，请重试');
    const link = element('a');
    link.href = URL.createObjectURL(blob);
    link.download = 'Blue Editor 金句.png';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  }, 'image/png');
});
function changeMode(next) {
  cancelAnimationFrame(scrollFrame);
  expected = null;
  if (composing) return;
  if (guide) {
    if (next === 'card') rememberSelection();
    if (next === 'wechat') platform = 'wechat';
    toggleOutline(false);
  } else hideNote();
  if (!guide && next === 'card' && mode !== 'card') {
    rememberSelection();
    cardText = selectionText.replace(/\s+/g, ' ');
  } else if (!guide && next !== 'card') cardText = '';
  selectionText = '';
  mode = next;
  bench.dataset.mode = mode;
  $('#hint').textContent = mode === 'card' && cardText ? '已取你选中的句子' : hints[mode];
  for (const button of $$('.modes button')) button.setAttribute('aria-pressed', button.dataset.mode === mode);
  article.onscroll = null;
  render(article);
  if (guide) {
    drawCard();
    if (mode === 'wechat') publish(platform);
    else if (mode === 'daily' && article.scrollTop > 0) article.scrollTop = 0;
    bench.dispatchEvent(new Event('viewchange'));
    return;
  }
  if (mode === 'wechat') {
    render($('#preview'), true);
    showNote('wechat', '外链会放到文末。复制到知乎和掘金请用桌面版。');
  }
  if (mode === 'card') {
    showNote('quote', cardText ? '已用选中的文字制卡。' : '已摘取文中的引句或首段。');
    drawCard();
  }
}
for (const button of $$('.modes button')) button.addEventListener('click', () => changeMode(button.dataset.mode));
bench.addEventListener('keydown', event => {
  if (event.key === 'Escape' && mode === 'immersive') changeMode('daily');
  if (event.key === 'F11') {
    event.preventDefault();
    changeMode(mode === 'immersive' ? 'daily' : 'immersive');
  }
});
function publish(id) {
  platform = id;
  const preview = $('#preview');
  render(preview, id === 'wechat');
  for (const button of $$('[data-publish]')) button.setAttribute('aria-pressed', button.dataset.publish === id);
  $('#platform-note').textContent = id === 'wechat' ? '点上标看文末网址。普通网络图片保留，相对链接只留文字。' : '原链接可以直接打开，不生成脚注。';
  for (const pane of [article,preview]) {
    const target = pane.querySelector('a,sup button');
    if (target) pane.scrollTop += target.getBoundingClientRect().top - pane.getBoundingClientRect().top - 110;
  }
}
if (guide) {
  for (const button of $$('[data-publish]')) button.onclick = () => publish(button.dataset.publish);
  $('#original').onclick = () => { $('#comparison').hidden = !$('#comparison').hidden; };
  changeMode('daily');
  return { changeMode, draft, reveal, toggleOutline,
    quote(text) { cardText = text; drawCard(); },
    replace(value) {
      if (composing) return;
      source.value = value;
      source.dispatchEvent(new Event('input'));
    },
  };
}
const note = $('#try-note');
function hideNote() {
  note.hidden = true;
  $('#try-skins').hidden = true;
}
function showNote(scene, message) {
  note.hidden = false;
  $('#try-note span').textContent = message;
  $('#try-note a').href = `./guide/#task-${scene}`;
  $('#example').hidden = scene !== 'quote' || mode === 'card';
  $('#footnotes').hidden = scene !== 'wechat' || !$('#preview ol');
  $('#try-skins').hidden = scene !== 'themes';
}
$('#example').addEventListener('click', () => {
  window.getSelection()?.removeAllRanges();
  selectionText = '';
  changeMode('card');
});
$('#footnotes').addEventListener('click', () => {
  $('#preview').scrollTop = $('#preview').scrollHeight;
});
const scenarios = {
  'cn-fix': ['daily', '点「一键排版」，看看手记里的数字和标点。再点一次可撤回。', '#typeset', 'h3'],
  split: ['split', '在右侧改源码，左侧同步预览。拖中线调宽，双击恢复等宽。', '#divider'],
  themes: ['daily', '选一种皮肤，看看纸张和字色怎么变。', '#try-skins button'],
  wechat: ['wechat', '外链会放到文末。复制到知乎和掘金请用桌面版。', '#footnotes'],
  quote: ['daily', '选中一句话，点「金句」。也可以直接试试文中的引句。', '#example', 'blockquote'],
};
function applyTryHash() {
  const scene = /^#try=(cn-fix|split|themes|wechat|quote)$/.exec(location.hash)?.[1];
  if (!scene) return hideNote();
  const [next, message, control, anchor] = scenarios[scene];
  changeMode(next);
  showNote(scene, message);
  requestAnimationFrame(() => {
    if (location.hash !== `#try=${scene}` || note.hidden) return;
    const target = anchor && article.querySelector(anchor);
    if (target) article.scrollTop = target.offsetTop - 24;
    bench.scrollIntoView();
    $(control).focus({ preventScroll: true });
  });
}
toggleOutline(!mobile.matches);
changeMode('daily');
applyTryHash();
window.addEventListener('hashchange', applyTryHash);
}
