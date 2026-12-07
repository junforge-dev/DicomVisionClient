import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ArchivedRenalRun } from '../../../composables/segmentation/useLocalAi'
import { saveBinaryFile } from '../../../platform/exporting'
import RenalReviewFiles from './RenalReviewFiles.vue'

const { decodeRenalReview, encodeRenalReview } = vi.hoisted(() => ({
  decodeRenalReview: vi.fn(), encodeRenalReview: vi.fn<typeof import('../../../rendering/segmentation/renalReviewFile').encodeRenalReview>(() => 'encoded')
}))
vi.mock('../../../rendering/segmentation/renalReviewFile', () => ({
  MAX_RENAL_REVIEW_FILE_BYTES: 1024, decodeRenalReview, encodeRenalReview
}))
vi.mock('../../../platform/exporting', () => ({ saveBinaryFile: vi.fn() }))
const binding = {fingerprint:'a'.repeat(64), phase:null, phaseKey:null}
function run(id: string, volume: number): ArchivedRenalRun {
  return {id, appliedAt: 1700000000000, lesions:[{mask_id:'m',side:'right',number:1,
    center_lps_mm:[1,2,3], volume_ml:volume, voxel_count:5}], reviews:new Map(), selectedLesion:null}
}
function setup() {
  const live = run('same', 1)
  vi.mocked(decodeRenalReview).mockReturnValue({runs:[run('other', 2),run('same', 30)],selectedId:'same'})
  const w = mount(RenalReviewFiles,{props:{binding,contextKey:'frame',scopeKey:'source',runs:[live],selectedId:'same',open:true}})
  const sel = (id:string) => '[data-testid="renal-file-'+id+'"]'
  const get = (id:string) => w.get(sel(id))
  const has = (id:string) => w.find(sel(id)).exists()
  async function choose(text = async () => 'file', size = 12) {
    await get('open').trigger('click')
    const input = get('input')
    Object.defineProperty(input.element,'files',{configurable:true,value:[{size,text}]})
    await input.trigger('change')
    await flushPromises()
  }
  return {w,live,get,has,choose}
}
beforeEach(() => vi.clearAllMocks())
describe('RenalReviewFiles', () => {
  it('edits only the file copy, even when the live run has the same ID', async () => {
    const {w,get,choose,live} = setup()
    await choose()
    expect(decodeRenalReview).toHaveBeenCalledWith('file',binding)
    expect(get('report').text()).toContain('30')
    await get('run').setValue('other')
    expect(get('report').text()).not.toContain('30.00')
    await get('run').setValue('same')
    await get('report').get('input[type=radio]').setValue()
    await get('report').get('tbody select').setValue('accepted')
    await get('resave').trigger('click')
    expect(encodeRenalReview).toHaveBeenLastCalledWith({runs:[run('other',2),{
      ...run('same',30), reviews:new Map([['m','accepted']]), selectedLesion:'m'}],selectedId:'same'},binding)
    await get('save').trigger('click')
    expect(encodeRenalReview).toHaveBeenLastCalledWith({runs:[live],selectedId:'same'},binding)
    expect(live.reviews.size).toBe(0)
    expect(saveBinaryFile).toHaveBeenCalledTimes(2)
    expect(w.emitted('apply')).toBeUndefined()
    w.unmount()
  })
  it('requires explicitly closing a file before replacing it', async () => {
    const {get,choose,has,w} = setup()
    await choose()
    expect(get('open').attributes('disabled')).toBeDefined()
    await choose()
    expect(decodeRenalReview).toHaveBeenCalledTimes(1)
    await get('close').trigger('click')
    expect(has('report')).toBe(false)
    await choose()
    expect(decodeRenalReview).toHaveBeenCalledTimes(2)
    w.unmount()
  })
  it.each([null,'another-scan'])('saves a reopenable live file with a non-exportable selection %s', async selectedId => {
    const codec = await vi.importActual<typeof import('../../../rendering/segmentation/renalReviewFile')>(
      '../../../rendering/segmentation/renalReviewFile')
    const {w,get,choose} = setup()
    encodeRenalReview.mockImplementationOnce(codec.encodeRenalReview)
    decodeRenalReview.mockImplementationOnce(codec.decodeRenalReview)
    await w.setProps({selectedId})
    await get('save').trigger('click')
    const [request] = vi.mocked(saveBinaryFile).mock.calls[0]
    expect(request.mimeType).toBe('application/json')
    await choose(async () => new TextDecoder().decode(request.data))
    expect(get('run').element).toHaveProperty('value','same')
    w.unmount()
  })
  it('retains a loaded report across dialog close and frame changes, never across authority changes', async () => {
    const {choose,w,has,get} = setup()
    await choose()
    await get('run').setValue('other')
    await get('report').get('tbody select').setValue('rejected')
    await get('report').get('input[type=radio]').setValue()
    await w.setProps({open:false})
    expect(has('report')).toBe(false)
    await w.setProps({contextKey:'frame2',open:true})
    expect(has('report')).toBe(true)
    await w.setProps({binding:null,scopeKey:''})
    expect(has('report')).toBe(false)
    await w.setProps({binding,scopeKey:'source'})
    expect(has('report')).toBe(true)
    expect(get('run').element).toHaveProperty('value','other')
    expect(get('report').get('tbody select').element).toHaveProperty('value','rejected')
    expect(get('report').get('input[type=radio]').element).toHaveProperty('checked',true)
    await w.setProps({scopeKey:'other authority'})
    await w.setProps({scopeKey:'source'})
    expect(has('report')).toBe(false)
    w.unmount()
  })
  it.each(['open','contextKey','scopeKey'] as const)('invalidates reads on a %s bounce', async key => {
    const {choose,w,has} = setup()
    let finish!: (text:string) => void
    await choose(() => new Promise(resolve => {finish=resolve}))
    const before = w.props(key)
    await w.setProps({[key]:key==='open'?false:'different'})
    await w.setProps({[key]:before})
    finish('stale')
    await flushPromises()
    expect(decodeRenalReview).not.toHaveBeenCalled()
    expect(has('report')).toBe(false)
    w.unmount()
  })
  it('only accepts the latest open operation if two reads finish out of order', async () => {
    const {choose,w,has} = setup()
    let finish!: (text:string) => void
    await choose(() => new Promise(resolve => {finish=resolve}))
    await choose(async () => 'new')
    finish('old')
    await flushPromises()
    expect(decodeRenalReview).toHaveBeenCalledTimes(1)
    expect(decodeRenalReview).toHaveBeenCalledWith('new',binding)
    expect(has('report')).toBe(true)
    w.unmount()
  })
  it('rejects oversized files before reading and reports invalid documents without enabling resave', async () => {
    const {choose,has,w} = setup()
    const text = vi.fn(async () => 'bad')
    await choose(text,1025)
    expect(text).not.toHaveBeenCalled()
    expect(w.get('[role=status]').text()).toMatch(/大|large/i)
    vi.mocked(decodeRenalReview).mockImplementationOnce(() => {throw Error('invalid-renal-review')})
    await choose(text)
    expect(w.get('[role=status]').text()).toMatch(/无效|invalid/i)
    expect(has('resave')).toBe(false)
    vi.mocked(decodeRenalReview).mockImplementationOnce(() => {throw Error('renal-review-source-mismatch')})
    await choose(text)
    expect(w.get('[role=status]').text()).toMatch(/不匹配|does not match/i)
    expect(w.get('[role=status]').text()).not.toMatch(/无效|invalid/i)
    w.unmount()
  })
  it('displays small nonzero volumes and the selected observation without mask controls', async () => {
    const {choose,w,get} = setup()
    decodeRenalReview.mockReturnValueOnce({runs:[run('small',0.000123456)],selectedId:'small'})
    await choose()
    expect(get('report').text()).toContain('0.0001235')
    await get('report').get('input[type=radio]').setValue()
    expect(get('report').text()).toContain('LPS (mm): 1.0, 2.0, 3.0')
    expect(get('report').text()).toMatch(/(?:体素数|Voxel count).*5/i)
    w.unmount()
  })
  it('locates only on explicit request, passing saved physical coordinates and the current frame', async () => {
    const {choose,get,has,w} = setup()
    const locate = vi.fn(async () => true)
    await w.setProps({locate,canLocate:true})
    await choose()
    expect(has('locate')).toBe(false)
    await get('report').get('input[type=radio]').setValue()
    expect(locate).not.toHaveBeenCalled()
    await w.setProps({canLocate:false})
    expect(get('locate').attributes('disabled')).toBeDefined()
    await w.setProps({canLocate:true,contextKey:'current'})
    await get('locate').trigger('click')
    expect(locate.mock.calls).toEqual([[[1,2,3],'current']])
    w.unmount()
  })
  it('rounds the displayed LPS center but preserves exact coordinates for locate and file export', async () => {
    const {choose,get,w} = setup()
    const codec = await vi.importActual<typeof import('../../../rendering/segmentation/renalReviewFile')>(
      '../../../rendering/segmentation/renalReviewFile')
    const center: [number,number,number] = [141.7626572629282,352.31149477888636,-65.60354146632622]
    const original = run('precise',26.62)
    const snapshot = {runs:[{...original,selectedLesion:'m',lesions:[{...original.lesions[0],center_lps_mm:center}]}],
      selectedId:original.id}
    const locate = vi.fn(async () => true)
    await w.setProps({canLocate:true,locate})
    decodeRenalReview.mockImplementationOnce(codec.decodeRenalReview)
    encodeRenalReview.mockImplementationOnce(codec.encodeRenalReview)
    await choose(async () => codec.encodeRenalReview(snapshot,binding))
    expect(get('report').text()).toContain('LPS (mm): 141.8, 352.3, -65.6')
    await get('locate').trigger('click')
    expect(locate).toHaveBeenCalledWith(center,'frame')
    await get('resave').trigger('click')
    const [request] = vi.mocked(saveBinaryFile).mock.calls[0]
    const saved = codec.decodeRenalReview(new TextDecoder().decode(request.data),binding)
    expect(saved.runs[0].lesions[0].center_lps_mm).toEqual(center)
    w.unmount()
  })
  it('reports a failed navigation even when navigation itself temporarily disables locate', async () => {
    const {choose,get,w} = setup()
    let finish!: (ok:boolean) => void
    const locate = vi.fn(() => new Promise<boolean>(resolve => {finish=resolve}))
    await w.setProps({canLocate:true,locate})
    await choose()
    await get('report').get('input[type=radio]').setValue()
    await get('locate').trigger('click')
    await w.setProps({canLocate:false})
    finish(false)
    await flushPromises()
    expect(w.find('[role=status]').text()).toMatch(/未能定位|could not locate/i)
    expect(get('locate').attributes('disabled')).toBeDefined()
    await w.setProps({canLocate:true})
    expect(get('locate').attributes('disabled')).toBeUndefined()
    expect(locate).toHaveBeenCalledTimes(1)
    w.unmount()
  })
  it.each(['open','contextKey','scopeKey'] as const)('suppresses late locate errors after %s changes', async key => {
    const {choose,get,w} = setup()
    let reject!: (error:Error) => void
    await w.setProps({canLocate:true,locate:() => new Promise<boolean>((_,r) => {reject=r})})
    await choose()
    await get('report').get('input[type=radio]').setValue()
    await get('locate').trigger('click')
    const before = w.props(key)
    await w.setProps({[key]:key==='open'?false:key==='scopeKey'?'':'new-frame'})
    await w.setProps({[key]:before})
    reject(new Error('late'))
    await flushPromises()
    expect(w.find('[role=status]').exists()).toBe(false)
    await w.setProps({locate:async () => false})
    await get('locate').trigger('click')
    expect(w.get('[role=status]').text()).toMatch(/未能定位|could not locate/i)
    w.unmount()
  })
})
