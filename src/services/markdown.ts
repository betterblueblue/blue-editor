// 高保真 Markdown ↔ TipTap/ProseMirror 双向转换层（毫秒级解析与序列化）

import MarkdownIt from 'markdown-it';
import katex from 'katex';
import type { JSONContent } from '@tiptap/core';
import { isAllowedImage, sanitizeSafeHtml } from './htmlSanitizer';
export { isAllowedImage };

const mdHtmlParser = new MarkdownIt({
  html: true,
  linkify: false,
  breaks: false,
});

// 只还原空格和中文等字符的编码，保留原有百分号转义和域名规范化结果。
const normalizeLink = mdHtmlParser.normalizeLink;
mdHtmlParser.normalizeLink = url => {
  const normalized = normalizeLink(url);
  if (url === normalized || (!url.startsWith('//') && !url.includes(' '))) return normalized;
  const encoded = url.replace(/ |[^\x00-\x9f\ud800-\udfff]/gu, ch => encodeURIComponent(ch));
  return encoded === normalized ? url : normalized;
};

interface RenderEnv {
  rawHtmlBlocks: string[];
  mathToNodes: boolean;
  forEditor: boolean;
}

function escapeAttr(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** UTF-8 安全的 base64 编码，保证换行、引号、尖括号在 HTML 属性里 100% 无损 */
export function encodeRawHtml(raw: string): string {
  const bytes = new TextEncoder().encode(raw);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

export function decodeRawHtmlB64(value: string): string {
  try {
    const bin = atob(value);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return '';
  }
}

function rawBlockMarker(raw: string): string {
  return `<div data-type="raw-html-block" data-raw-b64="${encodeRawHtml(raw)}"></div>`;
}

// 块级 HTML 走 raw 块；行内 HTML 除 <br> 外一律安全转义，避免吞字与 XSS
mdHtmlParser.renderer.rules.html_block = (tokens, idx, _options, env) => {
  const raw = tokens[idx].content || '';
  if (!raw.trim()) return '';
  const list = (env as RenderEnv | undefined)?.rawHtmlBlocks;
  if (list) list.push(raw);
  return rawBlockMarker(raw);
};

const BR_TAG = /^<br\s*\/?>$/i;

mdHtmlParser.renderer.rules.html_inline = (tokens, idx) => {
  const raw = tokens[idx].content || '';
  if (BR_TAG.test(raw.trim())) return '<br>';
  return mdHtmlParser.utils.escapeHtml(raw);
};

// 由分词器识别公式。代码、HTML 块和链接目标由各自的规则直接读取。
mdHtmlParser.inline.ruler.before('escape', 'math_inline', (state, silent) => {
  if (!state.env.mathToNodes || state.src[state.pos] !== '$') return false;
  const { src, pos, posMax } = state;
  let end = pos + 1;
  for (; end < posMax && src[end] !== '$'; end++) {
    if (src[end] === '\n') return false;
    if (src[end] === '\\' && /[\\$`[\]]/.test(src[end + 1])) {
      end++;
      continue;
    }
    // 试读链接文字时，解析范围还包括后面的地址和标题。
    if (src.startsWith('](', end)) return false;
    if (src[end] === '`' || src[end] === '[' || src[end] === '<') {
      // 试读完整的代码或链接，保留公式中的普通方括号和不等式。
      state.pos = end;
      state.md.inline.skipToken(state);
      const next = state.pos;
      state.pos = pos;
      let markerEnd = end + 1;
      if (src[end] === '`') {
        while (markerEnd < posMax && src[markerEnd] === '`') markerEnd++;
      }
      if (next > markerEnd && (src[end] !== '<' || /[:@]/.test(src.slice(end, next)))) return false;
      end = markerEnd - 1;
    }
  }
  if (end >= posMax || end === pos + 1) return false;
  const latex = src.slice(pos + 1, end);
  if (/^\s|\s$/.test(latex)) return false;
  if (!silent) state.push('math_inline', 'span', 0).content = `$${latex}$`;
  state.pos = end + 1;
  return true;
});
mdHtmlParser.renderer.rules.math_inline = (tokens, i) =>
  `<span data-type="math-inline" data-latex="${escapeAttr(tokens[i].content.slice(1, -1))}"></span>`;

mdHtmlParser.block.ruler.before('fence', 'math_block', (state, start, end, silent) => {
  const from = state.bMarks[start] + state.tShift[start];
  if (!state.env.mathToNodes || state.sCount[start] - state.blkIndent >= 4 || !state.src.startsWith('$$', from)) return false;
  const first = state.src.slice(from, state.eMarks[start]).trimEnd();
  let last = start;
  let latex = first.match(/^\$\$([^$]+)\$\$$/)?.[1];
  if (first === '$$') {
    for (last++; last < end; last++) {
      const pos = state.bMarks[last] + state.tShift[last];
      if (pos < state.eMarks[last] && state.sCount[last] < state.blkIndent) return false;
      if (state.sCount[last] - state.blkIndent < 4 && state.src.slice(pos, state.eMarks[last]).trimEnd() === '$$') break;
    }
    if (last === end) return false;
    // 引用和列表只调整各行的起点，原始字符串里仍有前缀。
    latex = state.getLines(start + 1, last, state.sCount[start], false);
  }
  if (latex === undefined) return false;
  if (silent) return true;
  const token = state.push('math_block', 'div', 0);
  token.content = latex.trim();
  state.line = last + 1;
  token.map = [start, state.line];
  return true;
}, { alt: ['paragraph'] });
mdHtmlParser.renderer.rules.math_block = (tokens, i) =>
  `<div data-type="math-block" data-latex="${escapeAttr(tokens[i].content)}"></div>`;

// 图片描述保留转义后的符号和带美元符号的公式原文。
const renderImage = mdHtmlParser.renderer.rules.image!;
mdHtmlParser.renderer.rules.image = (tokens, i, options, env, renderer) => {
  for (const child of tokens[i].children ?? []) {
    if (child.type === 'text_special' || child.type === 'math_inline') child.type = 'text';
  }
  // markdown-it 会把 Windows 盘符后的反斜线编码为 %5C。
  const src = tokens[i].attrGet('src') ?? '';
  const path = /^[a-z]:%5c/i.test(src) ? src.replace(/%5c/gi, '/') : src;
  if (!isAllowedImage(path)) return mdHtmlParser.utils.escapeHtml(tokens[i].content);
  if (path !== src) tokens[i].attrSet('src', path);
  return renderImage(tokens, i, options, env, renderer);
};

mdHtmlParser.renderer.rules.split_marker = (tokens, i) => `<!--${tokens[i].content}-->`;

// TipTap drops text nodes that hold only a line break when it loads HTML, so a soft
// break between two inline elements is written as a space. A soft break before a hard
// break stays as it is, so no trailing space is added.
mdHtmlParser.renderer.rules.softbreak = (tokens, i, _options, env) => {
  const next = tokens[i + 1];
  const beforeBreak = next?.type === 'hardbreak' || (next?.type === 'html_inline' && BR_TAG.test(next.content.trim()));
  return (env as RenderEnv | undefined)?.forEditor && !beforeBreak ? ' ' : '\n';
};

function restoreCodeSlots(text: string, codeSlots: string[]): string {
  return text.replace(/@@BLUE_CODE_(\d+)@@/g, (_m, idx) => codeSlots[Number(idx)] ?? '');
}

function backtickFence(text: string, minLen: number): string {
  let maxRun = 0;
  for (const m of text.matchAll(/`+/g)) {
    if (m[0].length > maxRun) maxRun = m[0].length;
  }
  return '`'.repeat(Math.max(minLen, maxRun + 1));
}

/**
 * Markdown 公共渲染管线：提取 raw HTML 块，再用带 html:true 的 markdown-it 解析
 * 数学公式是否转成自定义节点由 mathToNodes 控制，纯净预览保持一致的历史行为
 */
function renderMarkdownCore(markdown: string, mathToNodes: boolean, track = false, forEditor = false): string {
  let pre = markdown.replace(/\r\n/g, '\n');
  // 每次替换只扫描一次原串。临时空行归到块首，块后的换行接回原文末行。
  let lines = track ? pre.split('\n').map((_, i) => i) : [];
  function replace(pattern: RegExp, render: (text: string, group?: string) => string, restore = false) {
    if (!track) {
      pre = pre.replace(pattern, render);
      return;
    }
    let cursor = 0, row = 0;
    const next = [0];
    function advance(end: number, copy: boolean) {
      while (cursor < end) {
        if (pre[cursor++] !== '\n') continue;
        row++;
        if (copy) next.push(lines[row]);
      }
    }
    const result = pre.replace(pattern, (text, ...args) => {
      const start = args[args.length - 2];
      advance(start, true);
      const line = lines[row];
      const out = render(text, args[0]);
      advance(start + text.length, false);
      let delta = 0;
      for (const ch of out) if (ch === '\n') next.push(restore ? line + ++delta : line);
      if (!restore && out.endsWith('\n')) next[next.length - 1] = lines[row];
      return out;
    });
    advance(pre.length, true);
    lines = next;
    pre = result;
  }

  // 1. 提取代码，避免把代码里的 details 和空锚点识别为 HTML 块。
  const codeSlots: string[] = [];
  const stashCode = (m: string) => {
    codeSlots.push(m);
    return `@@BLUE_CODE_${codeSlots.length - 1}@@`;
  };

  replace(/(^|\n)(`{3,}|~{3,})[^\n]*\n[\s\S]*?\n\2(?=\n|$)/g, stashCode);
  replace(/`+[^`\n]+`+/g, stashCode);

  // 2. 步骤 A：代码保护之后，提取成对块级 <details> 与独立空锚点
  const rawHtmlBlocks: string[] = [];
  const stashRaw = (m: string) => {
    rawHtmlBlocks.push(restoreCodeSlots(m, codeSlots));
    return `\n\n@@BLUE_HTML_BLOCK_${rawHtmlBlocks.length - 1}@@\n\n`;
  };
  replace(/<details\b[^>]*>[\s\S]*?<\/details>/gi, stashRaw);
  // 单独的 <a id="..."></a> 会被 markdown-it 当行内 HTML，这里升级成轻量 raw 块
  replace(/^[ \t]*<a\b[^>]*>\s*<\/a>[ \t]*$/gim, stashRaw);

  // 3. 还原受保护的代码，交给 markdown-it 解析。
  replace(/@@BLUE_CODE_(\d+)@@/g, (_m, idx) => codeSlots[Number(idx)] ?? '', true);
  const env: RenderEnv = { rawHtmlBlocks, mathToNodes, forEditor };
  let html: string;
  if (track) {
    const tokens = mdHtmlParser.parse(pre, env);
    // 注释跟在块外面，公式换节点、代码围栏和原始 HTML 都不会吞掉它。
    const marked = tokens.flatMap(token => {
      if (!token.map || token.level || token.hidden || !token.block || token.nesting < 0 || token.type === 'inline') return [token];
      const marker = Object.create(token);
      marker.content = `blue-line:${lines[token.map[0]]}`;
      marker.type = 'split_marker';
      return [marker, token];
    });
    html = mdHtmlParser.renderer.render(marked, mdHtmlParser.options, env);
  } else html = mdHtmlParser.render(pre, env);

  // 4. 还原 details 和空锚点占位符。
  html = html.replace(/<p>\s*@@BLUE_HTML_BLOCK_(\d+)@@\s*<\/p>/g, (_m, idx) => {
    return rawBlockMarker(rawHtmlBlocks[Number(idx)] || '');
  });
  html = html.replace(/@@BLUE_HTML_BLOCK_(\d+)@@/g, (_m, idx) => {
    return rawBlockMarker(rawHtmlBlocks[Number(idx)] || '');
  });

  return html;
}

/**
 * 将 Markdown 转为 TipTap 可直接挂载的语义 HTML
 * 支持：GFM 表格、任务列表、行内/块级数学公式、Callout 提示框、语言代码块、安全 raw HTML 块
 */
export function markdownToEditorHtml(markdown: string): string {
  const html = renderMarkdownCore(markdown, true, false, true);

  // DOM 后处理：识别任务列表与 GitHub/Obsidian 风格 Callout
  const tpl = document.createElement('template');
  tpl.innerHTML = html;

  // 图片是块节点；单图外再套段落会在每次重载时多出一个空段。
  tpl.content.querySelectorAll('p > img:only-child').forEach(img => {
    if (img.parentElement?.childNodes.length === 1) img.parentElement.replaceWith(img);
  });

  // 松散列表的正文包在段落里，前面可能有换行。只认本项开头的标记。
  const firstContent = (el: Element) => [...el.childNodes].find(node =>
    node.nodeType !== Node.TEXT_NODE || node.nodeValue?.trim()
  );
  tpl.content.querySelectorAll('ul').forEach((ul) => {
    const items = [...ul.children].filter(c => c.tagName === 'LI').map(li => {
      const first = firstContent(li);
      const text = first?.nodeName === 'P' ? firstContent(first as Element) : first;
      const marker = text?.nodeValue?.match(/^\s*\[([ xX])\]\s+/);
      return { li, text, marker };
    });
    if (!items.length || items.some(item => !item.marker)) return;
    ul.setAttribute('data-type', 'taskList');
    items.forEach(({ li, text, marker }) => {
      li.setAttribute('data-type', 'taskItem');
      li.setAttribute('data-checked', String(marker[1].toLowerCase() === 'x'));
      text.nodeValue = text.nodeValue.slice(marker[0].length);
    });
  });

  // 升级 Callout：> [!NOTE|TIP|WARNING|IMPORTANT]
  tpl.content.querySelectorAll('blockquote').forEach((bq) => {
    const firstP = bq.firstElementChild;
    if (!firstP || firstP.tagName !== 'P') return;
    const raw = firstP.innerHTML;
    const m = raw.match(/^\[!(NOTE|TIP|WARNING|IMPORTANT)\](?:<br\s*\/?>|\s*\n|\s*)/i);
    if (!m) return;
    const kind = m[1].toLowerCase();
    firstP.innerHTML = raw.slice(m[0].length);
    if (!firstP.innerHTML.trim() && bq.children.length > 1) {
      firstP.remove();
    }
    const callout = document.createElement('div');
    callout.setAttribute('data-type', 'callout');
    callout.setAttribute('data-kind', kind);
    callout.innerHTML = bq.innerHTML;
    bq.replaceWith(callout);
  });

  return tpl.innerHTML;
}

// ---------- ProseMirror JSON → 标准 Markdown ----------

function markdownDestination(value: unknown): string {
  const url = String(value ?? '');
  const escaped = url.replace(/[\\<>]|&(?=(?:#\d+|#x[\da-f]+|[a-z]+);)/gi, '\\$&');
  if (/\s/.test(url)) return `<${escaped}>`;
  // 配对的括号原样保留，解析器无法读完整个地址时才补转义。
  if (/[()]/.test(escaped) && mdHtmlParser.helpers.parseLinkDestination(escaped, 0, escaped.length).pos !== escaped.length) {
    return escaped.replace(/[()]/g, '\\$&');
  }
  return escaped;
}

function markdownTitle(value: unknown): string {
  const title = String(value ?? '');
  if (!title) return '';
  const escaped = title.replace(/[\\"]|&(?=(?:#\d+|#x[\da-f]+|[a-z]+);)/gi, '\\$&');
  return ` "${escaped}"`;
}

function imageMarkdown(n: JSONContent): string {
  const alt = String(n.attrs?.alt ?? '').replace(/[\\[\]]/g, '\\$&');
  return `![${alt}](${markdownDestination(n.attrs?.src)}${markdownTitle(n.attrs?.title)})`;
}

// 同段的两个字面定界符可能隔着加粗或换行。整段判断一次，跳过代码和公式内容。
function inlineSyntax(nodes: JSONContent[]) {
  const pieces = nodes.map(n => {
    // 前文的字面美元符号可能与公式开头配对。
    if (n.type === 'mathInline') return '$ ';
    if (n.type !== 'text' || n.marks?.some(m => m.type === 'code')) return ' ';
    return String(n.text ?? '');
  });
  const context = pieces.join('');
  // 加粗等标记会改变美元符号两侧的空白，判断公式时也要算上它们。
  const mathContext = pieces.map((text, i) => nodes[i].marks?.length ? `*${text}*` : text).join('');
  // 代码和地址中的美元符号只影响字面价格的转义。
  const protectedDollar = nodes.some(n => n.marks?.some(mark =>
    (mark.type === 'code' && String(n.text ?? '').includes('$')) ||
    (mark.type === 'link' && (String(mark.attrs?.href ?? '').includes('$') || String(mark.attrs?.title ?? '').includes('$')))
  ));
  const marks = new Set(nodes.flatMap(n => n.marks?.map(m => m.type) ?? []));
  const underscore = context.search(/(?<![\p{L}\p{N}_])_+(?![_\s])/u);
  return {
    stars: marks.has('bold') || marks.has('italic') || /\*(?=\S)[^*]+(?<!\s)\*/.test(context),
    underscores: underscore >= 0 && /(?<!\s)_(?![\p{L}\p{N}])/u.test(context.slice(underscore + 1)),
    strike: marks.has('strike') || /~~(?=\S).+?(?<!\s)~~/.test(context),
    ticks: marks.has('code') || /`[^`]+`/.test(context),
    math: protectedDollar || /\$(?!\s)[^$\n]+(?<!\s)\$/.test(mathContext),
    brackets: /\](?:\(|\[|:)/.test(context),
  };
}

// 只转义正文，格式标记由调用方在转义后添加。
function escapeBodyText(text: string, lineStart: boolean, syntax: ReturnType<typeof inlineSyntax>): string {
  if (!text) return '';
  text = text.replace(/\\(?=[!-/:-@[-`{-~]|$)/g, '\\\\');
  if (syntax.stars) text = text.replace(/(?<!\s)\*|\*(?!\s)/g, '\\*');
  if (syntax.underscores) text = text.replace(/(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, '\\_');
  if (syntax.strike) text = text.replace(/~(?=~)|(?<=~)~/g, '\\~');
  if (syntax.ticks) text = text.replace(/`/g, '\\`');
  if (syntax.math) text = text.replace(/\$/g, '\\$&');
  if (syntax.brackets) text = text.replace(/[\[\]]/g, '\\$&');
  text = text.replace(/<(?=\/?[a-z][^>]*>|!--)|&(?=(?:#\d+|#x[\da-f]+|[a-z]+);)/gi, '\\$&');
  if (lineStart) {
    text = text.replace(/^( {0,3})(?=#{1,6}(?:\s|$)|>|[-*+](?:\s|$)|(?:-\s*){3,}$|(?:\*\s*){3,}$|(?:_\s*){3,}$|`{3}|~{3}|=+\s*$)/, '$1\\');
    text = text.replace(/^( {0,3}\d{1,9})([.)])(?=\s|$)/, '$1\\$2');
  }
  return text;
}

function serializeInline(nodes?: JSONContent[], inCell = false, blockStart = true): string {
  if (!nodes || !nodes.length) return '';
  const syntax = inlineSyntax(nodes);
  // 相邻文字和公式共用外层标记。链接始终放在最外面，内部格式可独立变化。
  type Wrapper = { open: string; close: string };
  const active: Wrapper[] = [];
  let result = '';
  function updateMarks(next: Wrapper[]) {
    let same = 0;
    while (same < active.length && same < next.length &&
      active[same].open === next[same].open && active[same].close === next[same].close) same++;
    while (active.length > same) result += active.pop()!.close;
    for (const mark of next.slice(same)) {
      if (mark.open === '[' && result.endsWith('!')) result = `${result.slice(0, -1)}\\!`;
      result += mark.open;
      active.push(mark);
    }
  }
  for (const [index, n] of nodes.entries()) {
    const marks = n.marks ?? [];
    const wrappers: Wrapper[] = [];
    for (const mark of marks) {
      const delimiter = mark.type === 'bold' ? '**' : mark.type === 'italic' ? '*' : mark.type === 'strike' ? '~~' : '';
      if (delimiter) wrappers.unshift({ open: delimiter, close: delimiter });
    }
    const link = marks.find(m => m.type === 'link');
    if (link) {
      const href = markdownDestination(link.attrs?.href);
      wrappers.unshift({ open: '[', close: `](${href}${markdownTitle(link.attrs?.title)})` });
    }
    updateMarks(wrappers);
    if (n.type === 'hardBreak') result += inCell ? '<br>' : '  \n';
    else if (n.type === 'mathInline') result += `$${String(n.attrs?.latex ?? '')}$`;
    else if (n.type === 'image') result += imageMarkdown(n);
    else if (n.type !== 'text') result += serializeInline(n.content, inCell);
    else {
      let text = String(n.text ?? '');
      if (marks.some(m => m.type === 'code')) {
        const fence = backtickFence(text, 1);
        const pad = /^`|`$/.test(text) ? ' ' : '';
        text = `${fence}${pad}${text}${pad}${fence}`;
      } else {
        const lineStart = !inCell && !marks.length && (index === 0 ? blockStart : nodes[index - 1].type === 'hardBreak');
        text = escapeBodyText(text, lineStart, syntax);
        if (!syntax.brackets && link) text = text.replace(/[\[\]]/g, '\\$&');
      }
      result += text;
    }
  }
  updateMarks([]);
  return result;
}

function serializeTable(node: JSONContent): string {
  const rows = node.content || [];
  if (!rows.length) return '';
  const matrix = rows.map((row) =>
    (row.content || []).map((cell) => {
      const inner = (cell.content || [])
        .map((child, index, children) => {
          if (child.type === 'image') return imageMarkdown(child);
          const separator = index && children[index - 1].type === 'paragraph' ? '<br>' : '';
          return separator + serializeInline(child.content, true);
        })
        .join('')
        .replace(/\r\n?|\n/g, '<br>')
        .replace(/\|/g, '\\|')
        .trim();
      return inner;
    })
  );
  const colCount = Math.max(1, ...matrix.map((r) => r.length));
  const padRow = (r: string[]) => {
    const out = r.slice();
    while (out.length < colCount) out.push('');
    return `| ${out.join(' | ')} |`;
  };
  const header = padRow(matrix[0] || []);
  const divider = `| ${Array(colCount).fill('---').join(' | ')} |`;
  const body = matrix.slice(1).map(padRow);
  return [header, divider, ...body].join('\n');
}

function serializeBlocks(nodes?: JSONContent[], indent = '', blockLines?: BlockLine[]): string {
  if (!nodes || !nodes.length) return '';
  const parts: string[] = [];

  let line = 0;
  for (const [index, n] of nodes.entries()) {
    const before = parts.length;
    switch (n.type) {
      case 'heading': {
        const lv = Math.min(6, Math.max(1, Number(n.attrs?.level || 1)));
        parts.push(`${'#'.repeat(lv)} ${serializeInline(n.content, false, false)}`);
        break;
      }
      case 'paragraph': {
        parts.push(serializeInline(n.content));
        break;
      }
      case 'codeBlock': {
        const lang = String(n.attrs?.language ?? '');
        const raw = (n.content || []).map((c) => String(c.text ?? '')).join('');
        const fence = backtickFence(raw, 3);
        const body = raw.endsWith('\n') ? raw.slice(0, -1) : raw;
        parts.push(`${fence}${lang}\n${body}\n${fence}`);
        break;
      }
      case 'mathBlock': {
        parts.push(`$$\n${String(n.attrs?.latex ?? '')}\n$$`);
        break;
      }
      case 'horizontalRule': {
        parts.push('---');
        break;
      }
      case 'image': {
        parts.push(imageMarkdown(n));
        break;
      }
      case 'blockquote': {
        const inner = serializeBlocks(n.content, '').split('\n');
        parts.push(inner.map((line) => (line ? `> ${line}` : '>')).join('\n'));
        break;
      }
      case 'callout': {
        const kind = String(n.attrs?.kind || 'note').toUpperCase();
        const inner = serializeBlocks(n.content, '').split('\n');
        parts.push([`> [!${kind}]`, ...inner.map((line) => (line ? `> ${line}` : '>'))].join('\n'));
        break;
      }
      case 'bulletList': {
        const items = (n.content || []).map((li) => serializeListItem(li, '- ', indent));
        parts.push(items.join('\n'));
        break;
      }
      case 'orderedList': {
        const start = Number(n.attrs?.start ?? 1);
        const items = (n.content || []).map((li, idx) => serializeListItem(li, `${start + idx}. `, indent));
        parts.push(items.join('\n'));
        break;
      }
      case 'taskList': {
        const items = (n.content || []).map((li) => {
          const mark = li.attrs?.checked ? '- [x] ' : '- [ ] ';
          return serializeListItem(li, mark, indent);
        });
        parts.push(items.join('\n'));
        break;
      }
      case 'table': {
        parts.push(serializeTable(n));
        break;
      }
      case 'rawHtmlBlock': {
        // 原始 HTML 块原样回写，保证打开再保存不丢任何一个字符
        parts.push(String(n.attrs?.raw ?? '').trimEnd());
        break;
      }
      default: {
        if (n.content) parts.push(serializeBlocks(n.content, indent));
      }
    }
    if (blockLines && parts.length > before) {
      const part = parts[before];
      if (part.trim()) blockLines.push({ index, line });
      line += 2 + (part.match(/\n/g)?.length ?? 0);
    }
  }

  return parts.join('\n\n');
}

function serializeListItem(li: JSONContent, prefix: string, indent: string): string {
  const children = li.content || [];
  if (!children.length) return `${indent}${prefix}`;
  // 复选框属于正文，任务项和普通无序项的列表标记都是「- 」。
  const continuation = indent + ' '.repeat(prefix.startsWith('- ') ? 2 : prefix.length);
  const lines: string[] = [];
  children.forEach((child, idx) => {
    // 非 1 起始的列表不能直接打断段落，紧跟段落的 --- 会把它变成标题。
    if (children[idx - 1]?.type === 'paragraph' && (child.type === 'horizontalRule' ||
      (child.type === 'orderedList' && Number(child.attrs?.start ?? 1) !== 1))) lines.push('');
    if (child.type === 'paragraph') {
      if (idx > 0) lines.push('');
      const text = serializeInline(child.content, false, idx !== 0 || li.type !== 'taskItem');
      lines.push((idx === 0 ? indent + prefix : continuation) + text.replace(/\n/g, `\n${continuation}`));
    } else if (child.type === 'bulletList' || child.type === 'orderedList' || child.type === 'taskList') {
      lines.push(serializeBlocks([child], continuation));
    } else {
      const sub = serializeBlocks([child], '')
        .split('\n')
        .map((l) => l ? continuation + l : '')
        .join('\n');
      lines.push(idx === 0 ? `${indent}${prefix}\n${sub}` : sub);
    }
  });
  return lines.join('\n');
}

export function editorJsonToMarkdown(doc: JSONContent): string {
  const text = serializeBlocks(doc.content || []);
  return text ? `${text}\n` : '';
}

export interface BlockLine { index: number; line: number }
export interface PreviewAnchor { element: Element; line: number }

export function serializeWithLines(doc: JSONContent) {
  const blockLines: BlockLine[] = [];
  const text = serializeBlocks(doc.content, '', blockLines);
  return { markdown: text ? `${text}\n` : '', blockLines };
}

function takeAnchors(fragment: DocumentFragment): PreviewAnchor[] {
  const anchors: PreviewAnchor[] = [];
  for (const node of [...fragment.childNodes]) {
    if (node.nodeType !== Node.COMMENT_NODE || !node.nodeValue?.startsWith('blue-line:')) continue;
    const element = (node as Comment).nextElementSibling;
    if (element) anchors.push({ element, line: Number(node.nodeValue.slice(10)) });
    node.remove();
  }
  return anchors;
}

export function matchSourceBlocks(markdown: string, doc: JSONContent): BlockLine[] {
  const tpl = document.createElement('template');
  tpl.innerHTML = renderMarkdownCore(markdown, true, true);
  const types: Record<string, string> = { P: 'paragraph', PRE: 'codeBlock', UL: 'bulletList', OL: 'orderedList', BLOCKQUOTE: 'blockquote', TABLE: 'table', HR: 'horizontalRule' };
  const key = (type: string, text: string) => {
    const normalized = text.replace(/\s+/g, '');
    return type && (normalized || type === 'horizontalRule') ? `${type}:${normalized}` : '';
  };
  const blocks = takeAnchors(tpl.content).map(({ element, line }) => {
    const tag = element.tagName;
    let type = /^H[1-6]$/.test(tag) ? 'heading' : types[tag];
    let text = element.textContent || '';
    if (element.matches('[data-type="raw-html-block"]')) {
      type = 'rawHtmlBlock';
      text = decodeRawHtmlB64(element.getAttribute('data-raw-b64') || '');
    } else if (element.matches('[data-type="math-block"]')) {
      type = 'mathBlock';
      text = element.getAttribute('data-latex') || '';
    }
    return { line, id: element.querySelector('img') ? '' : key(type, text) };
  });
  const content = (node: JSONContent): string => node.text ?? node.content?.map(content).join('') ?? '';
  const keys = (doc.content || []).map(n => key(n.type, n.attrs?.raw ?? n.attrs?.latex ?? content(n)));
  // 两边都只出现一次才允许匹配；遇到图片拆段时，在附近重新找下一块。
  function unique(ids: string[]) {
    const seen = new Map<string, number>();
    ids.forEach((id, i) => seen.set(id, seen.has(id) ? -1 : i));
    return seen;
  }
  const source = unique(blocks.map(b => b.id));
  const target = unique(keys);
  const result: BlockLine[] = [];
  let previous = -1, shift = 0;
  blocks.forEach(({ id, line }, i) => {
    const index = target.get(id) ?? -1;
    if (!id || source.get(id) !== i || index <= previous || Math.abs(index - i - shift) > 12) return;
    result.push({ index, line });
    previous = index;
    shift = index - i;
  });
  return result;
}

/** 把 raw HTML 渲染成安全预览：details 内部正文先按 Markdown 渲染，再整体过白名单 */
export function renderRawHtmlPreview(
  rawHtml: string,
  resolveImgSrc?: (src: string) => string
): string {
  const raw = String(rawHtml || '');
  const trimmed = raw.trim();
  const details = trimmed.match(/^<details\b([^>]*)>([\s\S]*)<\/details>$/i);
  if (details) {
    const attrs = details[1];
    const inner = details[2];
    const summaryMatch = inner.match(/<summary\b[^>]*>([\s\S]*?)<\/summary>/i);
    const summary = summaryMatch ? summaryMatch[1] : '详情';
    const bodyMarkdown = summaryMatch ? inner.replace(summaryMatch[0], '') : inner;
    const bodyHtml = bodyMarkdown.trim()
      ? markdownToCleanHtml(bodyMarkdown, { resolveImgSrc })
      : '';
    const cleaned = sanitizeSafeHtml(
      `<details${attrs}><summary>${summary}</summary><div class="raw-details-body">${bodyHtml}</div></details>`,
      { resolveImgSrc }
    );
    // 消毒器会剔除 class，这里给自家生成的正文容器补回排版钩子
    const tpl = document.createElement('template');
    tpl.innerHTML = cleaned;
    const body = tpl.content.querySelector('details > div');
    if (body) body.className = 'raw-details-body';
    return tpl.innerHTML;
  }
  return sanitizeSafeHtml(raw, { resolveImgSrc });
}

/** 渲染纯净语义 HTML（供多平台发布/分屏预览/导出 HTML 共用） */
export function markdownToCleanHtml(
  markdown: string,
  opts: { resolveImgSrc?: (src: string) => string; renderMath?: boolean } = {}
): string {
  return cleanTemplate(markdown, opts).innerHTML;
}

export function renderSplitPreview(markdown: string, resolveImgSrc?: (src: string) => string) {
  const anchors: PreviewAnchor[] = [];
  const fragment = cleanTemplate(markdown, { renderMath: true }, anchors).content;
  fragment.querySelectorAll('img[src]').forEach(img => {
    const src = img.getAttribute('src')!;
    if (!isAllowedImage(src)) img.remove();
    else if (resolveImgSrc) img.setAttribute('src', resolveImgSrc(src));
  });
  return { fragment, anchors: anchors.filter(a => fragment.contains(a.element)) };
}

function cleanTemplate(markdown: string, opts: { resolveImgSrc?: (src: string) => string; renderMath?: boolean }, anchors?: PreviewAnchor[]) {
  const html = renderMarkdownCore(markdown, !!opts.renderMath, !!anchors);
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  const byElement = new Map<Element, PreviewAnchor>();
  if (anchors) for (const anchor of takeAnchors(tpl.content)) {
    anchors.push(anchor);
    byElement.set(anchor.element, anchor);
  }
  tpl.content.querySelectorAll('div[data-type="raw-html-block"]').forEach((el) => {
    const b64 = el.getAttribute('data-raw-b64');
    const raw = b64 ? decodeRawHtmlB64(b64) : el.getAttribute('data-raw') || '';
    const frag = document.createElement('template');
    frag.innerHTML = renderRawHtmlPreview(raw, opts.resolveImgSrc);
    const anchor = byElement.get(el);
    if (anchor) {
      const visible = [...frag.content.children].find(child => child.textContent?.trim() || child.matches('hr, img, details, table') || child.querySelector('img, hr'));
      if (visible) {
        anchor.element = visible;
        byElement.set(visible, anchor);
      }
    }
    el.replaceWith(frag.content);
  });
  if (opts.renderMath) {
    tpl.content.querySelectorAll<HTMLElement>('[data-latex]').forEach((el) => {
      const displayMode = el.dataset.type === 'math-block';
      el.innerHTML = katex.renderToString(el.dataset.latex || '', {
        displayMode, throwOnError: false, trust: false, maxSize: 100,
      });
    });
    tpl.content.querySelectorAll('table').forEach((table) => {
      const wrap = document.createElement('div');
      wrap.className = 'table-scroll';
      wrap.tabIndex = 0;
      wrap.setAttribute('role', 'region');
      wrap.setAttribute('aria-label', '表格');
      table.replaceWith(wrap);
      wrap.append(table);
      const anchor = byElement.get(table);
      if (anchor) anchor.element = wrap;
    });
  }
  return tpl;
}
