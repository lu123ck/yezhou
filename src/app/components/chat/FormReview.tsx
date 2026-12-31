import { useState } from 'react';
import { Globe, PenLine } from 'lucide-react';
import { fieldLabel, fieldProblem, isMultiline, MAX_VALUE, type FormChange, type FormProposal } from '@/core/forms/protocol';
import { displayConfig, multiValue } from '@/core/forms/config';
import { Modal } from '../ui';

export interface PendingForm extends FormProposal {
  finish: (changes: FormChange[] | null) => void;
}

export function FormReview({ proposal, active }: { proposal: PendingForm; active: boolean }) {
  const { origin, entries, finish } = proposal;
  const config = entries.every(e=>!!e.field.control);
  const [rows, setRows] = useState(() => entries.map(({ field, value }) => ({ field, value, include: config || !field.filled })));
  const selected = rows.filter(r => r.include);
  const ready = active && selected.length > 0 && selected.every(r => !fieldProblem(r.field, r.value));
  const cancel = () => finish(null);
  function update(index: number, patch: { value?: string; include?: boolean }) {
    setRows(prev => prev.map((row, i) => i === index ? { ...row, ...patch } : row));
  }
  return <Modal title={config?'核对网页配置':'核对填表内容'} close={cancel}>
    <div className="form-site line"><Globe size={15}/><b dir="ltr">{origin}</b></div>
    {proposal.embedded && <small>嵌入的配置面板：<bdi>{proposal.embedded}</bdi></small>}
    <small>{config?'只应用勾选项，模型会核对选中结果。网站可能自动保存或重新计价，提交和下单由你操作。':'可编辑或取消勾选。模型只核对原样填入的建议，你的修改不会发给模型。网站可能自动保存或搜索，发送和提交由你操作。'}</small>
    <div className={`form-fields${config?' form-config':''}`} role="group" aria-label={config?'配置项目':'待填项目'}>
      {rows.map(({ field, value, include }, i) => {
        const error = include && fieldProblem(field, value);
        const name = fieldLabel(field);
        const props = { value, disabled: !include, 'aria-label': name, 'aria-invalid': !!error, autoComplete: 'off',
          onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => update(i, { value: e.target.value }) };
        const maxLength = Math.min(MAX_VALUE, field.maxLength ?? MAX_VALUE);
        return <div key={field.id} className="form-field" data-selected={include}>
          <label><input type="checkbox" checked={include} aria-label={`${config?'应用':'填写'} ${name}`} onChange={e => update(i, { include: e.target.checked })}/>
            <span dir="auto">{name}{config && field.kind==='number' && field.hint && `（${field.hint}）`}{field.required && <span className="required"> *</span>}</span>
            {field.filled && !config && <small>{include ? '将覆盖' : '已有内容'}</small>}
          </label>
          {config && <div className="previous-choice">当前：<bdi>{field.current==null?'未读到':displayConfig(field.current)}</bdi></div>}
          {config && !!field.path?.length && <small dir="auto">将选择：{[...field.path,value].join(' / ')}</small>}
          {field.focused && <small>识别时光标所在的输入框</small>}
          {field.hint && !(config && field.kind==='number') && <small dir="auto">{field.hint}</small>}
          {field.control==='multi' ? <select {...props} multiple value={multiValue(value) || []} onChange={e=>update(i,{value:JSON.stringify(Array.from(e.target.selectedOptions,o=>o.value))})}>
            {field.options?.map(option=><option key={option} value={option}>{option}</option>)}
          </select> : field.options ? <select {...props}>{field.options.map(option => <option key={option} value={option} disabled={field.branches?.includes(option)}>{option}</option>)}</select>
            : isMultiline(field) ? <textarea {...props} rows={3} maxLength={maxLength} spellCheck={false}/>
            : <input {...props} type={field.kind === 'editor' ? 'text' : field.kind} min={field.min} max={field.max} step={field.step} maxLength={maxLength} spellCheck={false}/>}
          {error && <small className="error" role="alert">{error}</small>}
        </div>;
      })}
    </div>
    {config && !!proposal.prices?.length && <div className="form-quote"><span>更改前报价</span><b dir="auto">{proposal.prices.slice(0,2).join(' · ')}</b></div>}
    {!active && <small className="warning" role="alert">请回到原网页继续填写。</small>}
    <footer className="actions form-actions">
      <button type="button" className="ghost" onClick={cancel}>取消</button>
      <button type="button" className="primary" disabled={!ready} onClick={() => {
        if (ready) finish(selected.map(r => ({ id: r.field.id, value: r.value })));
      }}><PenLine size={15}/>{config?'应用':'填入'} {selected.length} 项</button>
    </footer>
  </Modal>;
}
