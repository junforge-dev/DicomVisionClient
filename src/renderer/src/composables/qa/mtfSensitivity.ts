import type { MtfSensitivityAxis, MtfSensitivityRow } from '@shared/generated/backendApi'

type Metric = 'mtf50' | 'mtf10'

export function sensitivityFrequency(axis:MtfSensitivityAxis, metric:Metric, equivalent:boolean) {
  const value = equivalent ? axis.mtf10 : axis[metric]
  if (axis.error || value == null || !Number.isFinite(value) || value <= 0) return null
  return equivalent && metric === 'mtf50' ? value * Math.sqrt(Math.LN2 / Math.LN10) : value
}

export function maximumChange(rows:MtfSensitivityRow[], axis:'w'|'h', metric:Metric, equivalent:boolean) {
  const base = rows.find(r=>r.variant==='baseline110')
  const reference = base && sensitivityFrequency(base[axis],metric,equivalent)
  if (!reference) return null
  const deltas = rows.filter(r=>r!==base).map(r=>sensitivityFrequency(r[axis],metric,equivalent))
    .filter((value):value is number=>value!==null).map(value=>100*Math.abs(value/reference-1))
  return deltas.length ? Math.max(...deltas) : null
}
