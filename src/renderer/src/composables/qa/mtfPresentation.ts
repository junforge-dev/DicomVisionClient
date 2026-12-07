import type {MtfCurvePoint, ViewerMtfItem} from '../../types/viewer'

// This is a model anchored to a measured MTF10, not a fit to the measured LSF.
function equivalent(curve: MtfCurvePoint[], anchor: number | null | undefined, nyquist: number | null | undefined) {
  if (!curve.length || anchor == null || !Number.isFinite(anchor) || anchor <= 0 ||
      anchor > (nyquist ?? curve[curve.length-1].frequency)) return null
  const f50 = anchor * Math.sqrt(Math.LN2 / Math.LN10)
  const frequencies = [...new Set([...curve.map(p=>p.frequency), f50, anchor])].sort((a,b)=>a-b)
  return {f50, f10:anchor, curve:frequencies.map(frequency=>({
    frequency, value:Math.exp(-Math.LN10*(frequency/anchor)**2)
  }))}
}

export function presentMtf(item:ViewerMtfItem|null, model:boolean, perCm:boolean):ViewerMtfItem|null {
  if (!item?.metrics || item.status !== 'ready') return item
  const convert = perCm && item.metrics.unit === 'lp/mm'
  if (!model && !convert) return item
  const metrics = {...item.metrics}, result = {...item, metrics}
  if (model) {
    const warnings = new Set(item.qualityWarnings?.map(w=>w.code))
    for (const axis of ['W','H'] as const) {
      const curve = `curve${axis}` as const, f10 = `mtf10${axis}` as const, f50 = `mtf50${axis}` as const
      const eq = !warnings.has('unstable-dc-fallback') && !warnings.has(`mtf10-${axis.toLowerCase()}-beyond-nyquist`)
        ? equivalent(item[curve] ?? [], metrics[f10], metrics[`nyquist${axis}`]) : null
      result[curve] = eq?.curve ?? []
      metrics[f10] = eq?.f10 ?? null
      metrics[f50] = eq?.f50 ?? null
    }
    result.curve = []
    metrics.mtf50 = metrics.mtf10 = null
  }
  if (convert) {
    metrics.unit='lp/cm'
    for(const key of ['mtf50','mtf10','mtf50W','mtf10W','mtf50H','mtf10H','nyquistW','nyquistH','radialNyquist'] as const) {
      const value=metrics[key]
      if(value!=null) metrics[key]=value*10
    }
    for(const key of ['curve','curveW','curveH'] as const)
      result[key]=result[key]?.map(p=>({...p,frequency:p.frequency*10}))
  }
  return result
}
