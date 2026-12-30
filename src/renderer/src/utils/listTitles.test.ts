import { describe, expect, it } from 'vitest'
import { listTitles } from './listTitles'

describe('listTitles', () => {
  it('compares rendered whitespace and Unicode, then numbers only matching title and details', () => {
    const rows = [
      { id: 'opaque-a', name: 'Exam A', info: 'CT · 4' },
      { id: 'opaque-b', name: 'Exam A', info: 'MR · 4' },
      { id: 'opaque-c', name: 'Exam   A', info: 'CT · 4' },
      { id: 'opaque-d', name: 'Café', info: 'CT · 4' },
      { id: 'opaque-e', name: 'Cafe\u0301', info: 'CT · 4' }
    ]
    const titles = listTitles(rows, row => row.id, row => row.name, row => row.info)
    expect([...titles.values()]).toEqual(['[1] Exam A', 'Exam A', '[3] Exam   A', '[4] Café', '[5] Cafe\u0301'])
    expect(rows[0].name).toBe('Exam A')
    expect(rows[2].id).toBe('opaque-c')
  })
})
