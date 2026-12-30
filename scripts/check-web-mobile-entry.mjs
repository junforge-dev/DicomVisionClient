// Run from the client root with node scripts/check-web-mobile-entry.mjs.
// Inspect the production graph in memory without overwriting a release build.
import assert from 'node:assert/strict'
import { build } from 'vite'

const result = await build({
  configFile: 'vite.web.config.ts',
  build: { write: false },
  logLevel: 'warn'
})
const chunks = (Array.isArray(result) ? result : [result])
  .flatMap(({ output }) => output)
  .filter(item => item.type === 'chunk')
const byName = new Map(chunks.map(chunk => [chunk.fileName, chunk]))

function owner(suffix) {
  const owners = chunks.filter(chunk => chunk.moduleIds.some(id => id.endsWith(suffix)))
  assert.equal(owners.length, 1, 'Expected one chunk containing ' + suffix)
  return owners[0]
}

// main.ts imports the selected shell and the shared theme in parallel.
// Only follow static imports. Dialogs can have their own asynchronous graph.
function dependencies(...roots) {
  const included = new Set(roots)
  for (const chunk of included) {
    for (const name of chunk.imports) {
      const dependency = byName.get(name)
      if (dependency) included.add(dependency)
    }
  }
  return included
}

const entry = owner('/src/renderer/src/main.ts')
const theme = owner('/src/renderer/src/plugins/vuetify.ts')
const mobile = dependencies(entry, theme, owner('/apps/mobile/MobileWorkspaceApp.vue'))
const desktop = dependencies(entry, theme, owner('/src/renderer/src/WorkspaceApp.vue'))
const pacs = dependencies(owner('/components/sidebar/PacsBrowserDialog.vue'))

for (const name of ['VApp', 'VMain']) {
  const component = owner('/components/' + name + '/' + name + '.js')
  assert(mobile.has(component) && desktop.has(component), name + ' must remain shared by both shells')
}
for (const name of ['VDialog', 'VMenu', 'VDatePicker']) {
  const component = owner('/components/' + name + '/' + name + '.js')
  assert(pacs.has(component), name + ' must be available to the PACS browser')
  assert(!mobile.has(component), name + ' should load only when a view needs it')
}
