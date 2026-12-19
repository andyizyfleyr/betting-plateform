/**
 * Test navigateur local, sans accès à la production ni à une base de données.
 * 1. APP_ORIGIN=http://localhost:3000 npm run dev
 * 2. CHROMIUM_EXECUTABLE_PATH=/chemin/vers/chromium npm run test:betslip-odds
 * Toutes les réponses API sont simulées et les autres hôtes sont bloqués.
 */
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');

async function main() {
  const executablePath = process.env.CHROMIUM_EXECUTABLE_PATH;
  if (!executablePath) throw new Error('Définissez CHROMIUM_EXECUTABLE_PATH vers un navigateur Chromium.');
  const browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox', '--no-zygote', '--disable-dev-shm-usage', '--disable-site-isolation-trials', '--disable-gpu'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(30_000);
    let odds = 1.50;
    const future = '2099-01-01T00:00:00.000Z';
    const legs = [1, 2].map((id) => ({
      uid: `sport-${id}`, kind: 'sport', matchId: id, matchSource: 'virtual',
      title: `Test rencontre ${id}`, league: 'Test', market: 'result',
      selection: 'home', selectionLabel: `Sélection ${id}`,
      homeTeam: `Équipe ${id}`, awayTeam: `Adversaire ${id}`,
      odds: id === 1 ? 1.50 : 2, startsAt: future,
    }));
    const json = (route, data, status = 200) => route.fulfill({
      status, contentType: 'application/json', body: JSON.stringify(data),
    });
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') return route.abort();
      if (!url.pathname.startsWith('/api/')) return route.continue();
      if (url.pathname === '/api/betting-limits') return json(route, {
        minStakeXof: 100, maxStakeXof: 10_000_000, maxPayoutXof: 10_000_000, maxComboLegs: 30,
      });
      if (url.pathname === '/api/coupons') return json(route, { code: 'TEST1', legs, skippedClosedCount: 0, unavailable: [] });
      const matchRoute = url.pathname.match(/^\/api\/matches\/(1|2)$/);
      if (matchRoute) {
        const id = Number(matchRoute[1]);
        const homeOdds = id === 1 ? odds : 2;
        return json(route, { match: {
          id, source: 'virtual', status: 'upcoming', sport: 'football', league: 'Test',
          homeTeam: `Équipe ${id}`, awayTeam: `Adversaire ${id}`, startsAt: future,
          suspended: false, kickoffReached: false, oddsHome: homeOdds, oddsDraw: 3, oddsAway: 4,
          markets: [{ key: 'result', outcomes: [{ key: 'home', odds: homeOdds }] }],
        } });
      }
      if (url.pathname === '/api/matches/slim' || url.pathname === '/api/matches') return json(route, { matches: [] });
      if (url.pathname === '/api/auth/me') return json(route, { error: 'not logged in' }, 401);
      if (url.pathname === '/api/config') return json(route, { currencyRates: {}, currencyPresets: {} });
      if (url.pathname === '/api/realtime') return json(route, { enabled: false });
      return json(route, {});
    });

    await page.goto('http://localhost:3000/betslip', { waitUntil: 'domcontentloaded', timeout: 90_000 });
    const input = page.getByPlaceholder('Ex. BX-84K2');
    await input.waitFor({ timeout: 60_000 });
    // Attendre que React hydrate le formulaire avant la saisie.
    await page.waitForTimeout(3000);
    await input.fill('TEST1');
    await page.getByRole('button', { name: 'Charger', exact: true }).click();
    await page.getByTestId('betslip-leg-odds').first().waitFor();

    async function check(first, total) {
      await page.waitForFunction((expected) =>
        document.querySelectorAll('[data-testid="betslip-leg-odds"]')[0]?.textContent?.trim() === expected,
        first, { timeout: 30_000 });
      const actual = await page.evaluate(() => ({
        legs: [...document.querySelectorAll('[data-testid="betslip-leg-odds"]')].map((el) => el.textContent.trim()),
        total: document.querySelector('[data-testid="betslip-total-odds"]').textContent.trim(),
      }));
      assert.deepEqual(actual, { legs: [first, '2,00'], total });
      // Le total est immédiatement définitif et ne défile pas entre deux valeurs.
      await page.waitForTimeout(500);
      assert.equal((await page.getByTestId('betslip-total-odds').innerText()).trim(), total);
    }
    await check('1,50', '3,00');
    odds = 1.51;
    await check('1,51', '3,02');
    odds = 1.49;
    await check('1,49', '2,98');
    console.log('Cotes du coupon et total synchronisés : OK');
  } finally {
    await browser.close();
  }
}
main().catch((err) => { console.error(err); process.exitCode = 1; });
