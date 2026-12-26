import {test,expect} from '@playwright/test'
import {seed} from './whole'

async function fixture({page,request}:any){
 const post=async(path:string,data:object)=>(await request.post('/api/'+path,{data})).json()
 const {id}=await post('accounts',{name:'复核'+crypto.randomUUID().slice(0,6)})
 const base='accounts/'+id
 const cycle=await post('cycles',{name:'周期'+crypto.randomUUID().slice(0,6)})
 const first=await post(base+'/characters',{name:'一号'})
 await post(base+'/characters',{name:'二号'})
 const add=(target:string,quantity:number)=>post(base+'/'+target,{request_id:crypto.randomUUID(),quantity,equipment:{
   equipment_type:'hat',cycle_origin_id:cycle.id,actual_grade:1300,has_constitution_socket:null,green_stats_ok:null}})
 const open=async()=>{await page.goto('/');await page.getByLabel('游戏账号',{exact:true}).selectOption(id)}
 const button=(name:string)=>page.getByRole('button',{name,exact:true}).first()
 return {id,first,base,add,post,open,button}
}
test('R01 切周期后保留原预览并重新核对',async({page,request})=>{
 const {id,first,post,open,button}=await fixture({page,request})
 await seed(request,id,first.id)
 await open()
 await button('一号 帽子').click()
 const dlg=page.getByRole('dialog')
 await dlg.getByLabel('基础体质',{exact:true}).first().fill('483')
 await expect(button('保存资料')).toBeEnabled()
 await post('cycles',{name:'换期'+Date.now()})
 await button('保存资料').click()
 await expect(button('重新预览')).toBeVisible()
 page.once('dialog',d=>d.accept())
 await button('重新预览').click()
 await expect(button('重新预览')).toHaveCount(0)
 await expect(dlg.getByLabel('基础体质',{exact:true}).first()).toHaveValue('483')
 await expect(button('保存资料')).toBeEnabled()
})
test('R02 浏览列表不扩大识别范围',async({page,request})=>{
 const {id,first,open,button}=await fixture({page,request})
 await seed(request,id,first.id)
 await open()
 await button('一号 帽子').click()
 await expect(button('定位首个待补')).toBeVisible()
 await expect(button('展开全部 12 格')).toHaveCount(0)
 await expect(button('重新识别帽子')).toBeVisible()
 await button('定位首个待补').click()
 const pending=page.waitForRequest(r=>r.url().endsWith('/outfit/preview'))
 await button('重新识别帽子').click()
 expect((await pending).postDataJSON().refresh).toBe('hat')
})
test('R03 未知属性不显示为否',async({page,request})=>{
 const {open,button,add}=await fixture({page,request})
 await add('warehouse',2);await open()
 await button('编辑帽子共享仓库配置1').click()
 await page.getByRole('tab',{name:'减少或删除'}).click()
 await expect(page.getByRole('dialog')).toContainText('体质孔：未知')
 await expect(page.getByRole('dialog')).toContainText('绿字：未知')
 await expect(page.getByRole('dialog')).not.toContainText('附魔：未录入')
})
test('R04 目标库存变化必须重核，再转一次',async({page,request})=>{
 const {open,button,base,add}=await fixture({page,request})
 await add('warehouse',2);await add('drops',2);await open()
 await button('团本掉落').click()
 await button('部分入库').click()
 await expect(page.locator('.transfer-preview')).toContainText('2 → 3')
 await add('warehouse',3)
 await button('确认转入').click()
 await expect(page.getByText(/目标库存已变化/).first()).toBeVisible()
 const daily=async()=> (await request.get('/api/'+base+'/daily')).json()
 expect((await daily()).warehouse[0].quantity).toBe(5)
 await expect(button('确认转入')).toBeDisabled()
 await button('读取最新记录核对').click()
 await button('保留输入并采用最新版本').click()
 await expect(page.locator('.transfer-preview')).toContainText('5 → 6')
 await expect(button('确认转入')).toBeEnabled()
 await button('确认转入').click()
 await expect(page.locator('.transfer-preview')).toHaveCount(0)
 expect((await daily()).warehouse[0].quantity).toBe(6)
})
test('R05 只预选已导入角色，人数与部位分开',async({page,request})=>{
 const {id,first,open,button}=await fixture({page,request})
 await seed(request,id,first.id);await open()
 await page.getByLabel('目标真实品级').fill('1300');await button('应用').click()
 await button('需求清单').click()
 const dlg=page.getByRole('dialog')
 await expect(dlg).toContainText('已选 1/2')
 await button('全选').click()
 await expect(dlg).toContainText('未导入 1 人')
 await expect(dlg).toContainText('待判 12 个部位')
})

test('R01 补值重算、仅补存和保存资料过期后不自动重发',async({page,request})=>{
 const {id,first,open,button}=await fixture({page,request})
 await seed(request,id,first.id)
 await open()
 const expired={status:409,json:{detail:'预览已失效'}}
 await button('一号 帽子').click()
 await page.route('**/outfit/calculate',r=>r.fulfill(expired),{times:1})
 const field=page.getByLabel('基础体质',{exact:true}).first()
 await field.fill('480')
 await button('重新预览').click()
 await expect(field).toHaveValue('480')
 await page.route('**/outfit/apply',r=>r.fulfill(expired),{times:1})
 await button('保存资料').click()
 await expect(button('保存资料')).toBeDisabled()
 await page.route('**/outfit/preview',async r=>{
   const response=await r.fetch(),json=await response.json()
   json.saveable=1
   await r.fulfill({response,json})
 },{times:1})
 await button('重新预览').click()
 await button('保存资料').click()
 await page.route('**/outfit/preview',async r=>{
   const response=await r.fetch(),json=await response.json()
   json.saveable=1
   await r.fulfill({response,json})
 },{times:1})
 await button('一号 帽子').click()
 await page.route('**/outfit/apply',r=>r.fulfill(expired),{times:1})
 await button('仅补存资料（1 条）').click()
 await expect(button('重新预览')).toBeVisible()
})

test('R02 有完整部位时展开再定位仍只识别帽子',async({page,request})=>{
 const {id,first,open,button}=await fixture({page,request})
 await seed(request,id,first.id);await open()
 await page.route('**/outfit/preview',async r=>{
   const response=await r.fetch(),json=await response.json()
   json.cells.weapon.subtotal=1
   json.cells.weapon.equipment.actual_grade=1000
   await r.fulfill({response,json})
 },{times:1})
 await button('一号 帽子').click()
 await button('展开全部 12 格').click()
 await button('定位首个待补').click()
 await expect(button('重新识别帽子')).toBeVisible()
})

test('R12 资料库首次读取失败仅重试读取',async({page,request})=>{
 const {open,button}=await fixture({page,request})
 await open()
 await button('数据与备份').click()
 await page.route('**/api/library',r=>r.fulfill({status:503,json:{detail:'暂时不可用'}}),{times:1})
 await page.getByRole('tab',{name:'个人装备资料库'}).click()
 await expect(button('重试读取列表')).toBeVisible()
 await expect(page.getByRole('dialog')).not.toContainText('读取中')
 const next=page.waitForRequest('**/api/library')
 await button('重试读取列表').click()
 expect((await next).method()).toBe('GET')
 await expect(button('重试读取列表')).toHaveCount(0)
})

test('R03 九种孔与绿字组合、戒指和历史记录',async({page,request})=>{
 const {open,post,base,button}=await fixture({page,request})
 const cycle=(await (await request.get('/api/workspace')).json()).active_cycle_id
 const rows:string[]=[]
 for(const hole of [null,true,false])for(const green of [null,true,false]){
   await post(base+'/warehouse',{request_id:crypto.randomUUID(),quantity:1,equipment:{
     equipment_type:'hat',cycle_origin_id:cycle,actual_grade:1200+rows.length,has_constitution_socket:hole,green_stats_ok:green}})
   rows.push('体质孔：'+(hole==null?'未知':hole?'有':'无')+'，绿字：'+(green==null?'未知':green?'达标':'未达标'))
 }
 await post(base+'/warehouse',{request_id:crypto.randomUUID(),quantity:1,equipment:{
   equipment_type:'ring',cycle_origin_id:cycle,actual_grade:1300,has_constitution_socket:false,green_stats_ok:true}})
 await open()
 await button('共享仓库').click()
 const list=page.locator('.stock-detail')
 for(const text of rows)await expect(list).toContainText(text)
 await expect(list).toContainText('体质孔：不适用')
 await button('操作记录').click()
 await expect(page.locator('#daily-panel')).not.toContainText('附魔未录入')
})

test('R10 同配置预告合并，更换品级撤销预告',async({page,request})=>{
 const {add,open,button}=await fixture({page,request})
 await add('drops',2)
 await open();await button('记录掉落').click()
 const dlg=page.getByRole('dialog')
 await dlg.getByLabel('库存装备部位').selectOption('hat')
 await dlg.getByLabel('真实品级').fill('1300')
 await dlg.getByLabel('录入数量').fill('3')
 await expect(dlg).toContainText('2 + 3 → 5')
 await dlg.getByLabel('真实品级').fill('1301')
 await expect(dlg).not.toContainText('合并同配置')
})

test('R11 周期名称还原后切页无需确认',async({page,request})=>{
 const {open,button}=await fixture({page,request})
 await open();await button('设置').click()
 await page.getByRole('tab',{name:'装备周期'}).click()
 await button('管理周期').click();await button('改名').click()
 const field=page.locator('.cycle-create input').first()
 const before=await field.inputValue()
 await field.fill('改动')
 await field.fill(before)
 await expect(button('保存名称')).toBeDisabled()
 await page.getByRole('tab',{name:'副本进度'}).click()
 await expect(button('添加副本')).toBeVisible()
})
