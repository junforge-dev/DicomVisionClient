import { readFileSync } from 'node:fs'
import { compileStyle, parse } from '@vue/compiler-sfc'
import { expect, test } from '@playwright/test'

function styles(path: string, id: string): string {
  const { descriptor } = parse(readFileSync(new URL(path, import.meta.url), 'utf8'))
  return descriptor.styles.map(style => compileStyle({
    source: style.content, filename: path, id, scoped: style.scoped
  }).code).join('\n')
}

const appCss = styles('../src/renderer/src/WorkspaceApp.vue', 'data-v-app-test')
const workspaceCss = styles('../src/renderer/src/components/workspace/ViewerWorkspace.vue', 'data-v-workspace-test')
const dockCss = styles('../src/renderer/src/components/workspace/shell/ViewerToolbarDock.vue', 'data-v-dock-test')
const contentCss = styles('../src/renderer/src/components/workspace/shell/ViewerToolbarDockPanelContent.vue', 'data-v-content-test')

test('short expanded dock scrolls crosshair options and reset without overlapping controls', async ({ page }) => {
  await page.setContent(`
    <style>* { box-sizing:border-box; } ${dockCss}\n${contentCss}</style>
    <div style="display:flex;justify-content:flex-end;width:366px;height:320px;--viewer-tool-option-min-height:46px">
      <aside class="viewer-toolbar-dock viewer-toolbar-dock--overlay" data-v-dock-test style="--viewer-toolbar-dock-width:280px">
        <div class="viewer-toolbar-dock__body" data-v-dock-test>
          <div class="viewer-toolbar-dock__overlay-header" data-v-dock-test><button class="viewer-toolbar-dock__collapse-button" data-v-dock-test>Close</button></div>
          <div class="viewer-toolbar-dock__tools-region" data-v-dock-test>
            <div class="viewer-toolbar-dock__tools" data-v-dock-test>
              ${Array.from({ length: 15 }, (_, index) => `<button class="viewer-toolbar-dock__button" data-v-dock-test>${index}</button>`).join('')}
            </div>
          </div>
          <div class="viewer-toolbar-dock__panel" data-v-dock-test>
            <div class="viewer-toolbar-dock__panel-content-shell" data-v-dock-test>
              <div class="viewer-toolbar-dock__panel-header" data-v-dock-test>Crosshair</div>
              <div class="viewer-toolbar-dock__tool-panel-body" data-testid="panel-scroll" data-v-dock-test>
                <div class="viewer-toolbar-dock-panel-content viewer-toolbar-dock-panel-content--crosshair viewer-toolbar-dock-panel-content--with-actions" data-v-dock-test data-v-content-test>
                  <div class="viewer-toolbar-dock-panel-content__options" data-v-content-test>
                    <div class="viewer-toolbar-dock-panel-content__options-scroll" data-v-content-test>
                      <button class="viewer-toolbar-dock-panel-content__option" data-v-content-test>Orthogonal lock</button>
                      <button class="viewer-toolbar-dock-panel-content__option" data-testid="oblique" data-v-content-test>Double oblique</button>
                    </div>
                    <div class="viewer-toolbar-dock-panel-content__action-zone" data-v-content-test>
                      <button class="viewer-toolbar-dock-panel-content__danger-action" data-testid="reset-crosshair" data-v-content-test>Reset crosshair</button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </aside>
    </div>`)
  const oblique = page.getByTestId('oblique')
  const reset = page.getByTestId('reset-crosshair')
  const optionBox = await oblique.boundingBox()
  const resetBox = await reset.boundingBox()
  expect(optionBox).not.toBeNull()
  expect(resetBox).not.toBeNull()
  expect(resetBox!.y).toBeGreaterThanOrEqual(optionBox!.y + optionBox!.height)
  await oblique.click()
  await reset.click()
  const scrolling = await page.getByTestId('panel-scroll').evaluate(element => ({
    top: element.scrollTop, height: element.clientHeight, contentHeight: element.scrollHeight
  }))
  expect(scrolling.contentHeight).toBeGreaterThan(scrolling.height)
  expect(scrolling.top).toBeGreaterThan(0)
})

for (const collapsed of [true, false]) {
  test(`short ${collapsed ? 'collapsed' : 'expanded'} toolbar keeps all tool buttons reachable by scrolling`, async ({ page }) => {
    await page.setViewportSize({ width: 853, height: 422 })
    const count = collapsed ? 16 : 32
    const controls = Array.from({ length: count }, (_, index) => `
      <div data-v-dock-test class="viewer-toolbar-dock__tool-group ${index % 2 ? 'viewer-toolbar-dock__tool-group--compound' : ''}">
        <button data-v-dock-test class="viewer-toolbar-dock__button">${index === count - 1 ? '重置' : index}</button>
      </div>
    `)
    await page.setContent(`
      <style>* { box-sizing: border-box; } body { margin: 0; } ${dockCss}</style>
      <aside data-v-dock-test class="viewer-toolbar-dock ${collapsed ? 'viewer-toolbar-dock--collapsed' : ''}"
             style="--viewer-toolbar-dock-width: 168px; height: 354px">
        <div class="viewer-toolbar-dock__body" data-v-dock-test>
          <div class="viewer-toolbar-dock__tools-region" data-v-dock-test>
            <div class="viewer-toolbar-dock__tools" data-v-dock-test>${controls.join('')}</div>
          </div>
        </div>
      </aside>
    `)
    const tools = page.locator('.viewer-toolbar-dock__tools')
    const last = tools.getByRole('button', { name: '重置' })
    const canHitLast = () => last.evaluate(button => {
      const box = button.getBoundingClientRect()
      return button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
    })
    expect(await canHitLast()).toBe(false)
    await page.locator('.viewer-toolbar-dock__tools-region').hover()
    await page.mouse.wheel(0, 900)
    await expect.poll(() => tools.evaluate(list => list.scrollTop)).toBeGreaterThan(0)
    await expect.poll(canHitLast).toBe(true)
    expect(await tools.locator('button').evaluateAll(buttons =>
      buttons.every(button => button.parentElement!.clientHeight >= button.offsetHeight)
    )).toBe(true)

    await page.setViewportSize({ width: 1280, height: 960 })
    await page.locator('aside').evaluate(panel => { panel.style.height = '900px' })
    await expect.poll(() => tools.evaluate(list => list.scrollHeight - list.clientHeight)).toBe(0)
    expect(await canHitLast()).toBe(true)
  })
}

test('narrow desktop preserves the full reading height while expanding the tool dock', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.setContent(`
    <style>
      * { box-sizing: border-box; }
      body { margin: 0; }
      ${appCss}\n${workspaceCss}\n${dockCss}
    </style>
    <div class="app-main-layout" data-v-app-test style="display:grid;height:844px;max-height:844px;overflow:hidden;padding:8px 16px 16px 8px">
      <aside data-v-app-test style="min-height:0;overflow:hidden">
        <header style="height:60px">Series</header>
        <div style="height:360px">Series list</div>
      </aside>
      <section data-v-app-test data-v-workspace-test style="display:flex;flex-direction:column;min-height:0;min-width:0;overflow:hidden">
        <header style="height:44px;flex-shrink:0">MPR</header>
        <div class="viewer-workspace-content viewer-workspace-content--right-toolbar" data-v-workspace-test style="display:flex;flex:1;min-height:0">
          <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));grid-template-rows:repeat(2,minmax(0,1fr));flex:1;min-width:0;overflow:hidden;padding:8px">
            <div data-testid="axial">AX</div><div>COR</div><div>SAG</div><div>3D</div>
          </div>
          <aside data-testid="dock" class="viewer-toolbar-dock viewer-toolbar-dock--collapsed" data-v-dock-test style="--viewer-toolbar-dock-width:280px">
            <div class="viewer-toolbar-dock__body" data-testid="dock-body" data-v-dock-test>
              <div class="viewer-toolbar-dock__tools-region" data-v-dock-test>
                <div class="viewer-toolbar-dock__tools" data-v-dock-test>
                  ${Array.from({ length: 12 }, (_, index) => `<button class="viewer-toolbar-dock__button" data-v-dock-test>${index}</button>`).join('')}
                </div>
              </div>
              <div class="viewer-toolbar-dock__panel" data-v-dock-test style="display:none">Details</div>
              <div class="viewer-toolbar-dock__footer" data-v-dock-test><button data-testid="toggle">Toggle</button></div>
            </div>
          </aside>
        </div>
      </section>
    </div>
    <script>
      document.querySelector('[data-testid="toggle"]').onclick = () => {
        const dock = document.querySelector('[data-testid="dock"]');
        const expanded = dock.classList.toggle('viewer-toolbar-dock--overlay');
        dock.classList.toggle('viewer-toolbar-dock--collapsed', !expanded);
        document.querySelector('.viewer-toolbar-dock__panel').style.display = expanded ? '' : 'none';
      };
    </script>`)
  const axial = page.getByTestId('axial')
  const before = await axial.boundingBox()
  expect(before).not.toBeNull()
  expect(before!.height).toBeGreaterThan(350)
  await page.getByTestId('toggle').click()
  await expect(page.getByTestId('dock')).toHaveClass(/--overlay/)
  await expect.poll(() => axial.boundingBox()).toEqual(before)
  await expect(page.getByTestId('dock')).toHaveCSS('width', '58px')
  await expect(page.getByTestId('dock-body')).toHaveCSS('width', '280px')
  await page.getByTestId('toggle').click()
  await expect.poll(() => axial.boundingBox()).toEqual(before)
})
