// 同一份正文和排版可共用一次折行布局，纵向内边距由各自的文本框补上。
const properties = ['font', 'font-family', 'font-size', 'font-weight', 'font-style', 'font-stretch',
  'font-variant', 'font-feature-settings', 'font-kerning', 'line-height', 'letter-spacing', 'word-spacing',
  'tab-size', 'word-break', 'overflow-wrap', 'text-indent', 'text-transform', 'direction', 'line-break'];

let version = 0;
const versions = new WeakMap<HTMLTextAreaElement, number>();
export function markSourceChanged(src: HTMLTextAreaElement) { versions.set(src, ++version); }
function layout(value: string, width: number, styles: string[], wrap: string) {
  const div = document.createElement('div');
  div.setAttribute('aria-hidden', 'true');
  div.style.cssText = `position:fixed;left:-100000px;top:0;visibility:hidden;pointer-events:none;box-sizing:content-box;width:${width}px;padding:0;border:0;margin:0;white-space:pre-wrap;`;
  if (wrap === 'off') div.style.whiteSpace = 'pre';
  properties.forEach((name, i) => div.style.setProperty(name, styles[i]));
  // WebKit 的 textarea 内层编辑器 UA 样式带 overflow-wrap: break-word（长行会折行），
  // 而 textarea 元素的 computed style 不反映它——镜像不折就会整体少算行数（色带/定位偏上一行）
  div.style.setProperty('overflow-wrap', 'anywhere');
  // 仅在末尾空行补一个换行，让最后一行也有可测量的字符。
  const text = document.createTextNode(!value || value.endsWith('\n') ? value + '\n' : value);
  div.append(text);
  document.body.append(div);
  const range = document.createRange();
  const starts = [0];
  for (let i = value.indexOf('\n'); i >= 0; i = value.indexOf('\n', i + 1)) starts.push(i + 1);
  function top(offset: number) {
    range.setStart(text, offset);
    range.setEnd(text, Math.min(text.length, offset + 1));
    return range.getBoundingClientRect?.().top ?? 0;
  }
  const origin = top(0);
  const cache = new Map<number, number>();
  function at(offset: number) {
    const pos = Math.max(0, Math.min(value.length, offset));
    if (!cache.has(pos)) cache.set(pos, top(pos) - origin);
    return cache.get(pos)!;
  }
  return { div, value, starts, at, version: undefined as number | undefined };
}

const layouts = new Map<string, ReturnType<typeof layout>>();
export function clearMirrors() {
  for (const item of layouts.values()) item.div.remove();
  layouts.clear();
}

export function sourceMirror(src: HTMLTextAreaElement) {
  const css = getComputedStyle(src);
  const width = src.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
  const padding = parseFloat(css.paddingTop);
  const styles = properties.map(name => css.getPropertyValue(name));
  const key = JSON.stringify([width, src.wrap, ...styles]);
  const stamp = versions.get(src);
  let item = layouts.get(key);
  const value = stamp && stamp === item?.version ? item.value : src.value;
  if (!item || !item.div.isConnected || item.value !== value) {
    item?.div.remove();
    layouts.delete(key);
    if (layouts.size >= 2) {
      const [old, entry] = layouts.entries().next().value!;
      entry.div.remove();
      layouts.delete(old);
    }
    item = layout(value, width, styles, src.wrap);
  }
  item.version = stamp;
  layouts.delete(key);
  layouts.set(key, item);
  return {
    offset: (pos: number) => padding + item.at(pos),
    line: (line: number) => padding + item.at(item.starts[line] ?? value.length),
    length: item.starts.length,
  };
}
