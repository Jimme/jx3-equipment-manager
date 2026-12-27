import { expect, test } from '@playwright/test';

test('清空仓库确认、清空前备份与独立掉落保留', async ({ page, request }) => {
  const cycle = await (await request.post('/api/cycles', { data: { name: '清仓示意周期' } })).json();
  const account = await (await request.post('/api/accounts', { data: { name: '清仓示意账号' } })).json();
  const base = `/api/accounts/${account.id}`;
  for (const [target, type, grade, quantity] of [['warehouse', 'hat', 1000, 2], ['warehouse', 'ring', 1100, 3], ['drops', 'hat', 1200, 1]] as const) {
    const sourceId = String(grade);
    const response = await request.post(base + '/' + target, { data: { request_id: crypto.randomUUID(), quantity,
      equipment: { cycle_origin_id:cycle.id,actual_grade:Number(sourceId), equipment_type: type, has_constitution_socket: false, green_stats_ok: true } } });
    expect(response.ok()).toBeTruthy();
  }
  await page.goto('/');
  await page.getByLabel('游戏账号', { exact: true }).selectOption(account.id);
  await page.getByRole('button', { name: '共享仓库', exact: true }).click();
  await page.getByText('更多操作',{exact:true}).click();
  const clear = page.getByRole('button', { name: '清空共享仓库', exact: true });
  await clear.click()
  const prompt=page.locator('.confirm-risk')
  await expect(prompt).toContainText('「清仓示意账号」共享仓库的全部 2 种配置、5 件装备')
  await expect(prompt.getByText('取消')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.locator('.stock-grade-headings th')).toHaveText(['1100', '1000', '新增'])
  await clear.click()
  await prompt.getByText('确认操作').click()
  await expect(clear).toBeDisabled();
  await expect(page.getByText('共享仓库还没有库存。')).toBeVisible();
  await expect(page.locator('.stock-grade-headings th')).toHaveText(['暂无库存']);
  const daily = await (await request.get(base + '/daily')).json();
  expect(daily.warehouse).toEqual([]);
  expect(daily.drops).toHaveLength(1);
  expect((await (await request.get('/api/data/backups')).json()).some((file: { name: string }) => file.name.startsWith('before-warehouse-clear-'))).toBe(true);
});
