/** Labels describe the transfer syntax, not the image's entire compression history. */
export function formatTransferSyntaxes(uids: readonly string[] | undefined, isZh: boolean): string {
  return (uids ?? []).map(uid => {
    switch (uid) {
      case '1.2.840.10008.1.2.4.201':
        return isZh ? 'HTJ2K · 无损' : 'HTJ2K · lossless'
      case '1.2.840.10008.1.2.4.202':
        return isZh ? 'HTJ2K RPCL · 无损' : 'HTJ2K RPCL · lossless'
      case '1.2.840.10008.1.2.4.203':
        return isZh ? 'HTJ2K · 可能有损' : 'HTJ2K · possibly lossy'
      default:
        return uid
    }
  }).join(', ')
}

export function compressionWarning(code: string, isZh: boolean) {
  if (code === 'lossy-compression-history') {
    return isZh
      ? { title: '已记录有损压缩', detail: 'DICOM 标签 (0028,2110) 为 01。即使解压或改用无损压缩，这项记录也会保留。' }
      : { title: 'Lossy compression recorded', detail: 'DICOM (0028,2110) is 01. This history remains even after decompression or lossless recompression.' }
  }
  if (code !== 'htj2k-lossy-possible') return undefined
  return isZh
    ? { title: 'HTJ2K 可能使用有损压缩', detail: '该传输语法既允许无损压缩，也允许有损压缩。请核对源影像的压缩历史。' }
    : { title: 'HTJ2K may use lossy compression', detail: 'This transfer syntax allows lossless or lossy compression. Check the source compression history.' }
}
