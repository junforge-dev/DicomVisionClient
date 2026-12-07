import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { describe, expect, it } from 'vitest'
import { useUiPreferences } from '../../../composables/ui/useUiPreferences'
import { initialDisplay } from '../../../rendering/slice/display'
import { decodeSlice, type Matrix4 } from '../../../rendering/slice/protocol'
import { measurementSeriesKey } from '../../../rendering/slice/measurementStorage'
import CprMeasurementOverlay from './CprMeasurementOverlay.vue'

function scale(value: number): Matrix4 {
  return [[value,0,0,0], [0,value,0,0], [0,0,1,0], [0,0,0,1]]
}

describe('numeric CPR measurement labels', () => {
  it.each(['source', 'secondary', 'section'] as const)('reformats a selected %s length from physical geometry', async role => {
    const frame = decodeSlice({ protocol: 'slice-v1', viewId: 'cpr-test', frameId: 'sample', dataVersion: 'source',
      requestId: '', generation: 1, byteOrder: 'little', geometry: { width: 16, height: 16, spacing: [.375, .375],
        frameOfReferenceUid: '1.2.3', pixelToPatient: scale(.375), patientToPixel: scale(1/.375) },
      metadata: { studyInstanceUid: '1.2', seriesInstanceUid: '1.2.1', viewType: 'CPR:' + role, cprPixelFingerprint: 'a'.repeat(64) },
      layers: [{ key: 'image', dtype: 'float32', channels: 1, byteOffset: 0, byteLength: 1024, unit: 'HU', monochrome1: false }]
    }, new Float32Array(256).buffer)
    const key = measurementSeriesKey(frame.header)!
    const places = useUiPreferences().measurementDecimalPlaces, previous = places.value
    places.value = 'auto'
    const wrapper = mount(CprMeasurementOverlay, { props: { frame, display: initialDisplay(frame),
      role, width: 160, height: 160, tool: 'line', zh: false } })
    try {
      const hit = wrapper.get('[aria-label="Draw and edit measurements"]').element as SVGRectElement
      hit.setPointerCapture = () => {}
      hit.getBoundingClientRect = () => new DOMRect(0, 0, 160, 160)
      const point = async (type: string, x: number) => {
        const event = new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: 45 })
        Object.assign(event, { isPrimary: true, pointerId: 1 })
        hit.dispatchEvent(event)
        await nextTick()
      }
      await point('pointerdown', 25)
      await point('pointermove', 55)
      expect(wrapper.find('tspan').exists()).toBe(false)
      await point('pointerup', 55)
      expect(wrapper.get('tspan').text()).toBe('1.1 mm')
      expect(wrapper.find('[data-cpr-edit-handles]').exists()).toBe(true)
      const geometry = localStorage.getItem(key)
      expect(geometry).not.toBeNull()
      for (const [precision, text] of [[3,'1.125 mm'], [2,'1.12 mm'], [0,'1 mm'], ['auto','1.1 mm']] as const) {
        places.value = precision
        await nextTick()
        expect(wrapper.get('tspan').text()).toBe(text)
      }
      expect(localStorage.getItem(key)).toBe(geometry)
    } finally { wrapper.unmount(); places.value = previous; localStorage.removeItem(key) }
  })
})
