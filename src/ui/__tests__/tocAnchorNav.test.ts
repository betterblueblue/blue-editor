import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { createBlueEditor } from '../../editor/createEditor';

const cleanups: (() => void)[] = [];
afterEach(() => {
  cleanups.splice(0).reverse().forEach(fn => fn());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
  document.body.replaceChildren();
});

async function bootMain(markdown: string) {
  vi.resetModules();
  const html = new DOMParser().parseFromString(readFileSync('index.html', 'utf8'), 'text/html');
  document.body.replaceChildren(...html.body.cloneNode(true).childNodes);
  document.querySelectorAll('dialog').forEach(dialog => {
    dialog.showModal = () => { (dialog as HTMLDialogElement).open = true; };
    dialog.close = () => {
      (dialog as HTMLDialogElement).open = false;
      dialog.dispatchEvent(new Event('close'));
    };
  });
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('requestAnimationFrame', () => 0);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  const originalScroll = HTMLElement.prototype.scrollIntoView;
  const scrollSpy = vi.fn();
  HTMLElement.prototype.scrollIntoView = scrollSpy;

  const { bridge } = await import('../../services/bridge');
  vi.spyOn(bridge, 'settingsGet').mockResolvedValue({ autoCheckUpdate: false, autoSave: false });
  vi.spyOn(bridge, 'settingsSet').mockResolvedValue(undefined);
  vi.spyOn(bridge, 'consumeStartupFiles').mockResolvedValue(['/docs/a.md']);
  vi.spyOn(bridge, 'draftList').mockResolvedValue([]);
  vi.spyOn(bridge, 'draftSave').mockResolvedValue(undefined);
  vi.spyOn(bridge, 'draftClear').mockResolvedValue(undefined);
  vi.spyOn(bridge, 'themesList').mockResolvedValue([]);
  vi.spyOn(bridge, 'readTextFile').mockResolvedValue({
    path: '/docs/a.md', name: 'a.md', content: markdown, eol: 'LF', encoding: 'utf8', fingerprint: 'a',
  });
  vi.spyOn(bridge, 'writeTextFile').mockResolvedValue({ fingerprint: 'b', snapshotStatus: 'saved' });

  const cleanupListeners: (() => void)[] = [];
  for (const target of [window as EventTarget, document as EventTarget]) {
    const add = target.addEventListener.bind(target);
    vi.spyOn(target, 'addEventListener').mockImplementation((type, listener, options) => {
      cleanupListeners.push(() => target.removeEventListener(type, listener, options));
      add(type, listener, options);
    });
  }
  const win = window as unknown as {
    __blueV1?: {
      editor: ReturnType<typeof createBlueEditor>;
      handleOpenLink(href: string): Promise<void>;
    };
  };
  delete win.__blueV1;
  await import('../../main');
  await vi.waitFor(() => expect(win.__blueV1).toBeTruthy());
  const app = win.__blueV1!;
  app.editor.editor.view.setProps({ handleScrollToSelection: () => true });
  const cleanup = () => {
    app.editor.destroy();
    delete win.__blueV1;
    cleanupListeners.reverse().forEach(fn => fn());
    HTMLElement.prototype.scrollIntoView = originalScroll;
    document.body.replaceChildren();
  };
  cleanups.push(cleanup);
  return { app, scrollSpy, cleanup };
}

const MD = '# 开头\n\n[TOC]\n\n## 小结\n\n甲\n\n## 小结\n\n乙\n';

describe('目录锚点与重名标题跳转', () => {
  it('正文 #小结-1 精准命中第二个同名标题并带短暂高亮，目录条目复用同一跳转高亮', async () => {
    const { app } = await bootMain(MD);
    const host = app.editor;
    const headings = host.getHeadings();
    expect(headings.map(h => h.text)).toEqual(['开头', '小结', '小结']);
    const view = host.editor.view;

    await app.handleOpenLink('#小结-1');
    expect(host.editor.state.selection.from).toBe(headings[2].pos + 1);
    const flashes = [...view.dom.querySelectorAll<HTMLElement>('.jump-flash')];
    expect(flashes.map(el => el.textContent)).toEqual(['小结']);
    expect(flashes[0].nextElementSibling?.textContent).toBe('乙');

    const links = [...view.dom.querySelectorAll<HTMLButtonElement>('.md-toc-block .md-toc-link')];
    expect(links.map(el => el.textContent)).toEqual(['开头', '小结', '小结']);
    const click = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    links[1].dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(host.editor.state.selection.from).toBe(headings[1].pos + 1);
    const firstFlash = view.dom.querySelector<HTMLElement>('.jump-flash');
    expect(firstFlash?.textContent).toBe('小结');
    expect(firstFlash?.nextElementSibling?.textContent).toBe('甲');

    const secondClick = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    links[2].dispatchEvent(secondClick);
    expect(secondClick.defaultPrevented).toBe(true);
    expect(host.editor.state.selection.from).toBe(headings[2].pos + 1);
    const secondFlash = view.dom.querySelector<HTMLElement>('.jump-flash');
    expect(secondFlash?.textContent).toBe('小结');
    expect(secondFlash?.nextElementSibling?.textContent).toBe('乙');
  });

  it('源码分屏预览点击目录里的 #小结-1 精准滚到第二个标题并定位源码行', async () => {
    const { app, scrollSpy } = await bootMain(MD);
    document.getElementById('btn-source')!.click();
    document.getElementById('btn-split')!.click();
    const preview = document.getElementById('split-preview')!;
    expect(preview.classList.contains('hidden')).toBe(false);
    const navLink = preview.querySelector<HTMLAnchorElement>('nav.md-toc a.md-toc-link[href="#小结-1"]');
    expect(navLink).not.toBeNull();
    expect(navLink!.getAttribute('href')).toBe('#小结-1');

    const scrolled: Element[] = [];
    scrollSpy.mockClear();
    scrollSpy.mockImplementation(function (this: Element) { scrolled.push(this); });
    const source = document.getElementById('source-editor') as HTMLTextAreaElement;
    const first = source.value.indexOf('## 小结');
    const second = source.value.indexOf('## 小结', first + 1);
    expect(second).toBeGreaterThan(first);
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    navLink!.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(source.selectionStart).toBe(second);
    expect(source.selectionEnd).toBe(second);
    expect(scrolled.some(el => el.tagName === 'H2' && el.textContent === '小结'
      && el.nextElementSibling?.textContent === '乙')).toBe(true);
    void app;
  });

  it('同块手写标题在富文本目录和大纲分别高亮，源码分屏分别跳到偏移 7 和 18', async () => {
    const md = '[TOC]\n\n<h2>甲</h2>\n<h2>乙</h2>\n\n# 丙';
    const { app, scrollSpy } = await bootMain(md);
    const dom = app.editor.editor.view.dom;
    expect(app.editor.getHeadings().map(h => h.htmlHeadingIndex)).toEqual([0, 1, undefined]);
    const headings = dom.querySelectorAll('.raw-html-block-preview h2');
    document.querySelector<HTMLElement>('.stab[data-pane="outline"]')!.click();
    for (const links of [dom.querySelectorAll<HTMLElement>('.md-toc-link'), document.querySelectorAll<HTMLElement>('#outline-list li')]) {
      for (const i of [0, 1]) {
        scrollSpy.mockClear();
        links[i].click();
        expect(scrollSpy.mock.contexts).toContain(headings[i]);
        expect([...dom.querySelectorAll('.jump-flash')]).toEqual([headings[i]]);
      }
    }
    document.getElementById('btn-source')!.click();
    document.getElementById('btn-split')!.click();
    const preview = document.getElementById('split-preview')!;
    const source = document.getElementById('source-editor') as HTMLTextAreaElement;
    const links = preview.querySelectorAll<HTMLAnchorElement>('nav.md-toc a');
    for (const i of [0, 1]) {
      links[i].click();
      expect(source.selectionStart).toBe([7, 18][i]);
    }
  });

  it('随文锚点只显示文字，点击 #intro 时富文本和源码分屏都跳到标题', async () => {
    const md = '[TOC]\n\n随文 <a id="intro"></a> 仅作说明\n\n# Intro';
    const { app, scrollSpy } = await bootMain(md);
    await app.handleOpenLink('#intro');
    expect(app.editor.editor.state.selection.from).toBe(app.editor.getHeadings()[0].pos + 1);
    document.getElementById('btn-source')!.click();
    document.getElementById('btn-split')!.click();
    const preview = document.getElementById('split-preview')!;
    const source = document.getElementById('source-editor') as HTMLTextAreaElement;
    preview.querySelector<HTMLAnchorElement>('nav.md-toc a[href="#intro"]')!.click();
    expect([source.selectionStart, source.selectionEnd]).toEqual([35, 35]);
    expect(scrollSpy.mock.contexts).toContain(preview.querySelector('h1#intro'));
  });

  it('手写标题和两个同名标题在富文本、目录和源码分屏按同一顺序定位', async () => {
    const md = '[TOC]\n\n<h2 id="intro">手写</h2>\n\n# Intro\n\n第一\n\n# Intro\n\n第二';
    const { app, scrollSpy } = await bootMain(md);
    const host = app.editor;
    const headings = host.getHeadings();
    expect(headings.map(h => [h.text, h.existingId])).toEqual([['手写', 'intro'], ['Intro', undefined], ['Intro', undefined]]);
    const dom = host.editor.view.dom;
    const buttons = [...dom.querySelectorAll<HTMLButtonElement>('.md-toc-link')];
    expect(buttons.map(b => b.textContent)).toEqual(['手写', 'Intro', 'Intro']);
    buttons[0].click();
    expect(host.editor.state.selection.from).toBe(headings[0].pos);
    expect(host.editor.state.doc.nodeAt(headings[0].pos)?.type.name).toBe('rawHtmlBlock');
    await app.handleOpenLink('#intro');
    expect(scrollSpy.mock.contexts).toContain(dom.querySelector('h2#intro'));
    for (const i of [1, 2]) {
      await app.handleOpenLink(`#intro-${i}`);
      expect(host.editor.state.selection.from).toBe(headings[i].pos + 1);
      expect(dom.querySelector('.jump-flash')?.nextElementSibling?.textContent).toBe(i === 1 ? '第一' : '第二');
    }
    document.getElementById('btn-source')!.click();
    document.getElementById('btn-split')!.click();
    const preview = document.getElementById('split-preview')!;
    const source = document.getElementById('source-editor') as HTMLTextAreaElement;
    const links = [...preview.querySelectorAll<HTMLAnchorElement>('nav.md-toc a')];
    expect(links.map(link => link.hash)).toEqual(['#intro', '#intro-1', '#intro-2']);
    const positions = [md.indexOf('<h2'), md.indexOf('# Intro'), md.lastIndexOf('# Intro')];
    links.forEach((link, i) => {
      link.click();
      expect(source.selectionStart).toBe(positions[i]);
    });
  });

  it.each(['id', 'name'])('富文本和源码分屏都优先命中手写 a[%s]，光标落在偏移 7', async attr => {
    const md = `[TOC]\n\n<a ${attr}="intro"></a>\n\n# Intro` + (attr === 'id' ? '\n\n第一\n\n# Intro\n\n第二' : '');
    const { app, scrollSpy } = await bootMain(md);
    const selector = `a[${attr}="intro"]`;
    const target = app.editor.editor.view.dom.querySelector(selector);
    expect(target).not.toBeNull();
    await app.handleOpenLink('#intro');
    expect(scrollSpy.mock.contexts).toContain(target);
    await app.handleOpenLink('#intro-1');
    expect(app.editor.editor.state.selection.from).toBe(app.editor.getHeadings()[0].pos + 1);
    document.getElementById('btn-source')!.click();
    document.getElementById('btn-split')!.click();
    const preview = document.getElementById('split-preview')!;
    const source = document.getElementById('source-editor') as HTMLTextAreaElement;
    const link = preview.querySelector<HTMLAnchorElement>('nav.md-toc a')!;
    expect(link.hash).toBe('#intro-1');
    link.click();
    expect(source.selectionStart).toBe(md.indexOf('# Intro'));
    scrollSpy.mockClear();
    const anchor = preview.querySelector(selector);
    expect(anchor).not.toBeNull();
    await app.handleOpenLink('#intro');
    expect(scrollSpy.mock.contexts).toContain(anchor);
    expect([source.selectionStart, source.selectionEnd]).toEqual([7, 7]);
  });

  it('富文本手写锚点优先命中，重复标题按避让编号精准跳转', async () => {
    const { app, scrollSpy } = await bootMain('[TOC]\n\n<a id="intro"></a>\n\n# Intro\n\n第一\n\n# Intro\n\n第二');
    const host = app.editor;
    const headings = host.getHeadings();
    expect(headings.map(h => h.text)).toEqual(['Intro', 'Intro']);
    const view = host.editor.view;
    expect(view.dom.querySelector('a#intro')).not.toBeNull();

    const scrolled: Element[] = [];
    scrollSpy.mockClear();
    scrollSpy.mockImplementation(function (this: Element) { scrolled.push(this); });
    await app.handleOpenLink('#intro');
    expect(scrolled.some(el => el.id === 'intro')).toBe(true);

    await app.handleOpenLink('#intro-1');
    expect(host.editor.state.selection.from).toBe(headings[0].pos + 1);
    let flash = view.dom.querySelector<HTMLElement>('.jump-flash');
    expect(flash?.textContent).toBe('Intro');
    expect(flash?.nextElementSibling?.textContent).toBe('第一');

    await app.handleOpenLink('#intro-2');
    expect(host.editor.state.selection.from).toBe(headings[1].pos + 1);
    flash = view.dom.querySelector<HTMLElement>('.jump-flash');
    expect(flash?.textContent).toBe('Intro');
    expect(flash?.nextElementSibling?.textContent).toBe('第二');
  });

  it('源码分屏点击目录 #intro-1 / #intro-2 精准定位对应标题的源码位置', async () => {
    const { app, scrollSpy } = await bootMain('[TOC]\n\n<a id="intro"></a>\n\n# Intro\n\n第一\n\n# Intro\n\n第二');
    document.getElementById('btn-source')!.click();
    document.getElementById('btn-split')!.click();
    const preview = document.getElementById('split-preview')!;
    const links = [...preview.querySelectorAll<HTMLAnchorElement>('nav.md-toc a.md-toc-link')];
    expect(links.map(a => [a.getAttribute('href'), a.textContent])).toEqual([
      ['#intro-1', 'Intro'], ['#intro-2', 'Intro'],
    ]);

    const scrolled: Element[] = [];
    scrollSpy.mockClear();
    scrollSpy.mockImplementation(function (this: Element) { scrolled.push(this); });
    const source = document.getElementById('source-editor') as HTMLTextAreaElement;
    const first = source.value.indexOf('# Intro');
    const second = source.value.indexOf('# Intro', first + 1);
    expect(second).toBeGreaterThan(first);

    const click = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    links[0].dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(source.selectionStart).toBe(first);
    expect(source.selectionEnd).toBe(first);
    expect(scrolled.some(el => el.tagName === 'H1' && el.textContent === 'Intro'
      && el.nextElementSibling?.textContent === '第一')).toBe(true);

    scrolled.length = 0;
    const secondClick = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    links[1].dispatchEvent(secondClick);
    expect(secondClick.defaultPrevented).toBe(true);
    expect(source.selectionStart).toBe(second);
    expect(source.selectionEnd).toBe(second);
    expect(scrolled.some(el => el.tagName === 'H1' && el.textContent === 'Intro'
      && el.nextElementSibling?.textContent === '第二')).toBe(true);
    void app;
  });

  it('源码大纲与富文本大纲一致：顶层标题口径相同，不收录 YAML 标题和引用内标题', async () => {
    const { app } = await bootMain('---\ntitle: 示例\n---\n\n# 顶层\n\n> ## 引用内标题\n\n正文');
    const host = app.editor;
    expect(host.getHeadings().map(h => [h.level, h.text])).toEqual([[1, '顶层']]);
    document.querySelector<HTMLElement>('.stab[data-pane="outline"]')!.click();
    const outlineText = () => [...document.querySelectorAll<HTMLElement>('#outline-list li')].map(li => li.textContent);
    expect(outlineText()).toEqual(['顶层']);
    document.getElementById('btn-source')!.click();
    expect(outlineText()).toEqual(['顶层']);
  });
});
