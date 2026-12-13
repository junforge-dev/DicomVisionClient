const missingSource = '请将此 SEG 引用的原始影像加载到同一工作区，然后重新打开 SEG。若已加载多个副本，请仅保留一个匹配的序列。'
const changed = '源影像或 SEG 已变更。请重新加载原始影像和 SEG，再重新打开编辑器。'
const gridMismatch = 'SEG 引用的切片或时间期与已加载影像不匹配。请加载导出此 SEG 时使用的完整原始序列。'
const reasons: Record<string,string> = {
  'Conflicting files use this SEG instance UID. Reload the matching SEG copy.': '同一 SEG 实例标识对应多份内容不同的文件。请确认要使用的版本，在一个工作区仅加载该版本及其原始影像。',
  'SEG references a missing or ambiguous source in this workspace.': missingSource,
  'SEG must reference one registered source series.': '此 SEG 必须引用一个原始影像序列。请检查其引用，并将对应原始序列加载到同一工作区。',
  'SEG source has no registered frames.': missingSource,
  'SEG and source have different frames of reference.': 'SEG 与源影像的空间参考坐标系不同。请加载此 SEG 引用的原始影像，避免与其他检查或重建序列混用。',
  'SEG does not match the registered source frames or temporal phase.': gridMismatch,
  'Unable to read or export this SEG on the registered native source grid.': gridMismatch,
  'A registered source file is unavailable; reload the source and SEG.': changed,
  'A registered file has changed; reload the source and SEG.': changed,
  'The registered SEG instance has changed.': changed,
  'Workspace sources changed during SEG processing; reopen the document.': changed,
  'SEG revision is stale; reopen the document.': '此 SEG 的版本已过期。请重新打开当前版本后再编辑或导出。',
  'Only binary DICOM SEG can be edited.': '此编辑器支持 BINARY 二值分割。请使用二值 SEG，FRACTIONAL 概率分割无法在此编辑。',
  'SEG instance index is outside this series.': '所选 SEG 实例不在此序列中。请选择列表中的有效实例，或重新加载序列。',
  'SEG frame dimensions or segments are missing.': '此 SEG 缺少有效的图像尺寸或分段定义。请检查原文件。',
  'A segment is empty; keep at least one voxel in every segment.': '有分段已被擦空。请撤销擦除或为该分段保留至少一个体素，再导出。',
  'Segment or edit coordinates are outside the source grid.': '编辑位置或分段编号超出源影像范围。请核对实例和切片后重新编辑。',
  'Slice index is outside the source volume.': '切片超出源影像范围。请重新选择切片。',
  'Select a DICOM Segmentation Storage series.': '请选择 DICOM SEG 分割序列。',
}

export function segProblemMessage(status: number | undefined, detail: unknown, zh: boolean): string {
  if (typeof detail === 'string' && zh && reasons[detail]) return reasons[detail]
  if (typeof detail === 'string' && !zh) {
    if (detail === 'SEG references a missing or ambiguous source in this workspace.') {
      return 'Load the original image series referenced by this SEG into the same workspace, then reopen the SEG. Keep one matching copy of the source.'
    }
    return detail
  }
  switch (status) {
    case 404: return zh ? '当前工作区找不到此序列。请重新导入原始影像和 SEG。' : 'Import the source images and SEG into this workspace again.'
    case 409: return zh ? changed : 'The workspace sources changed. Reopen the document.'
    case 413: return zh ? '源分割或本次编辑超过处理上限。请减少编辑范围，或使用较小的分割文件。' : 'The segmentation or edits exceed the processing limit.'
    case 422: return zh ? 'SEG 数据或编辑范围无效。请检查文件、分段和切片。' : 'Check the SEG, segment and slice.'
    case 429: return zh ? '编辑服务正忙，请稍后重试。' : 'The SEG reader is busy. Try again shortly.'
    default: return zh ? '暂时无法完成请求。请检查与影像服务的连接，然后重试。' : 'Check the imaging service connection and try again.'
  }
}
