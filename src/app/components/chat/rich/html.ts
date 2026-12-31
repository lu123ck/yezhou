import createDOMPurify from 'dompurify';

// 仅允许内联排版和 data: 图片；CSS 的 @import、url() 等也受此策略约束。
const policy = "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; " +
  "connect-src 'none'; object-src 'none'; frame-src 'none'; media-src 'none'; base-uri 'none'; form-action 'none'";
const defaults = `<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta charset="utf-8"><meta name="referrer" content="no-referrer">
<style>:where(html){color-scheme:light;color:#222;font:16px/1.55 system-ui,sans-serif}:where(body){background:#fff}</style>`;

const raster = /^data:image\/(?:png|apng|jpe?g|gif|webp|avif|bmp|x-icon)(?:;base64)?,/i;
const svgReference = /^(?:use|textPath|linearGradient|radialGradient|pattern|filter|feImage)$/i;

function sanitize(root: HTMLElement) {
  // 独立实例，避免预览的链接规则影响聊天正文的清理。
  const purifier = createDOMPurify(window);
  if (!purifier.isSupported) throw new Error();
  purifier.addHook('uponSanitizeAttribute', (el, attr) => {
    if (attr.attrName === 'src') {
      attr.keepAttr = el.localName === 'img' && raster.test(attr.attrValue);
    } else if (attr.attrName === 'href' || attr.attrName === 'xlink:href') {
      // 仅保留 SVG 内嵌位图和图元间的片段引用，移除导航链接。
      attr.keepAttr = el.namespaceURI === 'http://www.w3.org/2000/svg' && (el.localName === 'image'
        ? raster.test(attr.attrValue) : svgReference.test(el.localName) && /^#[^\s#]+$/.test(attr.attrValue));
    }
  });
  purifier.sanitize(root, {
    IN_PLACE: true, WHOLE_DOCUMENT: true,
    USE_PROFILES: { html: true, svg: true, svgFilters: true }, ADD_TAGS: ['use'],
    FORBID_TAGS: [
      'base', 'meta', 'link', 'script', 'iframe', 'object', 'embed', 'template', 'audio', 'video', 'source', 'track',
      'form', 'area', 'dialog', 'foreignobject', 'animate', 'animatecolor', 'animatemotion', 'animatetransform', 'set', 'mpath',
    ],
    FORBID_ATTR: [
      'srcset', 'srcdoc', 'poster', 'background', 'cite', 'usemap', 'ismap', 'ping', 'target', 'download',
      'action', 'form', 'formaction', 'autofocus', 'contenteditable', 'command', 'commandfor',
      'popover', 'popovertarget', 'popovertargetaction',
    ],
  });
  for (const control of root.querySelectorAll('input,button,textarea,select')) control.setAttribute('disabled', '');
}

// 结果只用作 sandbox=""、referrerPolicy="no-referrer" 的 iframe srcDoc。
export function previewDocument(source: string): string {
  if (source.length > 500_000) throw new Error('内容超过 50 万字符的预览上限。');
  try {
    // 在 template 的惰性文档内按整页解析，保留 head 样式和 body 属性；清理前不加载资源。
    const inert = document.createElement('template').content.ownerDocument;
    const html = inert.createElement('html');
    html.innerHTML = source;
    if (html.getElementsByTagName('*').length > 10_000) throw new Error();
    sanitize(html);
    const head = html.firstElementChild, body = html.lastElementChild;
    if (head?.localName !== 'head' || body?.localName !== 'body' || (!body.childElementCount && !body.textContent?.trim())) {
      throw new Error();
    }
    // 不沿用 html/head 上的属性，确保任何不可信的内容都在 CSP 之后。
    return `<!doctype html><html><head>${defaults}${head.innerHTML}</head>${body.outerHTML}</html>`;
  } catch {
    throw new Error('静态预览加载失败。');
  }
}
