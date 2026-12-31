// A transport error may contain form data, server traces, or paths with patient identifiers.
export function webUploadError(error: unknown, isZh: boolean): string {
  if (error instanceof Error && error.message === 'Upload view protection unavailable') {
    return isZh ? '无法保护所有已打开的视图，已停止上传。请保留此页，在新标签页上传。'
      : 'Upload stopped because some open views could not be protected. Keep this tab open and upload in a new tab.'
  }
  if (error instanceof Error && error.message === 'Upload selection changed') {
    return isZh ? '已载入的序列发生变化，请重新选择原片并确认。'
      : 'The loaded series changed. Select the originals again and confirm the upload.'
  }
  const response = (error as { response?: { status?: number; data?: { detail?: string | { code?: string } } } } | null)?.response
  switch (response?.status) {
    case 413:
      return isZh ? '文件数量或大小超过服务器限制，请检查原片和压缩包。'
        : 'This upload exceeds the server limits. Check the file count, size and archive contents.'
    case 400:
    case 422:
      return isZh ? '无法读取所选影像。请检查 DICOM 文件和压缩包，移除加密或损坏的文件。'
        : 'Could not read the selection. Check the DICOM files and archives for damage or encryption.'
    case 401:
    case 403:
      return isZh ? '服务器拒绝上传，请检查访问权限。' : 'Upload refused. Check your access to this server.'
    case 409: {
      const detail = response.data?.detail
      // Older servers identify this conflict by its exact text. Never display server-provided detail.
      if (typeof detail === 'string'
        ? detail === 'The retained selection changed. Refresh before uploading.'
        : detail?.code === 'retained-selection-changed') {
        return isZh ? '已载入的序列发生变化。请重新选择该序列的全部原片，取消勾选“重复文件保留已载入的完整序列”后再确认。'
          : 'The loaded series changed. Select all files for this series again, uncheck “Keep loaded series intact for duplicate files” and confirm.'
      }
      return isZh ? '工作区已发生变化，请刷新并重新核对原片。' : 'The workspace changed. Refresh and check the originals again.'
    }
    default:
      return isZh ? '未完成上传。请检查所选文件和服务器连接。'
        : 'Could not complete the upload. Check the selected files and server connection.'
  }
}
