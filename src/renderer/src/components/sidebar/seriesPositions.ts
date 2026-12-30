import type { FolderSeriesItem } from '../../types/viewer'
import { listTitles } from '../../utils/listTitles'
import type { SeriesTreePatientGroup } from './seriesGrouping'
import { getSeriesMetaLabel } from './seriesMetadata'

export interface SeriesPosition {
  title: string
  name: string
  description: string
  numbered: boolean
  group: number
  study: number
  index: number
  sharedTitle: boolean
}

// Locations belong to the full sidebar tree. Searching, collapsing a group
// or opening tabs in another order must not change the number on a source.
export function seriesPositions(groups: SeriesTreePatientGroup[], unnamed: string) {
  const positions = new Map<string, SeriesPosition>()
  const seen = new Map<string, SeriesPosition>()
  const title = (item: FolderSeriesItem) => item.seriesDescription?.trim() || unnamed
  groups.forEach((group, groupIndex) => group.studies.forEach((study, studyIndex) => {
    // A 4D badge can disappear after a rescan and is not shown in a picker.
    const captions = listTitles(study.series, row => row.seriesId, title, getSeriesMetaLabel)
    study.series.forEach((row, index) => {
      const caption = captions.get(row.seriesId)!
      const position: SeriesPosition = {
        title: caption, name: row.patientName?.trim() || title(row), description: title(row),
        numbered: caption !== title(row), group: groupIndex + 1,
        study: studyIndex + 1, index: index + 1, sharedTitle: false
      }
      // A picker can show items from multiple groups without the tree headers.
      const key = JSON.stringify([caption.normalize().replace(/\s+/g, ' '), getSeriesMetaLabel(row)])
      const previous = seen.get(key)
      if (previous) previous.sharedTitle = position.sharedTitle = true
      else seen.set(key, position)
      positions.set(row.seriesId, position)
    })
  }))
  return positions
}

export function sourceLocation(position: SeriesPosition, zh: boolean, full = false): string {
  const source = (zh ? '来源' : 'Source') + ' [' + position.index + ']'
  if (!full) return source
  return (zh ? '组 ' : 'Group ') + position.group + (zh ? ' · 检查 ' : ' · Study ') + position.study + ' · ' + source
}

export function sourceCaption(position: SeriesPosition, zh: boolean): string {
  return position.sharedTitle ? sourceLocation(position, zh, true) + ' · ' + position.description : position.title
}
