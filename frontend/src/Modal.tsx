import { useEffect, useRef, type ReactNode } from 'react';
import { RecoveryNotice } from './RecoveryNotice';

// Only command menus share a group. Inspection disclosures can stay open together.
export function useActionMenus(){
  useEffect(()=>{
    const active=(scope:Element)=>Array.from(scope.querySelectorAll<HTMLDetailsElement>('details[data-actions][open]'))
      .filter(d=>d.getClientRects().length)
    function toggle(e:Event){
      const node=e.target
      if(!(node instanceof HTMLDetailsElement)||!node.open)return
      const group=active(node.closest('dialog')??document.body)
      if(group.includes(node))for(const d of group)if(d!==node)d.open=false
    }
    function escape(e:KeyboardEvent){
      if(e.key!=='Escape'||e.isComposing||e.repeat)return
      if(document.querySelector('.confirm-risk[open]'))return
      const scope=document.querySelector('dialog[open]')??document.body
      const menu=active(scope).at(-1)
      if(!menu)return
      e.preventDefault();e.stopPropagation()
      menu.open=false;menu.querySelector('summary')?.focus()
    }
    document.addEventListener('toggle',toggle,true)
    document.addEventListener('keydown',escape,true)
    return ()=>{document.removeEventListener('toggle',toggle,true);document.removeEventListener('keydown',escape,true)}
  },[])
}

export function Modal({ title, close, children, wide = false, compact = false, busy = false }: { title: string; close: () => void; children: ReactNode; wide?: boolean; compact?: boolean; busy?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const prior=document.activeElement
    ref.current?.showModal()
    return ()=>{if(prior instanceof HTMLElement&&prior.isConnected)prior.focus({preventScroll:true})}
  }, []);
  return <dialog ref={ref} className={wide ? 'wide-dialog' : compact ? 'compact-dialog' : undefined}
    onKeyDown={e => {
      // Repeated native dialog cancels can be non-cancelable. Handle Escape before the browser closes it.
      if (e.key !== 'Escape' || e.defaultPrevented || e.nativeEvent.isComposing) return;
      e.preventDefault();
      if (!busy && !e.repeat) close();
    }}
    onCancel={e => { e.preventDefault(); if (!busy) close(); }}
    onClose={() => {
      // If a system back action forced a close but the draft guard kept us mounted, restore the dialog.
      const dialog = ref.current;
      if (dialog?.isConnected && !dialog.open) dialog.showModal();
    }}
    onInvalidCapture={e => {
    const details = (e.target as HTMLElement).closest('details');
    if (details) details.open = true;
  }} aria-label={title} aria-busy={busy}>
    <div className="dialog-heading"><h2>{title}</h2><button type="button" className="icon-button" disabled={busy} onClick={close} aria-label="关闭">×</button></div>
    <RecoveryNotice/>
    {children}
  </dialog>;
}


export function confirmRisk(message:string,action="确认操作",lines:string[]=[]){
  return new Promise<boolean>(resolve=>{
    const dialog=document.createElement('dialog')
    dialog.className='confirm-risk'
    dialog.setAttribute('aria-label','确认操作')
    const note=document.createElement('p')
    note.textContent=message
    dialog.append(note)
    if(lines.length){
      const details=document.createElement('details')
      const summary=document.createElement('summary')
      summary.textContent='核对明细 · '+lines.length+' 项'
      const list=document.createElement('div')
      const more=document.createElement('button')
      more.type='button'
      more.textContent='显示更多'
      let index=0
      const append=()=>{
        for(const line of lines.slice(index,index+20)){
          const row=document.createElement('p')
          row.textContent=line
          list.append(row)
          index++
        }
        more.hidden=index===lines.length
      }
      more.onclick=append
      details.ontoggle=()=>{if(details.open&&!index)append()}
      details.append(summary,list,more)
      dialog.append(details)
    }
    function button(label:string,ok:boolean){
      const el=document.createElement('button')
      el.type='button'
      el.textContent=label
      el.autofocus=!ok
      if(ok)el.className='danger'
      el.onclick=()=>dialog.close(ok?'yes':'no')
      dialog.append(el)
    }
    button('取消',false)
    button(action,true)
    dialog.onclose=()=>{dialog.remove();resolve(dialog.returnValue==='yes')}
    dialog.onkeydown=e=>{if(e.isComposing||e.repeat)e.preventDefault()}
    document.body.append(dialog)
    dialog.showModal()
  })
}
