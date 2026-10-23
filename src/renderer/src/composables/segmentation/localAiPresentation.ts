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
  'start-uncertain': ['任务提交状态不明。连接原会话后恢复提交。', 'Job submission is uncertain. Reconnect the original session and recover submission.'],
  python_unavailable: ['本地 Python 环境不可用。', 'The local Python environment is unavailable.'],
  model_unavailable: ['本地模型不可用。', 'The local model is unavailable.'],
  busy: ['本地 AI 正忙，请稍后重新检查。', 'Local AI is busy. Check again when it is free.'],
  local_ai_unavailable: ['请连接本地 AI 会话。', 'Connect the local AI session.'],
  not_probed: ['请在 AI 环境设置中检查环境。', 'Check the environment in AI settings.'],
  preparing: ['正在准备源数据…', 'Preparing source data...'],
  'unconfirmed-target': ['请停止播放并等待当前 CT 相位显示完成。', 'Stop playback and wait for the current CT phase to finish loading.'],
  editing: ['请先结束当前编辑。', 'Finish the active edit first.'],
  'select-organs': ['请选择可用器官。', 'Select supported organs.'],
  'pending-result': ['自动分割任务待处理。', 'Automatic segmentation is pending.'],
  'cancel-pending': ['正在取消并清理…', 'Cancelling and cleaning up...'],
  'target-mismatch': ['结果保留中，请返回原始源数据和相位。', 'Result retained. Return to its original source and phase.'],
  'unsupported-modality': ['需要经过 HU 校准的原始 CT。', 'Original CT calibrated in HU is required.'],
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
