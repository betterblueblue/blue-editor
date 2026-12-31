// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  collectNonHeadingDomIds, collectNonHeadingHtmlIds, extractHeadingsFromHtmlFragment,
  allocateHeadingIds, assignDomHeadingIdsAndRewriteAnchors, buildTocHtml,
  matchHeadingIndexByAnchor, normalizeHeadingAnchor, normalizeTocRaw,
} from '../toc';

function fragment(html: string) {
  const template = document.createElement('template');
  template.innerHTML = html;
  return template.content;
}

describe('标题锚点', () => {
  it('兼容中英文、组合字符、标点、编码片段和不完整的百分号', () => {
    expect(normalizeHeadingAnchor('  #Hello， 中文！ A_B  ')).toBe('hello-中文-a-b');
    expect(normalizeHeadingAnchor('#%E5%B0%8F%E7%BB%93%20Cafe%CC%81')).toBe('小结-café');
    expect(normalizeHeadingAnchor('#完成 50%')).toBe('完成-50');
  });

  it('重名顺序编号，跳过已占用的编号和后文手写的 ID', () => {
    const repeated = Array.from({ length: 3 }, () => ({ text: '小结' }));
    expect(allocateHeadingIds(repeated)).toEqual(['小结', '小结-1', '小结-2']);
    expect(allocateHeadingIds([{ text: '小结-1' }, ...repeated])).toEqual(['小结-1', '小结', '小结-2', '小结-3']);
    expect(allocateHeadingIds([...repeated, { text: '另一个标题', existingId: '小结-1' }], ['小结-2']))
      .toEqual(['小结', '小结-3', '小结-4', '小结-1']);
    expect(allocateHeadingIds([{ text: 'Intro' }, { text: '甲', existingId: 'Intro' },
      { text: '乙', existingId: 'Intro' }, { text: '！' }, { text: '', existingId: '  ' }]))
      .toEqual(['intro-1', 'Intro', '乙', 'heading', 'heading-1']);
  });

  it('只为目录外的元素预留 ID，折叠标题与空标题的 ID 也保留', () => {
    const html = '<a id="intro"></a><h1 id="manual">外层</h1><h2>Intro</h2><h3 id="empty"></h3>' +
      '<details id="box"><summary><h2 id="label">摘要</h2></summary><h2 id="intro-1">折叠正文</h2></details>' +
      '<summary><h3>摘要</h3></summary><ol><li><h2 id="item">列表</h2></li></ol>';
    const expected = new Set(['intro', 'empty', 'box', 'label', 'intro-1', 'item']);
    const root = fragment(html);
    expect(collectNonHeadingHtmlIds(html)).toEqual(expected);
    expect(collectNonHeadingDomIds(root)).toEqual(expected);
    expect(assignDomHeadingIdsAndRewriteAnchors(root).map(h => h.id)).toEqual(['manual', 'intro-2']);
    expect(collectNonHeadingDomIds(root)).toEqual(expected);
  });

  it('手写标题保留原 ID，预览内的非标题 ID 和锚点名称都给自动编号让位', () => {
    const html = '<div class="raw-html-block-preview"><a id="one" name="intro"></a><a name=" "></a>' +
      '<h2 id="intro-1">手写<br>标题</h2><h3> </h3><details><summary><h1>摘要</h1></summary><h2>折叠</h2></details>' +
      '<div data-type="callout"><h2>提示</h2></div><nav data-type="toc"><h2>目录</h2></nav>' +
      '<blockquote><h2>引用</h2></blockquote><ul><li><h2>列表</h2></li></ul>' +
      '<table><tr><td><h2>表格</h2></td></tr></table><pre><h2>代码</h2></pre></div>';
    expect(extractHeadingsFromHtmlFragment(html)).toEqual([{ level: 2, text: '手写 标题', existingId: 'intro-1' }]);
    expect(collectNonHeadingHtmlIds(html)).toEqual(new Set(['one', 'intro']));
    const root = fragment(html + '<h1>Intro</h1><a href="#intro">跳</a><a href="#INTRO">跳</a>');
    expect(assignDomHeadingIdsAndRewriteAnchors(root, { rewriteLinks: true }).map(h => h.id)).toEqual(['intro-1', 'intro-2']);
    expect([...root.querySelectorAll('a[href]')].map(a => a.getAttribute('href'))).toEqual(['#intro', '#intro']);
  });

  it('显式 ID 优先，兼容重名编号、大小写、旧紧凑写法和手写 ID 的原文链接', () => {
    const items = [{ text: '小结' }, { text: '小结' }, { text: '小结' },
      { text: 'A B，中文', id: 'Hello:World' }, { text: '结尾', id: '小结-1' }];
    expect(matchHeadingIndexByAnchor(items.slice(0, 3), '#小结-1')).toBe(1);
    expect(matchHeadingIndexByAnchor(items, '#小结-1')).toBe(4);
    expect(matchHeadingIndexByAnchor(items, '#小结-2')).toBe(1);
    expect(matchHeadingIndexByAnchor(items, '#hello%3Aworld')).toBe(3);
    expect(matchHeadingIndexByAnchor(items, '#ab中文')).toBe(3);
    expect(matchHeadingIndexByAnchor(items, '#A-B-中文')).toBe(3);
    expect(matchHeadingIndexByAnchor(items, '#不存在')).toBe(-1);
    expect(matchHeadingIndexByAnchor(items, '#')).toBe(-1);
    expect(matchHeadingIndexByAnchor([{ text: 'A', id: 'B' }, { text: 'C', id: 'b' }], '#b')).toBe(1);
    expect(matchHeadingIndexByAnchor([{ text: '小结', id: 'one' }, { text: '小结', id: 'two' }], '#小结-1')).toBe(1);
  });
});

describe('目录 HTML', () => {
  it('写回只允许原样目录标记', () => {
    expect(normalizeTocRaw('[ToC]')).toBe('[ToC]');
    for (const raw of [undefined, null, '', ' [toc]', '[toc] 后文', '[toc]\n# 标题', '[toc]" onclick="']) {
      expect(normalizeTocRaw(raw)).toBe('[TOC]');
    }
  });

  it('以最浅标题为基准，标题、标签和属性均按纯文本处理', () => {
    const items = [{ text: '"<img src=x> &', level: 5, id: 'a"&b' }, { text: '甲', level: 2, id: '甲' }];
    expect(buildTocHtml([])).toBe('');
    const root = fragment(buildTocHtml(items, { sourceLine: 0, ariaLabel: '"目录"', title: '<b>目录</b>' }));
    const nav = root.querySelector('nav.md-toc[data-type="toc"]')!;
    expect(nav.getAttribute('data-source-line')).toBe('0');
    expect(nav.getAttribute('aria-label')).toBe('"目录"');
    expect(nav.querySelector('.md-toc-title')?.textContent).toBe('<b>目录</b>');
    expect(nav.querySelector('img,b')).toBeNull();
    expect([...nav.querySelectorAll('ul.md-toc-list > li.md-toc-item')].map(el =>
      [el.getAttribute('data-level'), el.getAttribute('data-depth')])).toEqual([['5', '3'], ['2', '0']]);
    const link = nav.querySelector('a.md-toc-link')!;
    expect(link.textContent).toBe(items[0].text);
    expect(link.getAttribute('href')).toBe('#a"&b');
    const plain = fragment(buildTocHtml(items, { linked: false }));
    expect(plain.querySelectorAll('span.md-toc-text')).toHaveLength(2);
    expect(plain.querySelector('a,[href]')).toBeNull();
  });

  it('跳过嵌套和空标题，保留现成链接，按 ID 或标题修复缺失目标', () => {
    const root = fragment(`<div data-type="toc" data-source-line="5"><h2>旧目录</h2></div>
      <nav data-type="toc"><h2>旧目录</h2></nav>
      <h2>小结</h2><h2>小结</h2><h3 id="MyID">章节 一</h3><h4> </h4>
      <blockquote><h1>引文</h1></blockquote><div class="callout-box"><h1>提示</h1></div>
      <ul><li><h2>列表</h2></li></ul><table><tr><td><h3>表格</h3></td></tr></table><pre><h1>代码</h1></pre>
      <a id="小结-1"></a><a id="章节一"></a><p><a href="#小结-1">保留</a><a href="#章节一">保留</a>
      <a href="#myid">修正</a><a href="#章节-一">修正</a><a href="#无">不变</a><a href="doc.md#myid">外部</a>
      <a class="md-toc-link" href="#myid">目录</a></p>`);
    const headings = assignDomHeadingIdsAndRewriteAnchors(root, { rewriteLinks: true, tocMode: 'linked' });
    expect(headings.map(h => h.id)).toEqual(['小结', '小结-2', 'MyID']);
    expect(root.querySelectorAll('h1[id],h2[id],h3[id],h4[id]')).toHaveLength(3);
    expect([...root.querySelectorAll('p a')].map(a => a.getAttribute('href')))
      .toEqual(['#小结-1', '#章节一', '#MyID', '#MyID', '#无', 'doc.md#myid', '#myid']);
    expect(root.querySelectorAll('nav.md-toc a')).toHaveLength(6);
    expect(root.querySelector('nav')?.getAttribute('data-source-line')).toBe('5');
    expect(assignDomHeadingIdsAndRewriteAnchors(root, { tocMode: 'plain' })).toEqual(headings);
    expect(root.querySelectorAll('nav span.md-toc-text')).toHaveLength(6);
    expect(root.querySelector('nav a')).toBeNull();
  });

  it('不同文档独立分配，默认保留占位和正文链接，无标题时展开则移除目录', () => {
    const root = fragment('<div data-type="toc"></div><h1>A</h1><a href="#A">A</a>');
    for (const target of [root, root.cloneNode(true) as DocumentFragment]) {
      expect(assignDomHeadingIdsAndRewriteAnchors(target)).toEqual([{ level: 1, text: 'A', id: 'a' }]);
      expect(target.querySelector('div[data-type="toc"]')).not.toBeNull();
      expect(target.querySelector('a')?.getAttribute('href')).toBe('#A');
    }
    const empty = fragment('<nav data-type="toc"></nav>');
    assignDomHeadingIdsAndRewriteAnchors(empty, { tocMode: 'linked' });
    expect(empty.childElementCount).toBe(0);
  });
});
