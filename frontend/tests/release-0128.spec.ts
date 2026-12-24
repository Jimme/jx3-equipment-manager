import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { seed } from './whole';

test('构建版本与后端一致，旧页面仅提醒并保留输入', async ({page,request}) => {
  const {version}=JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8'));
  const health = await (await request.get('/api/health')).json();
  expect(health.version).toBe(version);
  const account = await (await request.post('/api/accounts',{data:{name:'版本核验'}})).json();
  await page.addInitScript(id=>localStorage.setItem('jx3-selected-account',id),account.id);
  await page.goto('/');
  await expect(page.locator('footer span')).toHaveText('v'+version);
  await page.getByRole('button',{name:'设置',exact:true}).click();
  await page.getByRole('tab',{name:'装备周期'}).click();
  const create=page.getByRole('button',{name:'＋ 新建周期'});
  if(await create.count())await create.click();
  const draft=page.getByLabel('周期名称',{exact:true});
  await draft.fill('暂未保存');
  await page.route('**/raid-progress',async route=>{
    const response=await route.fetch();
    await route.fulfill({response,json:{...await response.json(),app_version:'0.0.1'}});
  });
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.locator('.version-note')).toHaveCount(1);
  await expect(draft).toHaveValue('暂未保存');
  await page.unroute('**/raid-progress');
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.locator('.version-note')).toHaveCount(0);
});

test('宽屏同排、长名、多库存与窄屏角色操作',async({page,request})=>{
  const cycle=await (await request.post('/api/cycles',{data:{name:'布局测试周期'}})).json();
  const a=await (await request.post('/api/accounts',{data:{name:'布局测试账号'}})).json();
  const base='/api/accounts/'+a.id;
  const add=async(name:string)=>(await request.post(base+'/characters',{data:{name}})).json();
  const c=await add('测试甲');
  await seed(request,a.id,c.id);
  const show=async()=>{
    await page.goto('/');
    await page.getByLabel('游戏账号',{exact:true}).selectOption(a.id);
    await expect(page.locator('.gear-refine').first()).toHaveText('精4/6');
  };
  await page.setViewportSize({width:1920,height:1080});
  await show();
  await expect(page.locator('.role-column')).toHaveCount(1);
  await add('测试乙'); await add('这是用来测试省略展示的长角色名');
  await show();
  const roles=page.locator('.role-column');
  await expect(roles).toHaveCount(3);
  await page.getByLabel('目标真实品级').fill('1110');
  await page.getByRole('button',{name:'应用',exact:true}).click();
  await expect(page.getByText('已更新目标')).toBeVisible();
  const first=roles.filter({hasText:'测试甲'}), checks=first.locator('.raid-checks input');
  const dialog=page.getByRole('dialog');
  await expect(first).toContainText('待判 12');
  await expect(roles.filter({hasText:'测试乙'})).not.toContainText('缺 0');
  for(const width of [1920,1366,1093,390]){
    await page.setViewportSize({width,height:width===1920?1080:768});
    await page.waitForFunction(()=>document.documentElement.clientWidth===window.innerWidth);
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const metrics=await page.evaluate(()=>{
      const one=(s:string)=>document.querySelector<HTMLElement>(s)!;
      const panel=one('.matrix-scroll');
      return {page:document.documentElement.scrollWidth-innerWidth,
        overflow:panel.scrollWidth-panel.clientWidth,
        role:one('.role-column').offsetWidth,
        top:one('.raid-checks').offsetTop-one('.growth-entry').offsetTop,
        clipped:[...document.querySelectorAll('.role-box,.role-meta,.character-heading,.cell-actions')].some(x=>x.scrollWidth>x.clientWidth+1)};
    });
    if(process.env.JX3_LAYOUT_CHECK) await page.screenshot({path:'../.tools/width28-'+width+'.png'});
    expect(metrics.page).toBe(0);
    expect(metrics.clipped).toBeFalsy();
    if(width>=1366){
      expect(metrics.overflow).toBe(0);
      expect(Math.abs(metrics.top)).toBeLessThan(8);
    }
    if(width===390)expect(metrics.overflow).toBeGreaterThan(0);
    await expect(checks).toHaveCount(3);
  }
  for(const check of await checks.all()){
    await check.check();
    await expect(check).toBeChecked();
    await expect(dialog).toHaveCount(0);
  }
  await roles.filter({hasText:'测试乙'}).locator('.import-entry').click();
  await expect(dialog.getByLabel('茗伊配装码')).toBeVisible();
  await page.keyboard.press('Escape');
  await first.locator('.growth-entry').focus();
  await page.keyboard.press('Enter');
  await expect(dialog.locator('.out-grid')).toBeVisible();
  await page.keyboard.press('Escape');
  for(const name of ['四','五','六'])await add(name);
  for(const grade of [1000,1100,1200]){
    const res=await request.post(base+'/warehouse',{data:{request_id:crypto.randomUUID(),quantity:2,
      equipment:{cycle_origin_id:cycle.id,actual_grade:grade,equipment_type:'hat',has_constitution_socket:true,green_stats_ok:true}}});
    expect(res.ok()).toBeTruthy();
  }
  await show();
  await expect(roles).toHaveCount(6);
  await page.getByRole('button',{name:'仓库列',exact:true}).click();
  await expect.poll(()=>page.locator('.matrix-scroll').evaluate(el=>el.scrollLeft)).toBeGreaterThan(0);
  await expect(page.locator('.stock-grade').filter({hasText:'1200'})).toBeInViewport();
  await expect(page.locator('.matrix thead th').first()).toBeInViewport();
  await page.setViewportSize({width:1920,height:1080});
  await expect(page.locator('.stock-grade').filter({hasText:/^1[012]00$/})).toHaveCount(3);
});

test.describe('触屏与小窗口',()=>{
  test.use({hasTouch:true,viewport:{width:390,height:844}});
  test('周期设置、导入和空角色详情不溢出',async({page,request})=>{
    await request.post('/api/cycles',{data:{name:'触屏周期'}});
    const a=await (await request.post('/api/accounts',{data:{name:'触屏账号'}})).json();
    await request.post('/api/accounts/'+a.id+'/characters',{data:{name:'触屏角色'}});
    await page.goto('/');
    await page.getByLabel('游戏账号',{exact:true}).selectOption(a.id);
    const dialog=page.getByRole('dialog');
    for(const name of ['设置','触屏角色 导入茗伊配装码','触屏角色 装备与体质']){
      await page.getByRole('button',{name,exact:true}).tap();
      if(name==='设置')await expect(dialog.locator('.buff-form')).toBeVisible();
      await expect(dialog).toBeVisible();
      expect(await dialog.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
      await dialog.getByRole('button',{name:'关闭',exact:true}).tap();
    }
    await page.locator('.raid-checks label').first().tap();
    await expect(page.locator('.raid-checks input').first()).toBeChecked();
    await expect(dialog).toHaveCount(0);
  });
});
