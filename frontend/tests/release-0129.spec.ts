import { expect,test } from '@playwright/test';

test('副本独立配置、显隐、删除和小屏操作',async({page,request})=>{
  const a=await (await request.post('/api/accounts',{data:{name:'副本账号'}})).json();
  for (const name of ['角色甲','角色乙','角色丙'])
    await request.post('/api/accounts/'+a.id+'/characters',{data:{name}});
  await page.setViewportSize({width:1920,height:1080});
  await page.goto('/');
  await page.getByLabel('游戏账号',{exact:true}).selectOption(a.id);
  const dlg=page.getByRole('dialog');
  const button=(name:string)=>page.getByRole('button',{name,exact:true});
  const open=async()=>{
    await button('设置').click();
    await dlg.getByRole('tab',{name:'副本进度'}).click();
  };
  const close=()=>button('关闭').click();
  const row=(name:string)=>dlg.locator('.raid-row:not(.raid-columns)').filter({hasText:name});
  const flag=(name:string)=>dlg.getByLabel('显示 '+name,{exact:true});
  const role=page.locator('.role-column').filter({hasText:'角色甲'});
  await open();
  for(const name of ['tz1','tz2']){
    await button('添加副本').click();
    await dlg.getByLabel('副本名称').fill(name);
    if(name==='tz1'){
      await dlg.getByLabel('周五').check();
      await dlg.getByLabel('重置时间').fill('08:25');
    }
    await button('保存副本').click();
    await expect(flag(name)).toBeChecked();
  }
  await expect(row('tz1')).toContainText('周一、五 08:25');
  await flag('10人').uncheck();
  await expect(flag('10人')).not.toBeChecked();
  await expect(flag('10人')).toBeEnabled();
  page.once('dialog',d=>d.accept());
  await dlg.getByLabel('副本 CD 自动重置').check();
  await expect(row('tz1')).toContainText('下次');
  page.once('dialog',d=>d.accept());
  await dlg.getByLabel('副本 CD 自动重置').uncheck();
  await expect(dlg.locator('.reset-toggle')).toContainText('已暂停');
  await expect(row('tz1')).not.toContainText('下次');
  await close();
  await expect(role.locator('.raid-checks input')).toHaveCount(4);
  await expect(role.getByLabel('tz2')).toBeInViewport();
  expect(await role.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
  await role.getByLabel('tz2').check();
  await expect(role.getByLabel('tz1')).not.toBeChecked();
  await expect(role.getByLabel('25yx')).not.toBeChecked();
  await expect(page.locator('.raid-checks input:checked')).toHaveCount(1);
  await open();
  await button('上移 tz2').click();
  await expect(dlg.locator('.raid-row:not(.raid-columns)').nth(3)).toContainText('tz2');
  await row('tz2').getByText('编辑').click();
  await dlg.getByLabel('副本名称').fill('挑战二');
  await dlg.getByLabel('按计划重置').uncheck();
  await button('保存副本').click();
  await expect(row('挑战二')).toContainText('手动重置');
  await page.setViewportSize({width:390,height:844});
  expect(await dlg.evaluate(e=>e.scrollWidth-e.clientWidth)).toBeLessThanOrEqual(1);
  for(const name of ['25pt','25yx','tz1','挑战二']){
    await flag(name).uncheck();
    await expect(flag(name)).not.toBeChecked();
  }
  await close();
  await expect(page.locator('.raid-checks')).toHaveCount(0);
  await open();
  await flag('挑战二').check();
  await expect(flag('挑战二')).toBeEnabled();
  await close();
  await expect(role.getByLabel('挑战二')).toBeChecked();
  await open();

  if(!await dlg.locator('.raid-edit').count())await row('挑战二').getByText('编辑').click(); await button('删除副本').click();
  await page.locator('.confirm-risk').getByRole('button',{name:'取消'}).click()
  await expect(flag('挑战二')).toBeVisible();

  if(!await dlg.locator('.raid-edit').count())await row('挑战二').getByText('编辑').click(); await button('删除副本').click();
  await page.locator('.confirm-risk').getByRole('button',{name:'确认操作'}).click()
  await expect(flag('挑战二')).toHaveCount(0);
  await button('添加副本').click();
  await dlg.getByLabel('副本名称').fill('暂不提交');
  page.once('dialog',d=>d.dismiss());
  await close();
  await expect(dlg.getByLabel('副本名称')).toHaveValue('暂不提交');
  await dlg.locator('.raid-edit').getByText('取消').click();
  await close();
});
