import { afterEach, expect, it, vi } from 'vitest';
import { DOMSerializer } from '@tiptap/pm/model';
import { redoDepth, undoDepth } from '@tiptap/pm/history';
import { createBlueEditor } from '../createEditor';
import { refreshLineBreakDisplay } from '../extensions';
import { renderSplitPreview, serializeWithLines } from '../../services/markdown';
import { extractPeekTargets } from '../../ui/immersivePeek';

const hosts: ReturnType<typeof createBlueEditor>[] = [];
afterEach(() => {
  hosts.splice(0).forEach(host => host.destroy());
  vi.restoreAllMocks();
});

function setup(md: string, on = true) {
  const div = () => document.createElement('div');
  const onChange = vi.fn();
  const host = createBlueEditor({
    element: div(), scrollContainer: div(), slashMenuEl: div(), tableBarEl: div(), bubbleBarEl: div(),
    getDocPath: () => null, isTypewriter: () => false, isFocusMode: () => false, getSoftLineBreaks: () => on,
    onChange, onSelectionChange: vi.fn(), onOpenCard: vi.fn(), onOpenLink: vi.fn(), onToast: vi.fn(),
  });
  hosts.push(host);
  host.setMarkdown(md);
  const { editor } = host;
  editor.view.setProps({ handleScrollToSelection: () => true });
  const toggle = () => refreshLineBreakDisplay(editor, on = !on);
  const flags = () => {
    const list: boolean[] = [];
    editor.state.doc.descendants(node => { if (node.type.name === 'hardBreak') list.push(node.attrs.soft); });
    return list;
  };
  return { host, editor, dom: editor.view.dom, onChange, toggle, flags };
}

it.each([true, false])('偏好为 %s，改首段后两次保存重开仍能区分四种换行', on => {
  const { host, editor, flags, dom } = setup('前言\r\n\r\n甲\r\n乙  \r\n丙\\\r\n丁<br>戊', on);
  editor.commands.insertContentAt(1, '新');
  for (let i = 0; i < 2; i++) {
    expect(flags()).toEqual([true, false, false, false]);
    expect(dom.querySelectorAll('span.blue-soft-joined')).toHaveLength(on ? 0 : 1);
    const saved = host.getMarkdown();
    expect(saved).toBe('新前言\n\n甲\n乙  \n丙  \n丁  \n戊\n');
    host.setMarkdown(saved);
  }
});

function allHeadings(editor: ReturnType<typeof setup>['editor']) {
  const out: [number, string][] = [];
  editor.state.doc.descendants(node => {
    if (node.type.name !== 'heading') return;
    const text = node.textBetween(0, node.content.size, ' ', leaf => leaf.type.name === 'hardBreak' ? ' ' : '')
      .replace(/\s+/g, ' ').trim();
    if (text) out.push([Number(node.attrs.level || 1), text]);
  });
  return out;
}

// 换行上的旧格式在第一次保存时应被纠正。第二次还要逐个比较换行自身的标记。
function roundTrip(ctx: ReturnType<typeof setup>, expected?: string) {
  const { host, editor } = ctx;
  const content = () => JSON.parse(JSON.stringify(editor.getJSON(), (_, node) =>
    node?.type === 'hardBreak' ? { type: node.type, attrs: node.attrs } : node));
  const edited = content();
  const headings = host.getHeadings();
  const saved = host.getMarkdown();
  expect(saved).not.toContain('data-blue');
  if (expected !== undefined) expect(saved).toBe(`${expected}\n`);
  let first;
  for (let i = 0; i < 2; i++) {
    const md = host.getMarkdown();
    expect(md).toBe(saved);
    expect(serializeWithLines(editor.getJSON()).markdown).toBe(md);
    host.setMarkdown(md);
    expect(content()).toEqual(edited);
    expect(host.getHeadings()).toEqual(headings);
    if (i === 0) first = editor.getJSON();
    else expect(editor.getJSON()).toEqual(first);
  }
  return saved;
}

it.each([true, false])('H1 偏好 %s 下在软换行两侧插入硬换行、删空一行和首尾文字', on => {
  const ctx = setup('', on);
  const { host, editor, flags } = ctx;
  for (const [source, from, to, expected, types] of [
    ['甲\n乙', 2, 2, '甲<br>&#10;乙', [false, true]],
    ['甲\n乙', 3, 3, '甲&#10;<br>乙', [true, false]],
    ['甲\n乙\n丙', 3, 4, '甲&#10;&#10;丙', [true, true]],
    ['甲\n乙', 1, 2, '&#10;乙', [true]],
    ['甲\n乙', 3, 4, '甲&#10;', [true]],
    ['甲\n乙', 1, 1, '<br>甲\n乙', [false, true]],
  ] as const) {
    host.setMarkdown(source);
    if (from === to) editor.chain().setTextSelection(from).setHardBreak().run();
    else editor.commands.deleteRange({ from, to });
    expect(flags()).toEqual(types);
    const md = roundTrip(ctx, expected);
    const { fragment } = renderSplitPreview(md, undefined, on);
    expect(fragment.childElementCount).toBe(1);
    expect(fragment.querySelectorAll('p br')).toHaveLength(types.filter(soft => on || !soft).length);
    expect(fragment.querySelector('p')?.textContent).toBe(editor.state.doc.textBetween(0, editor.state.doc.content.size, '', n => n.attrs.soft && !on ? ' ' : ''));
  }
  host.setMarkdown('甲<br>\n乙');
  editor.view.dispatch(editor.state.tr.insertText('改', 1));
  expect(flags()).toEqual([false]);
  roundTrip(ctx, '改甲  \n乙');
});

it('H1 一段只剩连续软换行时仍是一段，并且保留每个换行的来源', () => {
  const ctx = setup('甲\n乙\n丙');
  ctx.editor.view.dispatch(ctx.editor.state.tr.delete(5, 6).delete(3, 4).delete(1, 2));
  expect(ctx.flags()).toEqual([true, true]);
  roundTrip(ctx, '&#10;&#10;');
});

it.each(['bold', 'italic', 'strike', 'link', 'link+bold'])('H2 局部取消 %s、删除单侧或删空中间一行', kind => {
  const ctx = setup('');
  const { host, editor } = ctx;
  const link = (s: string) => `[${s}](https://a.cn)`;
  const delimiter = kind === 'italic' ? '*' : kind === 'strike' ? '~~' : '**';
  const wrap = (s: string) => kind === 'link' ? link(s) : delimiter + s + delimiter;
  const outer = (s: string) => kind === 'link+bold' ? link(s) : s;
  const mark = editor.schema.marks[kind === 'link+bold' ? 'bold' : kind];
  for (const pos of [1, 3]) {
    host.setMarkdown(outer(wrap('甲\n乙')));
    editor.view.dispatch(editor.state.tr.removeMark(pos, pos + 1, mark));
    roundTrip(ctx, outer(pos === 1 ? `甲\n${wrap('乙')}` : `${wrap('甲')}\n乙`));
    host.setMarkdown(outer(wrap('甲\n乙')));
    editor.commands.deleteRange({ from: pos, to: pos + 1 });
    roundTrip(ctx, pos === 1 ? `&#10;${outer(wrap('乙'))}` : `${outer(wrap('甲'))}&#10;`);
  }
  host.setMarkdown(outer(wrap('甲  \n乙')));
  editor.view.dispatch(editor.state.tr.removeMark(3, 4, mark));
  roundTrip(ctx, outer(`${wrap('甲')}  \n乙`));
  host.setMarkdown(outer(wrap('甲\n乙')));
  editor.view.dispatch(editor.state.tr.removeMark(2, 3, mark));
  roundTrip(ctx, outer(wrap('甲\n乙')));
  host.setMarkdown(outer(wrap('甲\n乙\n丙')));
  editor.commands.deleteRange({ from: 3, to: 4 });
  roundTrip(ctx, outer(wrap('甲&#10;&#10;丙')));
  editor.view.dispatch(editor.state.tr.removeMark(4, 5, mark));
  roundTrip(ctx, outer(`${wrap('甲')}&#10;&#10;丙`));
});

it.each([1, 2] as const)('H3 前言修改不拆开 %i 级下划线标题及引文内标题', level => {
  const underline = level === 1 ? '===' : '---';
  const md = `前言\n\n甲\n乙\n${underline}\n\n> 甲\n> 乙\n> ${underline}`;
  const ctx = setup(md);
  ctx.editor.commands.insertContentAt(2, '改');
  expect(ctx.host.getHeadings().map(h => [h.level, h.text])).toEqual([[level, '甲 乙']]);
  expect(allHeadings(ctx.editor)).toEqual([[level, '甲 乙'], [level, '甲 乙']]);
  roundTrip(ctx, md.replace('前言', '前改言'));
});

it.each([1, 2, 3, 4, 5, 6] as const)('H3 富文本设为 %i 级标题，软硬换行、单行及结尾井号', level => {
  const ctx = setup('');
  const { host, editor } = ctx;
  const prefix = '#'.repeat(level) + ' ';
  for (const source of ['甲', '甲\n乙', '甲  \n乙', '甲\n乙<br>丙 ###']) {
    host.setMarkdown(source);
    editor.commands.setHeading({ level });
    const md = roundTrip(ctx);
    if (source === '甲') expect(md).toBe(`${prefix}甲\n`);
    else if (level > 2 || source !== '甲\n乙') expect(md.split('\n')).toHaveLength(2);
    expect(extractPeekTargets(md).map(t => [t.kind, t.level, t.label])).toEqual([
      ['heading', level, source.replace(/ *\n|<br>/g, ' ')],
    ]);
    for (const on of [true, false]) {
      const { fragment } = renderSplitPreview(md, undefined, on);
      expect(fragment.childElementCount).toBe(1);
      expect(fragment.firstElementChild?.tagName).toBe(`H${level}`);
      expect(fragment.querySelectorAll('br')).toHaveLength(ctx.flags().filter(soft => on || !soft).length);
    }
  }
});

it('H3 下划线标题不吞掉前面的列表正文和提示框标签', () => {
  const md = '- 正文\n\n  甲\n  乙\n  ---\n\n> [!TIP]\n>\n> 甲\n> 乙\n> ===';
  const ctx = setup(md);
  ctx.editor.view.dispatch(ctx.editor.state.tr.insertText('改', 3));
  expect(ctx.host.getHeadings()).toEqual([]);
  expect(allHeadings(ctx.editor)).toEqual([[2, '甲 乙'], [1, '甲 乙']]);
  roundTrip(ctx, md.replace('正文', '改正文'));
});

it('H3 有表格分隔行的标题改用单行 ATX，普通续行符号仍是原文', () => {
  const ctx = setup('甲|乙\n丙');
  ctx.editor.view.dispatch(ctx.editor.state.tr.insertText('---|---', 5, 6));
  ctx.editor.commands.setHeading({ level: 2 });
  roundTrip(ctx, '## 甲|乙&#10;---|---');
  ctx.host.setMarkdown('甲\n乙');
  ctx.editor.view.dispatch(ctx.editor.state.tr.insertText('# ', 3));
  ctx.editor.commands.setHeading({ level: 1 });
  roundTrip(ctx, '甲\n\\# 乙\n===');
});

it.each([0, 1, 2])('H4 行尾 %i 个反斜杠与空格、字面实体组合逐字保留', count => {
  const ctx = setup('');
  const { host, editor } = ctx;
  for (const literal of ['', '&#32;', '&#10;']) {
    for (const spaces of [0, 1, 2, 3]) {
      if (!literal && !spaces) continue;
      host.setMarkdown('甲\n乙');
      const input = '\\'.repeat(count) + literal + ' '.repeat(spaces);
      editor.view.dispatch(editor.state.tr.insertText(input, 2));
      roundTrip(ctx);
      expect(editor.state.doc.firstChild?.firstChild?.text).toBe('甲' + input);
      expect(ctx.flags()).toEqual([true]);
    }
  }
});

it.each(['# ', '1. ', '> ', '- ', '\\# ', '\\1. ', '\\> ', '\\- ', '\\&#32;'])('M1 续行输入缩进和 %s 后保留全部字符', symbol => {
  const ctx = setup('');
  const { host, editor } = ctx;
  for (const count of [0, 1, 2, 3, 4]) {
    host.setMarkdown('甲\n乙');
    const input = ' '.repeat(count) + symbol;
    editor.view.dispatch(editor.state.tr.insertText(input, 3));
    const md = roundTrip(ctx);
    expect(md.startsWith(`甲\n${'&#32;'.repeat(count)}`)).toBe(true);
    expect(editor.state.doc.firstChild?.lastChild?.text).toBe(input + '乙');
    expect(ctx.flags()).toEqual([true]);
  }
});

it.each([true, false])('R2-H1 偏好 %s，续行的表格、单列分隔行和公式不拆段或吞字', on => {
  const ctx = setup('', on);
  const { host, editor } = ctx;
  for (const [source, expected] of [
    ['甲|乙\n\\---|---\n丙|丁|丢失', '甲|乙\n---|---\n丙|丁|丢失'],
    ['甲|乙&#10;---|---', '甲|乙\n---|---'],
    ['|甲|乙|&#10;|:---|---:|&#10;|丙|丁|第三列|', '|甲|乙|\n|:---|---:|\n|丙|丁|第三列|'],
    ['|甲|&#10;:---:&#10;|乙|丙|', '|甲|\n:---:\n|乙|丙|'],
    ['|甲|<br>:---:&#10;|乙|丙|', '|甲|\n:---:\n|乙|丙|'],
    ['甲&#10;$$x$$', '甲\n$$x$$'],
    ['甲&#10;\\$\\$&#10;x&#10;\\$\\$', '甲\n$$\nx\n$$'],
  ]) {
    host.setMarkdown(`前言\n\n${source}`);
    editor.view.dispatch(editor.state.tr.insertText('改', 1));
    const body = editor.state.doc.child(1);
    expect(editor.state.doc.childCount).toBe(2);
    expect(body.type.name).toBe('paragraph');
    expect(body.textBetween(0, body.content.size, '', n => n.type.name === 'mathInline' ? `$${n.attrs.latex}$` : '\n')).toBe(expected);
    const saved = roundTrip(ctx);
    if (source.includes(':---:')) expect(saved.trim().split('\n')).toHaveLength(3);
  }
  host.setMarkdown('甲|乙\n丙');
  editor.view.dispatch(editor.state.tr.insertText('---|---', 5, 6));
  roundTrip(ctx, '甲|乙\n\\---|---');
  expect(editor.state.doc.childCount).toBe(1);
  expect(editor.state.doc.firstChild!.type.name).toBe('paragraph');
});

it.each(['bold', 'italic', 'strike', 'link+bold'])('R2-H2 %s 只取消一字、连空格取消、删除首末字和保留标点', kind => {
  const delimiter = kind === 'italic' ? '*' : kind === 'strike' ? '~~' : '**';
  const wrap = (s: string) => delimiter + s + delimiter;
  const outer = (s: string) => kind === 'link+bold' ? `[${s}](https://a.cn)` : s;
  const { host, editor, flags, toggle } = setup('');
  const mark = editor.schema.marks[kind === 'link+bold' ? 'bold' : kind];
  const characters = () => {
    const chars: string[][] = [];
    editor.state.doc.descendants(n => {
      for (const ch of n.text ?? '') chars.push([ch, ...n.marks.filter(m => ch !== ' ' || m.type.name === 'link')
        .map(m => m.attrs.href ?? m.type.name)]);
    });
    return chars;
  };
  for (const [source, from, to, remove, expected] of [
    ['甲\n乙', 1, 2, false, `甲&#32;\n${wrap('乙')}`],
    ['甲&#32;\n乙', 1, 3, false, `甲&#32;\n${wrap('乙')}`],
    ['甲\n&#32;乙', 4, 5, false, `${wrap('甲')}\n&#32;乙`],
    ['甲\n&#32;乙', 3, 5, false, `${wrap('甲')}\n&#32;乙`],
    ['甲 A\nB 乙', 1, 2, true, `&#32;${wrap('A\nB 乙')}`],
    ['甲 A\nB 乙', 7, 8, true, `${wrap('甲 A\nB')}&#32;`],
    ['甲，\n乙', 1, 2, false, `&#30002;${wrap('，\n乙')}`],
    ['甲\n，乙', 4, 5, false, `${wrap('甲\n，')}&#20057;`],
  ] as const) {
    for (const on of [false, true]) {
      toggle();
      host.setMarkdown(outer(wrap(source)));
      // 先在甲后插入带格式的空格，再只选甲取消格式。
      if (source === '甲\n乙') {
        editor.view.dispatch(editor.state.tr.insertText(' ', 2));
        expect(editor.state.doc.firstChild!.firstChild!.text).toBe('甲 ');
      }
      const tr = editor.state.tr;
      editor.view.dispatch(remove ? tr.delete(from, to) : tr.removeMark(from, to, mark));
      const edited = characters();
      let first;
      for (let i = 0; i < 2; i++) {
        const saved = host.getMarkdown();
        expect(saved, `${source} ${from} ${to} ${on}`).toBe(outer(expected) + '\n');
        expect(serializeWithLines(editor.getJSON()).markdown).toBe(saved);
        host.setMarkdown(saved);
        expect(characters()).toEqual(edited);
        expect(flags()).toEqual([true]);
        if (!i) first = editor.getJSON();
        else expect(editor.getJSON()).toEqual(first);
      }
    }
  }
});

it.each([true, false])('R2-H3 偏好 %s，单元格保留软硬换行、反斜杠、字面实体和竖线', on => {
  const ctx = setup('前言\n\n|列|\n|---|\n|甲&#10;乙|\n|甲\\\\&#10;乙\\|丙\\&#10;丁<br>戊|', on);
  ctx.editor.view.dispatch(ctx.editor.state.tr.insertText('改', 1));
  expect(ctx.flags()).toEqual([true, true, false]);
  expect(ctx.editor.state.doc.lastChild!.lastChild!.textContent).toBe('甲\\乙|丙&#10;丁戊');
  roundTrip(ctx, '改前言\n\n| 列 |\n| --- |\n| 甲&#10;乙 |\n| 甲\\\\&#10;乙\\|丙\\&#10;丁<br>戊 |');
});

it.each([true, false])('R2-H4 偏好 %s，换行分隔的任务保留复选框，无分隔符仍是普通列表', on => {
  const ctx = setup('', on);
  for (const [source, expected, checked] of [
    ['- [x] 已完\n- [ ]\n  待办', '- [x] 已完\n- [ ] 待办', [true, false]],
    ['- [ ]\n  待办', '- [ ] 待办', [false]],
    ['- [X]\n  已完', '- [x] 已完', [true]],
    ['- [x]&#32;**已完**', '- [x] **已完**', [true]],
    ['- [x]  \n  已完\n\n- [ ]<br>待办', '- [x] 已完\n- [ ] 待办', [true, false]],
    ['- [x]正文\n- [ ]正文', '- [x]正文\n- [ ]正文', []],
    ['- [x] 正文\n- [ ]正文', '- [x] 正文\n- [ ]正文', []],
  ] as const) {
    ctx.host.setMarkdown(`前言\n\n${source}`);
    ctx.editor.view.dispatch(ctx.editor.state.tr.insertText('改', 1));
    const list = ctx.editor.state.doc.lastChild!;
    expect(list.type.name).toBe(checked.length ? 'taskList' : 'bulletList');
    expect(list.content.content.filter(n => n.type.name === 'taskItem').map(n => n.attrs.checked)).toEqual(checked);
    expect(ctx.flags()).toEqual([]);
    roundTrip(ctx, `改前言\n\n${expected}`);
  }
});

it.each([true, false])('R2-M1 偏好 %s，反斜杠后的连续空格和正文内部空格逐字保留', on => {
  const ctx = setup('', on);
  for (const symbol of ['# ', '1. ', '> ', '- ', '---', '普通   文本']) {
    for (const prefix of ['\\', '\\\\', '正文']) {
      const input = prefix + '   ' + symbol;
      ctx.host.setMarkdown('甲\n乙');
      ctx.editor.view.dispatch(ctx.editor.state.tr.insertText(input, 3));
      roundTrip(ctx);
      expect(ctx.editor.state.doc.firstChild!.lastChild!.text).toBe(input + '乙');
    }
  }
});

it('R2-M1 空格实体不改变无关段落的普通空格、行内代码和字面实体', () => {
  const ctx = setup('前言\n\n甲   乙\n\n丙&#32;&#32;丁\n\n`&#32;` 和 \\&#32;');
  ctx.editor.view.dispatch(ctx.editor.state.tr.insertText('改', 1));
  expect(ctx.editor.state.doc.content.content.map(n => n.textContent)).toEqual(['改前言', '甲 乙', '丙  丁', '&#32; 和 &#32;']);
  roundTrip(ctx);
});

it.each([true, false])('R2-M2 偏好 %s，中英文标题的软硬换行在两种大纲里都算一个空格', on => {
  const ctx = setup('前言\n\n甲\n乙\n===\n\n### 甲&#10;乙\n\nFirst\nWord\n---\n\n#### Two<br>Words&#10;&#32;Here', on);
  ctx.editor.view.dispatch(ctx.editor.state.tr.insertText('改', 1));
  const saved = roundTrip(ctx);
  const headings = ctx.host.getHeadings();
  expect(headings.map(h => h.text)).toEqual(['甲 乙', '甲 乙', 'First Word', 'Two Words Here']);
  expect(extractPeekTargets(saved, headings).map(t => [t.label, t.headingPos])).toEqual(headings.map(h => [h.text, h.pos]));
});

it('切换保留文档、选区、撤销和重做，关闭时复制仍使用带来源的 BR', () => {
  const { editor, toggle, dom, onChange, flags } = setup('甲\n乙');
  editor.commands.insertContentAt(1, '前');
  vi.spyOn(editor.view, 'coordsAtPos').mockReturnValue({ left: 0, right: 0, top: 0, bottom: 16 });
  editor.commands.setTextSelection({ from: 1, to: 4 });
  const { doc, selection } = editor.state;
  const changes = onChange.mock.calls.length;
  toggle();
  expect(editor.state.doc).toBe(doc);
  expect(editor.state.selection).toBe(selection);
  expect(onChange).toHaveBeenCalledTimes(changes);
  expect(undoDepth(editor.state)).toBe(1);
  expect(dom.querySelector('span[data-blue-soft]')?.textContent).toBe(' ');
  const copy = DOMSerializer.fromSchema(editor.schema).serializeFragment(doc.content);
  expect(copy.querySelector('br[data-blue-soft="1"]')).toBeTruthy();
  editor.commands.undo();
  expect(editor.state.doc.textContent).toBe('甲乙');
  toggle();
  expect(redoDepth(editor.state)).toBe(1);
  editor.commands.redo();
  expect(editor.state.doc.eq(doc)).toBe(true);
  editor.commands.setTextSelection(2);
  editor.commands.setHardBreak();
  expect(flags()).toEqual([false, true]);
  toggle();
  expect(dom.querySelectorAll('br:not(.ProseMirror-trailingBreak)')).toHaveLength(1);
});

it('关闭后局部插入、撤销及整篇替换都能刷新软换行，外部普通 BR 为硬换行', () => {
  const { editor, dom, flags, host } = setup('甲\n乙\n丙\n\n末段', false);
  editor.commands.insertContentAt(2, '<br data-blue-soft="1"><br data-blue-soft="0">');
  expect(flags()).toEqual([true, false, true, true]);
  expect(dom.querySelectorAll('span.blue-soft-joined')).toHaveLength(3);
  editor.commands.undo();
  expect(dom.querySelectorAll('span.blue-soft-joined')).toHaveLength(2);
  host.replaceMarkdownUndoable('新\n稿');
  expect(dom.querySelectorAll('span.blue-soft-joined')).toHaveLength(1);
  editor.commands.undo();
  expect(dom.querySelectorAll('span.blue-soft-joined')).toHaveLength(2);
});

it.each(['save', 'cancel'])('折叠正文编辑中切换不替换输入框，%s 后按最新偏好刷新', action => {
  const { editor, dom, toggle, host } = setup('<details><summary>详情</summary>甲\n乙</details>');
  const details = dom.querySelector('details')!;
  details.open = true;
  expect(details.querySelector('br')).toBeTruthy();
  dom.querySelector<HTMLButtonElement>('.raw-html-edit-btn')!.click();
  const field = dom.querySelector('textarea')!;
  field.value = field.value.replace('乙', '丙');
  field.dispatchEvent(new Event('input', { bubbles: true }));
  toggle();
  expect(dom.querySelector('textarea')).toBe(field);
  expect(field.value).toContain('甲\n丙');
  expect(host.hasPendingRawHtmlEdit()).toBe(true);
  dom.querySelector<HTMLButtonElement>(`.raw-html-${action}`)!.click();
  expect(dom.querySelector('details')?.textContent).toContain(action === 'save' ? '甲 丙' : '甲 乙');
  expect(dom.querySelector('details')?.open).toBe(true);
  if (action === 'save') {
    editor.commands.undo();
    expect(dom.querySelector('details')?.textContent).toContain('甲 乙');
  }
  toggle();
  expect(dom.querySelector('details br')).toBeTruthy();
});

it('软换行前手输的多个空格保存重开后原样保留', () => {
  const { host, editor, flags } = setup('甲\n乙');
  editor.view.dispatch(editor.state.tr.insertText('  ', 2));
  const md = '甲&#32;&#32;\n乙\n';
  expect(host.getMarkdown()).toBe(md);
  host.setMarkdown(md);
  expect(editor.state.doc.firstChild?.firstChild?.text).toBe('甲  ');
  expect(flags()).toEqual([true]);
  expect(host.getMarkdown()).toBe(md);
});

it('两位数序号、任务、引用、跨行标记和表格连续保存不改变换行类型', () => {
  const { host, flags } = setup('10. 甲\n    乙\n\n- [x] 丙\n  丁\n\n> > 戊\n> > 己\n\n**甲\n乙** [丙\n丁](https://a.cn)\n\n|列|\n|---|\n|甲<br>乙|');
  const md = host.getMarkdown();
  expect(md).toContain('10. 甲\n    乙');
  expect(md).toContain('- [x] 丙\n  丁');
  expect(md).toContain('> > 戊\n> > 己');
  expect(md).toContain('**甲\n乙** [丙\n丁](https://a.cn)');
  expect(md).toContain('| 甲<br>乙 |');
  host.setMarkdown(md);
  expect(host.getMarkdown()).toBe(md);
  expect(flags()).toEqual([true, true, true, true, true, false]);
});

// PR #10 回归：相邻两行分别带格式时，保存写回不能把两行粘在一起。
it.each([true, false])('PR #10 偏好 %s，同段相邻两行分别带格式时编辑保存重开两轮不粘连', on => {
  const cases = [
    { mark: 'bold', source: '**Name**\n**Age**', glued: 'NameAge', lines: ['Name', 'Age'] },
    { mark: 'link', source: '[Home](a.md)\n[Docs](b.md)', glued: 'HomeDocs', lines: ['Home', 'Docs'] },
    { mark: 'code', source: '`npm ci`\n`npm test`', glued: 'npm cinpm test', lines: ['npm ci', 'npm test'] },
    { mark: 'mathInline', source: '$x$\n$y$', glued: '$x$$y$', lines: ['x', 'y'] },
  ] as const;

  for (const item of cases) {
    const { host, editor, dom } = setup(item.source, on);
    let prefix = '';
    for (let round = 0; round < 2; round++) {
      const typed = round === 0 ? '新' : '又';
      editor.commands.insertContentAt(1, typed);
      prefix = typed + prefix;
      const saved = host.getMarkdown();
      expect(saved).not.toContain(item.glued);
      host.setMarkdown(saved);
      expect(host.getMarkdown()).toBe(saved);
      expect(dom.querySelectorAll('span.blue-soft-joined')).toHaveLength(on ? 0 : 1);

      expect(editor.state.doc.childCount).toBe(1);
      const paragraph = editor.state.doc.firstChild!;
      expect(paragraph.type.name).toBe('paragraph');
      const sequence: string[] = [];
      const formatted: string[] = [];
      const hrefs: string[] = [];
      const latex: string[] = [];
      paragraph.descendants(node => {
        if (node.type.name === 'hardBreak') sequence.push(node.attrs.soft === true ? '\n' : '<br>');
        else if (node.type.name === 'mathInline') {
          sequence.push(`$${node.attrs.latex}$`);
          latex.push(String(node.attrs.latex));
        } else if (node.isText) {
          sequence.push(node.text ?? '');
          if (node.marks.some(m => m.type.name === 'link')) hrefs.push(String(node.marks.find(m => m.type.name === 'link')!.attrs.href));
          if (item.mark !== 'mathInline' && node.marks.some(m => m.type.name === item.mark)) formatted.push(node.text ?? '');
        }
      });

      const expected = item.mark === 'mathInline'
        ? `${prefix}$${item.lines[0]}$\n$${item.lines[1]}$`
        : `${prefix}${item.lines[0]}\n${item.lines[1]}`;
      expect(sequence.join('')).toBe(expected);
      if (item.mark === 'mathInline') expect(latex).toEqual(item.lines);
      else {
        expect(formatted).toEqual([`${prefix}${item.lines[0]}`, item.lines[1]]);
        if (item.mark === 'link') expect(hrefs).toEqual(['a.md', 'b.md']);
      }
    }
  }
});
