import { measureNumericSlice, type NumericMeasurementInput } from './measurementMetrics'

self.onmessage = (event: MessageEvent<{ id: number; input: NumericMeasurementInput }>) => {
  self.postMessage({ id: event.data.id, metrics: measureNumericSlice(event.data.input) })
}
