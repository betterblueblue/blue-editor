import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearJumpFlash, flashJumpTargets, flashSourceLine } from '../jumpFlash';

describe('jumpFlash 大纲跳转高亮', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }));
  afterEach(() => {
    clearJumpFlash();
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  const makeEl = () => {
    const div = document.createElement('div');
    document.body.append(div);
    return div;
  };

  it('着色后停留约 800ms，再 400ms 淡出移除', () => {
    const target = makeEl();
    flashJumpTargets([target]);
    expect(target.classList.contains('jump-flash')).toBe(true);
    vi.advanceTimersByTime(800);
    expect(target.classList.contains('jump-flash-out')).toBe(true);
    vi.advanceTimersByTime(400);
    expect(target.classList.contains('jump-flash')).toBe(false);
    expect(target.classList.contains('jump-flash-out')).toBe(false);
  });

  it('手动滚动立即清除（跳转自身的滚动在宽限期内不打断）', () => {
    const target = makeEl();
    flashJumpTargets([target]);
    window.dispatchEvent(new Event('scroll'));
    expect(target.classList.contains('jump-flash')).toBe(true);
    vi.advanceTimersByTime(150);
    window.dispatchEvent(new Event('scroll'));
    expect(target.classList.contains('jump-flash')).toBe(false);
    vi.advanceTimersByTime(2000);
    expect(target.classList.contains('jump-flash-out')).toBe(false);
  });

  it('输入（编辑）立即清除', () => {
    const target = makeEl();
    flashJumpTargets([target]);
    document.dispatchEvent(new Event('input', { bubbles: true }));
    expect(target.classList.contains('jump-flash')).toBe(false);
  });

  it('连点重播：旧目标清除、新目标重新计时', () => {
    const first = makeEl();
    const second = makeEl();
    flashJumpTargets([first]);
    vi.advanceTimersByTime(500);
    flashJumpTargets([second]);
    expect(first.classList.contains('jump-flash')).toBe(false);
    expect(second.classList.contains('jump-flash')).toBe(true);
    vi.advanceTimersByTime(800);
    expect(second.classList.contains('jump-flash-out')).toBe(true);
    vi.advanceTimersByTime(400);
    expect(second.classList.contains('jump-flash-out')).toBe(false);
  });

  it('空目标列表不产生任何副作用', () => {
    flashJumpTargets([null, undefined]);
    expect(document.querySelectorAll('.jump-flash').length).toBe(0);
  });

  it('临时元素（removeOnStop）在淡出后从 DOM 移除', () => {
    const band = document.createElement('div');
    document.body.append(band);
    flashJumpTargets([{ el: band, ephemeral: true }]);
    vi.advanceTimersByTime(1200);
    expect(band.isConnected).toBe(false);
    expect(document.querySelectorAll('.jump-flash').length).toBe(0);
  });

  it('源码色带：无真实布局时跳过（无精确锚点不硬造）', () => {
    const src = document.createElement('textarea');
    document.body.append(src);
    expect(flashSourceLine(src, 0)).toBeNull();
    expect(document.querySelectorAll('.jump-flash-band').length).toBe(0);
  });
});
