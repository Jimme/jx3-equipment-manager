export function Tabs({labels,active,select,title}:{labels:string[]; active:number; select:(i:number)=>void; title:string}){
 return <div className="section-tabs" role="tablist" aria-label={title}>
  {labels.map((label,i)=><button key={label} type="button" role="tab" aria-selected={i===active}
   tabIndex={i===active?0:-1} onClick={()=>{if(i!==active)select(i)}} onKeyDown={e=>{
    const count=labels.length
    const next=({ArrowLeft:(i+count-1)%count,ArrowRight:(i+1)%count,Home:0,End:count-1} as Record<string,number>)[e.key]
    if(next==null)return
    e.preventDefault()
    const button=e.currentTarget.parentElement!.children[next] as HTMLButtonElement
    const prior=e.currentTarget
    button.focus()
    button.click()
    requestAnimationFrame(()=>{if(prior.getAttribute("aria-selected")==="true")prior.focus()})
   }}>{label}</button>)}
 </div>
}
