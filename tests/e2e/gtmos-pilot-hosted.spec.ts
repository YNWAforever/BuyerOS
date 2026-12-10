import {expect,test} from '@playwright/test';

const workspace = process.env.PILOT_WORKSPACE ?? '';
const project = process.env.PILOT_PROJECT ?? '';
const email = process.env.PILOT_EMAIL ?? '';
const pilotSecret = process.env.PILOT_PASSWORD ?? '';
const scope = `workspace=${workspace}&project=${project}`;

async function signInAndScope(page: import('@playwright/test').Page, locale:'en'|'zh-HK'='en') {
  await page.goto('/app');
  const language = page.getByRole('combobox',{name:/^(Language|語言)$/});
  await expect(language).toBeEnabled({timeout:30_000});
  await language.selectOption(locale);
  await expect(page.locator('html')).toHaveAttribute('lang',locale);
  const signIn = page.getByRole('button',{name:/^(Sign in|登入)$/,exact:true});
  await expect(signIn).toBeVisible({timeout:30_000});
  await signIn.click();
  await expect(page).toHaveURL(/\/auth\/sign-in\?state=/,{timeout:30_000});
  await page.getByLabel(/^(Email|電郵)$/,{exact:true}).fill(email);
  await page.getByLabel(/^(Password|密碼)$/,{exact:true}).fill(pilotSecret);
  // The submit control is the form's only type=submit button, so it works in either locale.
  await page.locator('form button[type="submit"]').first().click();
  await expect(page).not.toHaveURL(/\/auth\/sign-in/,{timeout:60_000});
  const workspaceField = page.getByRole('combobox',{name:/^(Workspace|工作區)$/,exact:true});
  await expect(workspaceField).toBeVisible({timeout:90_000});
  await workspaceField.selectOption({label:'GTM Northwind Pilot'});
  const projectField = page.getByRole('combobox',{name:/^(Project|專案)$/,exact:true});
  await expect(projectField).toBeEnabled({timeout:90_000});
  await projectField.selectOption({label:'Northwind exports'});
}

test('a pilot identity signs in and reads both bundle views in English',async({page})=>{
  test.skip(!workspace || !project || !email || !pilotSecret, 'pilot identity and scope are required');
  test.setTimeout(180_000);

  await signInAndScope(page);

  const tabs = page.getByRole('navigation',{name:'Overview views'});
  await page.goto(`/app/overview?${scope}`,{waitUntil:'domcontentloaded'});
  await expect(tabs.getByRole('link',{name:'Summary'})).toHaveAttribute('aria-current','page',{timeout:90_000});

  await tabs.getByRole('link',{name:/^(Marketing|市場推廣)$/}).click();
  const marketing = page.getByRole('region',{name:/^(Marketing|市場推廣)$/});
  await expect(marketing).toContainText('Asia/Singapore',{timeout:60_000});
  await expect(marketing).toContainText(/Scheduled messages|No messages were scheduled|沒有排程訊息/);

  await tabs.getByRole('link',{name:/^(Sales & delivery|銷售及交付)$/}).click();
  const sales = page.getByRole('region',{name:/^(Sales & delivery|銷售及交付)$/});
  await expect(sales.getByRole('row').filter({has:page.getByRole('rowheader',{name:'SGD',exact:true})}))
    .toContainText(/SGD\s*640\.00/,{timeout:60_000});
  await expect(sales.getByRole('row').filter({has:page.getByRole('rowheader',{name:'USD',exact:true})}))
    .toContainText(/USD\s*70\.00/);
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:'test-results/gtmos-pilot-hosted/sales-en.png',fullPage:true});

  await expect(sales).toContainText(/Confirmed orders awaiting fulfilment|已確認且尚欠交付的訂單/);
});

test('the overview views work from the keyboard alone',async({page})=>{
  test.skip(!workspace || !project || !email || !pilotSecret, 'pilot identity and scope are required');
  test.setTimeout(180_000);

  await signInAndScope(page);
  await page.goto(`/app/overview?${scope}`,{waitUntil:'domcontentloaded'});
  const tabs = page.getByRole('navigation',{name:'Overview views'});
  const summary = tabs.getByRole('link',{name:'Summary'});
  const marketing = tabs.getByRole('link',{name:'Marketing'});
  await expect(summary).toHaveAttribute('aria-current','page',{timeout:90_000});

  await summary.focus();
  await expect(summary).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(marketing).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('region',{name:'Marketing'})).toBeVisible({timeout:60_000});
  await expect(marketing).toHaveAttribute('aria-current','page');

  const sales = tabs.getByRole('link',{name:'Sales & delivery'});
  await sales.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('region',{name:'Sales & delivery'})).toBeVisible({timeout:60_000});
  await expect(page).toHaveURL(/view=sales|overview/);
});

test('the same pilot scope reads the views in Traditional Chinese on a narrow screen',async({page})=>{
  test.skip(!workspace || !project || !email || !pilotSecret, 'pilot identity and scope are required');
  test.setTimeout(180_000);

  await signInAndScope(page,'zh-HK');
  await expect(page.locator('html')).toHaveAttribute('lang','zh-HK',{timeout:60_000});

  const tabs = page.getByRole('navigation',{name:'總覽檢視'});
  await page.goto(`/app/overview?${scope}`,{waitUntil:'domcontentloaded'});
  await expect(tabs.getByRole('link',{name:'摘要'})).toHaveAttribute('aria-current','page',{timeout:90_000});
  const account = page.getByLabel('帳戶選單',{exact:true});
  await account.click();
  await expect(page.getByRole('combobox',{name:'語言',exact:true})).toHaveValue('zh-HK');
  await account.click();

  await tabs.getByRole('link',{name:'市場推廣'}).click();
  const marketing = page.getByRole('region',{name:'市場推廣'});
  await expect(marketing).toContainText('Asia/Singapore',{timeout:60_000});
  await expect(marketing).toContainText(/沒有排程訊息|No messages were scheduled/);

  await tabs.getByRole('link',{name:'銷售及交付'}).click();
  const sales = page.getByRole('region',{name:'銷售及交付'});
  await expect(sales).toContainText('SGD',{timeout:60_000});
  await expect(sales).toContainText('已確認且尚欠交付的訂單');
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:'test-results/gtmos-pilot-hosted/sales-zh.png',fullPage:true});
});
