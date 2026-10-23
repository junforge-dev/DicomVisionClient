import { readFileSync } from 'node:fs'
import { compileStyle, parse } from '@vue/compiler-sfc'
import { expect, test } from '@playwright/test'

function styles(path: string, id: string): string {
  const { descriptor } = parse(readFileSync(new URL(path, import.meta.url), 'utf8'))
  return descriptor.styles.map(style => compileStyle({
    source: style.content, filename: path, id, scoped: style.scoped
  }).code).join('\n')
}

const shellCss = styles('../src/renderer/src/apps/mobile/MobileWorkspaceShell.vue', 'data-v-shell-test')
const panelCss = styles('../src/renderer/src/components/workspace/MprSegmentationPanel.vue', 'data-v-panel-test')

for (const order of ['shell-first', 'panel-first']) {
  test(`segmentation records reserve space above clear actions (${order})`, async ({ page }) => {
    await page.setContent(`
      <style>${(order === 'shell-first' ? [shellCss, panelCss] : [panelCss, shellCss]).join('\n')}</style>
      <div style="display:flex;height:480px;width:366px">
        <div class="mobile-shell__segmentation-panel" data-v-shell-test>
          <section class="organ-mask-panel" data-v-shell-test>Organ masks</section>
          <section class="mpr-segmentation-panel mpr-segmentation-panel--mobile" data-v-shell-test data-v-panel-test style="display:flex;flex-direction:column">
            <header data-v-panel-test>Segmentation</header>
            <div data-testid="mpr-segmentation-record-list" data-v-panel-test>
              <div data-v-panel-test>Threshold regions / 0 items</div>
              <p data-testid="empty-message" data-v-panel-test style="margin:0;padding:12px">Draw one or more rectangular regions in threshold segmentation mode. Each region uses HU greater than or equal to the threshold.</p>
            </div>
            <div class="mpr-segmentation-panel__footer" data-testid="clear-actions" data-v-panel-test>
              <button>Clear regions</button><button>Clear all</button>
            </div>
          </section>
        </div>
      </div>`)
    const records = page.getByTestId('mpr-segmentation-record-list')
    await expect(records).toHaveCSS('flex-basis', 'auto')
    await expect(records).toHaveCSS('flex-shrink', '0')
    await expect(records).toHaveCSS('overflow-y', 'visible')
    const message = await page.getByTestId('empty-message').boundingBox()
    const footer = await page.getByTestId('clear-actions').boundingBox()
    expect(message).not.toBeNull()
    expect(footer).not.toBeNull()
    expect(footer!.y).toBeGreaterThanOrEqual(message!.y + message!.height)
  })
}
