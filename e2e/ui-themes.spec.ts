import { expect, test, type Locator, type Page } from '@playwright/test'
import { UI_THEME_PRESETS } from '../src/renderer/src/constants/uiThemes'

async function openThemeSettings(page: Page, mobile: boolean): Promise<void> {
  await page.goto(mobile ? '/m' : '/')
  if (mobile) {
    await page.getByTestId('mobile-settings-button').click()
    await page.getByTestId('mobile-settings-nav-interface').click()
  } else {
    await page.locator('.app-initial-locale').getByRole('button', { name: /简体中文/ }).click()
    await page.getByRole('button', { name: /打开设置|Open Settings/ }).first().click()
  }
}

function captureErrors(page: Page): string[] {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text())
  })
  return errors
}

async function expectNoHorizontalOverflow(locator: Locator): Promise<void> {
  await expect.poll(() => locator.evaluateAll(elements => elements.every(element =>
    element.scrollWidth <= element.clientWidth + 1
  ))).toBe(true)
}

test('workspace and component themes stay aligned after switching and reloading', async ({ page, isMobile }, testInfo) => {
  const errors = captureErrors(page)
  await openThemeSettings(page, isMobile)
  await expect(page).toHaveTitle(/DICOM\s*Vision/i)
  for (const [index, theme] of UI_THEME_PRESETS.entries()) {
    const option = isMobile
      ? page.getByTestId('mobile-settings-theme').nth(index)
      : page.locator('.settings-theme-option').nth(index)
    await option.click()
    await expect(option).toHaveAttribute(isMobile ? 'aria-pressed' : 'aria-checked', 'true')
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme.id)
    await expect(page.locator('.v-application')).toHaveClass(new RegExp('v-theme--' + theme.id))
    await expect.poll(() => page.locator('.v-application').evaluate(element =>
      getComputedStyle(element).colorScheme
    )).toBe(theme.id === 'clinical-light' ? 'normal' : 'dark')
    await expect.poll(() => page.locator('html').evaluate(element =>
      getComputedStyle(element).colorScheme
    )).toBe(theme.id === 'clinical-light' ? 'light' : 'dark')
  }
  await page.getByRole('button', { name: '关闭设置', exact: true }).click()
  await page.reload()
  await expect(page.locator('.v-application')).toHaveClass(/v-theme--clinical-light/)
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'clinical-light')
  await expect(page.locator('vite-error-overlay')).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('theme-restored.png') })
  expect(errors).toEqual([])
})

test('settings retain usable content space and complete theme labels on narrow screens', async ({ page, isMobile }, testInfo) => {
  const errors = captureErrors(page)
  await openThemeSettings(page, isMobile)
  if (isMobile) {
    for (const localeIndex of [0, 1]) {
      await page.getByTestId('mobile-settings-locale').getByRole('button').nth(localeIndex).click()
      for (const width of [320, 390, 844]) {
        await page.setViewportSize({ width, height: width === 844 ? 390 : 844 })
        const labels = page.locator('.mobile-settings__theme-body strong')
        await expect(labels).toHaveCount(3)
        await expectNoHorizontalOverflow(labels)
        await expectNoHorizontalOverflow(page.locator('.mobile-settings__content'))
        expect(await labels.evaluateAll(elements => elements.every(element =>
          getComputedStyle(element).whiteSpace === 'normal' && element.scrollHeight <= element.clientHeight + 1
        ))).toBe(true)
        const sizes = await page.getByTestId('mobile-settings-theme').evaluateAll(elements => elements.map(element => element.getBoundingClientRect().height))
        expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1)
        await page.screenshot({ path: testInfo.outputPath('mobile-labels-' + localeIndex + '-' + width + '.png') })
      }
    }
  } else {
    for (const width of [1366, 900, 640]) {
      await page.setViewportSize({ width, height: 640 })
      const content = page.locator('.settings-content-scroll')
      await expectNoHorizontalOverflow(content)
      await expect.poll(() => content.evaluate(element => element.clientHeight)).toBeGreaterThan(width < 768 ? 200 : 350)
      await page.getByRole('textbox', { name: '搜索设置', exact: true }).fill('ROI')
      await page.getByTestId('settings-section-displayRoi').click()
      await expect(page.locator('.settings-section-header')).toContainText('ROI')
      await page.getByRole('button', { name: '清空搜索', exact: true }).click()
      await page.screenshot({ path: testInfo.outputPath('settings-width-' + width + '.png') })
    }
  }
  expect(errors).toEqual([])
})

test('mobile measurement precision survives reload and can return to automatic', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'Mobile settings dialog')
  await page.goto('/m')
  const options = page.getByTestId('mobile-settings-measurement-decimals')
  const open = async () => {
    await page.getByTestId('mobile-settings-button').click()
    await page.getByTestId('mobile-settings-nav-measurements').click()
    await expectNoHorizontalOverflow(page.locator('.mobile-settings__content'))
  }
  await open()
  await expect(options).toHaveValue('auto')
  await options.selectOption('0')
  await page.reload()
  await open()
  await expect(options).toHaveValue('0')
  await options.selectOption('auto')
  await expect(options).toHaveValue('auto')
})

test('settings sections keep readable surfaces in the light theme', async ({ page, isMobile }, testInfo) => {
  const errors = captureErrors(page)
  await openThemeSettings(page, isMobile)
  if (isMobile) {
    await page.getByTestId('mobile-settings-theme').nth(2).click()
    await page.getByTestId('mobile-settings-back').click()
    for (const section of ['reading', 'window-color', 'mpr', 'display', 'overlays', 'measurements', 'dicom-export', 'pacs', 'playback']) {
      await page.getByTestId('mobile-settings-nav-' + section).click()
      await expectNoHorizontalOverflow(page.locator('.mobile-settings__content'))
      await expect(page.getByRole('button', { name: '返回设置', exact: true })).toBeVisible()
      await page.screenshot({ path: testInfo.outputPath('mobile-' + section + '.png') })
      await page.getByTestId('mobile-settings-back').click()
    }
  } else {
    await page.locator('.settings-theme-option').nth(2).click()
    await page.getByTestId('settings-group-display').click()
    for (const section of ['windowPresets', 'displayMprLayout', 'displayMeasurement', 'displayRoi', 'displayCornerInfo']) {
      await page.getByTestId('settings-section-' + section).click()
      await expectNoHorizontalOverflow(page.locator('.settings-content-scroll'))
      await page.screenshot({ path: testInfo.outputPath(section + '.png') })
    }
    const sections = page.locator('.corner-info-settings-section')
    expect(await sections.count()).toBeGreaterThan(0)
    expect(await sections.evaluateAll(elements => elements.every(element =>
      getComputedStyle(element).backgroundColor !== 'rgba(0, 0, 0, 0)'
    ))).toBe(true)
    await page.getByTestId('settings-group-dataSource').click()
    const modes = page.locator('.settings-content-pane .settings-choice-card')
    await expect(modes).toHaveCount(2)
    const backgrounds = await modes.evaluateAll(elements => elements.map(element => {
      const style = getComputedStyle(element)
      return { color: style.backgroundColor, image: style.backgroundImage }
    }))
    expect(backgrounds.every(background => background.image !== 'none' || background.color !== 'rgba(0, 0, 0, 0)')).toBe(true)
    expect(backgrounds[0]).not.toEqual(backgrounds[1])
    const profile = page.locator('.pacs-profile-row').first()
    await profile.hover()
    await expect.poll(() => profile.evaluate(element => getComputedStyle(element).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)')
    await page.screenshot({ path: testInfo.outputPath('pacs.png') })
  }
  await expect(page.locator('vite-error-overlay')).toHaveCount(0)
  expect(errors).toEqual([])
})
