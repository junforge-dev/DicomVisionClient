import {expect,it} from 'vitest'
import type {RampResponse} from '@shared/generated/backendApi'
import {rampReportRow,rampCsv,rampPrintDocument} from './rampReport'

const source: RampResponse={sourceSlice:{index:3,seriesId:'secret-series',sopInstanceUid:'secret-instance'},
  requestedMethod:'gaussian',method:'half_height',direction:'x',angleDegrees:23,
  spacingMm:.25,background:0,profile:[0,0,1,1,2,3,7,9],fittedProfile:null,pixelBounds:[0,2,7,2],sampleCount:8,
  fwhmMm:null,thicknessMm:null,warnings:['missing-crossing'],computedAt:'2026-11-23T01:02:03Z',
  algorithmVersion:'ramp-v1',sourceFingerprint:'private-fingerprint'}
it('writes one-based slice, actual method, empty missing metrics and no source identifiers',()=>{
  const row=rampReportRow(6,source,true,false)
  const csv=new TextDecoder().decode(rampCsv([row]))
  const [header,line]=csv.trimEnd().split('\r\n')
  const fields=Object.fromEntries(header.split(',').map((name,i)=>[name,line.split(',')[i]]))
  expect(fields).toMatchObject({slice:'4',roi:'6',angle_deg:'23',profile_direction:'X',actual_method:'half_height',
    requested_method:'gaussian',fwhm_mm:'',slice_thickness_mm:'',warnings:'missing-crossing',origin:'restored',
    computed_at:source.computedAt,sample_count:'8',spacing_mm:'0.25'})
  expect(csv).not.toMatch(/secret|private-fingerprint/)
})
it('formats the captured measurements, not later changes; preserves reasons for unavailable widths',()=>{
  const result={...source,warnings:[...source.warnings]}
  const rows=[rampReportRow(6,result,true,true)]
  result.warnings.splice(0)
  const html=rampPrintDocument(rows,true)
  const doc=new DOMParser().parseFromString(html,'text/html')
  expect(doc.body.textContent).toContain('半高交点不完整')
  expect(doc.body.textContent).toContain('上次有效结果')
  expect(doc.body.textContent).toContain('历史结果')
  expect(doc.body.textContent).toContain('不可测')
  expect(html).not.toMatch(/secret|private-fingerprint/)
})
