import { describe, expect, it } from 'vitest'
import { measureNumericSlice, measurementGeometryLabels, measurementLabels, type NumericMeasurementInput } from './measurementMetrics'

const input = (): NumericMeasurementInput => ({ tool: 'rect', points: [[0,0], [2,2]], roiCorners: [[0,0], [2,0], [2,2], [0,2]],
  spacing: [.5, 2], width: 3, height: 3, channels: 1, values: new Float32Array([0,1,2,3,NaN,5,6,7,8]) })
describe('numeric measurement metrics', () => {
  it.each(['line','curve','angle','alignment-horizontal','alignment-vertical','rect','ellipse','freeform'] as const)(
    'uses raw geometry for fixed %s labels and keeps Auto unchanged',tool=>{
      const points:NumericMeasurementInput['points']=tool==='angle'?[[0,0],[1,0],[1,1]]:
        tool==='freeform'?[[0,0],[2,0],[2,2]]:[[0,0],[21.125,0]]
      const m=measureNumericSlice({...input(),tool,points,spacing:[1,1]})
      const lines=measurementGeometryLabels(m,tool,2)
      expect(measurementGeometryLabels(m,tool,'auto')).toEqual(m.labels)
      if(tool==='line'||tool==='curve')expect(lines).toEqual(['21.12 mm'])
      else if(tool==='angle')expect(lines).toEqual(['90.00\u00b0'])
      else if(tool.startsWith('alignment'))expect(lines).toEqual([tool==='alignment-horizontal'?'\u0394H 0.00\u00b0':'\u0394V 90.00\u00b0','21.12 mm'])
      else expect(lines).toEqual(['Size 2.00 * 2.00 mm',tool==='ellipse'?'Area 3.14 mm2':tool==='rect'?'Area 4.00 mm2':'Area 2.00 mm2',
        ...(tool==='freeform'?['Perimeter 6.83 mm']:[])])
      if(tool!=='freeform')expect(m.quantities?.some(q=>q.name==='Perimeter')).toBe(false)
    })
  it('closes the concave VoxPlane polygon exactly once using column and row spacing',()=>{
    const m=measureNumericSlice({...input(),tool:'freeform',freeformMode:'polygon',points:[[0,0],[4,0],[4,4],[2,2],[0,4],[0,0]],
      width:5,height:5,spacing:[2,3],values:Float32Array.from({length:25},(_,i)=>i)})
    expect(m.count).toBe(21)
    expect(m.quantities).toContainEqual({name:'Area',value:72,unit:'mm2'})
    expect(m.quantities?.filter(q=>q.name==='Perimeter')).toEqual([{name:'Perimeter',value:expect.closeTo(32+2*Math.hypot(4,6),12),unit:'mm'}])
    expect(m.labels).toEqual(['Size 8.0 * 12.0 mm','Area 72.0 mm2','Perimeter 46.4 mm'])
  })
  it.each([
    [[.5,2] as const,'mm',55.383229913940525],
    [null,'px',42.03796857885591],
  ] as const)('measures the smooth boundary, not the control polygon, with spacing %j',(spacing,unit,truth)=>{
    // VoxPlane 12787051: 64-point Gauss-Legendre integration of the four analytic Catmull-Rom spans.
    const m=measureNumericSlice({...input(),tool:'freeform',freeformMode:'smooth',points:[[5,5],[15,5],[15,15],[5,15]],
      width:21,height:21,spacing,values:new Float32Array(441)})
    const perimeter=m.quantities?.filter(q=>q.name==='Perimeter')
    expect(perimeter).toHaveLength(1)
    expect(perimeter![0].unit).toBe(unit)
    expect(Math.abs(perimeter![0].value-truth)).toBeLessThan(.002)
    expect(m.labels.filter(s=>s.startsWith('Perimeter'))).toEqual([`Perimeter ${truth.toFixed(1)} ${unit}`])
  })
  it('keeps short alignment warnings and does not add a reportable quantity',()=>{
    const m=measureNumericSlice({...input(),tool:'alignment-horizontal',points:[[0,0],[4.25,0]]})
    expect(measurementGeometryLabels(m,'alignment-horizontal',2)).toEqual(['Reference line < 20 mm','2.12 mm'])
    expect(m.quantities).toBeUndefined()
  })
  it.each([
    [undefined, 192, 417, 123.06954436450839],
    ['smooth', 302.38633455784293, 598, 122.6638795986622]
  ] as const)('matches the reference ramp for freeform mode %s', (freeformMode, area, count, mean) => {
    const metrics = measureNumericSlice({tool:'freeform', freeformMode, points:[[16,16],[48,40],[16,40]],
      width:64, height:64, spacing:[.5,1], channels:1,
      values:Float32Array.from({length:4096}, (_, i) => i%64 + 3*Math.floor(i/64))})
    expect(metrics.quantities?.find(q => q.name === 'Area')?.value).toBeCloseTo(area, 8)
    expect(metrics.count).toBe(count)
    expect(metrics.mean).toBeCloseTo(mean, 8)
  })
  it('tightens spline overshoot and refuses crossing controls', () => {
    const data: NumericMeasurementInput = {...input(),tool:'curve',spacing:[.4,.9],points:[[0,0],[10,0],[10,10],[9.9,.1],[0,10]]}
    expect(measureNumericSlice(data).quantities![0].value).toBeCloseTo(31.842519666729718,8)
    expect(measureNumericSlice({...data,points:[[0,0],[10,10],[0,10],[10,0]]}).quantities).toBeUndefined()
  })
  it('measures the displayed open spline, not its control polygon', () => {
    const data:NumericMeasurementInput = {...input(),tool:'curve',points:[[0,0],[12,18],[26,4],[45,24]]}
    expect(measureNumericSlice(data).quantities![0].value).toBeCloseTo(107.62312278965402,8)
    expect(measureNumericSlice({...data,spacing:null}).quantities![0]).toEqual({
      name:'Length',unit:'px',value:expect.closeTo(70.68274010339813,8)
    })
  })
  it.each(['polygon','smooth'] as const)('does not report measurements for a crossing %s contour, even with nonzero signed area', freeformMode => {
    const result = measureNumericSlice({ ...input(), tool: 'freeform', freeformMode, points: [[0,0],[3,2],[0,2],[2,0]] })
    expect(result.labels).toEqual(['Invalid ROI contour'])
    expect(result.quantities).toBeUndefined()
    expect(result.mean).toBeUndefined()
  })
  it('accepts a repeated closing point and consecutive duplicate samples', () => {
    const result = measureNumericSlice({ ...input(), tool: 'freeform', points: [[0,0],[0,2],[0,2],[2,0],[0,0]] })
    expect(result.count).toBe(5)
  })
  it.each(['rect','ellipse','freeform'] as const)('uses drawn %s geometry and inclusive pixel centers', tool => {
    const values = Float32Array.from({length:25},(_,i)=>Math.floor(i/5)*10+i%5)
    values[6] = NaN
    const triangle = tool === 'freeform'
    const result = measureNumericSlice({...input(),width:5,height:5,values,tool,
      points:triangle ? [[0,0],[2,0],[0,2]] : [[.49,.49],[2.51,2.51]],
      roiCorners:triangle ? undefined : [[.49,.49],[2.51,.49],[2.51,2.51],[.49,2.51]]})
    const selected = triangle ? [0,1,2,10,20] : [12,21,22]
    const mean = selected.reduce((a,b)=>a+b)/selected.length
    expect(result.count).toBe(selected.length)
    expect(result.mean).toBeCloseTo(mean)
    expect(result.sd).toBeCloseTo(Math.sqrt(selected.reduce((a,b)=>a+(b-mean)**2,0)/selected.length))
    expect(result.quantities?.find(q=>q.name==='Area')?.value).toBeCloseTo(triangle ? 2 : 2.02**2*(tool==='ellipse'?Math.PI/4:1))
  })
  it('uses physical basis determinant for a rotated rectangle on anisotropic pixels',()=>{
    const result = measureNumericSlice({...input(),roiCorners:[[1,0],[3,1],[2,3],[0,2]]})
    expect(result.quantities?.find(q=>q.name==='Area')?.value).toBeCloseTo(5)
  })
  it('includes rectangle boundary pixels, ignores invalid samples and uses population SD', () => {
    const result = measureNumericSlice(input())
    expect(result.count).toBe(8); expect(result.mean).toBe(4); expect(result.sd).toBeCloseTo(Math.sqrt(7.5))
    expect(result.labels).toEqual(['Size 1.0 * 4.0 mm', 'Area 4.0 mm2'])
    expect(measurementLabels(result, .01, 0, 'g/ml')).toContain('Mean 0.04 g/ml')
  })
  it('samples ellipse centers and does not invent physical spacing', () => {
    const result = measureNumericSlice({ ...input(), tool: 'ellipse', spacing: null })
    expect(result.count).toBe(4); expect(result.mean).toBe(4)
    expect(result.labels[1]).toBe('Area 3.1 px2')
  })
  it('uses physical lengths and angles for anisotropic samples', () => {
    expect(measureNumericSlice({ ...input(), tool: 'line' }).labels).toEqual(['4.1 mm'])
    expect(measureNumericSlice({ ...input(), tool: 'angle', points: [[1,0], [0,0], [1,1]] }).labels).toEqual(['76.0\u00b0'])
  })
})
