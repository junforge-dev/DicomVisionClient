interface FrameContext {
  view: string
  slice: number | null
  sourceFrame: number | null
  origin: number[] | null
  columnStep?: number[]
  rowStep?: number[]
}

interface Measurement {
  toolType: string
  layer: string
  quantities: { name:string; value:number; unit:string }[]
}

export function csvCell(value: number | string | null): string {
  if (value == null) return ''
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : ''
  const text = /^\s*[=+@-]|^[\t\r\n]/.test(value) ? "'" + value : value
  return /[,"\r\n]/.test(text) ? '"' + text.replaceAll('"','""') + '"' : text
}

export function measurementCsv(frame: FrameContext, measurements: Measurement[]): Uint8Array {
  if (!measurements.length) throw new Error('No measurements on the current slice.')
  const vectors = [frame.origin,frame.columnStep,frame.rowStep]
  const context = [frame.view,frame.slice,frame.sourceFrame,...vectors.flatMap(v=>v ?? [null,null,null])]
  const lines = ['view,slice,source_frame,origin_l_mm,origin_p_mm,origin_s_mm,column_step_l_mm,column_step_p_mm,column_step_s_mm,row_step_l_mm,row_step_p_mm,row_step_s_mm,id,tool,roi_layer,quantity,value,unit,status']
  measurements.forEach((m,i)=>{
    const base = [...context, 'M'+String(i+1).padStart(3,'0'),m.toolType,m.layer]
    for (const q of m.quantities.length ? m.quantities : [null]) {
      lines.push([...base,q?.name ?? null,q?.value ?? null,q?.unit ?? null,
        q && Number.isFinite(q.value) ? 'ok' : 'unavailable'].map(csvCell).join(','))
    }
  })
  return new TextEncoder().encode('\uFEFF'+lines.join('\r\n')+'\r\n')
}
