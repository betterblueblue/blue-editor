// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createImmersivePeek, extractPeekTargets } from '../immersivePeek';
import { attachSplitResizer } from '../splitScroll';

const controllers: { destroy(): void }[] = [];
afterEach(() => {
  controllers.splice(0).forEach(c => c.destroy());
  document.body.replaceChildren();
  document.getSelection()?.removeAllRanges();
});
const key = (key: string, options?: KeyboardEventInit) => new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options });
const mouse = (type: string, clientX = 0) => new MouseEvent(type, { clientX, bubbles: true, cancelable: true });
const sample = '# 开头\n\n开头的文字。\n\n## 中间\n\n中间的文字。\n\n## 最后\n\n最后的文字。';

function setup(markdown = sample) {
  const container = document.createElement('main');
  const trigger = document.createElement('button');
  document.body.append(trigger, container);
  trigger.focus();
  const onJump = vi.fn();
  const peek = createImmersivePeek({ container, trigger, getMarkdown: () => markdown, getCurrentTargetIndex: () => 1, onJump });
  controllers.push(peek);
  return { container, trigger, peek, onJump };
}

describe('大纲目录', () => {
  it('标题保留真实行号、层级与编辑位置，识别下划线标题和重名标题', () => {
    const md = '前言\r\n====\r\n\r\n```\r\n# 代码\r\n```\r\n\r\n## **正文**\r\n## 正文';
    expect(extractPeekTargets(md, [{ text: '前言', level: 1, pos: 0 }, { text: '正文', level: 2, pos: 16 }, { text: '正文', level: 2, pos: 20 }])).toEqual([
      { kind: 'heading', index: 0, level: 1, sourceLine: 0, headingPos: 0, label: '前言' },
      { kind: 'heading', index: 1, level: 2, sourceLine: 7, headingPos: 16, label: '正文' },
      { kind: 'heading', index: 2, level: 2, sourceLine: 8, headingPos: 20, label: '正文' },
    ]);
    expect(extractPeekTargets(sample).map(t => t.label)).toEqual(['开头', '中间', '最后']);
  });
  it('YAML 文件头不当作二级标题，段落预览也跳过元数据', () => {
    const md = '---\ntitle: 示例\ntags: [a]\n---\n\n# 正文\n\n内容';
    expect(extractPeekTargets(md)).toEqual([
      { kind: 'heading', index: 0, level: 1, sourceLine: 5, label: '正文' },
    ]);
    const paragraphs = extractPeekTargets('---\ntitle: 示例\nfoo: bar\n---\n\n第一段。后面\n\n第二段。');
    expect(paragraphs.map(t => [t.kind, t.label, t.sourceLine])).toEqual([
      ['paragraph', '第一段。', 5], ['paragraph', '第二段。', 7],
    ]);
  });
  it('引用、列表等嵌套容器里的标题不混入大纲', () => {
    const md = '# 顶层\n\n> ## 引用内标题\n\n- ### 列表内标题\n\n正文';
    expect(extractPeekTargets(md).map(t => [t.label, t.level, t.sourceLine])).toEqual([['顶层', 1, 0]]);
  });
  it('只取真实段落首句，去除行内标记，合并软换行，按字符截短', () => {
    const md = `\n**下午**去[书店](a)。然后回家。\n\n---\n\n写下\n\`记录\`！第二句\n\n${'春'.repeat(31)}🌱萌芽`;
    expect(extractPeekTargets(md).map(t => [t.kind, t.label, t.sourceLine])).toEqual([
      ['paragraph', '下午去书店。', 1], ['paragraph', '写下 记录！', 5], ['paragraph', '春'.repeat(31) + '🌱…', 8],
    ]);
  });
  it('空白、单段、围栏代码和独立图片不凑导航', () => {
    for (const text of ['', '  ', '仅一段\n软换行', '~~~\n# 代码\n~~~\n\n正文\n\n![图](a)']) expect(extractPeekTargets(text)).toEqual([]);
  });
  it.each([
    ['[TOC]\n第一段\n\n第二段', '第一段', 1],
    ['第一段\n[TOC]\n\n第二段', '第一段 [TOC]', 0],
  ] as const)('⌘J 按正文分块保留目录旁的段落 %s', (md, first, line) => {
    expect(extractPeekTargets(md).map(t => [t.label, t.sourceLine])).toEqual([[first, line], ['第二段', 3]]);
    const { container, peek } = setup(md);
    expect(peek.handleKeyDown(key('j', { metaKey: true }))).toBe(true);
    expect([...container.querySelectorAll('button')].map(btn => btn.textContent)).toEqual([first, '第二段']);
  });
  it('无标题文档的段落预览跳过顶层 [TOC] 标记', () => {
    expect(extractPeekTargets('[TOC]\n\n第一段\n\n第二段')).toEqual([
      { kind: 'paragraph', index: 0, level: 0, sourceLine: 2, label: '第一段' },
      { kind: 'paragraph', index: 1, level: 0, sourceLine: 4, label: '第二段' },
    ]);
    const { container, peek } = setup('[TOC]\n\n第一段\n\n第二段');
    peek.openQuickMenu();
    expect(container.querySelector('.peek-title')?.textContent).toBe('段落跳转');
    expect([...container.querySelectorAll('button')].map(btn => btn.textContent)).toEqual(['第一段', '第二段']);
  });
  it('从当前章节开始，按层级缩进，上下选择后回车只跳一次', () => {
    const { container, trigger, peek, onJump } = setup();
    expect(peek.handleKeyDown(key('j', { ctrlKey: true }))).toBe(true);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(container.querySelector('.peek-title')?.textContent).toBe('大纲目录');
    const items = container.querySelectorAll('button');
    expect(items[1].style.paddingInlineStart).not.toBe(items[0].style.paddingInlineStart);
    expect(document.activeElement).toBe(items[1]);
    peek.handleKeyDown(key('ArrowDown'));
    expect(document.activeElement).toBe(items[2]);
    peek.handleKeyDown(key('ArrowUp'));
    peek.handleKeyDown(key('ArrowUp'));
    expect(items[1].getAttribute('aria-current')).toBe('true');
    peek.handleKeyDown(key('Enter'));
    expect(onJump).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sourceLine: 0 }));
    expect(peek.isQuickMenuOpen()).toBe(false);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });
  it('随手记点击段首原句跳转，关闭目录', () => {
    const { container, peek, onJump } = setup('第一段。后续\n\n第二段。');
    peek.openQuickMenu();
    expect(container.querySelector('.peek-title')?.textContent).toBe('段落跳转');
    const first = container.querySelector('button')!;
    expect(first.textContent).toBe('第一段。');
    first.click();
    expect(onJump).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'paragraph', sourceLine: 0 }));
    expect(peek.isQuickMenuOpen()).toBe(false);
  });
  it('单段显示空态，回车不会跳转，Esc 交还焦点', () => {
    const { container, trigger, peek, onJump } = setup('只有一段');
    peek.openQuickMenu();
    expect(container.querySelector('.peek-list')?.textContent).toBe('暂无章节标题');
    peek.handleKeyDown(key('ArrowDown'));
    peek.handleKeyDown(key('Enter'));
    expect(onJump).not.toHaveBeenCalled();
    peek.handleKeyDown(key('Escape'));
    expect(document.activeElement).toBe(trigger);
    expect(peek.isQuickMenuOpen()).toBe(false);
  });
  it('组字、组合键和长按不误触，点外部关闭，销毁后无法重新打开', () => {
    const { container, peek, onJump } = setup();
    const open = key('j', { metaKey: true });
    expect(peek.handleKeyDown(key('j', { ctrlKey: true, isComposing: true }))).toBe(false);
    expect(peek.handleKeyDown(key('J', { ctrlKey: true, shiftKey: true }))).toBe(false);
    expect(peek.isQuickMenuOpen()).toBe(false);
    peek.handleKeyDown(open);
    peek.handleKeyDown(key('j', { metaKey: true, repeat: true }));
    peek.handleKeyDown(key('Enter', { isComposing: true }));
    expect(peek.isQuickMenuOpen()).toBe(true);
    document.body.dispatchEvent(mouse('pointerdown'));
    expect(peek.isQuickMenuOpen()).toBe(false);
    expect(onJump).not.toHaveBeenCalled();
    peek.destroy();
    peek.toggleQuickMenu();
    expect(container.childElementCount).toBe(0);
    expect(peek.isQuickMenuOpen()).toBe(false);
  });
});

function split(initialRatio?: number) {
  const container = document.createElement('div'), resizer = document.createElement('div');
  document.body.append(container);
  container.append(resizer);
  container.getBoundingClientRect = () => new DOMRect(100, 0, 1000, 600);
  const onChange = vi.fn(), onCommit = vi.fn();
  const control = attachSplitResizer({ container, resizer, initialRatio, onChange, onCommit });
  controllers.push(control);
  return { container, resizer, onChange, onCommit, control };
}

describe('分屏手柄', () => {
  it('只在释放时提交，拖过左右边界分别限制在 28% 与 72%', () => {
    const { resizer, container, control, onChange, onCommit } = split();
    expect(resizer.getAttribute('aria-valuemin')).toBe('28');
    expect(resizer.getAttribute('aria-valuemax')).toBe('72');
    resizer.dispatchEvent(mouse('mousedown', 600));
    expect(document.body.classList.contains('is-resizing-split')).toBe(true);
    document.dispatchEvent(mouse('mousemove', 0));
    expect(onChange).toHaveBeenCalledWith(.28);
    expect(container.style.getPropertyValue('--split-left-ratio')).toBe('0.28');
    document.dispatchEvent(mouse('mousemove', 600));
    expect(control.getRatio()).toBe(.5);
    document.dispatchEvent(mouse('mousemove', 1200));
    expect(resizer.getAttribute('aria-valuenow')).toBe('72');
    expect(onCommit).not.toHaveBeenCalled();
    document.dispatchEvent(mouse('mouseup'));
    expect(document.body.classList.contains('is-resizing-split')).toBe(false);
    expect(onCommit).toHaveBeenCalledExactlyOnceWith(.72);
    resizer.dispatchEvent(mouse('dblclick'));
    expect(onCommit).toHaveBeenLastCalledWith(.5);
  });
  it('键盘微调，支持首尾和复位，销毁后不再响应', () => {
    const { resizer, control, onCommit } = split(.95);
    expect(control.getRatio()).toBe(.72);
    resizer.dispatchEvent(key('Enter'));
    resizer.dispatchEvent(key('ArrowLeft'));
    resizer.dispatchEvent(key('ArrowRight', { shiftKey: true }));
    for (const name of ['Home', 'End', ' ']) resizer.dispatchEvent(key(name));
    expect(onCommit.mock.calls.flat()).toEqual([.5, .48, .53, .28, .72, .5]);
    control.setRatio(.42);
    control.destroy();
    resizer.dispatchEvent(key('Home'));
    expect(control.getRatio()).toBe(.42);
  });
  it('指针不串手，取消拖动回到原比例，销毁不残留拖动态', () => {
    const { resizer, control, onCommit } = split();
    const pointer = (name: string, pointerId = 1) => new PointerEvent(name, { pointerId, bubbles: true, clientX: 420 });
    resizer.dispatchEvent(pointer('pointerdown'));
    window.dispatchEvent(pointer('pointermove', 2));
    expect(control.getRatio()).toBe(.5);
    window.dispatchEvent(pointer('pointermove'));
    expect(control.getRatio()).toBe(.32);
    window.dispatchEvent(pointer('pointercancel'));
    expect(control.getRatio()).toBe(.5);
    resizer.dispatchEvent(pointer('pointerdown'));
    control.destroy();
    expect(document.body.classList.contains('is-resizing-split')).toBe(false);
    expect(onCommit).not.toHaveBeenCalled();
  });
});

it('真实入口：版心预设与设置页同步，弹窗和查找优先，Esc 后可立即打开大纲目录', async () => {
  const html = new DOMParser().parseFromString(readFileSync('index.html', 'utf8'), 'text/html');
  document.body.replaceChildren(...html.body.childNodes);
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.stubGlobal('requestAnimationFrame', () => 0);
  localStorage.setItem('blue-editor-v1-settings', 'null');
  try {
    await import('../../main');
    await vi.waitFor(() => expect(document.querySelector('#btn-version')!.textContent).toMatch(/^v\d/));
    const stage = document.getElementById('editor-stage')!;
    const editor = document.querySelector<HTMLElement>('.ProseMirror')!;
    stage.getBoundingClientRect = () => new DOMRect(0, 0, 1920, 1080);
    editor.getBoundingClientRect = () => new DOMRect(0, 0, parseFloat(document.documentElement.style.getPropertyValue('--editor-max-width')), 1080);
    for (const [width, label] of [['680', '紧凑'], ['780', '适中'], ['1080', '宽敞']]) {
      const btn = document.querySelector<HTMLButtonElement>(`[data-width-preset="${width}"]`)!;
      btn.click();
      expect(btn.getAttribute('aria-pressed')).toBe('true');
      for (const prefix of ['pop', 'set']) {
        expect(document.querySelector<HTMLInputElement>(`#${prefix}-editor-width`)!.value).toBe(width);
        expect(document.querySelector(`#${prefix}-editor-width-val`)!.textContent).toBe(label);
      }
    }
    expect(stage.classList.contains('has-wings')).toBe(true);
    expect(stage.style.getPropertyValue('--wing-opening')).toBe('1128px');
    expect(localStorage.getItem('blue-editor-v1-settings')).toBe('null');
    expect(document.querySelector('#chapter-name')?.textContent).toBe('大纲目录');
    const open = () => document.activeElement!.dispatchEvent(key('j', { ctrlKey: true }));
    const menu = document.querySelector<HTMLElement>('.peek-menu')!;
    const input = document.querySelector<HTMLInputElement>('#find-input')!;
    const dialog = document.createElement('dialog');
    document.body.append(dialog);
    dialog.open = true;
    open();
    expect(menu.hidden).toBe(true);
    dialog.remove();
    open();
    expect(menu.hidden).toBe(false);
    document.activeElement!.dispatchEvent(key('f', { ctrlKey: true }));
    expect(document.activeElement).toBe(input);
    open();
    expect(menu.hidden).toBe(true);
    input.dispatchEvent(key('Escape'));
    expect(document.activeElement).toBe(editor);
    open();
    expect(menu.hidden).toBe(false);
    document.activeElement!.dispatchEvent(key('Escape'));
    expect(menu.hidden).toBe(true);
    // 模拟浏览器尚未移走隐藏输入框焦点的情况。
    input.focus();
    expect(document.activeElement).toBe(input);
    open();
    expect(menu.hidden).toBe(false);
  } finally {
    localStorage.removeItem('blue-editor-v1-settings');
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
