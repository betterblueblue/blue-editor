import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import MarkdownIt from 'markdown-it';
import { JSDOM } from 'jsdom';
import { buildGuide, imageSize, parseGuide, run, validatePage, verifySample } from '../../scripts/build-website-guide.mjs';

const read = file => readFileSync(file,'utf8');
const source = read('docs/USER_GUIDE.md');
const sample = JSON.parse(read('docs/guide-sample.json'));
const version = JSON.parse(read('package.json')).version;
const sizes = Object.fromEntries(['picgo','refresh','history','pdf','long-image'].map(id => [id,imageSize(readFileSync(`website/guide/assets/${id}.webp`),id)]));
const data = { source, version, tauriVersion: version, sample, sizes };
const html = buildGuide(data);
const home = read('website/index.html');

test('首页皮肤文案与手册检索别名', () => {
  assert.match(home, /6 套浅深主题皮肤/);
  assert.doesNotMatch(home, /6 套[^<\s]{2}风皮肤/);
  assert.match(html, /data-search-alias="左右分屏对照" id="task-split"/);
});

test('可重复生成，换行和平台不影响内容', () => {
  assert.equal(html, buildGuide({ ...data, source: source.replaceAll('\n','\r\n') }));
  assert.equal(html, read('website/guide/index.html'));
  assert.doesNotMatch(html, /复制链接/);
  assert.ok(!html.includes('\r'));
  assert.throws(() => buildGuide({ ...data, tauriVersion: '0' }), /版本/);
});

test('目录、问答、代码和列表完整，自动接纳新增问题', () => {
  const result = parseGuide(source);
  assert.equal(result.refs.length, 20);
  assert.equal(new Set(result.refs.map(([id]) => id)).size, 13);
  const doc = new JSDOM(html).window.document;
  for (const [selector,count] of [['h2',8],['h3',5],['details',18],['#faq-17 ol li',5],['#faq-5 summary code',1]]) {
    assert.equal(doc.querySelectorAll('#manual '+selector).length,count,selector);
  }
  assert.ok(doc.querySelector('#faq-18').textContent.includes(source.trim().slice(-15)));
  for (const n of [8,17]) assert.ok(doc.querySelector(`#manual a[href="#faq-${n}"]`));
  assert.match(parseGuide(source+'\n\n**19. 新问题？**\n\n新回答。').html,/id="faq-19"/);
  for (const broken of [source.replace('**16.','**18.'), source.replace('## 1.', '## 9.'),source.replace('#设置与数据','#无效'),source+'\n\n**19. 空问题？**']) assert.throws(() => parseGuide(broken));
});

test('示例按文字显示，拒绝不可信目标、脚本、样书和错误的验收记录', () => {
  const raw = '<img src=x onerror="alert(1)">';
  const example = buildGuide({ ...data, source: source + '\n\n' + raw + '字'.repeat(5000) });
  assert.ok(!example.includes(raw));
  validatePage(example,home,sample);
  for (const link of ['//bad.test','http://bad.test','#%EE','https://bad.test/%5c']) assert.throws(() => parseGuide(source+`\n\n[测试](${link})`));
  for (const extra of ['<script>alert(1)</script>','<p onclick="alert(1)">','<a href="javascript:x">']) assert.throws(() => validatePage(html+extra,home,sample));
  const bytes = readFileSync(`website/guide/assets/${sample.filename}`);
  verifySample(sample,bytes);
  assert.throws(() => verifySample({ ...sample, epubcheck:{...sample.epubcheck, warning:1} },bytes));
  bytes[0] ^= 1;
  assert.throws(() => verifySample(sample,bytes));
});

test('图解尺寸、预算与原文逐段核对', () => {
  for (const {width,height} of Object.values(sizes)) assert.ok(width>=720 && width<=960 && height>0);
  assert.throws(() => imageSize(Buffer.alloc(81921),'超限'));
  const original = new JSDOM(new MarkdownIt().render(source)).window.document.body;
  const toc = original.querySelector('h2');
  toc.nextElementSibling.remove();
  toc.remove();
  original.querySelector('h1').remove();
  original.querySelector('p').remove();
  const manual = new JSDOM(html).window.document.querySelector('#manual');
  const blocks = node => [...node.querySelectorAll('h2,h3,p,li,summary,pre')].map(block => block.textContent.trim());
  const expected = blocks(original).map(text => text.replace('关闭「上传后自动复制链接」', '关闭上传后自动复制图片地址的选项'));
  assert.deepEqual(blocks(manual),expected);
});

test('校验过期和缺失文件时只读', () => {
  const dir = mkdtempSync('.guide-test-');
  try {
    for (const file of ['package.json','docs/guide-sample.json','docs/USER_GUIDE.md','src-tauri/tauri.conf.json','website']) cpSync(file,`${dir}/${file}`,{recursive:true});
    const output = `${dir}/website/guide/index.html`;
    writeFileSync(output,'过期');
    assert.throws(() => run(true,dir),/过期/);
    assert.equal(read(output),'过期');
    rmSync(output);
    assert.throws(() => run(true,dir),/缺失/);
    assert.throws(() => read(output),/ENOENT/);
    run(false,dir);
    assert.equal(read(output),html);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
