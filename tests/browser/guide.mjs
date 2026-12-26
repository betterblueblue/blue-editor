// 官网只挂载在项目子路径下，防止根路径上的资源掩盖错误链接。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

const profile = mkdtempSync(resolve('.guide-chrome-'));
const errors = [], requests = [];
const mime = { '.html':'text/html; charset=utf-8', '.js':'text/javascript', '.css':'text/css', '.webp':'image/webp', '.svg':'image/svg+xml', '.epub':'application/epub+zip' };
const server = createServer((req,res) => {
  const path = new URL(req.url,'http://localhost').pathname;
  requests.push(path);
  const name = path.slice('/blue-editor/'.length) + (path.endsWith('/') ? 'index.html' : '');
  if (!path.startsWith('/blue-editor/') || !/^[\w./-]+$/.test(name) || name.includes('..') || !mime[extname(name)] || !existsSync('website/'+name)) {
    errors.push(path);
    return res.writeHead(404).end();
  }
  res.setHeader('Content-Type',mime[extname(name)]);
  res.end(readFileSync('website/'+name));
});
async function until(label,fn) {
  for (let n=0; n<160; n++) {
    const result = await fn();
    if (result) return result;
    await wait(60);
  }
  throw Error(`等待超时 ${label} ${errors.join(' ')}`);
}
const browser = [process.env.CHROME_PATH,...[process.env.PROGRAMFILES,process.env['PROGRAMFILES(X86)'],process.env.LOCALAPPDATA].filter(Boolean).map(dir => join(dir,'Google/Chrome/Application/chrome.exe')),
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/google-chrome','/usr/bin/chromium'].find(file => file && existsSync(file));
let child, socket, base, serial = 0;
const pending = new Map();
function send(method,params = {}) {
  const id = ++serial;
  return new Promise((success,fail) => {
    const timer = setTimeout(() => fail(Error(method)),15000);
    pending.set(id, message => {
      clearTimeout(timer);
      pending.delete(id);
      if (message.error) fail(Error(message.error.message));
      else success(message.result);
    });
    socket.send(JSON.stringify({id,method,params}));
  });
}
async function evaluate(expression) {
  const { result, exceptionDetails } = await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true,userGesture:true});
  if (exceptionDetails) throw Error(exceptionDetails.exception?.description || expression);
  return result.value;
}
const check = async expr => assert.ok(await evaluate(expr),expr);
const settle = () => evaluate('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))');
async function ready(path) {
  await until(path, async () => evaluate(`location.href === ${JSON.stringify(base+path)} && document.readyState === 'complete'`).catch(() => false));
  await settle();
}
async function go(path) {
  await send('Page.navigate',{url:base+path});
  await ready(path);
}
async function click(selector) {
  const point = await evaluate(`(() => {
    const node = document.querySelector(${JSON.stringify(selector)});
    node.scrollIntoView({block:'center',behavior:'instant'});
    const r = node.getBoundingClientRect();
    return {x:r.x+r.width/2,y:r.y+r.height/2};
  })()`);
  for (const type of ['mousePressed','mouseReleased']) await send('Input.dispatchMouseEvent',{type,...point,button:'left',clickCount:1});
}
async function press(key) {
  const enter = key === 'Enter' ? {code:'Enter',windowsVirtualKeyCode:13} : {};
  await send('Input.dispatchKeyEvent',{type:'keyDown',key,...enter,text:key === 'Enter' ? '\r' : ''});
  await send('Input.dispatchKeyEvent',{type:'keyUp',key,...enter});
}
async function noOverflow() {
  await settle();
  const widths = await evaluate('[document.documentElement.scrollWidth,document.documentElement.clientWidth,location.href]');
  assert.ok(widths[0] <= widths[1],JSON.stringify(widths));
  assert.deepEqual(errors,[]);
}
async function download(selector,suffix) {
  await click(selector);
  const file = await until(suffix, () => {
    const names = readdirSync(profile);
    if (names.some(name => name.endsWith('.crdownload'))) return false;
    return names.find(name => name.endsWith(suffix) && readFileSync(join(profile,name)).length > 24);
  });
  const bytes = readFileSync(join(profile,file));
  rmSync(join(profile,file));
  return bytes;
}
async function launch() {
  assert.ok(browser,'请设置 CHROME_PATH');
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  base = `http://127.0.0.1:${server.address().port}/blue-editor/`;
  child = spawn(browser,['--headless=new','--disable-background-networking','--disable-extensions','--no-first-run','--no-default-browser-check','--remote-debugging-port=0',`--user-data-dir=${profile}`,'about:blank'],{stdio:'ignore'});
  const file = join(profile,'DevToolsActivePort');
  const port = await until('Chrome',() => existsSync(file) && readFileSync(file,'utf8').split(/\s/)[0]);
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  socket = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
  await once(socket,'open');
  socket.onmessage = ({data}) => {
    const message = JSON.parse(data);
    if (message.id) return pending.get(message.id)?.(message);
    const {method,params} = message;
    if (method === 'Runtime.exceptionThrown' || (method === 'Runtime.consoleAPICalled' && params.type === 'error') || (method === 'Log.entryAdded' && params.entry.level === 'error')) errors.push(JSON.stringify(params));
  };
  for (const domain of ['Runtime','Log','Page']) await send(domain+'.enable');
  await send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:profile});
  await send('Page.addScriptToEvaluateOnNewDocument',{source:`
    const originalFetch = window.fetch;
    window.fetch = (url,...args) => {
      if (!String(url).startsWith('https://api.github.com/')) return originalFetch(url,...args);
      if (location.search) return Promise.reject(new Error('断网'));
      const names = ['Blue-Editor_99.0.0_x64-setup.exe','Blue-Editor-99.0.0-portable.exe','Blue-Editor_99.0.0_aarch64.dmg','Blue-Editor_99.0.0_x64.dmg'];
      return Promise.resolve(Response.json({tag_name:'v99.0.0',published_at:'2026-01-01T00:00:00Z',assets:names.map(name=>({name,size:1000,browser_download_url:'https://github.com/betterblueblue/blue-editor/releases/download/v99.0.0/'+name}))}));
    };`});
}
async function viewport(width,height,zoom=1) {
  await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:width<600});
  await send('Emulation.setTouchEmulationEnabled',{enabled:width<600});
  await send('Emulation.setPageScaleFactor',{pageScaleFactor:zoom});
}
async function guide() {
  await go('guide/');
  await check(`document.querySelectorAll('#manual details').length===18 && !document.querySelector('#search').hidden`);
  await noOverflow();
  await check(`getComputedStyle(document.body).backgroundColor==='rgb(252, 254, 255)' && document.querySelector('main').getBoundingClientRect().width<=1120`);
  await check(`document.querySelectorAll('img[loading=lazy][decoding=async]').length===5`);
  assert.ok((await send('Page.captureScreenshot',{format:'png'})).data.length > 1000);
  await press('/');
  await check(`document.activeElement.id==='query'`);
  await send('Input.insertText',{text:'文'});
  await check(`results.querySelectorAll('a').length===8`);
  await click('#results button');
  await check(`results.querySelectorAll('a').length>8`);
  await click('#query');
  await press('Escape');
  await evaluate(`query.dispatchEvent(new CompositionEvent('compositionstart'));query.value='排版';query.dispatchEvent(new Event('input'))`);
  await check('results.hidden');
  await evaluate(`query.dispatchEvent(new CompositionEvent('compositionend'))`);
  await check('!results.hidden');
  for (const word of ['中文排版','⌘+Shift+S','图上传','WebView2','36677','cmd+option+c','图床 自动上传']) {
    await press('Escape');
    await send('Input.insertText',{text:word});
    await check(`query.value===${JSON.stringify(word)} && !!results.querySelector('mark')`);
    await noOverflow();
  }
  for (const [word,id] of [['F1','help'],['Ctrl+S','save'],['⌘+S','save'],['Ctrl+Shift+P','command']]) {
    await click('#query');
    await press('Escape');
    await send('Input.insertText',{text:word});
    await check(`results.querySelector('a').hash==='#key-${id}' && results.querySelector('mark').textContent==='${word}'`);
    await press('Enter');
    await check(`location.hash==='#key-${id}' && document.activeElement.id==='key-${id}'`);
  }
  await click('#query');
  for (const [word,id] of [['左右分屏对照','split'],['导出 EPUB 3','epub']]) {
    await press('Escape');
    await send('Input.insertText',{text:word});
    await check(`(() => {
      const link=results.querySelector('a[href="#task-${id}"]'), snippet=link.querySelector('span');
      return snippet.textContent.includes(' · ') && !/左右分屏对照|试一试|看步骤|下载示例电子书/.test(snippet.textContent)
        && getComputedStyle(link).textDecorationLine==='none' && getComputedStyle(snippet).textDecorationLine==='none'
        && getComputedStyle(snippet).color===getComputedStyle(document.body).color;
    })()`);
  }
  await evaluate(`for (const q of document.querySelectorAll('#manual details')) {
    query.value=q.querySelector('summary').textContent;
    query.dispatchEvent(new Event('input'));
    if (![...results.querySelectorAll('a')].some(a=>a.hash==='#'+q.id)) throw Error(q.id);
  }`);
  await press('Enter');
  await check(`location.hash==='#faq-18' && document.querySelector('#faq-18').open`);
  await evaluate(`Object.defineProperty(navigator,'clipboard',{value:undefined, configurable:true})`);
  await click('#faq-18 button');
  await check(`document.querySelector('#faq-18 input[readonly]').value===location.href`);
  await click('[value=mac]');
  await check(`document.querySelector('[data-platform=windows]').hidden`);
  await evaluate(`category.value='focus';category.dispatchEvent(new Event('change'))`);
  await check(`document.querySelector('#key-saveAs').hidden`);
  await click('#query');
  await press('Escape');
  await send('Input.insertText',{text:'另存为'});
  await press('Enter');
  await check(`!document.querySelector('#key-saveAs').hidden && category.value===''`);
  for (const id of ['faq-1','faq-17','faq-18']) {
    await go('guide/?reload#'+id);
    await check(`document.activeElement.matches('#${id} summary') && document.querySelector('#${id}').open`);
    await press('Enter');
    await check(`!document.querySelector('#${id}').open`);
    await press('Enter');
    await check(`document.querySelector('#${id}').open`);
    if (id==='faq-1') await go('guide/');
  }
  await evaluate('scrollTo(0,document.documentElement.scrollHeight)');
  await settle();
  await check(`document.querySelector('nav a:last-child').getAttribute('aria-current')==='location'`);
  await check(`document.querySelector('[value=mac]').checked && document.querySelector('#faq-18').open`);
  await click('[value=windows]');
  if (await evaluate('innerWidth<=900')) await click('#contents summary');
  await click('nav a:nth-child(4)');
  await settle();
  await check(`document.activeElement.id.startsWith('1-') && document.querySelector('nav [aria-current]').hash===location.hash`);
  await noOverflow();
  await check(`document.activeElement.getBoundingClientRect().top>=document.querySelector('#search').getBoundingClientRect().bottom`);
  await evaluate('history.back()');
  await ready('guide/?reload#faq-18');
  await check(`document.activeElement.closest('details')?.id==='faq-18'`);
  await evaluate('history.forward()');
  await until('前进到第一章',()=>evaluate(`document.activeElement.id.startsWith('1-')`));
  const bytes = await download('#task-epub a[download]','.epub');
  assert.equal(createHash('sha256').update(bytes).digest('hex'),JSON.parse(readFileSync('docs/guide-sample.json')).sha256);
}
async function scenes() {
  for (const [scene,mode] of Object.entries({'cn-fix':'daily',split:'split',themes:'daily',wechat:'wechat',quote:'daily'})) {
    await go('guide/');
    await click(`#task-${scene} a`);
    await ready('#try='+scene);
    await check(`document.querySelector('#try').dataset.mode==='${mode}' && !document.querySelector('#try-note').hidden`);
    await noOverflow();
    if (scene==='cn-fix') {
      const original = await evaluate('source.value');
      await click('#typeset');
      await check(`source.value.includes('今天走了 6 公里，拍了 32 张照片')`);
      await click('#typeset');
      assert.equal(await evaluate('source.value'),original);
    } else if (scene==='split') {
      await click('#source');
      await send('Input.insertText',{text:'我的草稿'});
      await check(`article.textContent.includes('我的草稿')`);
      for (const [from,to] of [['source','article'],['article','source']]) {
        await evaluate(`${from}.scrollTop=${from}===article?0:100000`);
        await settle();
        await check(`${to}===article ? article.scrollTop>0 : source.scrollTop<=1`);
      }
      const point = await evaluate(`(() => {const r=divider.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+20}})()`);
      await send('Input.dispatchMouseEvent',{type:'mouseMoved',...point});
      await send('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'left',buttons:1,clickCount:1});
      await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:point.x-10,y:point.y,button:'left',buttons:1});
      await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:1,y:point.y,button:'left',buttons:1});
      await settle();
      await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:1,y:point.y,button:'left',clickCount:1});
      await check(`divider.getAttribute('aria-valuenow')==='28'`);
      await evaluate('divider.focus()');
      for (const [key,ratio] of [['End',72],['Home',28],['Enter',50]]) {
        await press(key);
        await check(`divider.getAttribute('aria-valuenow')==='${ratio}'`);
      }
      await evaluate(`source.focus();source.setSelectionRange(source.value.indexOf('我的草稿'), source.value.indexOf('我的草稿')+4)`);
      await click('.modes [data-mode=card]');
      await check(`canvas.getAttribute('aria-label').includes('我的草稿') && document.querySelector('#hint').textContent==='已取你选中的句子'`);
      await evaluate(`location.hash='try=themes'`);
      await ready('#try=themes');
      await check(`source.value.includes('我的草稿')`);
    } else if (scene==='themes') {
      for (const id of ['paper','editorial','midnight','obsidian','dusk','porcelain']) {
        await click(`#try-skins [data-theme=${id}]`);
        await check(`document.querySelectorAll('[data-theme=${id}][aria-pressed=true]').length===3 && document.documentElement.dataset.skin==='${id}'`);
      }
    } else if (scene==='wechat') {
      await check(`innerWidth<600 || document.querySelector('#preview').getBoundingClientRect().width===375`);
      await click('#footnotes');
      await check(`!document.querySelector('#preview a') && document.querySelector('#preview ol').textContent.includes('iplant.cn') && document.querySelector('#preview').scrollTop>0`);
    } else {
      await evaluate(`location.hash='try'`);
      await ready('#try');
      await evaluate(`location.hash='try=quote'`);
      await ready('#try=quote');
      await click('#example');
      await check(`canvas.getAttribute('aria-label').includes('走得慢一点') && document.querySelector('#hint').textContent==='摘自文中引句或首段'`);
      await click('.modes [data-mode=daily]');
      await press('F11');
      await check(`bench.dataset.mode==='immersive'`);
      await press('Escape');
      await check(`bench.dataset.mode==='daily'`);
      await evaluate(`const range = document.createRange();range.selectNodeContents(article.querySelector('p'));getSelection().removeAllRanges();getSelection().addRange(range)`);
      await click('.modes [data-mode=card]');
      await check(`canvas.getAttribute('aria-label').includes('雨停了')`);
      await check(`document.querySelector('#hint').textContent==='已取你选中的句子'`);
      await click('#palette [data-theme=paper]');
      await check(`canvas.getAttribute('aria-label').includes('雨停了')`);
      const png = await download('#save','.png');
      assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
      assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],[720,600]);
    }
    await noOverflow();
  }
}
try {
  await launch();
  for (const width of [1366,390]) {
    await viewport(width,width===1366?820:844);
    await guide();
    await scenes();
    console.log(`${width}px 搜索、目录、问答、平台切换、五种试写和两种下载通过`);
  }
  assert.equal(requests.filter(path=>path.endsWith('.epub')).length,2);
  await viewport(320,844);
  await go('guide/#faq-17');
  await noOverflow();
  await viewport(320,844,2);
  await check('visualViewport.scale===2');
  await noOverflow();
  await evaluate('sessionStorage.clear()');
  await go('?offline#try=split');
  await check(`document.querySelector('#version').textContent!=='v99.0.0'`);
  await noOverflow();
  await send('Emulation.setScriptExecutionDisabled',{value:true});
  await send('Page.navigate',{url:base+'guide/'});
  await until('无脚本页面', () => evaluate(`location.href.endsWith('/guide/') && document.readyState==='complete'`).catch(()=>false));
  await check(`document.querySelector('#search').hidden && document.querySelectorAll('#manual details').length===18`);
  await click('#faq-17 summary');
  await check(`document.querySelector('#faq-17').open`);
  assert.deepEqual(errors,[]);
  console.log('320px、200% 缩放、断网回退与无脚本阅读通过，未发现页面报错或横向溢出');
} finally {
  if (socket?.readyState===1) {
    await send('Browser.close').catch(()=>{});
    socket.close();
  }
  if (child && child.exitCode===null) {
    await Promise.race([once(child,'exit'),wait(2000,undefined,{ref:false})]);
    if (child.exitCode===null) child.kill();
  }
  server.close();
  rmSync(profile,{recursive:true,force:true,maxRetries:8,retryDelay:200});
}
