import mermaid from 'mermaid';

// 只在本地计算图形，不挂载 DOM，不注册外部图标、点击或 HTML 标签插件。
mermaid.initialize({
  startOnLoad: false, securityLevel: 'stricter', imageLabels: false, linkSchemes: [],
  secure: ['securityLevel', 'imageLabels', 'startOnLoad', 'secure', 'theme', 'themeVariables', 'fontFamily'],
  output: { cssVariables: false, dataAst: false },
  limits: { maxSourceLength: 24000, maxNodes: 350, maxEdges: 550, maxDepth: 32, maxOutputLength: 1500000, maxLayoutWork: 300000 },
  flowchart: { minNodeWidth: 44, wrappingWidth: 150, rankSpacing: 32, nodeSpacing: 28, diagramPadding: 10, padding: 11 },
});

self.onmessage = async ({ data }: MessageEvent<{ source: string; dark: boolean }>) => {
  const { source, dark } = data;
  const ink = dark ? '#e8f4f1' : '#192d2c';
  try {
    const { svg, width, height } = await mermaid.render('diagram', source, { config: {
      theme: 'base',
      themeVariables: {
        darkMode: dark, fontFamily: 'Segoe UI, Microsoft YaHei, sans-serif', fontSize: '15px',
        background: dark ? '#1c2929' : '#ffffff', lineColor: dark ? '#a5c9bf' : '#53736f',
        primaryColor: dark ? '#21463f' : '#e3f5ef', primaryBorderColor: dark ? '#74d8c5' : '#087970',
        secondaryColor: dark ? '#263d49' : '#e7f0ff', tertiaryColor: dark ? '#39322b' : '#fff4de',
        primaryTextColor: ink, nodeTextColor: ink, textColor: ink,
      },
    } });
    if (!(width > 0 && width <= 50000 && height > 0 && height <= 50000)) throw new RangeError();
    // 指明固有尺寸，窄栏缩放只影响显示，不降低导出图片的分辨率。
    const image = svg.replace(/^<svg [^>]+>/, tag => tag.replace(/ width="100%"/, ` width="${width}" height="${height}"`));
    self.postMessage({ svg: image, width, height });
  } catch (e) {
    const pos = e instanceof Error && /line (\d+), column (\d+)/i.exec(e.message);
    const limited = e instanceof RangeError || (e as { code?: string })?.code === 'LIMIT';
    self.postMessage({ error: limited ? '图表过大。' : pos ? `第 ${pos[1]} 行附近的图表语法有误。` : 'Mermaid 语法有误。' });
  }
};
