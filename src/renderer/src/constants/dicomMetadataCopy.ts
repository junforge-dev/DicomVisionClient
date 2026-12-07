export const DICOM_METADATA_COPY_ROOT = 'dicom-metadata-copy'
export const dicomMetadataCopyFileName = (kind: 'dicom' | 'zip'): string =>
  kind === 'zip' ? DICOM_METADATA_COPY_ROOT + '.zip' : 'instance-00001.dcm'

export const dicomMetadataCopyLabels = {
  'en-US': {
    title: 'DICOM metadata copy',
    note: 'Only selected metadata fields are processed. Pixels, including embedded text, are unchanged. This is not an anonymous sharing mode.'
  },
  'zh-CN': {
    title: 'DICOM 元数据副本',
    note: '仅处理选中的元数据字段。图像像素（包括嵌入的文字）保持不变。这不是匿名分享模式。'
  }
}
