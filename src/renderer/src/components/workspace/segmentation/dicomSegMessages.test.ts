import { expect, it } from 'vitest'
import { segProblemMessage } from './dicomSegMessages'

it.each([
  [409, 'SEG references a missing or ambiguous source in this workspace.', '原始影像加载到同一工作区'],
  [409, 'SEG and source have different frames of reference.', '空间参考坐标系不同'],
  [409, 'SEG revision is stale; reopen the document.', '重新打开当前版本'],
  [422, 'Only binary DICOM SEG can be edited.', 'FRACTIONAL'],
  [422, 'SEG instance index is outside this series.', '有效实例'],
  [422, 'A segment is empty; keep at least one voxel in every segment.', '保留至少一个体素'],
  [413, 'SEG exceeds the native mask budget.', '超过处理上限'],
])('explains the backend failure in Chinese (%s %s)', (status, reason, expected) => {
  expect(segProblemMessage(Number(status), reason, true)).toContain(expected)
})
