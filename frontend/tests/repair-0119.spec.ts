import { expect, test } from '@playwright/test';

test('切换后保留数量草稿，核对清仓不会写入，重试须独立确认', async ({ page, request }) => {
  const cycle = await (await request.post('/api/cycles', { data: { name: '只读核对周期' } })).json();
  const sourceId = String(1110);
  const account = await (await request.post('/api/accounts', { data: { name: '只读核对账号' } })).json();
  const prefix = `/api/accounts/${account.id}`;
  const stock = await (await request.post(prefix + '/warehouse', { data: {
    request_id: crypto.randomUUID(), quantity: 2,
    equipment: { cycle_origin_id:cycle.id,actual_grade:Number(sourceId), equipment_type: 'hat', has_constitution_socket: true, green_stats_ok: true },
  } })).json();
  await page.goto('/');
  await page.getByLabel('游戏账号', { exact: true }).selectOption(account.id);
  await page.getByRole('button', { name: '共享仓库', exact: true }).click();
  await page.getByRole('button', { name: `修改${stock.label}数量`, exact: true }).click();
  await page.getByLabel('实际数量').fill('3');
  const btn = (name:string) => page.getByRole('button', {name,exact:true});
  await btn('缺口明细').click();
  await btn('共享仓库').click();
  await expect(page.getByLabel('实际数量')).toHaveValue('3');
  await btn('取消修改数量').click();
  let writes = 0;
  page.on('request', req => { if (req.method() !== 'GET') writes++; });
  await page.route('**/warehouse/clear', r => r.abort(), {times:1});

  await page.getByText('更多操作',{exact:true}).click();
  await btn('清空共享仓库').click();
  await page.locator('.confirm-risk').getByRole('button',{name:'确认操作'}).click()
  await page.getByRole('button',{name:/核对上一笔操作.*清空共享仓库.*2 件/}).click();
  await expect(page.getByText(/尚未查到回执/)).toBeVisible();
  expect(writes).toBe(1);
  const daily = async () => (await (await request.get(prefix + '/daily')).json()).warehouse;
  expect(await daily()).toHaveLength(1);

  const retry = page.waitForResponse(r => r.url().endsWith('/warehouse/clear'));
  await btn('重试原操作').click(); await page.locator('.confirm-risk .danger').click()
  expect((await retry).ok()).toBe(true);
  await expect(page.getByLabel('待核对操作')).toHaveCount(0);
  expect(writes).toBe(2);
  expect(await daily()).toHaveLength(0);
});
