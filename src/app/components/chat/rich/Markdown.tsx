import { Component, createContext, Fragment, lazy, memo, Suspense, useContext, type ReactNode } from 'react';
import type { TextLocation } from '@/shared/types';
import { locationQuery } from '@/core/agent/locations';
import { PageLink } from './PageLink';
import { decodeHTMLStrict } from 'entities';
import type { Token, Tokens } from 'marked';
import { CodeBlock, CopyButton } from './CodeBlock';
import { mathFence } from './math';
import { isClosedFence, linkTarget, parseMessage, standalonePreview, tableText } from './parse';
import './markdown.css';

const Locations = createContext<TextLocation[] | undefined>(undefined);
function Emphasis({ tokens, children }: { tokens: Token[]; children: ReactNode }) {
  const locations = useContext(Locations);
  const query = locations && locationQuery(tokens);
  const target = query && locations?.find(l => l.query === query);
  return <strong>{target ? <PageLink target={target}>{children}</PageLink> : children}</strong>;
}

const Formula = lazy(() => import('./Formula'));
function formula(tex: string, raw: string, display: boolean, linked = false) {
  return <Suspense fallback={raw}><Formula tex={tex} raw={raw} display={display} linked={linked}/></Suspense>;
}

function table(node: Tokens.Table) {
  const cells = (row: Tokens.TableCell[], Cell: 'th' | 'td') => row.map((cell, i) =>
    <Cell key={i} style={{ textAlign: cell.align ?? 'start' }}>{render(cell.tokens)}</Cell>);
  return <div className="chat-table">
    <div className="table-scroll" tabIndex={0} role="region" aria-label="表格，可滚动查看">
      <table><thead><tr>{cells(node.header, 'th')}</tr></thead><tbody>
        {node.rows.map((row, i) => <tr key={i}>{cells(row, 'td')}</tr>)}
      </tbody></table>
    </div>
    <CopyButton label="复制表格" value={() => tableText(node)}/>
  </div>;
}

// 由分词结果创建有限的 React 元素，不把原始 HTML、公式或图表混进同一段 innerHTML。
function part(t: Token, streaming: boolean, linked: boolean): ReactNode {
  switch (t.type) {
    case 'space': case 'def': return null;
    case 'escape': return t.text;
    case 'text': return t.tokens ? render(t.tokens, streaming, linked) : decodeHTMLStrict(t.text);
    case 'paragraph': return <p>{render(t.tokens, streaming)}</p>;
    case 'heading': {
      const Heading = `h${t.depth}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
      return <Heading>{render(t.tokens, streaming)}</Heading>;
    }
    case 'blockquote': return <blockquote>{render(t.tokens, streaming)}</blockquote>;
    case 'list': {
      const items = (t.items as Tokens.ListItem[]).map((item, i) =>
        <li key={i} className={item.task ? 'chat-task' : undefined}>{render(item.tokens, streaming)}</li>);
      return t.ordered ? <ol start={t.start || 1}>{items}</ol> : <ul>{items}</ul>;
    }
    case 'checkbox': return <input type="checkbox" readOnly disabled checked={t.checked} aria-label={t.checked ? '已完成' : '待完成'}/>;
    case 'hr': return <hr/>;
    case 'br': return <br/>;
    case 'strong': return linked ? <strong>{render(t.tokens, streaming, true)}</strong>
      : <Emphasis tokens={t.tokens ?? []}>{render(t.tokens, streaming)}</Emphasis>;
    case 'em': return <em>{render(t.tokens, streaming, linked)}</em>;
    case 'del': return <del>{render(t.tokens, streaming, linked)}</del>;
    case 'link': {
      const target = !linked && linkTarget(t.href);
      return target ? <a href={target} target="_blank" rel="noopener noreferrer">{render(t.tokens, streaming, true)}</a> : render(t.tokens, streaming, true);
    }
    case 'image': return t.text || '图片';
    case 'html': return /^<br\s*\/?>$/i.test(t.raw) ? <br/> : t.raw;
    case 'codespan': return <code>{t.text}</code>;
    case 'table': return table(t as Tokens.Table);
    case 'blockMath': case 'inlineMath': return formula(t.text, t.raw, t.display, linked);
    case 'code': {
      const language = (t.lang || '').trim().split(/\s/)[0].slice(0, 32).toLowerCase();
      const ready = isClosedFence(t.raw);
      const tex = ready && mathFence(t.text, language);
      if (tex) return formula(tex, t.text, true);
      return <CodeBlock source={t.text} language={language} ready={ready} streaming={streaming}/>;
    }
    default: return t.raw;
  }
}
function render(tokens: Token[] = [], streaming = false, linked = false): ReactNode {
  return tokens.map((t, i) => <Fragment key={`${i}:${t.type}`}>{part(t, streaming, linked)}</Fragment>);
}

// 提问保留原有纯文本样式，只排版确实处在普通文字中的数学内容，编辑仍拿原字符串。
export const QuestionText = memo(function QuestionText({ text }: { text: string }) {
  if (!/\$|\\[[(]|\\begin\{/.test(text)) return text;
  try {
    return parseMessage(text).map((t, i) => {
      if (t.type === 'blockMath') return <Fragment key={i}>{formula(t.text, t.raw, true)}{t.raw.match(/\n+$/)?.[0]}</Fragment>;
      if (t.type !== 'paragraph' || !t.tokens || !t.raw.startsWith(t.text) || t.tokens.map(token => token.raw).join('') !== t.text) return t.raw;
      return <Fragment key={i}>{t.tokens.map((token, j) => token.type === 'inlineMath'
        ? <Fragment key={j}>{formula(token.text, token.raw, token.display)}</Fragment> : token.raw)}{t.raw.slice(t.text.length)}</Fragment>;
    });
  } catch { return text; }
});

// 某一条旧消息格式异常时不影响其余会话和输入框。
export class MessageBoundary extends Component<{ text: string; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? <span className="raw-message">{this.props.text}</span> : this.props.children; }
}

export const Markdown = memo(function Markdown({ text, streaming, locations }: { text: string; streaming: boolean; locations?: TextLocation[] }) {
  let content: ReactNode;
  try {
    const kind = !streaming && standalonePreview(text);
    content = kind ? <CodeBlock language={kind} source={text} ready/> : render(parseMessage(text), streaming);
  } catch { content = <span className="raw-message">{text}</span>; }
  return <div className="markdown"><MessageBoundary text={text}>
    <Locations.Provider value={locations}>{content}</Locations.Provider>
  </MessageBoundary></div>;
});
