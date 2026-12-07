import type { QaWaterAnalysis } from '../../types/viewer'
import type { QaReportKind } from './qaReportCapture'
import { airRows } from './airPlacement'

export function isAirRow(key: string) { return key === 'air' || key.startsWith('air-') }

export interface QaReportRow { key: string; label: string; value: string; detail: string }

export function qaReportDocument(analysis: QaWaterAnalysis, kind: QaReportKind, image: string,
  summary: QaReportRow[], warning: string, zh: boolean,
  formatNumber: (value: number | null | undefined, legacyPlaces: number) => string): string {
  const sample = analysis.sample!
  const doc = document.implementation.createHTMLDocument()
  doc.documentElement.lang = zh ? 'zh-CN' : 'en'
  const title = kind === 'air' ? (zh ? '空气 QA 报告' : 'Air QA report') : (zh ? '水模 QA 报告' : 'Water phantom QA report')
  doc.title = title
  function append(parent: HTMLElement, tag: string, text?: string) {
    const node = doc.createElement(tag)
    if (text != null) node.textContent = text
    parent.append(node)
    return node
  }
  append(doc.head, 'style', `
    @page { size: A4; margin: 16mm }
    * { box-sizing: border-box } body { margin: 0 auto; max-width: 185mm; padding: 18px; color: #182329;
      background: white; font: 10pt/1.4 system-ui, sans-serif; font-variant-numeric: tabular-nums }
    h1 { margin: 0 0 3mm; border-bottom: 2px solid #36717c; padding-bottom: 2mm; font-size: 19pt }
    h2 { margin: 4mm 0 1mm; font-size: 12pt; break-after: avoid } p { margin: 1mm 0 }
    img { display:block; max-width:100%; max-height:78mm; margin:3mm auto; object-fit:contain }
    table { width:100%; border-collapse:collapse } th,td { padding:1.4mm 2mm; text-align:left; border-bottom:1px solid #c8d2d4 }
    th { color:#305d68 } tr { break-inside:avoid } thead { display:table-header-group } @media print { body{padding:0} }
  `)
  append(doc.body, 'h1', title)
  append(doc.body, 'p', `CT · ${zh ? '切片' : 'Slice'} ${sample.index+1} · ${new Date(sample.calculatedAt).toLocaleString(zh ? 'zh-CN' : 'en-US')}`)
  const spacing = sample.spacingXY.map(n => Number(n.toFixed(4))).join(' × ')
  append(doc.body, 'p', `${zh ? '像素间距 (X × Y)' : 'Pixel spacing (X × Y)'}: ${spacing} mm` +
    (kind === 'water' && sample.phantomDiameterMm != null ? ` · ${zh ? '水模直径' : 'Phantom diameter'}: ${formatNumber(sample.phantomDiameterMm, 2)} mm` : ''))
  const img = doc.createElement('img')
  img.alt = zh ? '测量切片与 ROI' : 'Measured slice and ROIs'
  img.src = image
  doc.body.append(img)
  function table(title: string, headers: string[], rows: string[][]) {
    if (!rows.length) return
    append(doc.body, 'h2', title)
    const table = append(doc.body, 'table')
    const head = append(append(table, 'thead'), 'tr')
    headers.forEach(header => append(head, 'th', header))
    const body = append(table, 'tbody')
    rows.forEach(values => { const tr = append(body, 'tr'); values.forEach(v => append(tr, 'td', v)) })
  }
  table(zh ? '结果指标' : 'Measurements', zh ? ['指标','数值','详情'] : ['Metric','Value','Details'],
    summary.filter(row => isAirRow(row.key) === (kind === 'air')).map(row => [row.label,row.value,row.detail]))
  const stats = analysis.metrics?.uniformity?.roiStats ?? []
  const labels: Record<string,string> = { center:'中心', left:'左', right:'右', top:'上', bottom:'下', noise:'噪声', air:'空气' }
  table(zh ? '取样位置与统计' : 'Sampling geometry and statistics',
    ['ROI', 'X (px)', 'Y (px)', 'Ø (mm)', zh ? '均值 (HU)' : 'Mean (HU)', 'SD (HU)', 'Δ (HU)', 'n'],
    analysis.rois.filter(r => (r.kind === 'air') === (kind === 'air') && r.sourceCenter && r.sourceRadii)
      .map(r => {
        const row = stats.find(item => item.id === r.id)
        const noise = r.kind === 'noise' ? analysis.metrics?.noise : null
        const air = r.kind === 'air' ? airRows(analysis.metrics).find(v => v.id === r.id) : null
        const mean = row?.mean ?? air?.mean ?? (r.id === 'center' ? analysis.metrics?.accuracy?.centerMean : null)
        return [zh ? labels[r.id] ?? r.label : r.label, ...r.sourceCenter!.map(x => x.toFixed(2)),
          formatNumber(2*r.sourceRadii![0]*sample.spacingXY[0], 2), formatNumber(mean, 2),
          formatNumber(row?.stdDev ?? air?.stdDev ?? noise?.stdDev, 2),
          formatNumber(row?.deviationFromCenter, 2), String(row?.sampleCount ?? air?.sampleCount ?? noise?.sampleCount ?? '—')]
      }))
  if (warning) append(doc.body, 'p', warning)
  return '<!DOCTYPE html>' + doc.documentElement.outerHTML
}
