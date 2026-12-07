import { describe, expect, it } from 'vitest'
import {
  bindWorkspaceSources, decodeWorkspaceDocument, encodeWorkspaceDocument,
  MAX_WORKSPACE_DOCUMENT_BYTES, type StackWorkspaceMeasurement,
  type StackWorkspaceDisplay, type StackWorkspaceEntry, type WorkspaceDocument
} from './workspaceDocument'

const source = (i: number) => ({ fingerprint: i.toString(16).padStart(64, '0'), instanceCount: 3 })
const tab = (source: number) => ({ type: 'TAG' as const, source, index: 2 })
const doc: WorkspaceDocument = {
  format: 'DicomVisionWorkspace', version: 1, sources: [source(10), source(11)],
  selected: 1, tabs: [tab(1), tab(0)], active: 0
}

describe('workspace documents', () => {
  it('round trips ordered sources, tabs and independent selections', () => {
    for (const value of [doc, { ...doc, selected: null }, { ...doc, tabs: [], active: null }]) {
      const text = encodeWorkspaceDocument(value)
      expect(JSON.parse(text)).toEqual(value)
      expect(decodeWorkspaceDocument(text)).toEqual(value)
    }
  })

  it.each([
    ['wrong format', { format: 'workspace' }], ['wrong version', { version: 5 }],
    ['unknown root field', { patientName: 'private' }],
    ['unknown source field', { sources: [{ ...source(10), path: '/private' }, source(11)] }],
    ['unknown tab field', { tabs: [{ ...tab(0), seriesId: 'local' }] }],
    ['missing key', { selected: undefined }], ['empty sources', { sources: [] }],
    ['duplicate fingerprint', { sources: [source(10), { ...source(10), instanceCount: 4 }] }],
    ['uppercase digest', { sources: [{ ...source(10), fingerprint: 'A'.repeat(64) }, source(11)] }],
    ['short digest', { sources: [{ ...source(10), fingerprint: 'abcd' }, source(11)] }],
    ['unsafe count', { sources: [{ ...source(10), instanceCount: 2 ** 53 }, source(11)] }],
    ['zero count', { sources: [{ ...source(10), instanceCount: 0 }, source(11)], tabs: [], active: null }],
    ['negative selection', { selected: -1 }], ['out of range selection', { selected: 2 }],
    ['invalid view type', { tabs: [{ ...tab(0), type: 'MPR' }] }],
    ['duplicate tab', { tabs: [tab(0), { ...tab(0), index: 0 }] }],
    ['unknown source', { tabs: [tab(2)] }], ['fractional source', { tabs: [tab(0.5)] }],
    ['negative index', { tabs: [{ ...tab(0), index: -1 }] }],
    ['out of range index', { tabs: [{ ...tab(0), index: 3 }] }],
    ['fractional index', { tabs: [{ ...tab(0), index: 0.5 }] }],
    ['missing active tab', { active: null }], ['unknown active tab', { active: 2 }],
    ['active without tabs', { tabs: [] }]
  ] as const)('rejects %s on import and export', (_label, changes) => {
    const value = { ...doc, ...changes }
    expect(() => decodeWorkspaceDocument(JSON.stringify(value))).toThrow(/^workspace-invalid$/)
    expect(() => encodeWorkspaceDocument(value as WorkspaceDocument)).toThrow(/^workspace-invalid$/)
  })

  it('enforces inclusive source and tab limits', () => {
    const sources = Array.from({ length: 128 }, (_, i) => source(i))
    const tabs = Array.from({ length: 64 }, (_, i) => tab(i))
    const full = { ...doc, sources, tabs, selected: 127, active: 63 }
    expect(decodeWorkspaceDocument(encodeWorkspaceDocument(full))).toEqual(full)
    for (const value of [{ ...full, sources: [...sources, source(128)] }, { ...full, tabs: [...tabs, tab(64)] }]) {
      expect(() => decodeWorkspaceDocument(JSON.stringify(value))).toThrow(/^workspace-invalid$/)
      expect(() => encodeWorkspaceDocument(value)).toThrow(/^workspace-invalid$/)
    }
  })

  it('checks the UTF-8 byte limit before parsing and hides parser details', () => {
    const limit = 128 * 1024
    const exact = JSON.stringify(doc).padEnd(limit)
    expect(decodeWorkspaceDocument(exact)).toEqual(doc)
    expect(() => decodeWorkspaceDocument(exact + ' ')).toThrow(/^workspace-too-large$/)
    expect(() => decodeWorkspaceDocument(exact.slice(0, -1) + '\u00e9')).toThrow(/^workspace-too-large$/)
    expect(() => decodeWorkspaceDocument('{private')).toThrow(/^workspace-invalid$/)
  })
})

describe('Stack workspace documents', () => {
  const display: StackWorkspaceDisplay = {
    width: 0.00001, center: -0.5, zoom: 0.01, panX: -4.25, panY: 7.5, rotation: -12.5,
    flipX: true, flipY: false, invert: true, preset: 'hotmetal', interpolation: 'nearest', petUnit: 'percentIDg'
  }
  const stack: StackWorkspaceEntry = { type: 'Stack', source: 0, index: 17, display }
  const mixed: WorkspaceDocument = { ...doc, version: 2, tabs: [tab(0), stack], active: 1 }

  it('round trips both tab types for one source without treating a sampling index as an instance index', () => {
    expect(JSON.parse(encodeWorkspaceDocument(mixed))).toEqual(mixed)
    expect(decodeWorkspaceDocument(JSON.stringify(mixed))).toEqual(mixed)
    expect(bindWorkspaceSources(mixed, mixed.sources.map((s, i) => ({ ...s, seriesId: String(i) })))).toEqual(['0', '1'])
  })

  it('encodes TAG-only and empty documents in the v1 format', () => {
    for (const tabs of [doc.tabs, []]) {
      const value = { ...doc, version: 2 as const, tabs, active: tabs.length ? 0 : null }
      expect(JSON.parse(encodeWorkspaceDocument(value))).toEqual({ ...value, version: 1 })
    }
  })

  it.each(['source', 'kBqml', 'SUVbw', 'SUVbsa', 'SUL', 'percentIDg'])('accepts the runtime PET unit %s', petUnit => {
    const value = { ...mixed, active: 0, tabs: [{ ...stack, index: 0,
      display: { ...display, petUnit, zoom: 1000, interpolation: 'linear' as const } }] }
    expect(decodeWorkspaceDocument(encodeWorkspaceDocument(value))).toEqual(value)
  })

  function expectInvalid(value: unknown) {
    expect(() => decodeWorkspaceDocument(JSON.stringify(value))).toThrow(/^workspace-invalid$/)
    expect(() => encodeWorkspaceDocument(value as WorkspaceDocument)).toThrow(/^workspace-invalid$/)
  }

  describe('editable measurement vectors', () => {
    const pt = [1.25, -2, 0] as const
    const points = (n: number) => Array.from({ length: n }, () => pt)
    function vector(tool: StackWorkspaceMeasurement['tool'], n: number, id = 0): StackWorkspaceMeasurement {
      return { id: source(id).fingerprint, index: 17, plane: source(99).fingerprint,
        tool, scope: 'image', patient: false, points: points(n) }
    }
    const line = vector('line', 2)
    const measured = (...measurements: StackWorkspaceMeasurement[]): WorkspaceDocument => ({
      ...mixed, version: 3, tabs: [tab(0), { ...stack, measurements }]
    })

    const anchored = (...measurements: StackWorkspaceMeasurement[]): WorkspaceDocument => ({
      ...measured(...measurements), version: 4
    })

    it('round trips a manual label position without moving the measurement points or adding automatic positions', () => {
      const manual = { ...vector('rect', 2, 1), roiCorners: points(4), labelAnchor: [-9.5, 0, 2.25] as const }
      const value = anchored(line, manual)
      const bytes = JSON.stringify(value)
      expect(encodeWorkspaceDocument(value)).toBe(bytes)
      expect(decodeWorkspaceDocument(bytes)).toEqual(value)
      expectInvalid(measured(line, manual))
    })

    it('writes exactly the existing v1/v2/v3 bytes when no measurement has a manual label', () => {
      for (const legacy of [doc, mixed, measured(line)]) {
        const latest = { ...legacy, version: 4 as const }
        expect(encodeWorkspaceDocument(latest)).toBe(JSON.stringify(legacy))
        expect(() => decodeWorkspaceDocument(JSON.stringify(latest))).toThrow(/^workspace-invalid$/)
      }
    })

    it.each([null, [], [1, 2], [1, 2, 3, 4], [NaN, 0, 0], [0, 0, Infinity], ['1', 2, 3],
      { x: 1, y: 2, z: 3 }].map(anchor => ({ anchor })))('rejects malformed v4 anchor %#', ({ anchor }) => {
      // A second, valid anchor makes this a v4 document even if the malformed field is discarded.
      const bad = { ...line, labelAnchor: anchor } as unknown as StackWorkspaceMeasurement
      expectInvalid(anchored(bad, { ...vector('line', 2, 1), labelAnchor: pt }))
    })

    it('rejects explicit undefined and named properties on export instead of silently dropping them', () => {
      for (const labelAnchor of [undefined, Object.assign([...pt], { label: 'private' })]) {
        const bad = { ...line, labelAnchor } as StackWorkspaceMeasurement
        expect(() => encodeWorkspaceDocument(anchored(bad))).toThrow(/^workspace-invalid$/)
      }
    })

    it('counts each manual anchor once across stacks within the v4 transport and point budgets', () => {
      const value = anchored({ ...vector('curve', 10000), labelAnchor: pt }, vector('curve', 10000, 1))
      const tail = { ...vector('curve', 2766, 1), labelAnchor: pt }
      value.tabs.push({ ...stack, source: 1, measurements: [vector('curve', 10000), tail] })
      const bytes = encodeWorkspaceDocument(value)
      expect(bytes.length).toBeGreaterThan(128 * 1024)
      expect(decodeWorkspaceDocument(bytes.padEnd(MAX_WORKSPACE_DOCUMENT_BYTES))).toEqual(value)
      expect(() => decodeWorkspaceDocument(bytes.padEnd(MAX_WORKSPACE_DOCUMENT_BYTES + 1))).toThrow('workspace-too-large')
      tail.points.push(pt)
      expectInvalid(value)
    })

    it('round trips all tools, optional geometry and stacks without vectors', () => {
      const value = measured(line, { ...vector('rect', 2, 1), roiCorners: points(4) },
        vector('ellipse', 2, 2), vector('angle', 3, 3), vector('curve', 2, 4),
        { ...vector('freeform', 3, 5), freeformMode: 'smooth', patient: true, scope: 'series' },
        vector('alignment-horizontal', 2, 6), vector('alignment-vertical', 2, 7))
      value.tabs.push({ ...stack, source: 1 })
      expect(decodeWorkspaceDocument(encodeWorkspaceDocument(value))).toEqual(value)
    })

    it('uses the oldest compatible save format and reserves wire v3 for measured stacks', () => {
      for (const legacy of [mixed, doc, { ...doc, tabs: [], active: null }]) {
        const latest = { ...legacy, version: 3 as const }
        expect(decodeWorkspaceDocument(encodeWorkspaceDocument(latest))).toEqual(legacy)
        expect(() => decodeWorkspaceDocument(JSON.stringify(latest))).toThrow(/^workspace-invalid$/)
      }
      for (const version of [1, 2]) expectInvalid({ ...measured(line), version })
      expectInvalid({ ...measured(line), tabs: [{ ...tab(0), measurements: [line] }, stack] })
      expectInvalid(measured())
    })

    it('rejects duplicate IDs within one stack, not across stacks', () => {
      expectInvalid(measured(line, { ...line, index: 3, points: points(3), tool: 'angle' }))
      const value = measured(line)
      value.tabs.push({ ...stack, source: 1, measurements: [line] })
      expect(decodeWorkspaceDocument(encodeWorkspaceDocument(value))).toEqual(value)
    })

    it.each([
      { id: 'A'.repeat(64) }, { id: 'record-id' }, { plane: 'frame-key' }, { plane: 'F'.repeat(64) },
      { index: -1 }, { index: 2 ** 53 }, { index: 0.5 }, { patient: 1 }, { scope: 'volume' },
      { tool: 'text' }, { points: [[1, 2], pt] }, { points: [[1, 2, NaN], pt] },
      { points: [[0, 0, 0, 0], pt] }, { points: [pt] }, { points: points(3) },
      { tool: 'angle' }, { tool: 'angle', points: points(4) }, { tool: 'freeform' },
      { tool: 'curve', points: [pt] }, { tool: 'ellipse', points: points(3) },
      { tool: 'alignment-vertical', points: points(3) }, { tool: 'alignment-horizontal', points: [pt] },
      { roiCorners: points(4) }, { tool: 'rect', roiCorners: points(3) },
      { tool: 'ellipse', roiCorners: [...points(3), [0, Infinity, 0]] },
      { freeformMode: 'polygon' }, { tool: 'freeform', points: points(3), freeformMode: 'raw' },
      { label: 'private' }, { metrics: {} }
    ])('rejects malformed or unexpected record fields %#', changes => {
      expectInvalid(measured({ ...line, ...changes } as StackWorkspaceMeasurement))
    })

    it('bounds measurement count across stacks', () => {
      const half = Array.from({ length: 512 }, (_, i) => ({ ...line, id: source(i).fingerprint }))
      const value = measured(...half)
      const second = { ...stack, source: 1, measurements: [...half] }
      value.tabs.push(second)
      expect(decodeWorkspaceDocument(encodeWorkspaceDocument(value))).toEqual(value)
      second.measurements.push({ ...line, id: source(512).fingerprint })
      expectInvalid(value)
    })

    it('bounds sequence length and counts all points including corners across stacks', () => {
      const value = measured(vector('freeform', 10000), vector('curve', 10000, 1))
      const curve = vector('curve', 2762, 1)
      value.tabs.push({ ...stack, source: 1, measurements: [
        vector('curve', 10000), curve, { ...vector('rect', 2, 2), roiCorners: points(4) }
      ] })
      expect(decodeWorkspaceDocument(encodeWorkspaceDocument(value))).toEqual(value)
      curve.points.push(pt)
      expectInvalid(value)
      expectInvalid(measured(vector('curve', 10001)))
    })

    it('applies the 2 MiB transport limit to v3 but not legacy documents', () => {
      expect(MAX_WORKSPACE_DOCUMENT_BYTES).toBe(2 * 1024 * 1024)
      const value = measured(line)
      const exact = JSON.stringify(value).padEnd(MAX_WORKSPACE_DOCUMENT_BYTES)
      expect(decodeWorkspaceDocument(exact)).toEqual(value)
      expect(() => decodeWorkspaceDocument(exact + ' ')).toThrow(/^workspace-too-large$/)
      expect(() => decodeWorkspaceDocument(exact.slice(0, -1) + '\u00e9')).toThrow(/^workspace-too-large$/)
      expect(() => decodeWorkspaceDocument(JSON.stringify(mixed).padEnd(128 * 1024 + 1))).toThrow(/^workspace-too-large$/)
      const large = [1, 2, 3, 4].map(i => ({ ...vector('curve', 8000, i),
        points: Array.from({ length: 8000 }, () => [Number.MAX_VALUE, Number.MAX_VALUE, Number.MAX_VALUE] as const) }))
      expect(() => encodeWorkspaceDocument(measured(...large))).toThrow(/^workspace-too-large$/)
    })
  })

  it.each([
    ['v1 Stack', { version: 1 }], ['duplicate Stack', { tabs: [stack, { ...stack, index: 0 }] }],
    ['unknown source', { tabs: [tab(0), { ...stack, source: 2 }] }],
    ['negative index', { tabs: [tab(0), { ...stack, index: -1 }] }],
    ['fractional index', { tabs: [tab(0), { ...stack, index: 0.5 }] }],
    ['unsafe index', { tabs: [tab(0), { ...stack, index: 2 ** 53 }] }],
    ['unbounded TAG index', { tabs: [{ ...tab(0), index: 17 }, stack] }],
    ['extra path', { tabs: [tab(0), { ...stack, path: '/private' }] }],
    ['missing display', { tabs: [tab(0), { ...stack, display: undefined }] }]
  ])('rejects %s', (_label, changes) => expectInvalid({ ...mixed, ...changes }))

  it.each([
    { width: 0 }, { width: -1 }, { center: NaN }, { zoom: 0.009 }, { zoom: 1001 }, { zoom: Infinity },
    { panX: '2' }, { panY: -Infinity }, { rotation: NaN }, { flipX: 0 }, { flipY: undefined },
    { invert: 'true' }, { interpolation: 'cubic' }, { preset: '/private' }, { petUnit: '1.2.3' },
    { preset: 'petct-rainbow' }, { sopInstanceUID: '1.2.3' }
  ])('rejects invalid display fields %j', changes => {
    expectInvalid({ ...mixed, tabs: [tab(0), { ...stack, display: { ...display, ...changes } }] })
  })
})

describe('workspace source binding', () => {
  const a = { ...source(10), seriesId: 'local-a' }
  const b = { ...source(11), seriesId: 'local-b' }
  const differentCount = { ...a, instanceCount: 4, seriesId: 'other' }

  it('returns local IDs in saved source order, ignoring nonmatches', () => {
    expect(bindWorkspaceSources(doc, [b, differentCount, a])).toEqual(['local-a', 'local-b'])
  })

  it('requires one exact match even for a source without a tab', () => {
    const withoutTabs = { ...doc, tabs: [], active: null }
    expect(() => bindWorkspaceSources(withoutTabs, [b, differentCount])).toThrow(/^workspace-source-missing$/)
    expect(() => bindWorkspaceSources(withoutTabs, [b, a, { ...a, seriesId: 'copy' }]))
      .toThrow(/^workspace-source-ambiguous$/)
  })
})
