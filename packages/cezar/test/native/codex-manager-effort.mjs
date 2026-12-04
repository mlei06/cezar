import { chromium } from 'playwright-core';

const [origin, managerId] = process.argv.slice(2);
const browser = await chromium.launch({ executablePath: chromium.executablePath() });
try {
  // The phone opens chat, so the first terminal starts after the client saves the setting.
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await page.goto(origin + '/manager/' + managerId + '?chat=1');
  const openPicker = async () => {
    await page.getByRole('button', { name: 'Manager settings', exact: true }).click();
    await page.getByRole('button', { name: /Manager agent/ }).click();
    await page.locator('[data-slot="manager-chain-row"]').first().click();
    return page.getByRole('button', { name: 'Model and effort', exact: true });
  };
  await (await openPicker()).click();
  await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === '/api/v1/workspace/managers/' + managerId
      && ['PATCH', 'PUT'].includes(response.request().method()) && response.ok()),
    page.getByRole('menuitemradio', { name: 'High', exact: true }).click(),
  ]);
  await page.reload();
  const restored = await openPicker();
  if (!(await restored.textContent()).includes('High')) throw new Error('The manager effort did not survive reload.');
} finally {
  await browser.close();
}
