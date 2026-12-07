import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const [peer, owner, managerId, sessionId] = process.argv.slice(2);
const browser = await chromium.launch({ executablePath: chromium.executablePath() });
try {
  const page = await browser.newPage();
  const path = '/manager/' + encodeURIComponent(managerId);
  await page.goto(peer + path);
  const link = page.getByRole('link', { name: 'Open terminal in its cockpit' });
  await link.waitFor();
  assert.equal(await link.getAttribute('href'), owner + path);
  const connected = page.waitForResponse(response => response.url() === owner + '/api/v1/workspace/managers/' + managerId + '/connect-terminal' && response.ok());
  await link.click();
  const connection = await (await connected).json();
  assert.equal(connection.created, false);
  assert.equal(connection.session.id, sessionId);
  // A desktop shows the manager terminal as the selected Terminal tab, not a pop-up (spec 2026-12-06-manager-terminal-tabs-design.md).
  await page.getByRole('tab', { name: 'Terminal', exact: true, selected: true }).waitFor();
} finally {
  await browser.close();
}
