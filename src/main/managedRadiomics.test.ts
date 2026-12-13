// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { installManagedTool, installedInterpreter, matchesInstallCancellation } from './managedRadiomics'

it.each(['radiomics','totalseg','nodules'] as const)('accepts only the generation published for %s', (tool) => {
  const root = mkdtempSync(join(tmpdir(), 'dv-radio-'))
  try {
    const generation = 'a'.repeat(32), result = JSON.stringify({generation})
    const python = join(root, tool, generation, 'venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
    mkdirSync(dirname(python), {recursive:true}); writeFileSync(python, '')
    writeFileSync(join(root, tool, 'current.json'), result)
    if (tool === 'nodules') {
      expect(() => installedInterpreter(root, result, tool)).toThrow('nodules-install-failed')
      mkdirSync(join(root, tool, generation, 'models'))
    }
    expect(installedInterpreter(root, result, tool)).toBe(python)
    expect(() => installedInterpreter(root, result, tool === 'totalseg' ? 'radiomics' : 'totalseg')).toThrow()
    for (const generation of ['../outside', 'b'.repeat(32)]) {
      expect(() => installedInterpreter(root, JSON.stringify({generation}), tool)).toThrow(`${tool}-install-failed`)
    }
  } finally { rmSync(root,{recursive:true,force:true}) }
})

it('rejects a linked nodule generation even with a matching publication and complete contents', () => {
  const root = mkdtempSync(join(tmpdir(), 'dv-linked-generation-'))
  try {
    const generation = 'a'.repeat(32), result = JSON.stringify({generation})
    const target = join(root, 'fixture'), toolRoot = join(root, 'nodules')
    const python = join(target, 'venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
    mkdirSync(dirname(python), {recursive:true}); writeFileSync(python, '')
    mkdirSync(join(target, 'models')); mkdirSync(toolRoot)
    symlinkSync(target, join(toolRoot, generation), process.platform === 'win32' ? 'junction' : 'dir')
    writeFileSync(join(toolRoot, 'current.json'), result)
    expect(() => installedInterpreter(root, result, 'nodules')).toThrow('nodules-install-failed')
  } finally { rmSync(root, {recursive:true, force:true}) }
})

it('invokes the nodule helper with the managed root and parent lifetime protocol', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dv-nodules-')), generation = 'a'.repeat(32)
  const dir = join(root,'nodules',generation)
  const python = join(dir,'venv',process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
  try {
    mkdirSync(dirname(python),{recursive:true}); writeFileSync(python,'')
    mkdirSync(join(dir,'models')); writeFileSync(join(root,'nodules','current.json'),JSON.stringify({generation}))
    const script = `if (JSON.stringify(process.argv.slice(1)) !== ${JSON.stringify(JSON.stringify(['--install-nodules','--root',root,'--watch-parent']))}) process.exit(1);
      console.error('DICOMVISION_INSTALL {"stage":"verification"}');
      process.stdout.write(JSON.stringify({generation:'${generation}'}))`
    const progress = vi.fn()
    expect(await installManagedTool(process.execPath,['-e',script,'--'],root,new AbortController().signal,'nodules',progress)).toBe(python)
    expect(progress.mock.calls).toEqual([[{stage:'verification'}]])
  } finally { rmSync(root,{recursive:true,force:true}) }
})

it('scopes cancellation by tool without accepting arbitrary arguments', () => {
  expect(matchesInstallCancellation('nodules', ['nodules'])).toBe(true)
  expect(matchesInstallCancellation('nodules', [])).toBe(false)
  expect(matchesInstallCancellation('radiomics', ['nodules'])).toBe(false)
  expect(matchesInstallCancellation('totalseg', [])).toBe(true)
  expect(() => matchesInstallCancellation('nodules', ['/selected/path'])).toThrow('local_ai_unavailable')
  expect(() => matchesInstallCancellation('nodules', ['nodules','extra'])).toThrow('local_ai_unavailable')
})

it('passes configured local weight discovery paths only to the CT installer', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dv-managed-ct-'))
  const paths = { pythonPath: join(root, 'original interpreter'), weightsPath: join(root, 'original models') }
  try {
    for (const tool of ['totalseg', 'nodules'] as const) {
      const generation = 'c'.repeat(32), dir = join(root, tool, generation)
      const python = join(dir, 'venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
      mkdirSync(dirname(python), { recursive: true }); writeFileSync(python, '')
      mkdirSync(join(dir, 'models')); writeFileSync(join(root, tool, 'current.json'), JSON.stringify({ generation }))
      const expected = tool === 'totalseg' ? [paths.pythonPath, paths.weightsPath] :
        [process.env.LOCAL_AI_PYTHON_PATH ?? null, process.env.LOCAL_AI_WEIGHTS_PATH ?? null]
      const script = `const e=process.env;
        if(JSON.stringify([e.LOCAL_AI_PYTHON_PATH,e.LOCAL_AI_WEIGHTS_PATH]) !== ${JSON.stringify(JSON.stringify(expected))}) process.exit(2);
        console.log(JSON.stringify({generation:'${generation}'}))`
      expect(await installManagedTool(process.execPath, ['-e', script, '--'], root,
        new AbortController().signal, tool, undefined, paths)).toBe(python)
    }
  } finally { rmSync(root, {recursive:true, force:true}) }
})

it('waits until the cancelled helper confirms cleanup by exiting', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dv-cancel-'))
  const signal = new AbortController()
  const script = `const f=require('node:fs'),p=require('node:path'),d=process.argv[process.argv.indexOf('--root')+1];
    process.stdin.resume();process.stdin.on('end',()=>{console.error('DICOMVISION_INSTALL {"stage":"repair"}');f.writeFileSync(p.join(d,'clean'),'')});f.writeFileSync(p.join(d,'started'),'')`
  const progress = vi.fn()
  const result = installManagedTool(process.execPath, ['-e', script, '--'], root, signal.signal, 'radiomics', progress)
  try {
    await vi.waitFor(() => expect(existsSync(join(root, 'started'))).toBe(true))
    signal.abort()
    expect(await result).toBeNull()
    expect(existsSync(join(root, 'clean'))).toBe(true)
    expect(progress).not.toHaveBeenCalled()
  } finally { signal.abort(); await result; rmSync(root,{recursive:true,force:true}) }
})

const root = process.env.DICOMVISION_TEST_MANAGED_ROOT
const python = process.env.DICOMVISION_TEST_SERVER_PYTHON
const entry = process.env.DICOMVISION_TEST_SERVER_ENTRY
// A cold install downloads Python and wheels. One dependency attempt can take ten minutes.
it.skipIf(!root || !python || !entry)('runs the real backend installer and validates its completion record', async ({ signal }) => {
  const result = await installManagedTool(python!, [entry!], root!, signal)
  expect(result).toContain(join(root!, 'radiomics'))
}, 30 * 60_000)
