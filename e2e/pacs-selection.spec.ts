import { expect, test, type Page } from '@playwright/test'

const storageKey = 'dicomvision-ui-preferences'
const profiles = [
  { id: 'first', name: 'Source A', enabled: true, protocol: 'dicomweb', baseUrl: 'http://127.0.0.1:8901',
    authType: 'basic', username: 'example', password: 'test-password', bearerToken: 'unused-token' },
  { id: 'second', name: 'Source B', enabled: true, protocol: 'dimse', host: '127.0.0.1' }
]
const alpha = { studyInstanceUid: '1.2.3.1', studyDescription: 'Alpha', patientName: 'Sample Alpha', patientId: 'A' }
const beta = {
  studyInstanceUid: '1.2.3.2', studyDescription: 'Beta', patientId: 'B', patientName: 'Sample Beta',
  patientIdIssuer: 'Example', patientIdScope: { UniversalEntityID: ['ISO', '1.2.3'] }
}
const row = (study: typeof alpha) => ({
  studyInstanceUid: study.studyInstanceUid, seriesInstanceUid: '1.2.4', seriesDescription: 'Series ' + study.studyDescription,
  modality: 'CT', numberOfSeriesRelatedInstances: 12, patientIdScope: { TypeOfPatientID: ['TEXT'] }
})

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

async function openPacs(page: Page, mobile: boolean, id: string) {
  await page.addInitScript(({ storageKey, profiles, id }) => {
    if (!localStorage.getItem(storageKey)) localStorage.setItem(storageKey, JSON.stringify({
      version: 29, locale: 'en-US', hasSelectedInitialLocale: true,
      pacsPreference: { enabled: true, activeProfileId: id, profiles }
    }))
  }, { storageKey, profiles, id })
  await page.goto(mobile ? '/m' : '/')
  await (mobile ? page.getByTestId('mobile-open-pacs') : page.locator('.pacs-entry-card button')).click()
  await expect(page.locator('.pacs-browser-dialog')).toBeVisible()
}

test('PACS selection survives reversed responses and changing profiles clears patient context', async ({ page, isMobile }) => {
  const late = deferred(), requested = deferred(), previews: unknown[] = []
  const studies: Array<Record<string, unknown>> = []
  const queries: Array<Record<string, unknown>> = []
  await page.route('**/api/v1/pacs/**', async route => {
    const path = new URL(route.request().url()).pathname
    const data = route.request().postDataJSON()
    if (path.endsWith('/studies')) {
      studies.push(data)
      return route.fulfill({ json: { items: [alpha, beta] } })
    }
    if (path.endsWith('/series')) {
      queries.push(data)
      const first = data.studyInstanceUid === alpha.studyInstanceUid
      if (first) { requested.resolve(); await late.promise }
      return route.fulfill({ json: { items: [row(first ? alpha : beta)] } })
    }
    previews.push(data)
    if (previews.length === 1) return route.fulfill({ json: { ...row(beta), instanceCount: 12, rows: 32, columns: 32 } })
    if (previews.length === 2) return route.fulfill({ json: { ...row(beta), instanceCount: 8, thumbnailError: 'private-test-error' } })
    return route.fulfill({ json: { ...row(alpha), instanceCount: 12, thumbnailError: 'private-test-error' } })
  })
  try {
    await openPacs(page, isMobile, 'first')
    await page.getByPlaceholder('Patient*').fill('Test*')
    await page.getByRole('button', { name: 'Query Studies' }).click()
    await page.locator('.pacs-study-card').filter({ hasText: 'Alpha' }).click()
    await requested.promise
    if (isMobile) await page.getByRole('button', { name: 'Studies', exact: true }).click()
    await page.locator('.pacs-study-card').filter({ hasText: 'Beta' }).click()
    const card = page.locator('.pacs-series-card')
    await expect(card).toContainText('Series Beta')
    const response = page.waitForResponse(r => r.url().endsWith('/series'))
    late.resolve()
    await (await response).finished()
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    await expect(card).toContainText('Series Beta')
    expect(queries[1]).toMatchObject({
      patientId: beta.patientId, patientName: beta.patientName,
      patientIdIssuer: beta.patientIdIssuer, patientIdScope: beta.patientIdScope,
      profile: { username: 'example', password: 'test-password', bearerToken: null }
    })
    const stored = await page.evaluate(key => localStorage.getItem(key), storageKey)
    expect(stored).not.toContain('test-password')
    expect(stored).not.toContain('unused-token')
    await expect(page.locator('.pacs-series-panel')).toContainText(beta.patientName)
    const preview = card.getByRole('button', { name: 'Preview' })
    await preview.click()
    await expect(card.locator('.pacs-preview')).toContainText('Instances: 12')
    await preview.click()
    await expect(card).toContainText('did not match')
    await expect(card.locator('.pacs-preview')).toHaveCount(0)
    await preview.click()
    await expect.poll(() => previews.length).toBe(3)
    await expect(card).toContainText('did not match')
    await expect(card).not.toContainText('private-test-error')
    expect(previews[0]).toMatchObject({
      patientId: beta.patientId, studyInstanceUid: beta.studyInstanceUid, expectedInstanceCount: 12,
      patientIdScope: { ...beta.patientIdScope, TypeOfPatientID: ['TEXT'] }
    })
    if (isMobile) await page.getByRole('button', { name: 'Filters' }).click()
    await page.locator('.pacs-select-trigger').filter({ hasText: 'Source A' }).click()
    await page.getByRole('radio', { name: 'Source B' }).click()
    await expect(page.locator('.pacs-study-card')).toHaveCount(0)
    await expect(card).toHaveCount(0)
    await expect(page.getByPlaceholder('Patient*')).toHaveValue('')
    await page.getByRole('button', { name: 'Query Studies' }).click()
    await expect(page.locator('.pacs-study-card')).toHaveCount(2)
    expect(studies[1]).toMatchObject({ profile: { id: 'second' }, patientName: null })
    expect(JSON.stringify(studies[1])).not.toContain('test-password')
    await page.reload()
    await (isMobile ? page.getByTestId('mobile-open-pacs') : page.locator('.pacs-entry-card button')).click()
    await expect(page.getByRole('button', { name: 'Query Studies' })).toBeDisabled()
    await expect(page.locator('.pacs-browser-dialog [role=alert]:visible')).toContainText('password')
    await expect(page.locator('vite-error-overlay')).toHaveCount(0)
  } finally { late.resolve() }
})

for (const protocol of ['dimse', 'dicomweb']) {
  test('PACS ' + protocol + ' sends selected patient evidence and honours cancellation before the job ID arrives', async ({ page, isMobile }) => {
    const started = deferred(), release = deferred()
    let cancelled = false
    const requests: Array<{ data: unknown; cursor?: string; workspace?: string }> = []
    const job = { jobId: 'example', status: 'pending', statusUrl: '', createdAt: '' }
    await page.route('**/api/v1/pacs/**', async route => {
      const request = route.request()
      const path = new URL(request.url()).pathname
      if (path.endsWith('/studies')) return route.fulfill({ json: { items: [beta] } })
      if (path.endsWith('/series')) return route.fulfill({ json: { items: [row(beta)] } })
      if (path.endsWith('/jobs')) {
        requests.push({ data: request.postDataJSON(), cursor: request.headers()['x-dicomvision-registration'], workspace: request.headers()['x-dicomvision-workspace-id'] })
        started.resolve()
        await release.promise
        return route.fulfill({ json: job })
      }
      if (path.endsWith('/cancel')) cancelled = true
      return route.fulfill({ json: { ...job, status: cancelled ? 'cancelled' : 'running' } })
    })
    try {
      await openPacs(page, isMobile, protocol === 'dimse' ? 'second' : 'first')
      await page.getByRole('button', { name: 'Query Studies' }).click()
      await page.locator('.pacs-study-card').click()
      const card = page.locator('.pacs-series-card')
      await card.getByRole('button', { name: 'Download' }).click()
      await started.promise
      if (isMobile) await page.getByRole('button', { name: 'Filters' }).click()
      await expect(page.getByRole('button', { name: 'Query Studies' })).toBeDisabled()
      if (isMobile) await page.getByRole('button', { name: 'Series', exact: true }).click()
      await card.getByRole('button', { name: 'Cancel' }).click()
      release.resolve()
      await expect.poll(() => cancelled).toBe(true)
      await expect(card.getByRole('button', { name: 'Download' })).toBeEnabled()
      expect(requests).toHaveLength(1)
      expect(requests[0].cursor).toMatch(/:\d+:0$/)
      expect(requests[0].workspace).toBeTruthy()
      expect(requests[0].data).toMatchObject({
        studyInstanceUid: beta.studyInstanceUid, seriesInstanceUid: '1.2.4', patientIdIssuer: beta.patientIdIssuer, expectedInstanceCount: 12,
        patientId: beta.patientId, patientName: beta.patientName,
        patientIdScope: { ...beta.patientIdScope, TypeOfPatientID: ['TEXT'] }
      })
      await expect(card).not.toContainText('Downloaded')
    } finally { release.resolve() }
  })
}

test('PACS retries migration and permits an empty Basic password only by explicit session choice', async ({ page, isMobile }) => {
  const calls: unknown[] = []
  await page.route('**/api/v1/pacs/**', async route => {
    calls.push(route.request().postDataJSON())
    return route.fulfill({ json: { ok: true, message: 'unused-token' } })
  })
  await page.addInitScript(({ key, account }) => {
    if (localStorage.getItem(key)) return
    localStorage.setItem(key, JSON.stringify({
      version: 29, locale: 'en-US', hasSelectedInitialLocale: true,
      pacsPreference: { enabled: true, activeProfileId: account.id, profiles: [
        { ...account, password: '', allowEmptyPassword: true }
      ] }
    }))
    sessionStorage.setItem('test.block', 'yes')
    const write = Storage.prototype.setItem
    Storage.prototype.setItem = function (name: string, value: string) {
      if (name === key && sessionStorage.getItem('test.block')) throw new Error('unused-token')
      return write.call(this, name, value)
    }
  }, { key: storageKey, account: profiles[0]! })
  const open = isMobile ? page.getByTestId('mobile-open-pacs') : page.locator('.pacs-entry-card button')
  const query = page.getByRole('button', { name: 'Query Studies' })
  await page.goto(isMobile ? '/m' : '/')
  await open.click()
  await expect(query).toBeDisabled()
  const warning = page.locator('.pacs-browser-dialog .settings-storage-warning')
  await expect(warning).toContainText('Older PACS credentials')
  await expect(warning).not.toContainText('unused-token')
  await page.evaluate(() => sessionStorage.removeItem('test.block'))
  await warning.getByRole('button', { name: 'Retry save' }).click()
  await expect(warning).toHaveCount(0)
  await page.getByRole('button', { name: 'Close PACS browser' }).click()
  if (isMobile) {
    await page.getByTestId('mobile-settings-button').click()
    await page.getByTestId('mobile-settings-nav-pacs').click()
    await page.getByTestId('mobile-settings-pacs-profile-edit').click()
  } else {
    await page.getByRole('button', { name: /Open Settings/i }).first().click()
    const group = page.getByTestId('settings-group-dataSource')
    if (await group.getAttribute('aria-expanded') !== 'true') await group.click()
    await page.getByTestId('settings-section-pacs').click()
    await page.locator('.pacs-profile-row').getByRole('button', { name: 'Details' }).click()
  }
  const consent = page.getByRole('checkbox', { name: /empty password.*this session/i })
  await expect(consent).not.toBeChecked()
  const testConnection = isMobile ? page.getByTestId('mobile-settings-pacs-profile-test')
    : page.getByRole('button', { name: 'Test Connection', exact: true })
  await testConnection.click()
  await expect(page.getByText(/If this account has no password/).first()).toBeVisible()
  expect(calls).toHaveLength(0)
  await consent.check()
  await testConnection.click()
  // The desktop shell also reports its Socket.IO state as "Connected".
  await expect.poll(() => calls.length).toBe(1)
  await expect(page.locator('article').filter({ has: consent }).last().getByText('Connected', { exact: true })).toBeVisible()
  expect(calls).toEqual([{ profile: expect.objectContaining({ authType: 'basic', username: 'example', password: '', bearerToken: null }) }])
  expect(JSON.stringify(calls)).not.toContain('allowEmptyPassword')
  const stored = await page.evaluate(k => localStorage.getItem(k), storageKey)
  expect(stored).not.toMatch(/unused-token|allowEmptyPassword/)
  await expect(page.locator('body')).not.toContainText('unused-token')
  await page.reload()
  await open.click()
  await expect(query).toBeDisabled()
  await expect(page.locator('.pacs-browser-dialog [role=alert]:visible')).toContainText('password')
})

for (const protocol of ['dimse', 'dicomweb']) {
  test('PACS ' + protocol + ' rejects a split download with incompatible patient evidence', async ({ page, isMobile }) => {
    const study = { studyInstanceUid: '1.2.3', studyDescription: 'Split study' }
    const selected = { ...study, seriesInstanceUid: '1.2.4', seriesDescription: 'Split series', modality: 'CT' }
    const base = { ...selected, folderPath: '/example', instanceCount: 1 }
    // Model both a legacy receipt with no identity in the query result and
    // additional issuer evidence from a server which supplies it per group.
    const id = protocol === 'dimse'
    const initial = { jobId: 'split', status: 'pending', statusUrl: '', createdAt: '' }
    let received = 0
    await page.route('**/api/v1/pacs/**', route => {
      const path = new URL(route.request().url()).pathname
      if (path.endsWith('/studies')) return route.fulfill({ json: { items: [id ? study : { ...study, patientId: 'same' }] } })
      if (path.endsWith('/series')) return route.fulfill({ json: { items: [selected] } })
      if (path.endsWith('/jobs')) return route.fulfill({ json: initial })
      if (!path.endsWith('/jobs/split')) return route.abort()
      received++
      return route.fulfill({ json: {
        ...initial, status: 'succeeded', seriesId: 'first',
        seriesList: [
          { ...base, seriesId: 'first', ...(id ? { patientId: 'first-id' } : { patientId: 'same', patientIdIssuer: 'North' }) },
          { ...base, seriesId: 'unknown' },
          { ...base, seriesId: 'last', ...(id ? { patientId: 'last-id' } : { patientId: 'same', patientIdIssuer: 'South' }) }
        ]
      } })
    })
    await openPacs(page, isMobile, id ? 'second' : 'first')
    await page.getByRole('button', { name: 'Query Studies' }).click()
    await page.locator('.pacs-study-card').click()
    const download = page.locator('.pacs-series-card').getByRole('button', { name: 'Download' })
    await download.click()
    await expect.poll(() => received).toBe(1)
    await expect(page.locator('.pacs-browser-dialog')).toContainText('did not match')
    await expect(download).toBeEnabled()
    await expect(page.locator('.series-list-card')).toHaveCount(0)
    await expect(page.locator('img.viewer-image-buffer--active, canvas.viewer-numeric-slice')).toHaveCount(0)
  })
}

test('PACS labels indistinguishable rows in page order and previews the exact keyboard choice', async ({ page, isMobile }) => {
  const later = { ...beta, studyInstanceUid: '1.2.3.3' }
  const selected = { ...row(later), seriesInstanceUid: '1.2.4.3' }
  const previews: unknown[] = []
  await page.route('**/api/v1/pacs/**', route => {
    const path = new URL(route.request().url()).pathname
    const data = route.request().postDataJSON()
    if (path.endsWith('/studies')) return route.fulfill({ json: { items: [beta, later] } })
    if (path.endsWith('/series')) {
      if (data.studyInstanceUid !== later.studyInstanceUid) return route.abort()
      return route.fulfill({ json: { items: [row(later), { ...row(later), seriesInstanceUid: '1.2.4.2', modality: 'MR' }, selected] } })
    }
    previews.push(data)
    return route.fulfill({ json: { ...selected, instanceCount: 12, rows: 32, columns: 32 } })
  })
  await openPacs(page, isMobile, 'first')
  await page.getByRole('button', { name: 'Query Studies' }).click()
  const cards = page.locator('.pacs-study-card')
  await expect(cards.first()).toContainText('Study 1 · Beta')
  await expect(cards.last()).toContainText('Study 2 · Beta')
  await cards.last().press('Enter')
  const results = page.locator('.pacs-series-panel')
  await expect(results).toContainText('Study 2 · Beta')
  const rows = page.locator('.pacs-series-card')
  await expect(rows.first()).toContainText('[1] Series Beta')
  await expect(rows.nth(1)).not.toContainText('[2]')
  await expect(rows.last()).toContainText('[3] Series Beta')
  await rows.last().getByRole('button', { name: 'Preview' }).press('Space')
  await expect(rows.last().locator('.pacs-preview')).toContainText('Instances: 12')
  expect(previews).toEqual([expect.objectContaining({
    studyInstanceUid: later.studyInstanceUid, seriesInstanceUid: selected.seriesInstanceUid
  })])
})

test('PACS uses the original page size for navigation after deduplicating study and series UIDs', async ({ page, isMobile }) => {
  const study = { studyInstanceUid: '1.2.3', studyDescription: 'Repeated study', patientId: 'study-id' }
  const final = { ...study, studyInstanceUid: '1.2.4', studyDescription: 'More studies' }
  const selected = { ...final, seriesInstanceUid: '1.2.4.1', seriesDescription: 'Repeated series', modality: 'CT' }
  const studies: number[] = [], series: number[] = []
  const limits = { studies: 0, series: 0 }
  await page.route('**/api/v1/pacs/**', route => {
    const { limit, offset } = route.request().postDataJSON()
    if (route.request().url().endsWith('/studies')) {
      studies.push(offset)
      limits.studies = limit
      return route.fulfill({ json: { items: offset ? [final] : Array(limit).fill(study) } })
    }
    if (!route.request().url().endsWith('/series')) return route.abort()
    series.push(offset)
    limits.series = limit
    const next = { ...selected, seriesInstanceUid: '1.2.4.2', seriesDescription: 'More series' }
    return route.fulfill({ json: { items: offset ? [next] : Array(limit).fill(selected) } })
  })
  await openPacs(page, isMobile, 'first')
  await page.getByRole('button', { name: 'Query Studies' }).click()
  const studyCard = page.locator('.pacs-study-card')
  await expect(studyCard).toHaveCount(1)
  await expect(studyCard).toContainText('Repeated study')
  const nextStudy = page.getByRole('button', { name: 'Next studies' })
  await expect(nextStudy).toBeEnabled()
  await nextStudy.click()
  await expect(studyCard).toContainText('More studies')
  await expect(nextStudy).toBeDisabled()
  expect(studies).toEqual([0, limits.studies])
  await studyCard.click()
  const seriesCard = page.locator('.pacs-series-card')
  await expect(seriesCard).toHaveCount(1)
  await expect(seriesCard).toContainText('Repeated series')
  const nextSeries = page.getByRole('button', { name: 'Next series' })
  await expect(nextSeries).toBeEnabled()
  await nextSeries.click()
  await expect(seriesCard).toContainText('More series')
  await expect(nextSeries).toBeDisabled()
  expect(series).toEqual([0, limits.series])
})

for (const conflict of ['patient', 'series-patient', 'count', 'modality']) {
  test('PACS original page size and cross-page ' + conflict + ' conflict', async ({ page, isMobile }) => {
    const study = { studyInstanceUid: '1.2.3', studyDescription: 'First study' }
    const selected = {
      ...study, seriesInstanceUid: '1.2.4', patientId: 'one', seriesDescription: 'First series',
      patientIdIssuer: 'Clinic A', modality: 'CT', numberOfSeriesRelatedInstances: 2
    }
    let secondPage = false
    await page.route('**/api/v1/pacs/**', route => {
      const { limit, offset } = route.request().postDataJSON()
      secondPage ||= offset > 0
      if (route.request().url().endsWith('/studies')) {
        if (conflict !== 'patient') return route.fulfill({ json: { items: [study] } })
        const rows = Array.from({ length: limit }, (_, i) => ({ ...study,
          studyInstanceUid: i ? '2.3.' + i : study.studyInstanceUid, patientId: 'one', patientIdIssuer: 'Clinic A' }))
        return route.fulfill({ json: { items: offset ? [{ ...study, patientId: 'one', patientIdIssuer: 'Clinic B' }] : rows } })
      }
      if (!route.request().url().endsWith('/series')) return route.abort()
      const rows = Array.from({ length: limit }, (_, i) => ({ ...selected,
        seriesInstanceUid: i ? '2.4.' + i : selected.seriesInstanceUid }))
      const next = conflict === 'series-patient' ? { ...selected, patientIdIssuer: 'Clinic B', seriesInstanceUid: '2.5.1' }
        : conflict === 'count' ? { ...selected, numberOfSeriesRelatedInstances: 3 } : { ...selected, modality: 'MR' }
      return route.fulfill({ json: { items: offset ? [next] : rows } })
    })
    await openPacs(page, isMobile, 'second')
    await page.getByRole('button', { name: 'Query Studies' }).click()
    if (conflict === 'patient') {
      await page.getByRole('button', { name: 'Next studies' }).click()
    } else {
      await page.locator('.pacs-study-card').first().click()
      await page.getByRole('button', { name: 'Next series' }).click()
    }
    await expect.poll(() => secondPage).toBe(true)
    await expect(page.locator('.pacs-browser-dialog')).toContainText('did not match')
    await expect(page.locator('.pacs-series-card')).toHaveCount(0)
    if (conflict === 'patient') await expect(page.locator('.pacs-study-card')).toHaveCount(0)
  })
}

for (const protocol of ['dimse', 'dicomweb']) {
  test('PACS ' + protocol + ' keeps an ambiguous legacy name out of image requests', async ({ page, isMobile }) => {
    const study = { ...alpha, patientId: '', patientName: 'Sample^X=Y' }
    const requested: string[] = []
    await page.route('**/api/v1/pacs/**', route => {
      const path = new URL(route.request().url()).pathname
      if (path.endsWith('/studies')) return route.fulfill({ json: { items: [study] } })
      if (path.endsWith('/series')) return route.fulfill({ json: { items: [{ ...row(study), patientName: study.patientName }] } })
      requested.push(path)
      return route.fulfill({ status: 409, json: {} })
    })
    await openPacs(page, isMobile, protocol === 'dimse' ? 'second' : 'first')
    await page.getByRole('button', { name: 'Query Studies' }).click()
    await page.locator('.pacs-study-card').click()
    const card = page.locator('.pacs-series-card')
    if (protocol === 'dicomweb') {
      await card.getByRole('button', { name: 'Preview' }).click()
      await expect(card).toContainText(/upgrade the server/i)
    }
    const button = card.getByRole('button', { name: 'Download' })
    await button.click()
    await expect(button).toBeEnabled()
    await expect(page.locator('.pacs-browser-dialog')).toContainText(/upgrade the server/i)
    expect(requested).toEqual([])
  })
}
