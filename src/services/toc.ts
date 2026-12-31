export interface TocHeadingItem {
  level: number;
  text: string;
  id: string;
  line?: number;
  pos?: number;
}

function decodeFragment(raw: string): string {
  try { return decodeURIComponent(raw); } catch { return raw; }
}

export function normalizeHeadingAnchor(raw: string): string {
  return decodeFragment(raw.trim().replace(/^#/, '')).normalize('NFC').trim().toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '');
}

export function allocateHeadingIds(
  items: Array<{ text: string; existingId?: string | null }>, reservedIds: Iterable<string> = [],
): string[] {
  // 先给手写锚点留位置，重复的手写值只保留第一次。
  const occupied = new Set<string>();
  for (const id of reservedIds) occupied.add(id.normalize('NFC').toLowerCase());
  const explicit = new Set<string>();
  const ids = items.map(({ existingId }) => {
    if (!existingId || /[\t\n\f\r ]/.test(existingId) || explicit.has(existingId)) return '';
    explicit.add(existingId);
    occupied.add(existingId.normalize('NFC').toLowerCase());
    return existingId;
  });
  const nextSuffix = new Map<string, number>();
  return items.map(({ text }, index) => {
    if (ids[index]) return ids[index];
    const base = normalizeHeadingAnchor(text) || 'heading';
    let id = base, suffix = nextSuffix.get(base) ?? 1;
    while (occupied.has(id)) id = `${base}-${suffix++}`;
    nextSuffix.set(base, suffix);
    occupied.add(id);
    return id;
  });
}

type AnchorHeading = { text: string; id?: string | null };

// 同一份 DOM 中可能有很多页内链接，标题只需索引一次。
function headingMatcher(items: AnchorHeading[]) {
  const exact = new Map<string, number>();
  const lower = new Map<string, number>();
  const generated = new Map<string, number>();
  const text = new Map<string, number>();
  const compact = new Map<string, number>();
  const ids = allocateHeadingIds(items.map(item => ({ text: item.text, existingId: item.id })));
  const remember = (map: Map<string, number>, key: string, i: number) => {
    if (key && !map.has(key)) map.set(key, i);
  };
  items.forEach((item, i) => {
    const id = item.id?.normalize('NFC') ?? '';
    remember(exact, id, i);
    remember(lower, id.toLowerCase(), i);
    remember(generated, ids[i].toLowerCase(), i);
    remember(text, item.text.normalize('NFC').trim().toLowerCase(), i);
    remember(compact, normalizeHeadingAnchor(item.text).replace(/-/g, ''), i);
  });
  // 导出时标题可能已换成手写 ID，仍接受按原文编号的旧链接。
  const aliases = new Map(allocateHeadingIds(items).map((id, i) => [id, i]));
  return (rawAnchor: string): number => {
    const raw = rawAnchor.trim().replace(/^#/, '').normalize('NFC');
    const decoded = decodeFragment(raw).normalize('NFC').trim();
    if (!decoded) return -1;
    const key = normalizeHeadingAnchor(rawAnchor);
    return exact.get(raw) ?? exact.get(decoded) ?? lower.get(raw.toLowerCase()) ?? lower.get(decoded.toLowerCase())
      ?? generated.get(key) ?? text.get(decoded.toLowerCase()) ?? aliases.get(key) ?? compact.get(key.replace(/-/g, '')) ?? -1;
  };
}

export function matchHeadingIndexByAnchor(items: AnchorHeading[], rawAnchor: string): number {
  return headingMatcher(items)(rawAnchor);
}

export function normalizeTocRaw(raw?: string | null): string {
  return typeof raw === 'string' && /^\[toc\]$/i.test(raw) ? raw : '[TOC]';
}

export function escapeHtmlText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function fragmentHref(id: string): string {
  // 手写 ID 中的百分号属于原文，避免浏览器把它当作转义序列再解码一次。
  return `#${id.replace(/%/g, '%25')}`;
}

export function buildTocHtml(
  headings: TocHeadingItem[],
  { linked = true, ariaLabel = '目录', title = '目录', sourceLine }: {
    linked?: boolean; ariaLabel?: string; title?: string; sourceLine?: number | null;
  } = {},
): string {
  if (!headings.length) return '';
  const minLevel = headings.reduce((min, h) => Math.min(min, h.level), Infinity);
  const line = Number.isInteger(sourceLine) ? ` data-source-line="${sourceLine}"` : '';
  const entries = headings.map(({ level, id, text }) => {
    const depth = Math.max(0, level - minLevel);
    const label = escapeHtmlText(text);
    const content = linked
      ? `<a class="md-toc-link" href="${escapeHtmlText(fragmentHref(id))}">${label}</a>`
      : `<span class="md-toc-text">${label}</span>`;
    return `<li class="md-toc-item" data-level="${Number(level)}" data-depth="${depth}">${content}</li>`;
  }).join('');
  return `<nav class="md-toc" data-type="toc" aria-label="${escapeHtmlText(ariaLabel)}"${line}>` +
    `<div class="md-toc-title">${escapeHtmlText(title)}</div><ul class="md-toc-list">${entries}</ul></nav>`;
}

const tocSelector = 'nav[data-type="toc"],div[data-type="toc"]';
const headingSelector = 'h1,h2,h3,h4,h5,h6';
const excludedAncestors = `blockquote,.callout-box,[data-type="callout"],li,table,pre,details,summary,${tocSelector}`;

function headingText(element: Element): string {
  if (element.closest(excludedAncestors)) return '';
  // 换行要隔开两侧的词，公式只取源码，避免重复读出 KaTeX 的两份排版结果。
  if (element.querySelector('br,[data-type="math-inline"]')) {
    element = element.cloneNode(true) as Element;
    element.querySelectorAll('br,[data-type="math-inline"]').forEach(node => {
      node.replaceWith(node.getAttribute('data-latex') ?? ' ');
    });
  }
  return (element.textContent ?? '').replace(/\s+/g, ' ').trim();
}

const anchorSelector = '[id],a[name]';

export function findDomAnchor(root: ParentNode, decoded: string): HTMLElement | null {
  const key = decoded.normalize('NFC').toLowerCase();
  let fallback: HTMLElement | null = null;
  for (const el of root.querySelectorAll<HTMLElement>(anchorSelector)) {
    if (el.closest('.raw-html-editor,.md-toc-block')) continue;
    for (const value of [el.id, el.matches('a') && el.getAttribute('name')]) {
      if (!value) continue;
      if (value === decoded) return el;
      if (value.normalize('NFC').toLowerCase() === key) fallback ??= el;
    }
  }
  return fallback;
}

// 顶层非空标题的 ID 由 allocateHeadingIds 单独处理，避免重复刷新时把自己的编号占掉。
export function collectNonHeadingDomIds(root: ParentNode): Set<string> {
  const ids = new Set<string>();
  for (const el of root.querySelectorAll(anchorSelector)) {
    if (el.id && !(el.matches(headingSelector) && headingText(el))) ids.add(el.id);
    const name = el.matches('a') && el.getAttribute('name');
    if (name && name.trim()) ids.add(name);
  }
  return ids;
}

export function collectNonHeadingHtmlIds(html: string): Set<string> {
  const template = document.createElement('template');
  template.innerHTML = html;
  return collectNonHeadingDomIds(template.content);
}

export function collectDomHeadingItems(root: ParentNode) {
  return [...root.querySelectorAll(headingSelector)].flatMap(element => {
    const text = headingText(element);
    return text ? [{ element, text, existingId: element.id }] : [];
  });
}

export function rawHtmlHeadingElement(block: Node | null, index: number): Element | undefined {
  const preview = block instanceof Element && block.querySelector('.raw-html-block-preview');
  return preview ? collectDomHeadingItems(preview)[index]?.element : undefined;
}

export function extractHeadingsFromHtmlFragment(html: string) {
  if (!/<h[1-6]\b/i.test(html) || html.startsWith('---')) return [];
  const template = document.createElement('template');
  template.innerHTML = html;
  return collectDomHeadingItems(template.content).map(({ element, text, existingId }) => ({
    level: Number(element.tagName.slice(1)), text, existingId,
  }));
}

export function assignDomHeadingIdsAndRewriteAnchors(
  root: ParentNode, { rewriteLinks = false, tocMode = 'keep' }: {
    rewriteLinks?: boolean; tocMode?: 'linked' | 'plain' | 'keep';
  } = {},
): TocHeadingItem[] {
  const existing = collectNonHeadingDomIds(root);
  const items = collectDomHeadingItems(root);
  const ids = allocateHeadingIds(items, existing);
  const headings = items.map(({ element, text }, i) => {
    const id = ids[i];
    if (element.id !== id) element.id = id;
    return { level: Number(element.tagName.slice(1)), text, id };
  });
  if (rewriteLinks && headings.length) {
    const generated = new Set(ids);
    const manual = new Map<string, string>();
    for (const id of existing) manual.set(id.normalize('NFC').toLowerCase(), id);
    let match: ReturnType<typeof headingMatcher> | undefined;
    for (const link of root.querySelectorAll('a[href^="#"]:not(.md-toc-link)')) {
      const href = link.getAttribute('href')!;
      const raw = href.slice(1);
      const decoded = decodeFragment(raw);
      if (!raw || existing.has(raw) || existing.has(decoded) || generated.has(raw)) continue;
      if (generated.has(decoded)) {
        link.setAttribute('href', fragmentHref(decoded));
        continue;
      }
      const explicit = manual.get(decoded.normalize('NFC').toLowerCase());
      if (explicit) {
        link.setAttribute('href', fragmentHref(explicit));
        continue;
      }
      match ??= headingMatcher(headings);
      const target = headings[match(href)];
      if (target) link.setAttribute('href', fragmentHref(target.id));
    }
  }
  if (tocMode !== 'keep') {
    for (const node of root.querySelectorAll(tocSelector)) {
      const line = node.getAttribute('data-source-line');
      const html = buildTocHtml(headings, { linked: tocMode === 'linked', sourceLine: line === null ? null : Number(line) });
      if (html) node.outerHTML = html;
      else node.remove();
    }
  }
  return headings;
}
