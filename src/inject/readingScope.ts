import { exclude } from './domElements';

// 折叠标题是可读文本。原有事件、隐藏和表单写入仍按控件处理。
export const readingExclude = exclude.split(',').filter(s => s.trim() !== 'summary').join(',');
export function closedDetails(target: Element) {
  for (let p = target.parentElement; p; p = p.parentElement) {
    if (p.localName === 'details' && !p.hasAttribute('open') && !p.querySelector(':scope > summary')?.contains(target)) return true;
  }
  return false;
}
