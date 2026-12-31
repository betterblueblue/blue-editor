import { extractMarkdownHeadings, extractTopLevelParagraphs } from '../services/markdown';

export interface PeekTarget {
  index: number;
  label: string;
  level: number;
  kind: 'heading' | 'paragraph';
  /** 与分屏预览一致，从第 0 行起算。 */
  sourceLine: number;
  headingPos?: number;
}

type Heading = { level: number; text: string; pos: number };
const clean = (text: string) => text.replace(/\s+/g, ' ').trim();

// 标题统一复用服务层解析（已处理 YAML 文件头、嵌套容器和转义），这里只补段落预览。
export function extractPeekTargets(markdown: string, headings?: Heading[]): PeekTarget[] {
  const markdownHeadings = extractMarkdownHeadings(markdown);
  if (markdownHeadings.length) {
    const chapters: PeekTarget[] = [];
    let headingIndex = 0;
    for (const heading of markdownHeadings) {
      const level = heading.level;
      const label = heading.text;
      const sourceLine = Math.max(0, (heading.line ?? 1) - 1);
      const target: PeekTarget = { index: chapters.length, label, level, kind: 'heading', sourceLine };
      const host = headings?.[headingIndex];
      if (host?.level === level && clean(host.text) === label) {
        target.headingPos = host.pos;
        headingIndex++;
      }
      chapters.push(target);
    }
    return chapters;
  }
  const paragraphs: PeekTarget[] = [];
  for (const { text: label, sourceLine } of extractTopLevelParagraphs(markdown)) {
    if (label && !/^\$\$[\s\S]*\$\$$/.test(label)) {
      const sentence = label.match(/^.*?(?:[。！？!?]+|\.(?=\s|$)|$)/u)![0];
      const chars = Array.from(sentence);
      paragraphs.push({ index: paragraphs.length, kind: 'paragraph', level: 0, sourceLine,
        label: chars.length > 32 ? chars.slice(0, 32).join('') + '…' : sentence });
    }
  }
  return paragraphs.length > 1 ? paragraphs : [];
}

export interface ImmersivePeekHostOptions {
  container: HTMLElement;
  trigger?: HTMLElement;
  getMarkdown(): string;
  getHeadings?(): Heading[];
  getCurrentTargetIndex?(targets: PeekTarget[]): number;
  onJump(target: PeekTarget): void;
}

export function createImmersivePeek(opts: ImmersivePeekHostOptions) {
  const { container, trigger } = opts;
  const doc = container.ownerDocument;
  const menu = doc.createElement('div');
  const title = doc.createElement('strong');
  const list = doc.createElement('div');
  menu.className = 'peek-menu';
  title.className = 'peek-title';
  list.className = 'peek-list';
  menu.hidden = true;
  menu.tabIndex = -1;
  menu.append(title, list);
  container.append(menu);
  let previous: HTMLElement | null = null;

  function closeQuickMenu(restore = true) {
    if (menu.hidden) return;
    menu.hidden = true;
    trigger?.setAttribute('aria-expanded', 'false');
    list.replaceChildren();
    if (restore && previous?.isConnected) previous.focus({ preventScroll: true });
    previous = null;
  }

  function focusItem(index: number) {
    const item = list.children[index] as HTMLElement | undefined;
    (item ?? menu).focus({ preventScroll: true });
    item?.scrollIntoView?.({ block: 'nearest' });
  }

  function openQuickMenu() {
    if (!menu.hidden || !menu.parentNode) return;
    const targets = extractPeekTargets(opts.getMarkdown(), opts.getHeadings?.());
    const current = opts.getCurrentTargetIndex?.(targets) ?? -1;
    previous = doc.activeElement as HTMLElement | null;
    title.textContent = targets[0]?.kind === 'heading' ? '大纲目录' : '段落跳转';
    menu.setAttribute('role', targets.length ? 'menu' : 'group');
    menu.setAttribute('aria-label', title.textContent);
    if (!targets.length) list.textContent = '暂无章节标题';
    for (const target of targets) {
      const item = doc.createElement('button');
      item.type = 'button';
      item.tabIndex = -1;
      item.className = 'peek-jump';
      item.setAttribute('role', 'menuitem');
      item.textContent = target.label;
      item.style.paddingInlineStart = `${9 + 14 * Math.max(0, target.level - 1)}px`;
      if (target.index === current) item.setAttribute('aria-current', 'true');
      item.onclick = () => {
        closeQuickMenu(false);
        opts.onJump(target);
      };
      list.append(item);
    }
    menu.hidden = false;
    trigger?.setAttribute('aria-expanded', 'true');
    focusItem(Math.max(0, current));
  }

  function toggleQuickMenu() {
    if (menu.hidden) openQuickMenu();
    else closeQuickMenu();
  }

  function handleKeyDown(e: KeyboardEvent): boolean {
    if (!menu.parentNode || e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.altKey) return false;
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'j') {
      if (!e.repeat) toggleQuickMenu();
    } else {
      if (menu.hidden || e.ctrlKey || e.metaKey || e.shiftKey) return false;
      const count = list.childElementCount;
      const index = Array.prototype.indexOf.call(list.children, doc.activeElement);
      switch (e.key) {
        case 'Escape': closeQuickMenu(); break;
        case 'Enter': (list.children[index] as HTMLButtonElement | undefined)?.click(); break;
        case 'Home': focusItem(0); break;
        case 'End': focusItem(count - 1); break;
        case 'ArrowUp': if (count) focusItem((index + count - 1) % count); break;
        case 'ArrowDown': if (count) focusItem((index + 1) % count); break;
        default: return false;
      }
    }
    e.preventDefault();
    e.stopPropagation();
    return true;
  }

  function outside(e: Event) {
    const node = e.target as Node;
    if (!menu.hidden && !menu.contains(node) && !trigger?.contains(node)) closeQuickMenu(false);
  }
  doc.addEventListener('pointerdown', outside, true);
  doc.addEventListener('focusin', outside, true);
  return {
    openQuickMenu, closeQuickMenu, toggleQuickMenu, handleKeyDown,
    isQuickMenuOpen: () => !menu.hidden,
    destroy() {
      doc.removeEventListener('pointerdown', outside, true);
      doc.removeEventListener('focusin', outside, true);
      closeQuickMenu();
      menu.remove();
    },
  };
}
