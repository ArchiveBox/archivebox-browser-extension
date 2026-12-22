import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { actionMenuItems } from '../src/lib/actionMenuItems';
import { translations } from '../src/lib/i18nMessages';
import { setUiLanguage, t, uiLanguages } from '../src/lib/i18n';
import { launchExtension, waitForSavedSettings } from './helpers/extension';

test('translated messages preserve substitutions and cover the browser menus', () => {
  const placeholders = (text: string) => (text.match(/\$\d+/g) || []).sort();
  const manifestKeys = Object.keys(JSON.parse(readFileSync('locales/en.json', 'utf8'))).sort();
  expect(Object.keys(uiLanguages).sort()).toEqual(['en', ...Object.keys(translations)].sort());
  for (const [locale, messages] of Object.entries(translations)) {
    const metadata = JSON.parse(readFileSync(`locales/${locale}.json`, 'utf8'));
    expect(Object.keys(metadata).sort()).toEqual(manifestKeys);
    for (const { title } of actionMenuItems()) {
      if (title) expect(messages).toHaveProperty(title);
    }
    for (const [key, text] of Object.entries(messages)) {
      expect(text.trim(), locale + ' ' + key).not.toBe('');
      expect(placeholders(text), locale + ' ' + key).toEqual(placeholders(key));
    }
  }
});

test('substituted values are literal even when they contain dollar signs', () => {
  setUiLanguage('fr');
  try {
    expect(t('Failed to read $1: $2', '$& $2', '404')).toBe('Échec de la lecture de $& $2 : 404');
  } finally {
    setUiLanguage('auto');
  }
});

test('language changes persist across options, setup and right-to-left layouts', async () => {
  const harness = await launchExtension();
  try {
    const page = await harness.context.newPage();
    await page.setViewportSize({ width: 320, height: 800 });
    const options = `chrome-extension://${harness.id}/options.html`;
    await page.goto(options + '#Configuration');
    const other = await harness.context.newPage();
    await other.setViewportSize({ width: 320, height: 800 });
    await other.goto(options + '#Configuration');
    await other.getByRole('button', { name: 'Personas', exact: true }).click();
    await expect(other.locator('.persona-sync-bar')).toBeVisible();
    const language = page.getByRole('combobox', { name: 'Language', exact: true });
    await expect(language.locator('option[value="ar"]')).toHaveCount(1);
    for (const [code, label, heading] of [
      ['ar', 'اللغة', 'الإعدادات'],
      ['fr', 'Langue', 'Configuration'],
      ['de', 'Sprache', 'Einstellungen'],
      ['ru', 'Язык', 'Настройки'],
      ['es', 'Idioma', 'Configuración'],
      ['zh_CN', '语言', '配置'],
      ['auto', 'Language', 'Configuration'],
    ] as const) {
      await page.locator('.config-preferences select').selectOption(code);
      await expect(page.locator('html')).toHaveAttribute('dir', code === 'ar' ? 'rtl' : 'ltr');
      await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
      await waitForSavedSettings(page);
      const lang = code === 'auto' ? 'en' : code.replace('_', '-');
      await expect(other.locator('html')).toHaveAttribute('lang', lang);
      expect(await other.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
      await page.reload();
      await expect(page.getByRole('combobox', { name: label, exact: true })).toHaveValue(code);
      await expect(page.locator('html')).toHaveAttribute('lang', lang);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
      if (code === 'ar') {
        await page.goto(options + '?setup');
        await expect(page.getByRole('heading', { name: 'أين تريد تخزين بياناتك؟' })).toBeVisible();
        await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
        await page.goto(options + '#Configuration');
      }
    }
  } finally {
    await harness.close();
  }
});
