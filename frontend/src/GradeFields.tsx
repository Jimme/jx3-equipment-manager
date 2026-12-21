import type { Data } from './types';

export function Origin({data, value, change, label}: {data:Data; value:string; change:(id:string)=>void; label:string}) {
  return <select aria-label={label} required value={value} onChange={e=>change(e.target.value)}>
    {!value && <option value="">请选择周期</option>}
    {data.workspace.cycles.map(c=><option key={c.id} value={c.id}>{c.name}{c.archived?'（归档）':''}</option>)}
  </select>;
}

export function GradeOptions({data}:{data:Data}) {
  return <datalist id="used-grades">{data.grades.map(g=><option value={g} key={g}/>)}</datalist>;
}
