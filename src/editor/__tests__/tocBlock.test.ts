import { afterEach, describe, expect, it, vi } from 'vitest';
import { AllSelection, NodeSelection } from '@tiptap/pm/state';
import { undoDepth } from '@tiptap/pm/history';
import { createBlueEditor, type EditorHostOptions } from '../createEditor';
import { SlashMenuController } from '../slash';

const hosts: ReturnType<typeof createBlueEditor>[] = [];
afterEach(() => {
  hosts.splice(0).forEach(host => host.destroy());
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

function setup(markdown = '', options: Partial<EditorHostOptions> = {}) {
  const div = () => document.createElement('div');
  const slashMenuEl = div();
  const host = createBlueEditor({
    element: div(), scrollContainer: div(), slashMenuEl, tableBarEl: div(), bubbleBarEl: div(),
    getDocPath: () => '/docs/a.md', isTypewriter: () => false, isFocusMode: () => false,
    onChange: vi.fn(), onSelectionChange: vi.fn(), onOpenCard: vi.fn(), onOpenLink: vi.fn(), onToast: vi.fn(),
    ...options,
  });
  hosts.push(host);
  const { editor } = host;
  const view = editor.view;
  view.setProps({ handleScrollToSelection: () => true });
  vi.spyOn(view, 'coordsAtPos').mockReturnValue({ left: 0, right: 1, top: 0, bottom: 20 });
  host.setMarkdown(markdown);
  const press = (key: string, eventOptions: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...eventOptions });
    view.dom.dispatchEvent(event);
    return event;
  };
  const inputChar = (ch: string) => {
    const { from, to } = view.state.selection;
    const deflt = () => view.state.tr.insertText(ch, from, to).scrollIntoView();
    const handled = view.someProp('handleTextInput', fn => fn(view, from, to, ch, deflt));
    if (!handled) view.dispatch(deflt());
    return handled;
  };
  const type = (text: string) => {
    for (const ch of text) inputChar(ch);
  };
  const docWith = (content: unknown[]) => ({ type: 'doc', content });
  const tocPos = () => {
    let pos = -1;
    editor.state.doc.forEach((node, offset) => { if (node.type.name === 'toc') pos = offset; });
    return pos;
  };
  const selectToc = () => {
    const pos = tocPos();
    expect(pos).toBeGreaterThanOrEqual(0);
    view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, pos)));
    return pos;
  };
  return { host, editor, view, slashMenuEl, press, inputChar, type, docWith, tocPos, selectToc };
}

const tocCount = (editor: ReturnType<typeof setup>['editor']) => {
  let count = 0;
  editor.state.doc.descendants(node => { if (node.type.name === 'toc') count++; });
  return count;
};

describe('TocBlock 解析与渲染', () => {
  it('解析 div/nav 目录节点并按原文写回，渲染只读目录卡片与层级缩进', () => {
    const { host, editor, view } = setup('[toc]\n\n## 甲\n\n### 乙\n\n#### 丙');
    expect(editor.state.doc.firstChild?.type.name).toBe('toc');
    expect(editor.state.doc.firstChild?.attrs.raw).toBe('[toc]');
    expect(host.getMarkdown().startsWith('[toc]')).toBe(true);
    const block = view.dom.querySelector<HTMLElement>('.md-toc-block')!;
    expect(block.getAttribute('contenteditable')).toBe('false');
    expect(block.querySelector('.md-toc-header .md-toc-title')?.textContent).toBe('目录');
    expect([...block.querySelectorAll('.md-toc-item')].map(item =>
      [item.getAttribute('data-depth'), item.querySelector('.md-toc-link')?.textContent])).toEqual([
      ['0', '甲'], ['1', '乙'], ['2', '丙'],
    ]);
    expect(block.querySelector('.md-toc-delete')).not.toBeNull();
    expect(block.textContent).not.toMatch(/raw|attr|node/i);

    editor.commands.setContent('<nav data-type="toc" data-raw="[ToC]"><div class="md-toc-title">旧目录</div></nav><h2>甲</h2>');
    expect(editor.state.doc.firstChild?.type.name).toBe('toc');
    expect(editor.state.doc.firstChild?.attrs.raw).toBe('[ToC]');
    expect(host.getMarkdown().startsWith('[ToC]')).toBe(true);

    editor.commands.setContent('<div data-type="toc" data-raw="坏值"><h2>旧目录</h2></div><h2>甲</h2>');
    expect(editor.state.doc.firstChild?.attrs.raw).toBe('[TOC]');
    expect(host.getMarkdown().startsWith('[TOC]')).toBe(true);
  });

  it('只收录顶层标题，忽略引用、提示框、列表与表格里的嵌套标题', () => {
    const { editor, view } = setup('[TOC]\n\n# 顶层\n\n> ## 引文标题\n\n> [!TIP]\n> ### 提示框标题');
    expect([...view.dom.querySelectorAll('.md-toc-block .md-toc-link')].map(el => el.textContent)).toEqual(['顶层']);
    editor.commands.setContent({
      type: 'doc',
      content: [
        { type: 'toc' },
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: '顶层' }] },
        { type: 'bulletList', content: [{ type: 'listItem', content: [
          { type: 'heading', attrs: { level: 4 }, content: [{ type: 'text', text: '列表标题' }] },
        ] }] },
        { type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableHeader', content: [
          { type: 'heading', attrs: { level: 5 }, content: [{ type: 'text', text: '表格标题' }] },
        ] }] }] },
      ],
    });
    expect([...view.dom.querySelectorAll('.md-toc-block .md-toc-link')].map(el => el.textContent)).toEqual(['顶层']);
  });

  it('真实编辑器 getHeadings 与目录都只收录顶层标题，列表内标题不混入', () => {
    const { host, view } = setup('[TOC]\n\n- # 嵌套\n\n# 顶层');
    expect(host.getHeadings().map(h => h.text)).toEqual(['顶层']);
    expect([...view.dom.querySelectorAll('.md-toc-block .md-toc-link')].map(el => el.textContent))
      .toEqual(['顶层']);
  });

  it('纯公式标题和带公式标题保留公式源码，MathInline 节点视图同步 data 属性', () => {
    const { host, editor, view } = setup('[TOC]\n\n# $x$\n\n# 三 $a+b$ 次');
    expect(host.getHeadings().map(h => [h.level, h.text])).toEqual([[1, 'x'], [1, '三 a+b 次']]);
    expect([...view.dom.querySelectorAll('.md-toc-block .md-toc-link')].map(el => el.textContent))
      .toEqual(['x', '三 a+b 次']);
    const math = [...view.dom.querySelectorAll<HTMLElement>('.math-inline')];
    expect(math.map(el => [el.getAttribute('data-type'), el.getAttribute('data-latex')])).toEqual([
      ['math-inline', 'x'], ['math-inline', 'a+b'],
    ]);

    let firstPos = -1;
    let firstAttrs: Record<string, unknown> = {};
    editor.state.doc.descendants((node, pos) => {
      if (firstPos < 0 && node.type.name === 'mathInline') {
        firstPos = pos;
        firstAttrs = { ...node.attrs };
      }
    });
    view.dispatch(editor.state.tr.setNodeMarkup(firstPos, undefined, { ...firstAttrs, latex: 'x^2' }));
    const firstMath = view.dom.querySelector<HTMLElement>('.math-inline');
    expect(firstMath?.getAttribute('data-type')).toBe('math-inline');
    expect(firstMath?.getAttribute('data-latex')).toBe('x^2');
  });
});

describe('目录实时刷新与空态', () => {
  it('标题增删改后 220ms 防抖刷新 DOM，不派发文档事务、不进撤销栈、不触发内容变更', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const onChange = vi.fn();
    const { host, editor, view } = setup('[TOC]\n\n## 甲\n\n### 乙', { onChange });
    expect([...view.dom.querySelectorAll('.md-toc-link')].map(el => el.textContent)).toEqual(['甲', '乙']);

    const heading = host.getHeadings()[0];
    view.dispatch(editor.state.tr.insertText('改', heading.pos + 2));
    const changes: unknown[] = [];
    editor.on('transaction', ({ transaction }) => { if (transaction.docChanged) changes.push(transaction); });
    const depth = undoDepth(editor.state);
    onChange.mockClear();

    vi.advanceTimersByTime(219);
    expect([...view.dom.querySelectorAll('.md-toc-link')].map(el => el.textContent)).toEqual(['甲', '乙']);
    vi.advanceTimersByTime(1);
    expect([...view.dom.querySelectorAll('.md-toc-link')].map(el => el.textContent)).toEqual(['甲改', '乙']);
    expect(changes).toHaveLength(0);
    expect(undoDepth(editor.state)).toBe(depth);
    expect(onChange).not.toHaveBeenCalled();

    // 新增标题
    view.dispatch(editor.state.tr.insert(
      editor.state.doc.content.size,
      editor.schema.nodes.heading.create({ level: 2 }, editor.schema.text('丙')),
    ));
    vi.advanceTimersByTime(220);
    expect([...view.dom.querySelectorAll('.md-toc-link')].map(el => el.textContent)).toEqual(['甲改', '乙', '丙']);

    // 删除标题
    const target = host.getHeadings().find(h => h.text === '乙')!;
    view.dispatch(editor.state.tr.delete(target.pos, target.pos + editor.state.doc.nodeAt(target.pos)!.nodeSize));
    vi.advanceTimersByTime(220);
    expect([...view.dom.querySelectorAll('.md-toc-link')].map(el => el.textContent)).toEqual(['甲改', '丙']);
  });

  it('暂无标题时显示温和空态，添加标题后自动生成列表', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { editor, view } = setup('[TOC]\n\n正文');
    expect(view.dom.querySelector('.md-toc-empty')?.textContent).toBe('文档中暂无标题，添加标题后会自动生成目录');
    editor.commands.insertContentAt(editor.state.doc.content.size, {
      type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '新标题' }],
    });
    vi.advanceTimersByTime(220);
    expect(view.dom.querySelector('.md-toc-empty')).toBeNull();
    expect([...view.dom.querySelectorAll('.md-toc-link')].map(el => el.textContent)).toEqual(['新标题']);
  });

  it('切稿重建或销毁时清理防抖定时器，不残留回调', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
    const { host, editor, view } = setup('[TOC]\n\n## 甲');
    vi.advanceTimersByTime(20);
    expect(vi.getTimerCount()).toBe(0);
    view.dispatch(editor.state.tr.insertText('改', host.getHeadings()[0].pos + 2));
    expect(vi.getTimerCount()).toBe(1);
    host.setMarkdown('[TOC]\n\n## 新稿');
    vi.advanceTimersByTime(20);
    expect(vi.getTimerCount()).toBe(0);
    expect([...view.dom.querySelectorAll('.md-toc-link')].map(el => el.textContent)).toEqual(['新稿']);
    view.dispatch(editor.state.tr.insertText('改', host.getHeadings()[0].pos + 3));
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    host.destroy();
    hosts.length = 0;
    // 销毁后继续推进计时器，不应再触发目录刷新或抛错
    expect(() => vi.advanceTimersByTime(300)).not.toThrow();
  });
});

describe('目录交互', () => {
  it.each([['甲', '乙'], ['乙', '乙']])('防抖前点击旧目录，按标题文字和出现次数找到最新位置 %s、%s', (first, last) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const onJumpHeading = vi.fn();
    const { host, editor, view } = setup(`[TOC]\n\n# ${first}\n\n# ${last}`, { onJumpHeading });
    const links = () => [...view.dom.querySelectorAll<HTMLButtonElement>('.md-toc-link')];
    view.dispatch(editor.state.tr.insert(host.getHeadings()[0].pos,
      editor.schema.nodes.heading.create({ level: 1 }, editor.schema.text('丙'))));
    expect(links().map(a => a.textContent)).toEqual([first, last]);
    links()[1].click();
    expect(onJumpHeading).toHaveBeenCalledExactlyOnceWith(host.getHeadings()[2].pos);
    expect(links().map(a => a.textContent)).toEqual(['丙', first, last]);
  });

  it('防抖前插入同名标题，旧目录仍选中原来的乙，刷新后按新位置继续跳转', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { host, editor, view } = setup('[TOC]\n\n# 甲\n\n# 乙');
    const links = () => [...view.dom.querySelectorAll<HTMLButtonElement>('.md-toc-link')];
    const old = links()[1];
    const insert = () => view.dispatch(editor.state.tr.insert(host.getHeadings()[0].pos,
      editor.schema.nodes.heading.create({ level: 1 }, editor.schema.text('乙'))));
    insert();
    vi.advanceTimersByTime(219);
    expect(links()[1]).toBe(old);
    old.click();
    expect(editor.state.selection.from).toBe(8);
    expect(links().map(a => a.textContent)).toEqual(['乙', '甲', '乙']);
    links()[0].click();
    expect(editor.state.selection.from).toBe(2);
    const last = links()[2];
    insert();
    insert();
    last.click();
    expect(editor.state.selection.from).toBe(14);
  });

  it('防抖前已删除目标标题时刷新目录，不跳去后一个标题', () => {
    const onJumpHeading = vi.fn();
    const { host, editor, view } = setup('[TOC]\n\n# 甲\n\n# 乙', { onJumpHeading });
    const [first, last] = host.getHeadings();
    view.dispatch(editor.state.tr.delete(first.pos, last.pos));
    view.dom.querySelector<HTMLButtonElement>('.md-toc-link')!.click();
    expect(onJumpHeading).not.toHaveBeenCalled();
    expect([...view.dom.querySelectorAll('.md-toc-link')].map(a => a.textContent)).toEqual(['乙']);
  });

  it('防抖前删掉同名标题时点击旧目录第一条，不误跳到剩余的乙并刷新目录', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const onJumpHeading = vi.fn();
    const { host, editor, view } = setup('[TOC]\n\n# 乙\n\n# 乙', { onJumpHeading });
    const links = () => [...view.dom.querySelectorAll<HTMLButtonElement>('.md-toc-link')];
    expect(links().map(a => a.textContent)).toEqual(['乙', '乙']);
    const first = host.getHeadings()[0];
    view.dispatch(editor.state.tr.delete(first.pos, first.pos + editor.state.doc.nodeAt(first.pos)!.nodeSize));
    expect(links()).toHaveLength(2);
    links()[0].click();
    expect(onJumpHeading).not.toHaveBeenCalled();
    expect(links().map(a => a.textContent)).toEqual(['乙']);
  });

  it('点击条目触发跳转回调并阻止默认事件，不改动文档', () => {
    const onJumpHeading = vi.fn();
    const { host, editor, view } = setup('[TOC]\n\n## 甲\n\n### 乙', { onJumpHeading });
    const beforeDoc = editor.state.doc;
    const beforeMarkdown = host.getMarkdown();
    const pos = host.getHeadings()[1].pos;
    const link = view.dom.querySelectorAll<HTMLButtonElement>('.md-toc-link')[1];
    const event = new MouseEvent('click', { bubbles: true, cancelable: true });
    link.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(onJumpHeading).toHaveBeenCalledExactlyOnceWith(pos);
    expect(editor.state.doc).toBe(beforeDoc);
    expect(host.getMarkdown()).toBe(beforeMarkdown);
  });

  it('删除按钮走标准事务，一次撤销恢复目录块；唯一目录删除后留下合法段落', () => {
    const { editor, view } = setup('[TOC]\n\n## 甲');
    view.dom.querySelector<HTMLButtonElement>('.md-toc-delete')!.click();
    expect(tocCount(editor)).toBe(0);
    expect(editor.state.doc.firstChild?.type.name).toBe('heading');
    editor.commands.undo();
    expect(tocCount(editor)).toBe(1);
    expect(view.dom.querySelector('.md-toc-block')).not.toBeNull();

    editor.commands.setContent({ type: 'doc', content: [{ type: 'toc' }] });
    view.dom.querySelector<HTMLButtonElement>('.md-toc-delete')!.click();
    expect(editor.state.doc.firstChild?.type.name).toBe('paragraph');
    expect(editor.state.doc.childCount).toBe(1);
    editor.commands.undo();
    expect(editor.state.doc.firstChild?.type.name).toBe('toc');
  });

  it('选中目录块时 Enter 在下方插入空段落，方向键进出顺畅，Backspace 可撤销删除', () => {
    const { editor, view, press, type } = setup('前言\n\n[TOC]\n\n## 标题');
    const pos = (() => {
      let p = -1;
      editor.state.doc.forEach((node, offset) => { if (node.type.name === 'toc') p = offset; });
      return p;
    })();
    view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, pos)));
    expect(press('Enter').defaultPrevented).toBe(true);
    expect(editor.state.selection.$from.parent.type.name).toBe('paragraph');
    expect(editor.state.selection.$from.parentOffset).toBe(0);
    expect(editor.state.selection.$from.parent.textContent).toBe('');
    type('续写');
    expect(editor.state.selection.$from.parent.textContent).toBe('续写');

    view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, pos)));
    expect(press('ArrowDown').defaultPrevented).toBe(true);
    expect(editor.state.selection.$from.parent.textContent).toBe('续写');
    expect(editor.state.selection.$from.parentOffset).toBe(0);

    view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, pos)));
    expect(press('ArrowUp').defaultPrevented).toBe(true);
    expect(editor.state.selection.$from.parent.textContent).toBe('前言');
    expect(editor.state.selection.$from.parentOffset).toBe(2);

    view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, pos)));
    expect(press('Backspace').defaultPrevented).toBe(true);
    expect(tocCount(editor)).toBe(0);
    editor.commands.undo();
    expect(tocCount(editor)).toBe(1);
  });
});

describe('手打 [toc] 触发与防误触', () => {
  it('顶层纯文本段落输入 [toc] 后按回车转为目录块并补空段落，单步撤销恢复原文字', () => {
    const { editor, press, type } = setup('');
    editor.commands.setTextSelection(1);
    type('[toc]');
    press('Enter');
    expect(editor.state.doc.childCount).toBe(2);
    expect(editor.state.doc.child(0).type.name).toBe('toc');
    expect(editor.state.doc.child(0).attrs.raw).toBe('[toc]');
    expect(editor.state.doc.child(1).type.name).toBe('paragraph');
    expect(editor.state.doc.child(1).textContent).toBe('');
    expect(editor.state.selection.$from.parent).toBe(editor.state.doc.child(1));
    expect(editor.state.selection.$from.parentOffset).toBe(0);
    editor.commands.undo();
    expect(editor.state.doc.childCount).toBe(1);
    expect(editor.state.doc.firstChild?.type.name).toBe('paragraph');
    expect(editor.state.doc.firstChild?.textContent).toBe('[toc]');
  });

  it('顶层输入 [toc] 加空格转为目录块并在新段落继续输入，单步撤销恢复原文字', () => {
    const { editor, inputChar, type } = setup('');
    editor.commands.setTextSelection(1);
    type('[toc]');
    expect(inputChar(' ')).toBe(true);
    expect(editor.state.doc.childCount).toBe(2);
    expect(editor.state.doc.firstChild?.type.name).toBe('toc');
    expect(editor.state.selection.$from.parent.type.name).toBe('paragraph');
    expect(editor.state.selection.$from.parentOffset).toBe(0);
    type('继续');
    expect(editor.state.doc.lastChild?.textContent).toBe('继续');
    editor.commands.undo();
    expect(editor.state.doc.lastChild?.textContent).toBe('');

    const again = setup('');
    again.editor.commands.setTextSelection(1);
    again.type('[toc]');
    expect(again.inputChar(' ')).toBe(true);
    again.editor.commands.undo();
    expect(again.editor.state.doc.childCount).toBe(1);
    expect(again.editor.state.doc.firstChild?.type.name).toBe('paragraph');
    expect(again.editor.state.doc.firstChild?.textContent).toBe('[toc]');
  });

  it('组字、段落带后文、引用块、代码块、表格、标题与带链接标记均不误触', () => {
    // 输入法组字
    const composing = setup('');
    composing.editor.commands.setTextSelection(1);
    composing.type('[toc]');
    const spy = vi.spyOn(composing.view, 'composing', 'get').mockReturnValue(true);
    composing.inputChar(' ');
    expect(tocCount(composing.editor)).toBe(0);
    composing.editor.commands.setContent(composing.docWith([{ type: 'paragraph', content: [{ type: 'text', text: '[toc]' }] }]));
    composing.editor.commands.setTextSelection(6);
    composing.press('Enter');
    expect(tocCount(composing.editor)).toBe(0);
    spy.mockRestore();

    // 普通后文
    const trailing = setup('');
    trailing.editor.commands.setContent(trailing.docWith([{ type: 'paragraph', content: [{ type: 'text', text: '[toc] 后文' }] }]));
    trailing.editor.commands.setTextSelection(8);
    trailing.press('Enter');
    expect(tocCount(trailing.editor)).toBe(0);

    // 引用块
    const quote = setup('');
    quote.editor.commands.setContent(quote.docWith([{
      type: 'blockquote', content: [{ type: 'paragraph', content: [{ type: 'text', text: '[toc]' }] }],
    }]));
    quote.editor.commands.setTextSelection(7);
    quote.press('Enter');
    expect(tocCount(quote.editor)).toBe(0);
    quote.editor.commands.setContent(quote.docWith([{ type: 'blockquote', content: [{ type: 'paragraph' }] }]));
    quote.editor.commands.setTextSelection(2);
    quote.type('[toc] ');
    expect(tocCount(quote.editor)).toBe(0);
    expect(quote.editor.state.doc.firstChild?.type.name).toBe('blockquote');

    // 代码块
    const code = setup('');
    code.editor.commands.setContent(code.docWith([{ type: 'codeBlock', content: [{ type: 'text', text: '[toc]' }] }]));
    code.editor.commands.setTextSelection(6);
    code.press('Enter');
    expect(tocCount(code.editor)).toBe(0);
    code.editor.commands.setContent(code.docWith([{ type: 'codeBlock' }]));
    code.editor.commands.setTextSelection(1);
    code.type('[toc] ');
    expect(tocCount(code.editor)).toBe(0);
    expect(code.editor.state.doc.firstChild?.type.name).toBe('codeBlock');

    // 表格单元格
    const table = setup('');
    table.editor.commands.setContent(table.docWith([{
      type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [{ type: 'paragraph' }] }] }],
    }]));
    let cellPos = -1;
    table.editor.state.doc.descendants((node, pos) => {
      if (cellPos < 0 && node.type.name === 'paragraph') cellPos = pos + 1;
    });
    table.editor.commands.setTextSelection(cellPos);
    table.type('[toc] ');
    expect(tocCount(table.editor)).toBe(0);
    expect(table.editor.state.doc.firstChild?.type.name).toBe('table');

    // 标题
    const heading = setup('');
    const setHeading = () => {
      heading.editor.commands.setContent(heading.docWith([{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '[toc]' }] }]));
      heading.editor.commands.setTextSelection(6);
    };
    setHeading();
    heading.press('Enter');
    expect(tocCount(heading.editor)).toBe(0);
    setHeading();
    heading.type(' ');
    expect(tocCount(heading.editor)).toBe(0);
    expect(heading.editor.state.doc.firstChild?.type.name).toBe('heading');

    // 带链接标记
    const linked = setup('');
    linked.editor.commands.setContent(linked.docWith([{
      type: 'paragraph', content: [{ type: 'text', marks: [{ type: 'link', attrs: { href: 'https://example.test' } }], text: '[toc]' }],
    }]));
    linked.editor.commands.setTextSelection(6);
    linked.press('Enter');
    expect(tocCount(linked.editor)).toBe(0);
    linked.editor.commands.setTextSelection(6);
    linked.inputChar(' ');
    expect(tocCount(linked.editor)).toBe(0);
    expect(linked.editor.state.doc.textContent).toBe('[toc] ');
  });

  it('四个空格缩进的 [toc] 与段中回车都不触发目录转换', () => {
    const spaced = setup('');
    spaced.editor.commands.setTextSelection(1);
    spaced.type('    [toc]');
    spaced.inputChar(' ');
    expect(tocCount(spaced.editor)).toBe(0);
    expect(spaced.editor.state.doc.firstChild?.type.name).toBe('paragraph');
    expect(spaced.editor.state.doc.textContent).toBe('    [toc] ');

    const spacedEnter = setup('');
    spacedEnter.editor.commands.setTextSelection(1);
    spacedEnter.type('    [toc]');
    spacedEnter.press('Enter');
    expect(tocCount(spacedEnter.editor)).toBe(0);
    expect(spacedEnter.editor.state.doc.firstChild?.type.name).toBe('paragraph');
    expect(spacedEnter.editor.state.doc.firstChild?.textContent).toBe('    [toc]');

    const middle = setup('');
    middle.editor.commands.setTextSelection(1);
    middle.type('[toc]');
    middle.editor.commands.setTextSelection(4);
    middle.press('Enter');
    expect(tocCount(middle.editor)).toBe(0);
    expect([middle.editor.state.doc.child(0).textContent, middle.editor.state.doc.child(1).textContent])
      .toEqual(['[to', 'c]']);
  });
});

describe('斜杠菜单与剪贴板', () => {
  it('斜杠菜单搜索 toc/目录/大纲/mulu 并插入目录块与后续段落', () => {
    const { editor, slashMenuEl } = setup('');
    const menu = new SlashMenuController(slashMenuEl, editor);
    for (const query of ['toc', '目录', '大纲', 'mulu']) {
      editor.commands.setContent('<p></p>');
      editor.commands.setTextSelection(1);
      editor.commands.insertContent(`/${query}`);
      menu.update();
      expect([...slashMenuEl.querySelectorAll('.slash-title')].map(el => el.textContent)).toEqual(['目录']);
    }
    editor.commands.setContent('<p>/toc</p>');
    editor.commands.setTextSelection(5);
    menu.update();
    expect(menu.handleKeyDown(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }))).toBe(true);
    expect(editor.state.doc.childCount).toBe(2);
    expect(editor.state.doc.child(0).type.name).toBe('toc');
    expect(editor.state.doc.child(1).type.name).toBe('paragraph');
    expect(editor.state.selection.$from.parent.type.name).toBe('paragraph');
    expect(editor.state.selection.$from.parentOffset).toBe(0);
    editor.state.doc.check();
  });

  it('在引用块和表格内触发斜杠目录时插到顶层，不嵌套出非法结构', () => {
    const quote = setup('> /toc');
    const qMenu = new SlashMenuController(quote.slashMenuEl, quote.editor);
    quote.editor.commands.setTextSelection(7);
    qMenu.update();
    expect(qMenu.isOpen()).toBe(true);
    expect(qMenu.handleKeyDown(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }))).toBe(true);
    expect(quote.editor.state.doc.child(0).type.name).toBe('blockquote');
    expect(quote.editor.state.doc.child(1).type.name).toBe('toc');
    expect(quote.editor.state.doc.child(2).type.name).toBe('paragraph');
    expect(quote.editor.state.doc.child(0).textContent).toBe('');
    quote.editor.state.doc.check();

    const table = setup('| 甲 |\n| --- |\n| /toc |');
    const tMenu = new SlashMenuController(table.slashMenuEl, table.editor);
    let end = -1;
    table.editor.state.doc.descendants((node, pos) => { if (node.isText && node.text === '/toc') end = pos + node.text.length; });
    table.editor.commands.setTextSelection(end);
    tMenu.update();
    expect(tMenu.isOpen()).toBe(true);
    expect(tMenu.handleKeyDown(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }))).toBe(true);
    expect(table.editor.state.doc.child(0).type.name).toBe('table');
    expect(table.editor.state.doc.child(1).type.name).toBe('toc');
    expect(table.editor.state.doc.child(2).type.name).toBe('paragraph');
    expect(table.editor.state.doc.child(0).textContent).not.toContain('/toc');
    table.editor.state.doc.check();
  });

  it('复制含目录块的选区时纯文本写回目录标记而不是空串', () => {
    const { editor, view } = setup('[toc]\n\n正文');
    const values = new Map<string, string>();
    const clipboardData = { setData: (type: string, text: string) => values.set(type, text) };
    const event = Object.assign(new Event('copy', { bubbles: true, cancelable: true }), { clipboardData });
    view.dispatch(editor.state.tr.setSelection(new AllSelection(editor.state.doc)));
    view.dom.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(values.get('text/plain')).toBe('[toc]\n\n正文');
  });
});
