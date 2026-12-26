import {test,expect} from '@playwright/test'
import {seed} from './whole'

test('清单按角色统计，桌面和手机按钮无溢出，撤销排除',async({page,request})=>{
 const account=await (await request.post('/api/accounts',{data:{name:'清单'+Date.now()}})).json()
 await request.post('/api/cycles',{data:{name:'清单'+Date.now()}})
 const base='/api/accounts/'+account.id
 for(const name of ['甲','甲·乙','丙']){
   const role=await (await request.post(base+'/characters',{data:{name}})).json()
   await seed(request,account.id,role.id)
 }
 await page.route('**/snapshot',async r=>{
   const response=await r.fetch(),json=await response.json()
   Object.values(json.matrix.cells).forEach((row:any,i)=>Object.values(row).forEach((cell:any,j)=>{
     Object.assign(cell.equipment,{actual_grade:j<(i?9:4)?1100:1300,green_stats_ok:true,has_constitution_socket:true})
   }))
   await r.fulfill({response,json})
 })
 await page.goto('/')
 await page.getByLabel('游戏账号',{exact:true}).selectOption(account.id)
 await page.getByLabel('目标真实品级').fill('1280')
 await page.getByRole('button',{name:'应用',exact:true}).click()
 await page.getByRole('button',{name:'需求清单'}).click()
 const d=page.getByRole('dialog')
 await expect(d).toContainText('仍需 22 件')
 for(const width of [1920,1366,1093,390,360]){
   await page.setViewportSize({width,height:740})
   expect(await d.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1)
   expect(await d.getByTitle('应用到已选角色').evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1)
 }
 await d.getByText(/核对抵扣与临时排除/).click()
 await d.locator('details[open] input').first().uncheck()
 await expect(d).toContainText('仍需 21 件')
 await d.getByText('恢复全部临时排除').click()
 await expect(d).toContainText('仍需 22 件')
})
test('资料库按需筛选、二级菜单 Esc、空库禁清空',async({page})=>{
 let data:any[]=[]
 await page.route('**/api/library',r=>r.fulfill({json:{enabled:true,online:true,data}}))
 await page.goto('/')
 await page.getByText('数据与备份',{exact:true}).first().click()
 const d=page.getByRole('dialog')
 await d.getByRole('tab',{name:'个人装备资料库'}).click()
 await d.getByText('管理缓存').click()
 await expect(d.getByText('清空资料')).toBeDisabled()
 await page.keyboard.press('Escape')
 await expect(d).toBeVisible()
 await expect(d.getByText('清空资料')).not.toBeVisible()
 data=Array.from({length:82},(_,i)=>({key:'1:7:'+i,detail:{name:'防具'+i,id:i},size:100,missing:i===1?['孔']:[],updated:new Date().toISOString()}))
 await d.getByRole('tab',{name:'备份与恢复'}).click()
 await d.getByRole('tab',{name:'个人装备资料库'}).click()
 await expect(d.getByText('显示更多')).toBeVisible()
 await d.getByText('待补 1',{exact:true}).click()
 await expect(d.locator('.catalog-row b')).toHaveCount(1)
 for(const width of [1366,390,360]){
   await page.setViewportSize({width,height:720})
   expect(await d.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1)
 }
})

test('附魔状态来回切换保留草稿，切换部位不串值',async({page,request})=>{
 const a=await (await request.post('/api/accounts',{data:{name:'附魔'+Date.now()}})).json()
 await request.post('/api/cycles',{data:{name:'附魔'+Date.now()}})
 await page.goto('/')
 await page.getByLabel('游戏账号',{exact:true}).selectOption(a.id)
 await page.getByRole('button',{name:'记录掉落',exact:true}).click()
 const d=page.getByRole('dialog')
 await d.getByLabel('库存装备部位').selectOption('weapon')
 await d.getByText('更多信息',{exact:true}).click()
 for(const label of ['附魔','五彩石']){
   const select=d.locator('.attachment-choice select').nth(label==='附魔'?0:1)
   await select.selectOption('configured')
   await d.getByLabel(label+'名称',{exact:true}).fill('测试'+label)
   await select.selectOption('none')
   await select.selectOption('configured')
   await expect(d.getByLabel(label+'名称',{exact:true})).toHaveValue('测试'+label)
 }
 await d.getByLabel('真实品级').fill('1220')
 await d.getByLabel('附魔体质贡献').fill('0')
 await d.getByRole('button',{name:'保存掉落',exact:true}).click()
 await expect(d).toHaveCount(0)
 const daily=await (await request.get('/api/accounts/'+a.id+'/daily')).json()
 expect(daily.drops[0].choices.enchant.constitution).toBe(0)
 expect(daily.drops[0].choices.rainbow.name).toBe('测试五彩石')
 await page.getByRole('button',{name:'记录掉落',exact:true}).click()
 await d.getByLabel('库存装备部位').selectOption('weapon')
 await d.getByText('更多信息',{exact:true}).click()
 await d.locator('.attachment-choice select').first().selectOption('configured')
 await d.getByLabel('附魔名称').fill('换部位')
 page.once('dialog',x=>x.accept())
 await d.getByLabel('库存装备部位').selectOption('hat')
 await expect(d.locator('.attachment-choice select').first()).toHaveValue('unknown')
})
