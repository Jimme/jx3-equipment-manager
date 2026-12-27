import {confirmRisk} from './Modal'
import { useState, useLayoutEffect } from 'react';
import { api } from './api';
import type { RaidCD, RaidEntry, Run } from './types';

const week = ['一','二','三','四','五','六','日'];
const shanghai = new Intl.DateTimeFormat('zh-CN', {
  timeZone:'Asia/Shanghai', month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'
});
type Rule = Omit<RaidEntry,'period'|'next'>;
function fields({key,name,visible,auto,days,time}: Rule): Rule {
  return {key,name:name.trim(),visible,auto,days:[...days].sort(),time};
}

export function RaidCDSettings({value,run,onDirty,blocked}: {
  value:RaidCD; run:Run; onDirty:(v:boolean)=>void; blocked:boolean
}) {
  const [pendingKey,setPendingKey] = useState<string>();
  const [switching,setSwitching] = useState(false);
  const [draft,setDraft] = useState<Rule>();
  const [original,remember]=useState<Rule>();
  const changed=JSON.stringify(draft&&fields(draft))!==JSON.stringify(original&&fields(original))
  useLayoutEffect(()=>onDirty(changed),[changed,onDirty]);
  const [revision,setRevision] = useState(0);
  const entries = value.entries ?? [];
  const locked = !!draft || blocked || value.clock_warning;
  function edit(rule?:Rule) {
    setDraft(rule);
    setRevision(value.version);
    remember(rule);
  }
  function save(rows:Rule[], message:string, deleteKey?:string) {
    return run(()=>api('/raid-cd/entries','PUT',{
      expected_version:draft ? revision : value.version, entries:rows.map(r=>({...fields(r),key:r.key||null})), delete_key:deleteKey
    }),message,()=>edit());
  }
  function move(index:number,delta:number) {
    const rows = [...entries];
    const target = index+delta;
    [rows[index],rows[target]]=[rows[target],rows[index]];
    save(rows,'已调整副本顺序');
  }
  const duplicate = draft && entries.some(e=>e.key!==draft.key && e.name.toLowerCase()===draft.name.trim().toLowerCase());
  return <div className="raid-settings">
    <div className="out-tools">
      <label className="check reset-toggle"><input type="checkbox" aria-label="副本 CD 自动重置" checked={switching?!value.enabled:value.enabled} disabled={locked} onChange={e=>{
        const enabled=e.target.checked;
        if(confirm(enabled?'为所有角色开启自动重置？从各副本的下一个重置点生效。':'关闭所有副本的自动重置？保留现有勾选。')) {
            setSwitching(true);
            void run(()=>api('/raid-cd','PUT',{enabled,expected_version:value.version}),'已更新总开关').finally(()=>setSwitching(false));
          }
      }}/>副本 CD 自动重置 <b>{value.enabled?'已开启':'已暂停'}</b></label>
      <small>全部账号 · 跨周期 · 上海时间</small></div><div className="out-tools"><b>首页显示 {entries.filter(e=>e.visible).length} / {entries.length}</b><small>所有账号共用 · 上海时间 · 显隐与顺序立即生效，隐藏保留进度</small>
      <button className="primary" disabled={locked||entries.length>=64} title={entries.length>=64?'最多 64 个副本':undefined} onClick={()=>edit({key:'',name:'',visible:true,auto:true,days:[0],time:'06:00'})}>添加副本</button>
    </div>
    {value.clock_warning&&<p role="alert">服务器时间异常，请先校准时钟。</p>}
    {draft&&<form className="raid-edit" onSubmit={event=>{
      event.preventDefault();
      if(!draft.name.trim()||duplicate||!draft.days.length||revision!==value.version)return;
      const rows=entries.map(e=>e.key===draft.key?draft:e);
      if(!draft.key) rows.push(draft);
      save(rows,'副本已保存');
    }}>
      <div className="out-tools">
        <small>编辑后点保存生效 · 上海时间</small><label>副本名称<input required autoFocus maxLength={20} value={draft.name} onChange={e=>setDraft({...draft,name:e.target.value})}/></label>
        <label className="check"><input type="checkbox" checked={draft.auto} onChange={e=>setDraft({...draft,auto:e.target.checked,days:draft.days.length?draft.days:[0],time:draft.time||'06:00'})}/>按计划重置</label>
        {draft.auto&&<label>重置时间<input type="time" required value={draft.time} onChange={e=>setDraft({...draft,time:e.target.value})}/></label>}
      </div>
      {draft.auto&&<div className="out-tools">{week.map((day,i)=><label className="check" key={day}><input type="checkbox" checked={draft.days.includes(i)} onChange={e=>{
        const days=e.target.checked?[...draft.days,i].sort():draft.days.filter(d=>d!==i);
        setDraft({...draft,days});
      }}/>周{day}</label>)}</div>}
      <div className="form-foot">
        {draft.key&&<button type="button" className="danger" disabled={revision!==value.version||value.clock_warning} onClick={async()=>{
          const saved=entries.find(e=>e.key===draft.key)
          if(saved&&await confirmRisk('删除「'+saved.name+'」并清除所有账号和角色（含归档）的这项进度？未保存的修改会丢弃，不能撤销。只想暂时不看，请取消并去掉显示勾选。'))
            void save(entries.filter(x=>x.key!==draft.key),'已删除副本',draft.key)
        }}>删除副本</button>}
        <button className="primary" disabled={!changed||!!duplicate||!draft.name.trim()||revision!==value.version||value.clock_warning||draft.auto&&!draft.days.length}>保存副本</button>
        <button type="button" onClick={()=>edit()}>取消</button>
        <small>{revision!==value.version?'配置已变化，请取消后重新编辑':duplicate?'名称已存在':draft.auto&&!draft.days.length?'请至少选一天':draft.auto&&!value.enabled?'总开关已关闭，当前不会自动重置':'修改保留已勾选进度'}</small>
      </div>
    </form>}
    {!entries.length?<p>还没有副本，添加后可在首页勾选进度。</p>:<div className="raid-row raid-columns"><b>首页显示　副本名称</b><b>重置计划</b><b>排序　　　操作</b></div>}
    {entries.map((e,i)=><div className="raid-row" key={e.key}>
      <label className="check"><input aria-label={'显示 '+e.name} type="checkbox" disabled={locked} checked={pendingKey===e.key?!e.visible:e.visible}
        onChange={()=>{
          setPendingKey(e.key);
          void save(entries.map(x=>x.key===e.key?{...x,visible:!e.visible}:x),e.visible?'已隐藏，保留进度':'已显示')
            .finally(()=>setPendingKey(undefined));
        }}/>{e.name}</label>
      <span>{e.auto&&!value.enabled?'自动重置已暂停 · 周'+e.days.map(i=>week[i]).join('、')+' '+e.time:e.auto?'周'+e.days.map(i=>week[i]).join('、')+' '+e.time:'手动重置'}
        {value.enabled&&e.auto&&e.next&&<small>下次（上海）{shanghai.format(new Date(e.next))}</small>}</span>
      <div className="out-tools">
        <button disabled={locked||!i} aria-label={'上移 '+e.name} onClick={()=>move(i,-1)}>↑</button>
        <button disabled={locked||i===entries.length-1} aria-label={'下移 '+e.name} onClick={()=>move(i,1)}>↓</button>
        <button disabled={locked} onClick={()=>edit(fields(e))}>编辑</button>

      </div>
    </div>)}
  </div>;
}
