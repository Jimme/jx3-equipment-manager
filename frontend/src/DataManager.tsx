import {confirmRisk} from './Modal'
import { Library } from './Outfit';
import { Tabs } from './Tabs';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from './api';
import type { BackupFile, DataPreview, Run } from './types';

const recoveryKey='jx3-pending-restore'
type Receipt={id:string;name:string}
let fallbackReceipt:Receipt|null=null
function lastReceipt():Receipt|null{
  try{return JSON.parse(localStorage.getItem(recoveryKey)||'null')??fallbackReceipt}catch{return fallbackReceipt}
}
function remember(value:Receipt|null){
  fallbackReceipt=value
  try{if(value)localStorage.setItem(recoveryKey,JSON.stringify(value));else localStorage.removeItem(recoveryKey)}catch{/* in-memory fallback */}
}

function backupLabel(backup:BackupFile){
  return new Date(backup.created_at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',fractionalSecondDigits:3})+' · '+backup.name.replace(/\.sqlite3$/,'').slice(-7)
}
function getBackup(file:BackupFile){
  return download('/api/data/backups/'+encodeURIComponent(file.name)+'?expected='+encodeURIComponent(file.revision),file.name)
}
const onlineLimit = 32 * 1024 * 1024;

async function download(url: string, fallback: string) {
  const response=await fetch(url);
  if(!response.ok) {const error=await response.json().catch(()=>({}));throw new Error(error.detail??'下载失败，请重试');}
  const blob=await response.blob();
  const name=response.headers.get('Content-Disposition')?.match(/filename="([^"]+)"/)?.[1]??fallback;
  const object=URL.createObjectURL(blob);
  const link=document.createElement('a');link.href=object;link.download=name;document.body.appendChild(link);link.click();link.remove();
  window.setTimeout(()=>URL.revokeObjectURL(object),30000);
  return blob.size;
}

export function DataManager({ run, pending, close, replaced }: { run: Run; pending: boolean; close: () => void; replaced: () => void }) {
  const [backups,setBackups]=useState<BackupFile[]>([]);
  const [listError,setListError]=useState('');
  const [preview,setPreview]=useState<DataPreview|null>(null);
  const [confirmed,setConfirmed]=useState(false);
  const [visible,setVisible]=useState(20);
  const [filename,setFilename]=useState('');
  const [reading,read]=useState(true)
  const [source,server]=useState(''),[version,setVersion]=useState(''),[lastRead,stamp]=useState('')
  const [expired,expire]=useState(false)
  const [receipt,setReceipt]=useState(lastReceipt)
  const [retry,setRetry]=useState<BackupFile>()
  const [lost,setLost]=useState(false)
  function track(next:Receipt|null){remember(next);setReceipt(next)}
  useEffect(()=>{
    const sync=()=>{setLost(false);fallbackReceipt=null;setReceipt(lastReceipt());setConfirmed(false);expire(true)}
    window.addEventListener('storage',syncReceipt)
    function syncReceipt(e:StorageEvent){if(e.key===recoveryKey)sync()}
    return ()=>window.removeEventListener('storage',syncReceipt)
  },[])
  const list=useRef<HTMLDivElement>(null),offset=useRef(0)
  const readSeq=useRef(0)
  async function readBackups() {
    const seq=++readSeq.current;read(true)
    try {
      const list=await api<BackupFile[]>('/data/backups');
      if(seq!==readSeq.current)return
      setBackups([...list].sort((a,b)=>Date.parse(b.created_at)-Date.parse(a.created_at)));
      stamp(new Date().toLocaleTimeString('zh-CN'));setListError('');
    } catch (e) {
      if(seq!==readSeq.current)return
      setListError(e instanceof Error ? e.message : '备份列表读取失败');
    }finally{if(seq===readSeq.current)read(false)}
  }
  useEffect(()=>{void readBackups();},[]);
  function install(value: DataPreview, name: string,path="") {if(list.current)offset.current=list.current.scrollTop;server(path);expire(false);setPreview(value);setConfirmed(false);setFilename(name);}
  const [tab,select]=useState(0)
  const tabs=<Tabs labels={['备份与恢复','个人装备资料库']} title="数据管理" active={tab} select={select}/>
  async function checkFile(backup:BackupFile){
    try{
      const list=await api<BackupFile[]>('/data/backups')
      if(!backup.revision||!list.some(x=>x.name===backup.name&&x.revision===backup.revision))throw new Error('备份已改变或移除')
    }catch(e){setListError('核对失败，请刷新后重选');throw e}
  }
  async function previewFile(path:string,name:string,revision:string){
    try{
      const next=await api<DataPreview>(path+'/restore-preview?expected='+encodeURIComponent(revision),'POST')
      setVersion(revision);install(next,name,path)
    }catch(e){setListError('预览失败，请刷新后重选');setPreview(null);setConfirmed(false);throw e}
  }
  if(receipt)return <section className="restore-receipt">
    <h3>整体替换结果待核对</h3><p>{receipt.name}</p>
    <p>请先核对原请求，不会重复执行替换。可以关闭后再回来。</p>
    {lost?<><p>原预览已失效。请先刷新查看当前账号和记录，再决定是否重新预览。</p>
      <button onClick={()=>void run(async()=>{replaced()},'已重读，请核对当前数据',()=>{track(null);close()})}>刷新并查看当前工作空间</button></>:
    <button className="primary" disabled={pending} onClick={()=>void run(async()=>{
      const status=await api<{state:string}>('/data/changes/'+encodeURIComponent(receipt.id)+'/resolve','POST')
      if(status.state==='expired'){setLost(true);throw new Error('无法确认该次替换，请查看当前记录。')}
      if(status.state==='applied'){replaced();track(null);setPreview(null);return}
      if(status.state!=='cancelled')throw new Error('核对未完成，请重试')
      track(null);expire(true);setConfirmed(false)
      throw new Error('上次替换未执行，已取消原请求。请重新预览。')
    },'核对完成，请查看当前数据',()=>{if(!lastReceipt())close()})}>核对替换结果</button>}
  </section>
  if(tab===1)return <>{tabs}<Library run={run}/></>
  if(preview) return <section aria-label="工作空间替换预览">
    <div className="restore-scroll" tabIndex={0}><h3>{preview.kind==='import'?'JSON 导入预览':'数据库恢复预览'}</h3><p className="hint">文件：{filename} {source&&backups.filter(b=>b.revision===version).map(b=><span key={b.name}>{backupLabel(b)}（上海）</span>)}</p>
    <p className="replacement-note">替换整个工作空间，不合并。账号、角色、装备、库存、掉落和周期配置均以文件为准。确认前会自动备份当前数据；校验或保存失败不会部分替换。</p>
    <div className="restore-impact">
      {preview.rule_changes?.map(({id,name,rows})=>{
        return <RuleChanges key={preview.preview_id+id} rows={rows} name={name}/>
      })}
      {!!preview.repairs?.length&&<details open className="replacement-note"><summary>副本修正 {preview.repairs.length} 项 · 原备份保留</summary>
      仅在确认整体替换后应用，已撤回无效手填，请重新核对。{preview.repairs.map((v,i)=><p key={i}>{v}</p>)}</details>}
      <b>记录变化</b>{(['added','changed','deleted'] as const).map((k,i)=><span key={k} className={i===2?'loss':''}>{['新增','修改','删除'][i]} {preview.changes.reduce((a,c)=>a+c[k],0)}</span>)}
      {preview.changes.some(c=>c.deleted>0)&&<strong className="loss">删除涉及 {preview.changes.filter(c=>c.deleted).map(c=>c.label+' ×'+c.deleted).join('、')}</strong>}
    </div><p>在线替换保留当前个人装备资料库。以下数量按人或件统计，增删改按记录统计。</p>
    <div className="config-scroll"><table className="daily-table"><thead><tr><th>内容</th><th>当前</th><th>替换后</th></tr></thead><tbody>{Object.keys(preview.before).map(key=><tr key={key}><th>{key}</th><td>{preview.before[key]}</td><td>{preview.after[key]}</td></tr>)}</tbody></table></div>
    <details className="optional-fields menu-disclosure"><summary>查看名称与记录变化</summary>{Object.entries(preview.names).map(([label,names])=><p className="hint" key={label}>{label}（各最多 20 项）：{names.before.join('、')||'无'} → {names.after.join('、')||'无'}</p>)}
    <div className="config-scroll"><table className="daily-table"><thead><tr><th>内容</th><th>新增</th><th>修改</th><th>删除</th></tr></thead><tbody>{preview.changes.filter(c=>c.added||c.deleted||c.changed).map(change=><tr key={change.label}><th>{change.label}</th><td className={change.added?"gain":""}>{change.added}</td><td>{change.changed}</td><td className={change.deleted?"loss":""}>{change.deleted}</td></tr>)}</tbody></table></div>
    </details></div>
    <div className="restore-actions">
    {expired?<p role="status">预览已失效。
      {source?<button onClick={()=>void run(async()=>previewFile(source,filename,version),'已重新预览，请核对',undefined,false)}>重新预览</button>:'请返回并重新选择文件。'}</p>:preview.unchanged?<p className="hint">文件内容与当前数据相同，无需替换。</p>:<label className="check"><input type="checkbox" aria-label="确认整体替换工作空间" checked={confirmed} disabled={pending} onChange={e=>setConfirmed(e.target.checked)}/>我确认使用这份文件整体替换当前工作空间。</label>}
    <div className="dialog-actions"><button disabled={pending} onClick={()=>{setPreview(null);setConfirmed(false);requestAnimationFrame(()=>{if(list.current)list.current.scrollTop=offset.current});}}>返回</button><button className="primary" disabled={pending||expired||!confirmed||preview.unchanged} onClick={()=>void run(async()=>{
      if(lastReceipt()){setReceipt(lastReceipt());return}
      track({id:preview.preview_id,name:filename})
      try{await api<{backup:string|null}>(`/data/changes/${preview.preview_id}/apply`,'POST',{confirm_replace:true})}catch(e){
        setConfirmed(false)
        if(e instanceof ApiError&&[404,409,422].includes(e.status)){track(null);expire(true)}
        throw e
      }
      track(null);replaced();
    },'工作空间已替换，原数据已自动备份',close)}>确认替换并备份</button></div></div>
  </section>;
  return <section aria-label="数据与备份">{tabs}
    <fieldset disabled={pending}><div className="button-row">
      <button className="primary" onClick={()=>void run(async()=>{
        let result:BackupFile
        try{result=await api<BackupFile>('/data/backups','POST')}catch{await readBackups();throw new Error('创建结果未确认，请先查看历史备份，避免重复创建。')}
        await readBackups();
        try {await getBackup(result);} catch {setRetry(result);throw new Error('数据库备份已生成，但下载失败；可从下方已有备份列表重试下载。');}
      },'服务器备份已生成，已发起下载',undefined,false)}>备份并下载数据库</button>

      <button onClick={()=>void run(async()=>{if(await download('/api/data/export','jx3-workspace.json') > onlineLimit) throw new Error('JSON 已发起下载，但超过在线导入上限。请另存 SQLite 备份以便停机恢复。');},'已发起 JSON 下载',undefined,false)}>导出 JSON</button>
      <label className="button-link file-button">导入或恢复文件<input aria-label="导入或恢复文件" type="file" accept=".json,.sqlite3,.db,application/json,application/vnd.sqlite3" disabled={pending} onChange={e=>{
        const file=e.target.files?.[0];e.target.value='';if(!file)return;
        void run(async()=>{
          if(file.size>onlineLimit)throw new Error('在线文件最多 32 MiB，超限请使用 SQLite 整库停机恢复。');
          const json=file.name.toLowerCase().endsWith('.json');
          if(!json&&!/\.(sqlite3|db)$/i.test(file.name))throw new Error('请选择 JSON 或 SQLite 数据库备份文件');
          let response: Response;
          try {response=await fetch(`/api/data/${json?'import':'restore'}-preview`,{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:file});} catch {throw new Error('无法连接应用，请检查服务是否正在运行。');}
          if(!response.ok){const error=await response.json().catch(()=>({}));throw new Error(error.detail??'文件校验失败');}
          install(await response.json(),file.name);
        },'文件校验通过，请核对替换预览',undefined,false);
      }}/></label>
    </div></fieldset>
    {retry&&<p className="retry-file">{backupLabel(retry)}（上海） {retry.name} <button onClick={()=>void run(async()=>{await getBackup(retry);setRetry(undefined)},'已发起下载',undefined,false)}>重新下载这份备份</button></p>}
    <p className="hint">在线上限 32 MiB，超限请在停机后恢复 SQLite。SQLite 含个人装备资料库，JSON 仅迁移业务数据。在线恢复会替换全部账号的业务数据，可先预览。</p>
    <details className="optional-fields menu-disclosure"><summary>导入与恢复说明</summary><p className="hint">JSON 用于完整迁移。32 MiB 以内的兼容数据库备份可在线恢复，其他备份可按 README 停机恢复。替换前自动备份。网页恢复保留当前个人库，停机替换整个数据库则带入文件中的个人库。</p></details>
    <section aria-label="已有数据库备份">
      <div className="backup-heading"><h3>历史备份 · {backups.length} 份</h3><button className="quiet-button" disabled={pending} onClick={()=>void run(readBackups,'',undefined,false)}>刷新备份列表</button></div>
      {reading?<p role="status">正在读取备份…</p>:listError ? <p role="alert">列表可能已过期，{lastRead&&'上次读取 '+lastRead} 请刷新备份列表。{listError}</p> : !backups.length && <p className="hint">暂无备份</p>}
      {!!backups.length&&<div className="backup-row list-head"><span>创建时间（上海）</span><span>大小</span><span>文件名</span><span>操作</span></div>}
      <div ref={list} className="backup-list">{backups.slice(0,visible).map(backup=>{
        const path = `/data/backups/${encodeURIComponent(backup.name)}`;
        return <div className="backup-row" role="group" aria-label={backup.name} key={backup.name}>
          <time>{backupLabel(backup)}</time>
          <span>{(backup.size/1024).toFixed(1)} KB</span><span className="filename" title={backup.name}>{backup.name}</span>
          <div className="button-row">
            <button disabled={pending} onClick={()=>void run(()=>getBackup(backup),'已发起备份下载',undefined,false)}>下载</button>
            {backup.size > onlineLimit ? <span className="hint">超过 32 MiB，请下载后停机恢复</span> : <button disabled={pending||reading||!!listError} onClick={()=>void run(async()=>{await checkFile(backup);await previewFile(path,backup.name,backup.revision)},'',undefined,false)}>预览恢复</button>}
            <details data-actions><summary>更多</summary><button className="danger" disabled={pending||reading||!!listError} onClick={async()=>{
              if (!await confirmRisk(`永久删除服务器上的备份 ${backupLabel(backup)}（上海）「${backup.name}」？当前工作空间和已下载的副本不受影响。`)) return;
              void run(async()=>{
                await checkFile(backup);try{await api(path+'?expected='+encodeURIComponent(backup.revision),'DELETE')}catch(e){setListError('删除未确认，请刷新');throw e};if(retry?.name===backup.name)setRetry(undefined);
                setBackups(current=>current.filter(file=>file.name!==backup.name));
              },'已删除备份',undefined,false);
            }}>删除备份</button></details>
          </div>
        </div>;
      })}</div>
      {backups.length>visible&&<button disabled={pending} onClick={()=>setVisible(visible+20)}>显示更多备份</button>}
    </section>
  </section>;
}

function RuleChanges({name,rows}:Pick<NonNullable<DataPreview['rule_changes']>[number],'name'|'rows'>){
 const [count,limit]=useState(0)
        const removed=rows.filter(r=>r.after==null).length,added=rows.filter(r=>r.before==null).length
        const labels:Record<string,string>={hat:'帽子',chest:'上衣',belt:'腰带',weapon:'武器',ranged:'暗器',wrist:'护腕',legs:'下装',feet:'鞋子',necklace:'项链',pendant:'腰坠',ring:'戒指'}
        return <details className="replacement-note" onToggle={e=>limit(e.currentTarget.open?20:0)}><summary>特殊装备 · {name} · 新增 {added} · 修改 {rows.length-added-removed} · 将移除 {removed} 条规则</summary>
          {rows.slice(0,count).map(r=><p key={r.slot+':'+r.item}>{labels[r.slot]} {r.item?'#'+r.item:'橙色'} · {r.before??'无'} → {r.after??'删除'}</p>)}{count>0&&count<rows.length&&<button type="button" onClick={()=>limit(count+20)}>显示更多差异</button>}</details>
}
