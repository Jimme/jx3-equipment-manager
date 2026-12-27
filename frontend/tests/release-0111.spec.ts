import { expect, test } from '@playwright/test';

test('账号创建响应丢失后核对不重复，误建空角色及空账号可删除', async ({ page, request }) => {
  await page.goto('/');
  if (await page.getByRole('button', { name: '添加账号与角色', exact: true }).isVisible()) {
    await page.getByRole('button', { name: '添加账号与角色', exact: true }).click();
  } else {
    await page.getByRole('button', { name: '账号与角色', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: '＋ 添加账号', exact: true }).click();
  }
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('管理名称').fill('0111创建丢失示意账号');
  await page.route('**/api/accounts', async route => { expect((await route.fetch()).ok()).toBe(true); await route.abort('connectionreset'); }, { times: 1 });
  await dialog.getByRole('button', { name: '保存账号', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('操作结果待核对');
  page.once('dialog', prompt => prompt.accept());
  await dialog.getByRole('button', { name: '关闭', exact: true }).click();
  await page.getByRole('button', { name: '核对上一笔操作 · 账号创建', exact: false }).click();
  await expect(page.getByLabel('待核对操作')).toHaveCount(0);
  let accounts = (await (await request.get('/api/workspace')).json()).accounts;
  expect(accounts.filter((item: {name: string}) => item.name === '0111创建丢失示意账号')).toHaveLength(1);
  const account = accounts.find((item: {name: string}) => item.name === '0111创建丢失示意账号');
  await page.getByLabel('游戏账号', { exact: true }).selectOption(account.id);
  await page.getByRole('button', { name: '账号与角色', exact: true }).click();
  await dialog.getByRole('button', { name: /^＋ 添加角色/ }).click();
  await dialog.getByLabel('管理名称').fill('0111误建空角色');
  await dialog.getByRole('button', { name: '保存角色', exact: true }).click();
  const row = dialog.locator('.entity-row').filter({ hasText: '0111误建空角色' });
  await expect(row).toBeVisible();

  await row.getByText('更多').click(); await row.getByRole('button', { name: '删除空角色', exact: true }).click();
  await page.locator('.confirm-risk').getByRole('button',{name:'确认操作'}).click()
  await expect(row).toHaveCount(0);
  const accountRow = dialog.locator('.entity-row').filter({ hasText: '0111创建丢失示意账号' });

  await accountRow.getByText('更多').click(); await accountRow.getByRole('button', { name: '删除空账号', exact: true }).click();
  await page.locator('.confirm-risk').getByRole('button',{name:'确认操作'}).click()
  await expect(accountRow).toHaveCount(0);
  accounts = (await (await request.get('/api/workspace')).json()).accounts;
  expect(accounts.some((item: {id: string}) => item.id === account.id)).toBe(false);
});
