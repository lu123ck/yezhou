import type { ToolSpec } from '@/core/tools/types';
import { checkedScene, explainOnImage, MAX_SCENE_CHARS, MAX_SCENE_DURATION, MAX_SCENE_STEPS, MAX_SCENE_SVG,
  MAX_SCENE_TEXT, MAX_SCENE_TITLE, MAX_STEP_TEXT } from './scene';
import { plainLabel, selectorOf } from './dom';
import { MAX_GROUP_NAME } from './program';

const brief = '网页分步演示。原图默认 overlay。各模式坐标默认 0–100；指定 width,height 后，图层、动线、文字、focus 和 at 共用画幅坐标。每步支持 text 讲解、focus 聚焦和 svg 动画。';
const draw = `svg 为内部图元字符串，不含外层 svg、style、id、url、图片、事件或脚本。支持 g,rect,circle,ellipse,line,path,polygon,polyline,text,tspan，图元内可用 animate、animateMotion、animateTransform，例如 <circle r="1" fill="#eb8b21"><animateMotion path="M10 65 Q40 20 85 45" dur="2s" fill="freeze"/></circle>。文字例 <text x="10" y="20" font-size="3">起点</text>。单个演示序列化后最多 ${MAX_SCENE_CHARS} 字符；标题 ${MAX_SCENE_TITLE}、正文 ${MAX_SCENE_TEXT}、每步说明 ${MAX_STEP_TEXT} 字符，最多 ${MAX_SCENE_STEPS} 步，每步 0.25–${MAX_SCENE_DURATION} 秒。每个 SVG 片段最多 ${MAX_SCENE_SVG} 字符、320 个节点、80 个动画。`;
export function sceneHelp(full: boolean) {
  return '网页演示接口 dom.scene(组名,元素ref,{title,placement,text,svg,steps}) 支持原图叠加、替换、嵌入或浮窗。' + (full
    ? `const img=await dom.figure(图号) 对应提问时的图片，唯一时图号可省略。await dom.query('img') 的 items 含 rect、image:{width,height,alt?,inViewport}。例 dom.scene('演示',img.ref,{title:'过程',placement:'overlay',steps:[{text:'起点',focus:[10,10,20,30],svg:'<circle cx="20" cy="25" r="2"/>',duration:5}]})。所有位置默认坐标 0–100；width,height 成对指定统一画幅，如原图像素尺寸。overlay 在原图上叠加；replace 替换、before/after 插入、float 浮窗（支持 body 的 ref）限用户明确要求。顶层 svg 贯穿全程，步骤 svg 仅在本步播放，keep:true 保留末帧至后续步骤，聚焦框仅在当前步显示。overlay 的 at:[x,y] 指定步骤编号位置。普通图可点击编号跳转，链接图保留原点击，使用下方控制条。含控件的图文可在前后插入演示。${draw} const [b]=await dom.items('演示') 返回已有演示，含 scene、实测 width,height,steps,seconds、画幅与绘制范围 drawing、排版提示 warning?。局部更新例 dom.update(b.ref,{scene:{steps:新步骤}})。ref 仅在当前脚本有效。`
    : 'placement:overlay/replace/before/after/float。坐标统一默认0–100或显式 width,height。顶层 svg 常驻，steps:[{text,focus:[左,上,宽,高],svg,keep?,duration:秒}]。');
}

// 声明式入口和编程入口共用文档绑定、元素引用、提交、回读和存储机制。
export function sceneTool(script: ToolSpec, simple = false): ToolSpec {
  const text = (description: string) => ({type:'string',description});
  const simpleHelp = `在当前网页原图上播放分步动画。steps 为 1–${MAX_SCENE_STEPS} 条讲解文字，每步最多 ${MAX_STEP_TEXT} 字符，整个演示最多 ${MAX_SCENE_CHARS} 字符。`;
  return {
    name:'show_scene', label:'网页演示', brief:simple ? simpleHelp : brief,
    description: simple ? simpleHelp : brief + 'figure 与 view_image 共用本轮图片 index，rect 是图片在视口中的位置和尺寸。顶层 svg 贯穿全程，步骤 svg 仅在本步播放，keep:true 可保留本步末帧。update 按组名局部更新。run_script 提供 dom.scene(组名,元素ref,演示对象)。' + draw,
    parameters: simple ? {type:'object',properties:{title:text('标题'),steps:{type:'array',items:{type:'string'},description:'各步骤讲解，字符串数组'}},
      required:['steps'],additionalProperties:false} : { type:'object', additionalProperties:false, properties: {
      title:text('演示标题'),
      steps:{type:'array',description:`按顺序播放的讲解步骤，1–${MAX_SCENE_STEPS} 步，每一步独立计时。`,items:{type:'object',additionalProperties:false,properties:{
        text:text('本步说明'), focus:{type:'array',items:{type:'number'},description:'[左,上,宽,高]，默认 0–100；自定画幅时用画幅坐标'},
        at:{type:'array',items:{type:'number'},description:'overlay 可选 [x,y]，指定步骤编号在原图中的位置。普通图可点击跳转，链接图保留原点击'},
        svg:text('本步的图元和动画；顶层 svg 为公共图层'), keep:{type:'boolean',description:'后续步骤继续显示本步 svg 的末帧，聚焦框只在本步显示'},
        duration:{type:'number',description:`0.25–${MAX_SCENE_DURATION} 秒，默认取演示 duration 或按文字长度计算`} } }},
      placement:{type:'string',enum:['overlay','replace','before','after','float'],description:'原图默认 overlay，其他元素默认 after。替换、前插、后插和可拖动浮窗限用户明确要求'},
      figure:{type:'integer',description:'提问视口内的图片 index，唯一时可省略。与 view_image 编号相同'},
      selector:text('匹配唯一目标，如 #chart、article h2。selector、figure、update 最多一项；浮窗可省略目标。'),
      text:text('常驻说明，也可仅用文字做浮窗'),svg:text('贯穿全部步骤的公共图元'),
      width:{type:'number',description:'坐标宽度 1–32000，默认 100，与 height 成对出现'},height:{type:'number',description:'坐标高度 1–32000，默认 100；自定画幅如 800×450'},
      duration:{type:'number',description:`单图时长或每一步默认秒数，0.25–${MAX_SCENE_DURATION}`},
      loop:{type:'boolean', description:'循环播放'}, color:text('聚焦框强调色，如 #368476'),
      update:text('已有演示的组名，支持局部更新。run_script 的 await dom.items(组名) 返回已有演示。'),
      save:{type:'string',enum:['page','temporary']},
    }},
    async execute({figure, selector, update, save, ...raw}, ctx) {
      if (simple && (figure !== undefined || selector !== undefined || update !== undefined || save !== undefined || !Array.isArray(raw.steps)
        || raw.steps.some(s => typeof s !== 'string') || Object.keys(raw).some(k => k !== 'steps' && k !== 'title'))) throw new Error('当前原图演示仅接受 steps 讲解字符串数组和可选 title。run_script 提供 dom.scene 接口。');
      if ([figure,selector,update].filter(v => v !== undefined).length > 1) throw new Error('figure、selector、update 最多指定一项。');
      if (figure !== undefined && (!Number.isSafeInteger(figure) || figure < 0)) throw new Error('figure 为提问时的插图号，限非负整数。');
      const scene = checkedScene(raw,update !== undefined);
      if (update === undefined && ctx.domSession?.figures?.images.length && explainOnImage(ctx.requestText)) scene.placement = 'overlay';
      const data = JSON.stringify(scene);
      let code: string;
      if (update !== undefined) {
        const group = plainLabel(update,MAX_GROUP_NAME,'演示组名');
        code = `const items=await dom.items(${JSON.stringify(group)});if(items.length!==1||items[0].kind!=='scene')throw Error('update 对应的 dom.items 结果须恰好为一个演示。');dom.update(items[0].ref,{scene:${data}})`;
      } else {
        const query = selector !== undefined ? selectorOf(selector) : figure === undefined && scene.placement === 'float' ? 'body' : undefined;
        const name = (scene.title ?? '网页演示').slice(0,MAX_GROUP_NAME).replace(/[\ud800-\udbff]$/, '').trimEnd();
        const target = query ? `const {items}=await dom.query(${JSON.stringify(query)},{limit:2,textLimit:0});if(items.length!==1)throw Error('选择器未匹配到唯一目标。'); const el=items[0];`
          : `const el=await dom.figure(${figure ?? ''});`;
        code = `${target}const name=${JSON.stringify(name)};if(dom.groups.some(g=>g.name===name))throw Error('此组名已存在。新建组名取自标题的前 ${MAX_GROUP_NAME} 个字符，update 指定已有组名。');dom.scene(name,el.ref,${data});return {group:name};`;
      }
      if (save !== undefined && save !== 'temporary' && save !== 'page') throw new Error('演示可保存在本页（page）或临时展示（temporary）。');
      return script.execute({code,save},ctx);
    },
  };
}
