import { expect, test } from '@playwright/test';

test('宽屏矩阵、改善候选及仓库整批校验', async ({ page, request }) => {
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  async function write(path: string, data: object, method = 'POST') {
    const response = await request.fetch('/api/' + path, { method, data });
    expect(response.ok(), await response.text()).toBeTruthy();
    return response.json();
  }
  const cycle = await write('cycles', { name: '示意周期' });
  const account = await write('accounts', { name: '宽屏示例' });
  const base = 'accounts/' + account.id;
  const sources = [];
  for (const [name, short_label, actual_grade] of [['十人','10',965],['普通','pt',1110],['英雄','yx',1200]]) {
    const source = await write('cycles/' + cycle.id + '/sources', { name, short_label, actual_grade, source_type:'测试' });
    sources.push(source.id);
  }
  await write(base + '/preferences', { target_grade:1110, comparison_mode:'combined' }, 'PATCH');
  const slots = 'hat chest belt weapon ranged wrist legs feet necklace pendant ring1 ring2'.split(' ');
  for (const [j, name] of ['明月','暮雪','青山'].entries()) {
    const c = await write(base + '/characters', { name, sort_order:j });
    for (const [i, slot] of slots.entries()) {
      const equipment = { equipment_type:slot.startsWith('ring') ? 'ring' : slot,
        source_id:sources[(i+j) % 3], has_constitution_socket:i < 10 && i % 3 !== 2, green_stats_ok:i % 2 === 0 };
      if ((i+j) % 7 !== 5) await write(base + '/characters/' + c.id + '/equipment/' + slot, { expected_version:0, equipment }, 'PUT');
      if ((i+j) % 3 !== 2) await write(base + '/warehouse', { equipment, quantity:j+1, request_id:crypto.randomUUID() });
      if (!j && i % 3 === 1) await write(base + '/drops', { equipment, quantity:1, request_id:crypto.randomUUID() });
    }
  }
  await page.goto('/');
  const health = await (await request.get('/api/health')).json();
  await expect(page.locator('footer')).toContainText('v' + health.version);
  await page.getByLabel('游戏账号', { exact:true }).selectOption(account.id);
  const grid = page.locator('.matrix-scroll');
  const button = (name: string) => page.getByRole('button', { name, exact:true });
  const arrow = button('明月 帽子 查看可改善库存');
  await expect(arrow).toBeVisible();
  await expect(arrow).toHaveCSS('color','rgb(0, 119, 96)');
  await expect(button('暮雪 帽子 查看可改善库存')).toHaveCount(0);
  await expect(button('青山 戒指1 查看可改善库存')).toBeVisible();
  await expect(button('青山 戒指2 查看可改善库存')).toBeVisible();
  for (const [width,height] of [[2560,1440],[1920,1080],[1366,768],[390,844]]) {
    await page.setViewportSize({ width, height });
    await expect(page.locator('.matrix tbody tr')).toHaveCount(12);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    if (width > 390) {
      expect(await grid.locator('th.stock-new-column').evaluate(el =>
        el.clientHeight <= parseFloat(getComputedStyle(el).lineHeight) + 8)).toBe(true);
      expect(await grid.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      expect(await grid.evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
    } else {
      await button('仓库列').click();
      expect(await grid.evaluate(el => el.scrollLeft)).toBeGreaterThan(300);
      await button('角色列').click();
    }
    await page.screenshot({ path:'../.tools/screenshots/0117-' + width + '.png' });
  }
  await page.setViewportSize({width:1366,height:768});
  await page.getByLabel('仓库可改善', { exact:true }).uncheck();
  await expect(arrow).toHaveCount(0);
  await page.getByLabel('仓库可改善', { exact:true }).check();
  await arrow.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('.item-heading')).toContainText('1110 品');
  await expect(dialog.getByRole('radio')).toHaveCount(0);
  await button('确认穿戴').click();
  await expect(dialog).toBeHidden();
  await expect(arrow).toHaveCount(0);
  await expect(button('编辑帽子共享仓库配置1')).toContainText('×1');
  await button('批量更改仓库').click();
  const preview = button('预览整批更改');
  const inDialog = async () => expect(await preview.evaluate(el =>
    el.getBoundingClientRect().bottom <= el.closest('dialog')!.getBoundingClientRect().bottom)).toBe(true);
  await inDialog();
  await dialog.getByText('筛选和选择库存').click();
  await inDialog();
  await page.screenshot({ path:'../.tools/screenshots/0117-batch.png' });
  const qty = dialog.getByLabel('帽子仓库件数').first();
  for (const invalid of ['-1','1.5','2147483648','','0']) {
    await qty.fill(invalid);
    await expect(qty).toHaveAttribute('aria-invalid','true');
  }
  await qty.locator('xpath=ancestor::tr').locator('th input').uncheck();
  await dialog.getByLabel('上衣仓库绿字').first().click();
  await preview.click();
  await expect(dialog.getByLabel('仓库批量预览')).toBeVisible();
  page.once('dialog', prompt => prompt.accept());
  await page.keyboard.press('Escape');
  await page.getByLabel('比较模式').selectOption('grade');
  await expect(button('明月 上衣')).toHaveAccessibleDescription(/已达标/);
  await expect(button('明月 上衣 查看可改善库存')).toHaveCount(0);
  await page.getByLabel('目标真实品级').fill('');
  await button('应用').click();
  await expect(page.locator('.upgrade')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('进度冲突仅补读一次，批量核对只刷新未修改行', async ({ page, request }) => {
  const post = async (path:string, data:object) => (await request.post('/api/' + path, { data })).json();
  const cycle = await post('cycles', {name:'核对周期'});
  const source = await post('cycles/' + cycle.id + '/sources', {source_type:'测试', name:'核对来源', short_label:'核', actual_grade:1110});
  const account = await post('accounts', {name:'核对账号'});
  const base = 'accounts/' + account.id;
  const role = await post(base + '/characters', {name:'核对角色'});
  await page.addInitScript(id => localStorage.setItem('jx3-selected-account',id),account.id);
  await page.goto('/');
  const check = page.getByLabel('核对角色 副本完成记录').getByRole('checkbox').first();
  await expect(check).toBeVisible();
  const paths:string[] = [];
  page.on('request', r => paths.push(new URL(r.url()).pathname));
  await page.route('**/raid-checks/*', r => r.fulfill({status:409,json:{detail:'进度冲突'}}));
  await check.click();
  await expect(page.getByRole('alert')).toContainText('进度冲突');
  await expect(check).not.toBeChecked();
  expect(paths.filter(p=>p.endsWith('/workspace'))).toHaveLength(0);
  expect(paths.filter(p=>p.endsWith('/raid-progress'))).toHaveLength(1);
  await page.getByRole('button',{name:'核对角色 批量录入装备'}).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('上衣批量来源').selectOption(source.id);
  await dialog.getByLabel('上衣更多属性').click();
  await dialog.getByLabel('上衣批量体质覆盖').fill('-1');
  await dialog.getByLabel('上衣更多属性').click();
  await dialog.getByText(/对勾选行统一设置/).click();
  const equipment = { source_id:source.id,equipment_type:'hat',has_constitution_socket:true,green_stats_ok:true };
  expect((await request.put('/api/' + base + '/characters/' + role.id + '/equipment/hat', {data:{expected_version:0,equipment}})).ok()).toBe(true);
  await dialog.getByText('读取最新状态核对').click();
  await expect(dialog.getByLabel('帽子批量来源')).toHaveValue(source.id);
  await expect(dialog.getByLabel('上衣批量来源')).toHaveValue(source.id);
  await dialog.getByText('预览整批更改').click();
  await expect(dialog.getByLabel('上衣批量体质覆盖')).toHaveValue('-1');
  await dialog.getByLabel('勾选上衣').uncheck();
  await dialog.getByLabel('帽子绿字',{exact:true}).uncheck();
  await dialog.getByText('预览整批更改').click();
  await expect(dialog.getByLabel('角色批量预览')).toContainText('合计修改 1 个部位');
});
