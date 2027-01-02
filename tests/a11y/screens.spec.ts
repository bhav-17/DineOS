import { createHmac } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';
import type { HandoverNote } from '@/services/handovers/logic';
import type { CustomerContextPayload } from '@/components/customer/CustomerShell';
import { api, handover, NOW, stocktake } from './data';
import { exceptions } from './exceptions';
import { screenFailures, SCREENS } from './policy';

const MOBILE = { width: 390, height: 844 };
let unmocked: string[];

test.beforeEach(async ({ page, baseURL }) => {
  unmocked = [];
  await page.clock.setFixedTime(NOW);
  // Nothing may leave the machine, and an unknown API call must fail instead of showing an error state.
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin === baseURL && !url.pathname.startsWith('/api/')) return route.continue();
    if (url.origin === baseURL && url.pathname in api) return route.fulfill({ json: api[url.pathname] });
    unmocked.push(route.request().url());
    return route.abort();
  });
});

/** Signs in the way a staff PIN login does. backend.mjs knows one session per role. */
async function signIn(page: Page, role: 'OWNER' | 'WAITER' | 'KITCHEN' | 'MANAGER' | 'SECOND_WAITER') {
  const envelope = { data: { rawToken: role }, exp: Date.now() + 60 * 60 * 1000 };
  const body = Buffer.from(JSON.stringify(envelope)).toString('base64url');
  // Must match SESSION_SIGNING_SECRET in playwright.config.ts.
  const signature = createHmac('sha256', 'accessibility-test-signing-secret-only').update(body).digest('base64url');
  await page.context().addCookies([
    { name: 'restroos_pin_session', value: `${body}.${signature}`, domain: 'localhost', path: '/' },
  ]);
}

async function scan(page: Page) {
  // Half-finished fades would give wrong contrast results.
  await page.addStyleTag({ content: '*, *::before, *::after { animation: none !important; transition: none !important; }' });
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  return violations;
}

async function check(page: Page, screen: (typeof SCREENS)[number]) {
  const violations = await scan(page);
  await test.info().attach(`${screen}.json`, {
    body: JSON.stringify(violations, null, 2),
    contentType: 'application/json',
  });
  expect(unmocked, 'Requests with no mock in data.ts').toEqual([]);
  // Soft, so that one run reports every state of the screen.
  expect.soft(screenFailures(screen, violations, exceptions).join('\n\n'), screen).toBe('');
}

test.describe('customer', () => {
  test.use({ viewport: MOBILE });

  test('signed-in order updates', async ({ page }) => {
    await page.route('**/api/customer/favourites**', route => route.fulfill({ json: { authenticated: true, menuItemIds: [] } }));
    await page.route('**/api/customer/context', route => route.fulfill({
      json: { ...(api['/api/customer/context'] as object), user: { id: 'diner' } },
    }));
    await page.route('**/api/notifications?scope=customer', route => route.fulfill({
      json: { notifications: [{ id: 'n1', title: 'Order #5', body: 'Preparing', link: '/customer/orders/5', isRead: false }] },
    }));
    await page.goto('/customer/menu');
    await page.getByText('Live updates (1)').click();
    await expect(page.getByRole('link', { name: /Order #5/ })).toHaveAttribute('href', '/customer/orders/5');
    await check(page, 'customer-menu');
  });

  test('menu, dish options and cart', async ({ page }) => {
    await page.goto('/customer/menu');
    await expect(page.getByText('Test Biryani')).toBeVisible();
    await check(page, 'customer-menu');

    await page.getByRole('button', { name: 'Customize' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await check(page, 'customer-dish-options');
    await page.getByRole('button', { name: 'Close dialog' }).click();

    await page.getByRole('button', { name: 'Add to cart' }).first().click();
    await page.getByRole('navigation', { name: 'Mobile dining navigation' }).getByRole('link', { name: 'Cart' }).click();
    await expect(page.getByRole('heading', { name: 'Bill summary' })).toBeVisible();
    await check(page, 'customer-cart');
  });

  test('menu and cart while the restaurant is closed', async ({ page }) => {
    const context = api['/api/customer/context'] as CustomerContextPayload;
    const restaurant = { ...context.dining!.restaurant, isOpen: false };
    await page.route('**/api/customer/context', route => route.fulfill({
      json: { ...context, dining: { ...context.dining, restaurant } },
    }));
    await page.route('**/api/customer/menu', route => route.fulfill({
      json: { ...(api['/api/customer/menu'] as object), restaurant },
    }));
    await page.goto('/customer/menu');
    await expect(page.getByText('The restaurant is currently closed.')).toBeVisible();
    await check(page, 'customer-menu');

    await page.getByRole('button', { name: 'Add to cart' }).first().click();
    await page.getByRole('navigation', { name: 'Mobile dining navigation' }).getByRole('link', { name: 'Cart' }).click();
    await expect(page.getByRole('heading', { name: 'Bill summary' })).toBeVisible();
    await expect(page.getByText('The restaurant is currently closed.')).toBeVisible();
    await expect(page.getByRole('button', { name: /Place order/ })).toBeEnabled();
    await check(page, 'customer-cart');
  });
});

test.describe('order issues', () => {
  test('customer report and form', async ({ page }) => {
    await page.setViewportSize(MOBILE);
    await page.goto('/customer/orders/order-2');
    await expect(page.getByText('Your naan is on the way.')).toBeVisible();
    await expect(page.getByLabel('Describe the problem')).toBeVisible();
    await check(page, 'customer-order-support');
  });

  test('staff queue and resolved view', async ({ page }) => {
    await signIn(page, 'WAITER');
    await page.goto('/staff/support');
    await expect(page.getByRole('heading', { name: 'Missing item · Order #2' })).toBeVisible();
    await check(page, 'staff-support');

    const data = api['/api/staff/support-requests'] as { requests: object[] };
    await page.route('**/api/staff/support-requests?view=resolved', (route) =>
      route.fulfill({ json: { ...data, requests: data.requests.map((r) => ({ ...r, status: 'RESOLVED' })) } })
    );
    await page.getByLabel('Show').selectOption('resolved');
    await expect(page.getByRole('button', { name: 'Reopen' })).toBeVisible();
    await check(page, 'staff-support-resolved');
  });
});

test.describe('kitchen', () => {
  test('board with tickets', async ({ page }) => {
    await signIn(page, 'KITCHEN');
    await page.goto('/kitchen');
    await expect(page.getByText('Test Biryani').first()).toBeVisible();
    await check(page, 'kitchen-board');

    await page.context().setOffline(true);
    await expect(page.getByText('Offline', { exact: true })).toBeVisible();
    await expect(page.getByText('Test Biryani').first()).toBeVisible();
    await check(page, 'kitchen-offline');
  });

  test('prints only the selected ticket and retries a blocked print with the same request', async ({ page }) => {
    await signIn(page, 'KITCHEN');
    const requests: Array<{ requestId: string; reprintReason: string | null }> = [];
    await page.route('**/api/kitchen/orders/order-1/print', async route => {
      if (route.request().method() === 'POST') requests.push(route.request().postDataJSON());
      await route.fulfill({ json: { ticket: {
        orderNumber: 1, tableNumber: 'T1', stationName: null, note: 'Serve together',
        printed: requests.length > 0,
        items: [{ name: 'Test Biryani', quantity: 2, note: 'No nuts', modifiers: [] }],
      } } });
    });
    await page.goto('/kitchen');
    const open = page.getByRole('button', { name: 'Print ticket for Order #1', exact: true });
    await open.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('No nuts', { exact: false })).toBeVisible();
    await check(page, 'kitchen-print');
    await page.evaluate(() => { window.print = () => { throw new Error('Blocked'); }; });
    await dialog.getByRole('button', { name: 'Print ticket' }).click();
    await expect(dialog.getByRole('alert')).toContainText('blocked');
    await page.evaluate(() => { window.print = () => { window.dispatchEvent(new Event('beforeprint')); }; });
    await dialog.getByRole('button', { name: 'Retry print' }).click();
    await expect(dialog.getByRole('status')).toContainText('Print requested');
    expect(requests).toHaveLength(2);
    expect(requests[0]).toEqual(requests[1]);
    await page.emulateMedia({ media: 'print' });
    await expect(page.locator('.kitchen-print-sheet')).toBeVisible();
    await expect(page.locator('article').first()).toBeHidden();
    await expect(dialog.getByRole('button', { name: 'Close' })).toBeHidden();
    await page.emulateMedia({ media: 'screen' });
    await dialog.getByRole('button', { name: 'Close' }).click();
    await open.click();
    const reprint = dialog.getByRole('button', { name: 'Reprint ticket' });
    await expect(reprint).toBeDisabled();
    await dialog.getByLabel('Reprint reason').selectOption('LOST');
    await reprint.click();
    await expect(dialog.getByRole('status')).toContainText('Print requested');
    expect(requests[2].requestId).not.toEqual(requests[0].requestId);
    expect(requests[2].reprintReason).toBe('LOST');
  });

  test('board with no orders', async ({ page }) => {
    await page.route('**/api/kitchen/orders*', (route) =>
      route.fulfill({ json: { tickets: [], stations: [], overdueThresholdMinutes: 15, stockAlerts: [] } })
    );
    await signIn(page, 'KITCHEN');
    await page.goto('/kitchen');
    await expect(page.getByText('Kitchen queue is clear')).toBeVisible();
    await check(page, 'kitchen-empty');
  });
});

test.describe('staff', () => {
  test('floor and table details', async ({ page }) => {
    await signIn(page, 'WAITER');
    await page.goto('/staff');
    await expect(page.getByRole('heading', { name: 'Table T1' })).toBeVisible();
    await check(page, 'staff-floor');

    await page.getByRole('button', { name: /Manage Table/ }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await check(page, 'staff-table-details');
  });
});

test.describe('admin', () => {
  test.beforeEach(({ page }) => signIn(page, 'OWNER'));

  test('tables and new table form', async ({ page }) => {
    await page.goto('/admin/tables');
    await expect(page.getByText('Table T1').first()).toBeVisible();
    await check(page, 'admin-tables');

    await page.getByRole('button', { name: 'Add table' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await check(page, 'admin-new-table');
  });

  test('menu', async ({ page }) => {
    await page.goto('/admin/menu');
    await expect(page.getByText('Test Biryani')).toBeVisible();
    await check(page, 'admin-menu');
  });

  test('admin shell keyboard navigation', async ({ page }) => {
    await page.goto('/admin/tables');
    await expect(page.getByText('Table T1').first()).toBeVisible();
    await expect(
      page.getByRole('navigation', { name: 'Admin navigation' }).getByRole('link', { name: 'Tables' })
    ).toHaveAttribute('aria-current', 'page');

    const bell = page.getByRole('button', { name: /Notifications,/ });
    await bell.focus();
    await page.keyboard.press('Enter');
    const panel = page.getByRole('region', { name: 'Notifications' });
    await expect(panel).toBeVisible();
    await expect(panel).toBeFocused();
    await check(page, 'admin-notifications');
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await expect(bell).toBeFocused();

    await page.setViewportSize({ width: 390, height: 844 });
    const menuButton = page.getByRole('button', { name: 'Open navigation' });
    await menuButton.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Navigation' });
    await expect(dialog).toBeVisible();
    await check(page, 'admin-mobile-nav');

    const drawerBell = dialog.getByRole('button', { name: /Notifications,/ });
    await drawerBell.focus();
    await page.keyboard.press('Enter');
    const drawerPanel = dialog.getByRole('region', { name: 'Notifications' });
    await expect(drawerPanel).toBeVisible();
    await expect(drawerPanel).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(drawerPanel).toBeHidden();
    await expect(drawerBell).toBeFocused();
    await expect(dialog).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(menuButton).toBeFocused();
  });

  test('orders', async ({ page }) => {
    await page.goto('/admin/orders');
    await expect(page.getByText('#42')).toBeVisible();
    await check(page, 'admin-orders');
  });

  test('payments', async ({ page }) => {
    await page.goto('/admin/payments');
    await expect(page.getByText('pay_test_1')).toBeVisible();
    await check(page, 'admin-payments');
  });

  test('alerts', async ({ page }) => {
    await page.goto('/admin/alerts');
    await expect(page.getByText('Basmati rice below reorder level')).toBeVisible();
    await check(page, 'admin-alerts');
  });

  test('staff', async ({ page }) => {
    await page.goto('/admin/staff');
    await expect(page.getByText('Test Waiter')).toBeVisible();
    await check(page, 'admin-staff');
  });

  test('payment reconciliation', async ({ page }) => {
    await page.goto('/admin/payment-reconciliation');
    await expect(page.getByText('Transactions (1)')).toBeVisible();
    await check(page, 'admin-payment-reconciliation');
  });

  test('inventory and wastage', async ({ page }) => {
    await page.goto('/admin/inventory');
    await expect(page.getByText('Basmati rice').first()).toBeVisible();
    await check(page, 'admin-inventory');

    await page.goto('/admin/inventory/wastage');
    await expect(page.getByText('Wastage movement history')).toBeVisible();
    await check(page, 'admin-wastage');
  });

  test('analytics', async ({ page }) => {
    await page.goto('/admin/analytics');
    await expect(page.getByText('Net collected').first()).toBeVisible();
    await check(page, 'admin-analytics');
  });

  test('preparation stations', async ({ page }) => {
    await page.goto('/admin/preparation-stations');
    await expect(page.getByText('Hot kitchen')).toBeVisible();
    await check(page, 'admin-preparation-stations');
  });

  test('promo codes', async ({ page }) => {
    await page.goto('/admin/promo-codes');
    await expect(page.getByText('WELCOME10')).toBeVisible();
    await check(page, 'admin-promo-codes');
  });

  test('scheduled analytics reports', async ({ page }) => {
    await page.goto('/admin/analytics/reports');
    await expect(page.getByText('Weekly · 09:00 · 7 day report')).toBeVisible();
    await check(page, 'admin-analytics-reports');
  });

  test('replenishment suggestions', async ({ page }) => {
    await page.goto('/admin/procurement/replenishment');
    await expect(page.getByText('Basmati rice')).toBeVisible();
    await check(page, 'admin-replenishment');
  });

  test('audit logs', async ({ page }) => {
    await page.goto('/admin/audit-logs');
    await expect(page.getByRole('table').getByText('menu.item.update')).toBeVisible();
    await check(page, 'admin-audit-logs');
  });

  test('stocktake counting and posting', async ({ page }) => {
    await page.goto('/admin/inventory/stocktakes');
    await page.getByRole('button', { name: 'Continue stocktake' }).click();
    await expect(page.getByLabel('Counted Basmati rice (kg)')).toBeVisible();
    await check(page, 'admin-stocktake');

    await page.route('**/api/admin/inventory/stocktakes/stocktake-1', (route) =>
      route.fulfill({ json: { stocktake: { ...stocktake, status: 'SUBMITTED', submittedAt: NOW } } })
    );
    await page.getByRole('button', { name: 'Submit for review' }).click();
    await page.getByRole('button', { name: 'Post to stock' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await check(page, 'admin-stocktake-post');
  });
});

test('login', async ({ page }) => {
  await page.goto('/login');
  await expect(page.getByLabel(/email/i).first()).toBeVisible();
  await check(page, 'login');
});

test('the check itself catches a broken screen', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('heading').first().waitFor();
  await page.evaluate(() => {
    document.body.innerHTML = '<main><button></button><p style="color:#bbb;background:#fff">Faint text</p></main>';
  });
  const failures = screenFailures('broken', await scan(page), []).join('\n');
  expect(failures).toContain('button-name');
  expect(failures).toContain('color-contrast');
});

test('shift handover from floor to kitchen and manager review', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  const capture = async (name: string) => {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ animations: 'disabled', path: test.info().outputPath(name + '.png'), fullPage: true });
  };
  const content = 'Table 8 is expecting two more guests at 4 pm. Keep the adjoining table free.';
  let note: HandoverNote | undefined;
  let release!: () => void;
  const holdPost = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/staff/handovers**', async route => {
    const request = route.request();
    if (request.method() === 'POST') {
      expect(request.postDataJSON()).toEqual({ content, area: 'FLOOR', shiftId: 'morning' });
      await holdPost;
      note = { ...handover.notes[0], id: 'floor', content, area: 'FLOOR', status: 'OPEN', author: 'Mira Das',
        createdAt: NOW, shiftStart: handover.shifts[0].startsAt, acknowledgedAt: null, acknowledgedBy: null };
      return route.fulfill({ status: 201, json: { id: note.id, status: note.status } });
    }
    if (request.method() === 'PATCH' && note) {
      expect(request.url()).toContain('/handovers/floor');
      note = request.postDataJSON().action === 'ACKNOWLEDGE'
        ? { ...note, status: 'ACKNOWLEDGED', acknowledgedAt: NOW, acknowledgedBy: 'Asha Rao' }
        : { ...note, status: 'RESOLVED', resolvedAt: NOW, resolvedBy: 'Asha Rao' };
      return route.fulfill({ json: { id: note.id, status: note.status } });
    }
    if (request.headers()['x-handover-member'] === 'SECOND_WAITER') {
      return route.fulfill({ json: { ...handover, notes: [], shifts: [] } });
    }
    const params = new URL(request.url()).searchParams;
    const notes = (note ? [note, ...handover.notes] : handover.notes).filter(row =>
      (!params.has('area') || row.area === params.get('area')) &&
      (!params.has('status') || row.status === params.get('status')) &&
      (!params.has('from') || row.createdAt.slice(0, 10) >= params.get('from')!) &&
      (!params.has('to') || row.createdAt.slice(0, 10) <= params.get('to')!));
    return route.fulfill({ json: { ...handover, notes } });
  });

  await signIn(page, 'WAITER');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/staff/handovers');
  await page.getByLabel('Operational area').selectOption('FLOOR');
  await page.getByLabel('Your shift').selectOption('morning');
  const field = page.getByLabel('Note for the next shift');
  await field.fill('   ');
  await field.press('Tab');
  const submit = page.getByRole('button', { name: 'Post note' });
  await expect(submit).toBeFocused();
  expect(await submit.evaluate(el => getComputedStyle(el).boxShadow)).not.toBe('none');
  await page.keyboard.press('Enter');
  await expect(field).toBeFocused();
  await expect(page.getByRole('main').getByRole('alert')).toContainText('Enter a handover note');
  await field.fill(content);
  await capture('staff-handover-form');
  await submit.click();
  await expect(page.getByRole('button', { name: 'Posting…' })).toBeDisabled();
  release();
  await expect(page.getByText(content)).toBeVisible();
  await expect(field).toHaveValue('');
  await expect(page.getByText('Note posted.')).toBeVisible();
  await expect(page.getByRole('button', { name: /Acknowledge|Resolve/ })).toHaveCount(0);
  await capture('staff-handover-list');
  await page.setViewportSize({ width: 375, height: 812 });
  await check(page, 'staff-handover');
  await capture('handover-mobile');
  await signIn(page, 'KITCHEN');
  await page.reload();
  await expect(page.getByText(content)).toBeVisible();
  await expect(page.getByRole('button', { name: /Acknowledge|Resolve/ })).toHaveCount(0);
  await signIn(page, 'SECOND_WAITER');
  await page.reload();
  await expect(page.getByText(/Second Restaurant/)).toBeVisible();
  await expect(page.getByText('No handover notes yet')).toBeVisible();
  await expect(page.getByText(content)).toHaveCount(0);

  await signIn(page, 'MANAGER');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/admin/handovers');
  await expect(page.getByText(content)).toBeVisible();
  await check(page, 'admin-handover');
  await capture('admin-handover-dashboard');
  await page.getByLabel('Area', { exact: true }).selectOption('FLOOR');
  await page.getByLabel('Status', { exact: true }).selectOption('OPEN');
  await page.getByLabel('From', { exact: true }).fill('2026-01-02');
  await expect(page.getByText('No notes match these filters')).toBeVisible();
  await page.getByLabel('To', { exact: true }).fill('2026-01-01');
  await expect(page.getByRole('main').getByRole('alert')).toContainText('End date');
  await page.getByLabel('From', { exact: true }).fill('2026-01-01');
  await expect(page.getByText(content)).toBeVisible();
  await expect(page.getByText(handover.notes[0].content)).toHaveCount(0);
  await capture('admin-handover-filters');
  await page.setViewportSize({ width: 375, height: 812 });
  await check(page, 'admin-handover');
  await capture('admin-handover-mobile');
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(page.getByText(handover.notes[0].content)).toBeVisible();
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.getByRole('button', { name: 'Acknowledge' }).click();
  const row = page.getByRole('listitem').filter({ hasText: content });
  await expect(row.getByText(/Acknowledged by Asha Rao.*15:40/)).toBeVisible();
  await capture('admin-handover-acknowledged');
  await row.getByRole('button', { name: 'Resolve' }).click();
  await check(page, 'handover-confirmation');
  await page.getByRole('button', { name: 'Resolve note' }).click();
  await expect(row.getByText(/Resolved by Asha Rao.*15:40/)).toBeVisible();
  await expect(row.getByText(/Acknowledged by Asha Rao/)).toBeVisible();
  await expect(row.getByRole('button')).toHaveCount(0);
  await capture('admin-handover-resolved');
  expect(errors).toEqual([]);
  expect(unmocked).toEqual([]);
});
