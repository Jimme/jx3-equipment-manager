import {expect, type APIRequestContext} from '@playwright/test'
export async function seed(request:APIRequestContext,aid:string,cid:string){
 const url='/api/accounts/'+aid+'/characters/'+cid+'/outfit/'
 const cycle=(await (await request.get('/api/workspace')).json()).active_cycle_id
 const items=Array.from({length:12},(_,i)=>({nPos:i+1,dwTabType:i<2?6:[4,5,6,8].includes(i)?8:7,
   dwTabIndex:101+i,dwTabSubIndex:-1,nStrengthLevel:4,nMaxStrengthLevel:6,dwPermanentEnchantID:0,
   dwTemporaryEnchantID:0,dwItemFEAEnchantID:0,aDiamondEnchant:[]}))
 const preview=await request.post(url+'preview',{data:{cycle,version:0,items}})
 expect(await preview.text()).toContain('"token"')
 const token=(await preview.json()).token
 expect((await request.post(url+'apply',{data:{token,request_id:token,fixes:{hat:{base:0}}}})).ok()).toBeTruthy()
}
