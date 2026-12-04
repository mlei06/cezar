import { chromium } from 'playwright-core';

const [origin, manager, session] = process.argv.slice(2);
const browser = await chromium.launch({ executablePath: chromium.executablePath() });
try {
  const page = await browser.newPage();
  await page.goto(origin + '/manager/' + manager + '?chat=1');
  const transcript = page.locator('[data-slot="manager-transcript"]');
  await transcript.waitFor({ state: 'attached' });
  const samples = await transcript.evaluate(async (element, { manager, session }) => {
    const route = '/api/v1/workspace/managers/' + manager;
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    const send = async data => {
      const res = await fetch(route + '/native-terminal/' + session + '/input', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ data }),
      });
      if (!res.ok) throw new Error('Terminal input returned ' + res.status);
    };
    const result = [];
    for (let i = 0; i < 22; i++) {
      const text = 'Sales ledger item ' + String(i + 1).padStart(2, '0');
      const rows = () => [...element.querySelectorAll('[data-slot="manager-user"]')].filter(row => row.textContent.includes(text));
      await send(text);
      // Vary the interval to avoid sampling at a fixed phase of the reconciliation timer.
      await sleep(85 + (i * 197) % 1043);
      if (rows().length) throw new Error('Unsubmitted draft appeared in chat');
      let insertion;
      const observer = new MutationObserver(() => {
        if (insertion === undefined && rows().length) insertion = performance.now();
      });
      observer.observe(element, { childList: true, characterData: true, subtree: true });
      const enter = performance.now();
      try {
        await send('\r');
        while (insertion === undefined && performance.now() - enter < 8000) await sleep(25);
        if (insertion === undefined || rows().length !== 1) throw new Error('Expected one visible row for ' + text);
        result.push({ text, ms: Math.round(insertion - enter) });
      } finally {
        observer.disconnect();
      }
      const deadline = performance.now() + 10000;
      for (;;) {
        const { messages } = await (await fetch(route + '/messages')).json();
        const index = messages.findIndex(row => row.kind === 'user' && row.text === text);
        if (index >= 0 && messages.slice(index + 1).some(row => row.kind === 'assistant' && row.text === 'T5 fixture complete')) break;
        if (performance.now() >= deadline) throw new Error('Missing answer for ' + text);
        await sleep(80);
      }
    }
    return result;
  }, { manager, session });
  const measured = samples.slice(2).map(sample => sample.ms).sort((a, b) => a - b);
  console.log(JSON.stringify({ count: measured.length, enterToVisibleMs: measured, p95: measured[Math.ceil(.95 * measured.length) - 1] }));
} finally {
  await browser.close();
}
