import { localAiReason } from '../../services/localAi'

const organsZh: Record<string, string> = {
  liver: '肝脏', spleen: '脾脏', kidney_left: '左肾', kidney_right: '右肾', aorta: '主动脉',
  pancreas: '胰腺', gallbladder: '胆囊', stomach: '胃', esophagus: '食管', trachea: '气管',
  adrenal_gland_left: '左肾上腺', adrenal_gland_right: '右肾上腺', thyroid_gland: '甲状腺',
  lung_upper_lobe_left: '左肺上叶', lung_lower_lobe_left: '左肺下叶',
  lung_upper_lobe_right: '右肺上叶', lung_middle_lobe_right: '右肺中叶', lung_lower_lobe_right: '右肺下叶',
  small_bowel: '小肠', duodenum: '十二指肠', colon: '结肠', urinary_bladder: '膀胱', prostate: '前列腺',
  heart: '心脏', pulmonary_vein: '肺静脉', brain: '脑', spinal_cord: '脊髓', skull: '颅骨',
  sacrum: '骶骨', sternum: '胸骨', costal_cartilages: '肋软骨',
  inferior_vena_cava: '下腔静脉', superior_vena_cava: '上腔静脉', portal_vein_and_splenic_vein: '门静脉和脾静脉',
  brachiocephalic_trunk: '头臂干', atrial_appendage_left: '左心耳'
}
const pairedOrgans: Record<string, string> = {
  kidney_cyst: '肾囊肿', iliac_artery: '髂动脉', iliac_vena: '髂静脉',
  subclavian_artery: '锁骨下动脉', common_carotid_artery: '颈总动脉', brachiocephalic_vein: '头臂静脉',
  humerus: '肱骨', scapula: '肩胛骨', clavicula: '锁骨', femur: '股骨', hip: '髋骨',
  gluteus_maximus: '臀大肌', gluteus_medius: '臀中肌', gluteus_minimus: '臀小肌',
  autochthon: '竖脊肌', iliopsoas: '髂腰肌'
}
export function organLabel(organ: string): string {
  let chinese = organsZh[organ]
  const side = /^(.*)_(left|right)$/.exec(organ)
  if (!chinese && side && pairedOrgans[side[1]]) chinese = (side[2] === 'left' ? '左' : '右') + pairedOrgans[side[1]]
  const rib = /^rib_(left|right)_(\d+)$/.exec(organ)
  if (rib) chinese = `${rib[1] === 'left' ? '左' : '右'}第${rib[2]}肋骨`
  const vertebra = /^vertebrae_([CTL])(\d+)$/.exec(organ)
  if (vertebra) chinese = `${({ C: '颈', T: '胸', L: '腰' })[vertebra[1]]}椎${vertebra[2]}`
  return chinese ? `${chinese} / ${organ.replaceAll('_', ' ')}` : organ.replaceAll('_', ' ')
}

const messages: Record<string, [string, string]> = {
  'history-empty': ['当前源数据没有可用的历史操作。', 'No matching history remains for this source.'],
  'invalid-stroke': ['笔刷参数无效。', 'Invalid brush diameter or stroke points.'],
  'invalid-stroke-plane': ['笔画不在当前切面上，请重试。', 'The stroke is not on the confirmed plane. Try again.'],
  'mask-not-current': ['蒙版已更改，请重新选择。', 'The mask has changed. Select it again.'],
  'mask-revision-conflict': ['蒙版已更改，请核对后重试。', 'The mask changed. Review it before retrying.'],
  'mask-plane-unconfirmed': ['请等待当前 CT 切面显示完成后重试。', 'Wait for the current CT plane to finish loading, then retry.'],
  'radiomics-runtime-unavailable': ['未配置本地 PyRadiomics 解释器。', 'No local PyRadiomics interpreter configured.'],
  'nodule-runtime-unavailable': ['未配置本地 MONAI 检测环境或模型。', 'No local MONAI detector environment or model configured.'],
  'nodules-install-failed': ['肺结节检测环境或模型安装失败。请检查磁盘空间和网络后重试。', 'Could not install the lung nodule detector. Check free space and connectivity, then retry.'],
  'nodule-self-test-failed': ['检测器未在体模的预期位置检出候选结节。请修复环境后重新检查。', 'The detector did not locate a candidate at the expected position in the phantom. Repair the environment and check again.'],
  'nodule-worker-failed': ['肺结节检测未完成，请检查模型和运行环境。', 'Lung nodule detection failed. Check the model and runtime.'],
  'nodule-invalid-result': ['模型结果未通过校验。', 'Model result failed validation.'],
  'nodule-history-limit': ['已达 32 次记录上限。请先移除不再需要的记录。', '32 runs are retained. Remove an unneeded run before starting another.'],
  'nodule-volume-limit': ['CT 或重采样网格超出检测内存限制。', 'The source or resampled CT exceeds the detector memory limit.'],
  'nodule-invalid-hu': ['没有可用的有效 HU 体数据。', 'No valid HU volume available.'],
  'totalseg-install-failed': ['分割环境或模型校验失败。请检查磁盘、网络及系统支持。', 'Segmentation setup or verification failed. Check disk space, network and system support.'],
  'radiomics-install-failed': ['托管安装未完成。请检查磁盘空间和网络，并在本地计算结束后重试。', 'Installation did not finish. Check free space and connectivity, then retry when local jobs are idle.'],
  'radiomics-self-test-failed': ['本地环境的体模特征未通过数值核对。', 'The local runtime failed the phantom feature check.'],
  'radiomics-requires-3d-mask': ['蒙版须在三个方向各覆盖至少两个体素。', 'The mask must span at least two voxels on each axis.'],
  'radiomics-invalid-hu': ['蒙版内含填充值或无效 HU，无法计算。', 'The mask includes padding or invalid HU.'],
  'radiomics-bin-limit': ['HU 范围超过预设的 512 个灰度区间。', 'HU range exceeds the preset limit of 512 bins.'],
  'radiomics-crop-limit': ['蒙版包围盒过大。', 'Mask bounding volume exceeds the calculation limit.'],
  'radiomics-worker-failed': ['特征计算失败，请检查本地 PyRadiomics 环境。', 'Extraction failed. Check the local PyRadiomics environment.'],
  'radiomics-invalid-result': ['返回的特征不完整或无效。', 'The returned feature set is incomplete or invalid.'],
  'start-uncertain': ['任务提交状态不明。连接原会话后恢复提交。', 'Job submission is uncertain. Reconnect the original session and recover submission.'],
  python_unavailable: ['本地 Python 环境不可用。', 'The local Python environment is unavailable.'],
  model_unavailable: ['本地模型不可用。', 'The local model is unavailable.'],
  busy: ['本地 AI 正忙，请稍后重新检查。', 'Local AI is busy. Check again when it is free.'],
  local_ai_unavailable: ['请连接本地 AI 会话。', 'Connect the local AI session.'],
  'ct-ai-disabled': ['CT AI 已关闭。', 'CT AI is off.'],
  not_probed: ['请在 AI 环境设置中检查环境。', 'Check the environment in AI settings.'],
  preparing: ['正在准备源数据…', 'Preparing source data...'],
  'unconfirmed-target': ['请停止播放并等待当前 CT 相位显示完成。', 'Stop playback and wait for the current CT phase to finish loading.'],
  editing: ['请先结束当前编辑。', 'Finish the active edit first.'],
  'select-organs': ['请选择可用器官。', 'Select supported organs.'],
  'pending-result': ['自动分割任务待处理。', 'Automatic segmentation is pending.'],
  'cancel-pending': ['正在取消并清理…', 'Cancelling and cleaning up...'],
  'target-mismatch': ['结果保留中，请返回原始源数据和相位。', 'Result retained. Return to its original source and phase.'],
  'unsupported-modality': ['需要经过 HU 校准的原始 CT。', 'Original CT calibrated in HU is required.'],
  'unsupported-derived-ct': ['此 DICOM 序列不适用于该任务。请选择受支持的原始 CT 或通过本地验证的衍生 CT。', 'This DICOM series is not eligible. Select a supported original CT or a locally verified derived CT.'],
  'unsupported-target': ['此视图不支持自动分割。', 'This view does not support Automatic segmentation.'],
  local_ai_busy: ['本地 AI 正忙，请稍后重新准备。', 'Local AI is busy. Prepare again when it is free.'],
  'cleanup-pending': ['清理尚未完成，请重试取消或丢弃。', 'Cleanup is pending. Retry cancel or discard.'],
  'cleanup-failed': ['清理失败，请重试丢弃或检查本地环境。', 'Cleanup failed. Retry discard or check the local environment.'],
  local_ai_cleanup_failed: ['本地环境清理失败。', 'Local environment cleanup failed.'],
  'source-not-current': ['源数据已更改，请重新准备。', 'Source changed. Prepare again.'],
  'collection-revision-conflict': ['蒙版已更改。请核对当前蒙版，待准备完成后再次导入结果。', 'Masks changed. Review the current masks, then retry Import Result when preparation is complete.'],
  'result-expired': ['结果已过期，请丢弃后重新运行。', 'Result expired. Discard it and run again.'],
  local_ai_stale_configuration: ['环境已更改，请重新检查。', 'Environment changed. Check it again.'],
  local_ai_request_failed: ['请求失败，请重新准备或重试。', 'Request failed. Prepare again or retry.']
}
export function reasonLabel(reason: unknown, zh: boolean): string {
  const code = localAiReason(reason)
  return (messages[code] ?? [ `本地 AI 未就绪 (${code})。`, `Local AI is not ready (${code}).` ])[zh ? 0 : 1]
}
const stages: Record<string, [string, string]> = {
  queued: ['排队中', 'Queued'], preparing: ['准备源数据', 'Preparing'], running: ['推理中', 'Running inference'],
  validating: ['验证结果', 'Validating'], ready: ['结果待导入', 'Ready to import'], applied: ['已导入', 'Imported'],
  cancelled: ['已取消', 'Cancelled'], failed: ['失败', 'Failed'], discarded: ['已丢弃', 'Discarded']
}
export function stageLabel(stage: string, zh: boolean): string {
  return (stages[stage] ?? ['处理中', 'Processing'])[zh ? 0 : 1]
}
