// 大纲跳转后的短暂高亮（路线图：停留约 800ms 后 400ms 淡出，不加设置开关）。
// 所见即所得的标题走编辑器的独立临时装饰（createEditor 的 jumpFlash 插件），这里只
// 管两类纯 DOM 目标：分屏预览标题元素，与源码模式按 sourceMirror 行位垫出的定位色带。
// 不产生文字选区，不进编辑器事务，天然不影响撤销与页内查找高亮。
import { sourceMirror } from './sourceMirror';

export const JUMP_FLASH_HOLD = 800;
export const JUMP_FLASH_FADE = 400;
// 跳转自身的滚动（scrollIntoView / scrollTop 校正）不应打断高亮
const SCROLL_GRACE = 150;

type Stop = () => void;

/** 滚动（宽限期后）/编辑时的统一打断监听；每次高亮开始时调用 start 刷新宽限起点 */
export function createFlashInterruptions(stop: Stop): { start(): void; dispose(): void } {
  let startedAt = -Infinity;
  let disposed = false;
  const onScroll = () => {
    if (!disposed && performance.now() - startedAt >= SCROLL_GRACE) stop();
  };
  const onInput = () => {
    if (!disposed) stop();
  };
  window.addEventListener('scroll', onScroll, { capture: true, passive: true });
  document.addEventListener('input', onInput, { capture: true });
  return {
    start() {
      if (!disposed) startedAt = performance.now();
    },
    dispose() {
      disposed = true;
      window.removeEventListener('scroll', onScroll, true);
      document.removeEventListener('input', onInput, true);
    },
  };
}

let teardown: Stop | undefined;

/** 手动滚动、编辑或重新跳转时立即清除 DOM 目标上的高亮 */
export function clearJumpFlash(): void {
  teardown?.();
  teardown = undefined;
}

export interface FlashEntry {
  el: Element;
  /** 临时元素（如源码色带）：淡出或被打断时从 DOM 移除 */
  ephemeral?: boolean;
}

/** 在分屏预览标题等纯 DOM 元素上着色（编辑器标题走独立装饰，不经这里） */
export function flashJumpTargets(targets: (Element | null | undefined | FlashEntry)[]): void {
  clearJumpFlash();
  const entries: FlashEntry[] = [];
  for (const t of targets) {
    if (!t) continue;
    entries.push('el' in t ? t : { el: t });
  }
  if (!entries.length) return;
  let timer = 0;
  function stop(): void {
    if (teardown !== stop) return;
    teardown = undefined;
    interrupts.dispose();
    window.clearTimeout(timer);
    for (const { el, ephemeral } of entries) {
      el.classList.remove('jump-flash', 'jump-flash-out');
      if (ephemeral) el.remove();
    }
  }
  const interrupts = createFlashInterruptions(stop);
  for (const { el } of entries) {
    el.classList.remove('jump-flash-out');
    el.classList.add('jump-flash');
  }
  interrupts.start();
  timer = window.setTimeout(() => {
    for (const { el } of entries) el.classList.add('jump-flash-out');
    timer = window.setTimeout(stop, JUMP_FLASH_FADE);
  }, JUMP_FLASH_HOLD);
  teardown = stop;
}

/** 源码模式：按跳转位置所在行垫一条背景色带（不选中文字），行不在可视区就跳过 */
export function flashSourceLine(src: HTMLTextAreaElement, pos: number): Element | null {
  if (!src.clientHeight || src.hidden) return null;
  const rect = src.getBoundingClientRect();
  const css = getComputedStyle(src);
  const paddingLeft = parseFloat(css.paddingLeft);
  // WebKit 系（WKWebView / Safari）的 textarea 几何测量相对可见行整体高一行：
  // 插入符矩形在行首给出的是上一行的行位（第 0 行则在文本框上方、量不到有效矩形），
  // 镜像行位漏算 WebKit 内层编辑器的折行。两者都按一行行高向下校正；
  // 第 0 行上方无折行、镜像直接精确；Chromium / Firefox 无此偏移，不校正
  const webkitRowOffset = /AppleWebKit/.test(navigator.userAgent) && !/Chrom(e|ium)|Edg\//.test(navigator.userAgent);
  const mirror = sourceMirror(src);
  const line = src.value.slice(0, pos).split('\n').length - 1;
  const mirrorTop = rect.top + mirror.line(line) - src.scrollTop;
  const mirrorHeight = mirror.line(line + 1) - mirror.line(line);
  const makeBand = (top: number, height: number, compensate: boolean): Element | null => {
    const adjusted = compensate ? top + height : top;
    const visible = adjusted - rect.top;
    if (visible + height <= 0 || visible >= src.clientHeight) return null;
    const band = document.createElement('div');
    band.className = 'jump-flash jump-flash-band';
    band.style.top = `${adjusted}px`;
    band.style.left = `${rect.left + paddingLeft}px`;
    band.style.width = `${src.clientWidth - paddingLeft - parseFloat(css.paddingRight)}px`;
    band.style.height = `${height}px`;
    document.body.append(band);
    return band;
  };
  if (webkitRowOffset && line === 0) {
    return makeBand(mirrorTop, mirrorHeight, false);
  }
  // WebKit 会把 textarea 选区反映到 document Selection，插入符矩形 + 一行行高即目标行；
  // 拿不到选区矩形（如查找条持有焦点）时回退镜像测量
  const sel = document.getSelection();
  if (sel && sel.rangeCount && (sel.anchorNode === src || sel.anchorNode?.parentNode === src)) {
    const caret = sel.getRangeAt(0).getBoundingClientRect();
    if (caret.height > 4) {
      return makeBand(caret.top, caret.height, webkitRowOffset);
    }
  }
  return makeBand(mirrorTop, mirrorHeight, webkitRowOffset);
}
