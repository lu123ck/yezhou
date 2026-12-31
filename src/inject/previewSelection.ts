import { anchorFromRange, originalText, type TextAnchor } from './textAnchor';

// 预览会撤下选文包装并合并被拆开的 Text。位置只相对同一原节点计算，
// 不在页面上搜索同名文字，也不需要可写入本机的整段定位符。
function endpoint(node: Text, offset: number, end: boolean) {
  const slots = globalThis.__yezhouTextSlots!;
  let parent = node.parentNode;
  while (parent && slots.positions.has(parent)) parent = parent.parentNode;
  function* pieces(root: Node, id: symbol): Generator<Text> {
    for (const child of root.childNodes) {
      if (child instanceof Text) {
        if (slots.fragments.get(child) === id) yield child;
      } else if (slots.positions.get(child) === root) yield* pieces(child, id);
    }
  }
  let first = node;
  const id = slots.fragments.get(node);
  if (parent && id) {
    const run = [...pieces(parent, id)];
    first = run[0];
    for (const part of run) {
      if (part === node) break;
      offset += originalText(part).length;
    }
  }
  return () => {
    if (!parent || !first?.isConnected) return;
    const group = slots.fragments.get(first);
    if (!group) {
      let owner = first.parentNode;
      while (owner && slots.positions.has(owner)) owner = owner.parentNode;
      return owner === parent && offset <= first.length ? { node: first, offset } : undefined;
    }
    let remaining = offset;
    for (const part of pieces(parent, group)) {
      const length = originalText(part).length;
      if (remaining < length || (end && remaining === length)) {
        if (part.length) return { node: part, offset: remaining };
        return;
      }
      remaining -= length;
    }
  };
}

export function previewSelection({ start, end, text, container }: TextAnchor) {
  const left = endpoint(start.node, start.from, false), right = endpoint(end.node, end.to, true);
  return () => {
    const a = left(), b = right();
    if (!a || !b) return;
    const range = document.createRange();
    range.setStart(a.node, a.offset); range.setEnd(b.node, b.offset);
    const current = anchorFromRange(range);
    if (current?.container === container && current.text === text) return current;
  };
}
