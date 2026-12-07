import { spawn } from 'node:child_process'
import { lstatSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'
import type { ManagedInstallProgress, ManagedTool } from '../shared/localAi'
import { createInstallProgressReader } from './managedInstallProgress'

const interpreter = process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'

export function noduleBundleFor(python: string): string | null {
  const generation = dirname(dirname(dirname(python)))
  return isAbsolute(python) && basename(dirname(generation)) === 'nodules' &&
    /^[a-f0-9]{32}$/.test(basename(generation)) && python === join(generation, 'venv', interpreter)
    ? join(generation, 'models') : null
}

export function matchesInstallCancellation(tool: ManagedTool | undefined, args: unknown[]): boolean {
  if (!args.length) return !!tool && tool !== 'nodules'
  if (args.length !== 1 || !['totalseg','radiomics','nodules'].some(t => t === args[0])) throw new Error('local_ai_unavailable')
  return args[0] === tool
}

export class ManagedInstallError extends Error {
  constructor(tool: ManagedTool) { super(`${tool}-install-failed`) }
}

export function installedInterpreter(root: string, output: string, tool: ManagedTool = 'radiomics'): string {
  try {
    const generation = JSON.parse(output).generation
    if (typeof generation !== 'string' || !/^[a-f0-9]{32}$/.test(generation)) throw new Error()
    const current = JSON.parse(readFileSync(join(root, tool, 'current.json'), 'utf8'))
    const directory = join(root, tool, generation)
    if (tool === 'nodules' && !lstatSync(directory).isDirectory()) throw new Error()
    const python = join(directory, 'venv', interpreter)
    if (current.generation === generation && statSync(python).isFile() &&
      (tool !== 'nodules' || lstatSync(join(directory, 'models')).isDirectory())) return python
  } catch { /* Never expose native paths or subprocess output to a renderer. */ }
  throw new ManagedInstallError(tool)
}

export function installManagedTool(command: string, prefix: string[], root: string, signal: AbortSignal,
  tool: ManagedTool = 'radiomics', onProgress?: (progress: ManagedInstallProgress) => void,
  configured?: {pythonPath?: string; weightsPath?: string}): Promise<string | null> {
  if (signal.aborted) return Promise.resolve(null)
  return new Promise((resolve, reject) => {
    const child = spawn(command, [...prefix, `--install-${tool}`, '--root', root, '--watch-parent'], {
      stdio: ['pipe', 'pipe', onProgress ? 'pipe' : 'ignore'], windowsHide: true,
      env: tool === 'totalseg' && configured ? {
        ...process.env,
        ...(configured.pythonPath ? { LOCAL_AI_PYTHON_PATH: configured.pythonPath } : {}),
        ...(configured.weightsPath ? { LOCAL_AI_WEIGHTS_PATH: configured.weightsPath } : {})
      } : process.env
    })
    // EOF also requests cleanup if the owning desktop process disappears.
    const cancel = () => child.stdin!.end()
    signal.addEventListener('abort', cancel, { once: true })
    child.stdin!.on('error', () => {})
    let output = '', invalid = false
    if (onProgress) {
      const read = createInstallProgressReader(progress => {
        if (!signal.aborted && !invalid) onProgress(progress)
      })
      child.stderr!.on('data', (chunk: Buffer) => {
        if (!signal.aborted && !invalid) read(chunk)
      })
    }
    child.stdout!.on('data', chunk => {
      if (!invalid && output.length + chunk.length <= 4096) output += chunk.toString()
      else { invalid = true; cancel() }
    })
    child.on('error', () => { invalid = true; reject(new ManagedInstallError(tool)) })
    child.on('close', code => {
      signal.removeEventListener('abort', cancel)
      if (signal.aborted) return resolve(null)
      if (code !== 0 || invalid) return reject(new ManagedInstallError(tool))
      try { resolve(installedInterpreter(root, output, tool)) } catch (e) { reject(e) }
    })
  })
}
