import { MY_ID, SITE_ID } from './gateway';
import { expect, test } from './test';

const MANUAL_ORDER = '01a0f6dd-3b7f-7c9a-a37a-e8a2f1e71979';
const DEVICE_ORDER = '01a0f7cd-4a64-7602-9a44-51dc14d78d1a';

test('an order is claimed, started and completed with a recorded result', async ({ page, gateway }) => {
  await page.goto(`/operations/work-center?site=${SITE_ID}&inspect=${MANUAL_ORDER}`);
  const detail = page.getByRole('region', { name: '工单详情' });
  await expect(detail.getByRole('heading', { name: '冷却塔 CT-01 布水器季度检查' })).toBeVisible();

  // The owner refuses to start an order nobody is responsible for.
  await expect(detail.getByRole('button', { name: '开始处理' })).toBeDisabled();
  await detail.getByRole('button', { name: '由我负责' }).click();
  await expect(detail).toContainText('负责人我');
  expect(gateway.writes.find((write) => write.path.endsWith(':assign'))?.body).toMatchObject({ assigneeId: MY_ID });

  await detail.getByRole('button', { name: '开始处理' }).click();
  await expect(detail).toContainText('处理中');

  await detail.getByRole('button', { name: '完成' }).click();
  const confirm = detail.getByRole('button', { name: '确认完成' });
  await expect(confirm).toBeDisabled();
  await detail.getByPlaceholder(/处理结果/).fill('已清理布水器喷嘴，布水均匀');
  await confirm.click();

  await expect(detail).toContainText('已完成');
  await expect(detail).toContainText('已清理布水器喷嘴，布水均匀');
  const complete = gateway.writes.find((write) => write.path.endsWith(':complete'));
  expect(complete?.body?.completionEvidence).toEqual([
    { kind: 'OPERATOR_NOTE', reference: '已清理布水器喷嘴，布水均匀', capturedAt: expect.any(String) },
  ]);
});

test('the unfinished view lists open orders, opens the first beside the list, and hides finished ones', async ({ page }) => {
  await page.goto(`/operations/work-center?site=${SITE_ID}`);
  const queue = page.getByRole('region', { name: '工单列表' });
  const views = queue.getByRole('radiogroup', { name: '工单范围' });
  await expect(views.getByRole('radio', { name: /未完成\s*2/ })).toBeChecked();
  await expect(views.getByRole('radio', { name: /未指派\s*2/ })).toBeVisible();
  await expect(queue.getByRole('listitem')).toHaveCount(2);
  await expect(queue).not.toContainText('冷冻水回水温度过低');
  // With nothing chosen, the first order in the list is open in the detail column.
  await expect(page.getByRole('region', { name: '工单详情' }).getByRole('heading', { level: 2 })).toBeVisible();
  await expect(queue.getByRole('listitem').first().getByRole('button')).toHaveAttribute('aria-current', 'true');

  await views.getByRole('radio', { name: /已结束/ }).click();
  await expect(page).toHaveURL(/view=done/);
  await expect(queue.getByRole('listitem')).toHaveCount(1);
  await expect(queue).toContainText('冷冻水回水温度过低');
  await expect(queue).toContainText('结束');
});

test('overdue orders are grouped on top, arrow keys walk the list, and a long queue pages', async ({ page, gateway }) => {
  const template = gateway.workOrders[0]!;
  const past = new Date(Date.now() - 3 * 3_600_000).toISOString();
  gateway.workOrders.splice(0, gateway.workOrders.length, ...Array.from({ length: 30 }, (_, index) => ({
    ...template,
    workOrderId: `01a30000-0000-7000-8000-${String(index).padStart(12, '0')}`,
    title: index === 29 ? '冷冻泵 CHWP-02 变频器过流复查' : `冷却塔巡检 ${index + 1}`,
    priority: 'LOW',
    ...(index === 29 ? { dueAt: past } : {}),
  })));
  await page.goto(`/operations/work-center?site=${SITE_ID}`);
  const queue = page.getByRole('region', { name: '工单列表' });
  await expect(queue.getByRole('radio', { name: /已超期\s*1/ })).toBeVisible();
  const overdue = queue.getByRole('region', { name: '已超期' });
  await expect(overdue.getByRole('listitem')).toHaveCount(1);
  await expect(overdue).toContainText('冷冻泵 CHWP-02 变频器过流复查');
  await expect(overdue).toContainText('超期 3 小时');
  await expect(queue.getByRole('listitem')).toHaveCount(25);

  await overdue.getByRole('button').click();
  await page.keyboard.press('ArrowDown');
  await expect(page).toHaveURL(/inspect=01a30000-0000-7000-8000-000000000000/);
  await expect(page.getByRole('region', { name: '工单详情' }).getByRole('heading', { name: '冷却塔巡检 1' })).toBeVisible();

  await queue.getByRole('button', { name: '下一页' }).click();
  await expect(page).toHaveURL(/page=2/);
  await expect(queue.getByRole('listitem')).toHaveCount(5);
});

test('an order raised against equipment links back to the device', async ({ page }) => {
  await page.goto(`/operations/work-center?site=${SITE_ID}&inspect=${DEVICE_ORDER}`);
  await page.getByRole('region', { name: '工单详情' }).getByRole('link', { name: 'CT-01' }).click();
  await expect(page).toHaveURL(/\/operations\/systems-devices\?.*inspect=/);
  await expect(page.getByRole('article', { name: 'CT-01' }).getByRole('heading', { name: 'CT-01' })).toBeVisible();
});
