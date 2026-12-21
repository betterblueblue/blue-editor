import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { JSONContent } from '@tiptap/core';

vi.mock('../bridge', () => ({
  resolveLocalFilePath: vi.fn((src: string) => (src === './local.png' ? '/docs/local.png' : null)),
  bridge: { readImageBase64: vi.fn() },
}));

import { bridge } from '../bridge';
import { unzipSync, strFromU8 } from 'fflate';
import {
  buildPlatformHtml,
  buildPrintHtml,
  buildStandaloneHtml,
  exportDocxBytes,
  renderQuoteCard,
} from '../publish';

describe('buildPlatformHtml', () => {
  it.each(['wechat', 'zhihu', 'juejin'] as const)('%s：公式只输出一份原生 MathML，块级公式可横向滚动', (platform) => {
    const md = '$E = mc^2$\n\n$$ \\int_{-\\infty}^{+\\infty} e^{-x^2} dx = \\sqrt{\\pi} $$';
    const { html, plain } = buildPlatformHtml(md, platform, 'blue');
    const host = document.createElement('div');
    host.innerHTML = html;
    expect(host.querySelectorAll('math')).toHaveLength(2);
    expect(host.querySelector('span > math[display="inline"] msup')).not.toBeNull();
    const block = host.querySelector('section > math[display="block"]');
    expect(block?.querySelector('msqrt')).toBeTruthy();
    expect(block?.parentElement?.style.overflowX).toBe('auto');
    expect(html).not.toMatch(/class=|data-latex=|data-type=|<annotation/);
    expect(html + plain).not.toMatch(/\$|\\int/);
  });

  it('公众号外链转脚注、本地图片移除并注入内联样式', () => {
    const markdown = [
      '# 标题',
      '',
      '正文 [文档](https://example.com) 与 [相对](/docs/guide)。',
      '',
      '![本地](./local.png)，![网络](https://example.com/p.png)',
      '',
      '```js',
      'const a = 1;',
      '  indented',
      '```',
    ].join('\n');

    const result = buildPlatformHtml(markdown, 'wechat', 'blue');

    expect(result.localImgCount).toBe(1);
    expect(result.refCount).toBe(1);
    expect(result.html).toContain('[本地图片，请在后台重新上传]');
    expect(result.html).not.toContain('href="https://example.com"');
    expect(result.html).toContain('[1]');
    expect(result.html).toContain('参考资料');
    expect(result.html).toContain('https://example.com');
    expect(result.html).toContain('font-size: 22px');
    expect(result.html).toContain('rgb(29, 78, 216)');
    expect(result.html).toContain('const a = 1;<br> &nbsp;indented');
    expect(result.html).toContain('<section style="font-family:');
    expect(result.html).not.toContain('class=');
    expect(result.plain).toContain('正文 文档[1] 与 相对。');
  });

  it('知乎与掘金保留原链接且不加公众号主题色', () => {
    const markdown = '# 标题\n\n[文档](https://example.com)';
    for (const platform of ['zhihu', 'juejin'] as const) {
      const result = buildPlatformHtml(markdown, platform, 'simple');
      expect(result.refCount).toBe(0);
      expect(result.html).toContain('href="https://example.com"');
      expect(result.html).not.toContain('参考资料');
      expect(result.html).not.toContain('#1d4ed8');
      expect(result.html).toContain('font-size: 22px');
    }
  });

  it.each(['blue', 'simple', 'tech'] as const)('%s：宽表格和代码块独立滚动，行内代码折行', (theme) => {
    const hash = 'b8539569580771456407a464948cd49685ec75f9cb65b8ed46d4454880e85733';
    const md = [
      '| 层 | 路径 | 说明 |\n| --- | --- | --- |\n| 后端组件 | `yjs-parent/yjs-vue` | 同步文档 |',
      `- SHA：\`${hash}\``,
      '```\n' + hash + '\n```',
      '![网络](https://example.com/p.png)',
    ].join('\n\n');
    for (const platform of ['wechat', 'zhihu', 'juejin'] as const) {
      const host = document.createElement('div');
      host.innerHTML = buildPlatformHtml(md, platform, theme).html;
      const table = host.querySelector('section > section > table')!;
      expect(table.parentElement!.style.overflowX).toBe('auto');
      expect(table.parentElement!.style.maxWidth).toBe('100%');
      expect(table.querySelectorAll('th')).toHaveLength(3);
      expect(table.querySelector('td')!.style.minWidth).toBe('8em');
      const inline = host.querySelector('li code') as HTMLElement;
      expect(inline.style.overflowWrap).toBe('anywhere');
      expect(inline.style.whiteSpace).toBe('normal');
      const pre = host.querySelector('pre')!;
      expect(pre.style.overflowX).toBe('auto');
      expect(pre.style.maxWidth).toBe('100%');
      expect(pre.style.boxSizing).toBe('border-box');
      const block = pre.querySelector('code')!;
      expect(block.style.whiteSpace).toBe('pre');
      expect(block.style.wordBreak).toBe('normal');
      expect(block.style.overflowWrap).toBe('normal');
      expect(host.querySelector('img')!.style.maxWidth).toBe('100%');
      expect(host.querySelector('img')!.style.height).toBe('auto');
    }
  });

  it('空文档只有容器和默认主题样式', () => {
    const result = buildPlatformHtml('', 'zhihu', 'tech');
    expect(result.refCount).toBe(0);
    expect(result.localImgCount).toBe(0);
    expect(result.plain).toBe('');
    expect(result.html).toContain('<section style="font-family:');
    expect(result.html).not.toContain('参考资料');
  });
});

describe('buildStandaloneHtml', () => {
  beforeEach(() => {
    vi.mocked(bridge.readImageBase64).mockReset();
  });

  it('内嵌本地图片并转义标题', async () => {
    vi.mocked(bridge.readImageBase64).mockResolvedValue({ mime: 'image/png', base64: 'AAAA' });
    const html = await buildStandaloneHtml(
      '<测试> & "标题"',
      '![本地](./local.png)',
      '/docs/article.md'
    );

    expect(html).toContain('<title>&lt;测试&gt; &amp; &quot;标题&quot;</title>');
    expect(html).toContain('src="data:image/png;base64,AAAA"');
    expect(html).toContain('max-width: 780px');
  });

  it('图片读取失败时保留原引用', async () => {
    vi.mocked(bridge.readImageBase64).mockRejectedValue(new Error('读取失败'));
    const html = await buildStandaloneHtml('标题', '![本地](./local.png)', '/docs/article.md');
    expect(html).toContain('src="./local.png"');
  });
});

it('单文件表格独立滚动，公式按需加载', async () => {
  const html = await buildStandaloneHtml('', '| A | B |\n|---|---|\n| 1 | 2 |', null);
  expect(html).toContain('name="viewport"');
  expect(html).toContain('class="table-scroll"');
  expect(html).toContain('code { overflow-wrap: anywhere');
  expect(html).not.toContain('katex');
  expect(await buildStandaloneHtml('', '$x$', null)).toContain('class="katex"');
});

it('打印保留正文和源码公式，移除 HTML 编辑控件', async () => {
  const el = document.createElement('div');
  el.innerHTML = '<button class="raw-html-edit-btn">HTML</button><textarea class="raw-html-editor"></textarea><p>正文</p>';
  const html = await buildPrintHtml('', '', null, el);
  expect(html).toContain('正文');
  expect(html).not.toContain('raw-html-edit');
  expect(html).toContain('table-layout: auto');
  expect(html).toContain('th, td { overflow-wrap: anywhere');
  expect(await buildPrintHtml('', '$x$', null)).toContain('class="katex"');
});

describe('renderQuoteCard', () => {
  it('长哈希拆行并缩字，超长正文和署名省略且不撞日期', () => {
    const draws: { text: string; x: number; y: number; width: number; size: number }[] = [];
    const ctx = new Proxy({
      font: '',
      measureText(text: string) { return { width: text.length * Number(this.font.match(/(\d+)px/)![1]) }; },
      fillText(text: string, x: number, y: number) {
        draws.push({ text, x, y, ...this.measureText(text), size: Number(this.font.match(/(\d+)px/)![1]) });
      },
    }, { get: (obj, key) => Reflect.get(obj, key) ?? (() => {}) });
    const canvas = { getContext: () => ctx } as unknown as HTMLCanvasElement;
    expect(renderQuoteCard(canvas, 'a'.repeat(180), '作者', 'porcelain').truncated).toBe(false);
    const body = draws.filter(d => d.text.startsWith('a'));
    expect(body.map(d => d.text).join('')).toBe('a'.repeat(180));
    expect(body.every(d => d.width <= 612 && d.size < 48 && d.y < 960)).toBe(true);
    draws.length = 0;
    expect(renderQuoteCard(canvas, 'a'.repeat(1000), '名'.repeat(100), 'porcelain').truncated).toBe(true);
    expect(draws.filter(d => d.text.endsWith('…'))).toHaveLength(2);
    const author = draws.find(d => d.text.startsWith('名'))!;
    expect(author.x + author.width).toBeLessThan(draws.find(d => d.y === author.y && d !== author)!.x);
  });
  it('无 2d 上下文时直接返回', () => {
    const canvas = document.createElement('canvas');
    vi.spyOn(canvas, 'getContext').mockReturnValue(null);
    expect(() => renderQuoteCard(canvas, '金句', '作者', 'porcelain')).not.toThrow();
  });
});

describe('exportDocxBytes', () => {
  async function wordParagraphs(input: JSONContent | string) {
    const files = unzipSync(await exportDocxBytes(input));
    const xml = strFromU8(files['word/document.xml']);
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    return [...doc.getElementsByTagName('w:p')].map(p => {
      const bold = p.getElementsByTagName('w:b')[0];
      return { text: p.textContent, bold: !!bold && bold.getAttribute('w:val') !== 'false' };
    });
  }

  it('发布台传入实时 Markdown 时，折叠块标题加粗、正文独立成段，前后文字顺序不变', async () => {
    const md = '前文FIRST\n\n<details open><summary>QASUMMARY</summary><p>QADETAIL</p></details>\n\n后文LAST';
    expect(await wordParagraphs(md)).toEqual([
      { text: '前文FIRST', bold: false }, { text: 'QASUMMARY', bold: true },
      { text: 'QADETAIL', bold: false }, { text: '后文LAST', bold: false },
    ]);
  });

  it('keeps a space between bold text on adjacent lines in Word export', async () => {
    expect(await wordParagraphs('**Name**\n**Age**')).toEqual([{ text: 'Name Age', bold: true }]);
  });

  it('两种原始 HTML 属性都保留可读文字和换行，过滤危险子树', async () => {
    const paragraphs = await wordParagraphs({ type: 'doc', content: [
      { type: 'rawHtmlBlock', attrs: { rawHtml: '<details><summary>未展开</summary>甲 <b>乙</b><p>丙<br>丁</p>戊\n\n己</details>' } },
      { type: 'rawHtmlBlock', attrs: { raw: '<div>开头<script>忽略</script><style>忽略</style><iframe>忽略</iframe><p>A &amp; B</p>结尾</div>' } },
    ] });
    expect(paragraphs.map(p => p.text)).toEqual(['未展开', '甲 乙', '丙', '丁', '戊', '己', '开头', 'A & B', '结尾']);
  });

  it('实时 Markdown 保留多段列表、子列表、图片与缺图提示', async () => {
    vi.mocked(bridge.readImageBase64).mockResolvedValue({ mime: 'image/png', base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' });
    const md = '- 最新正文\n\n  第二段\n\n  - 子列表\n\n![图](./local.png) ![缺图](missing.png)';
    const files = unzipSync(await exportDocxBytes(md, '/docs/a.md'));
    const xml = strFromU8(files['word/document.xml']);
    for (const text of ['最新正文', '第二段', '子列表', 'w:left="720"', '[图片未找到: 缺图]', '<w:drawing>']) expect(xml).toContain(text);
    expect(Object.keys(files).some(name => name.endsWith('.png'))).toBe(true);
  });
  it('内嵌 WebP 直接解码，转为 PNG 写入 Word，不依赖 fetch', async () => {
    const webp = 'UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA';
    const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='), c => c.charCodeAt(0));
    const fetch = vi.fn().mockRejectedValue(new Error('CSP'));
    const drawImage = vi.fn();
    const createObjectURL = vi.fn(() => 'blob:test');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL = createObjectURL;
      static revokeObjectURL = revokeObjectURL;
    });
    vi.stubGlobal('Image', class { naturalWidth = 1; naturalHeight = 1; async decode() {} });
    const context = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D);
    const toBlob = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(cb => cb({ arrayBuffer: async () => png.buffer } as Blob));
    try {
      const files = unzipSync(await exportDocxBytes(`![图](data:image/webp;base64,${webp})`));
      expect(fetch).not.toHaveBeenCalled();
      expect(createObjectURL).toHaveBeenCalledWith(expect.objectContaining({ type: 'image/webp', size: atob(webp).length }));
      expect(drawImage).toHaveBeenCalledOnce();
      expect(toBlob).toHaveBeenCalledWith(expect.any(Function), 'image/png');
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:test');
      expect(strFromU8(files['word/document.xml'])).toContain('<w:drawing>');
      expect(Object.entries(files).find(([name]) => name.endsWith('.png'))?.[1]).toEqual(png);
    } finally {
      toBlob.mockRestore();
      context.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('从 ProseMirror JSON 生成 DOCX 二进制', async () => {
    const doc: JSONContent = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: '文档标题' }] },
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: '正文' },
            { type: 'text', text: '需要换行', marks: [{ type: 'hardBreak' }] },
          ],
        },
      ],
    };

    const bytes = await exportDocxBytes(doc);
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);
  });
});
