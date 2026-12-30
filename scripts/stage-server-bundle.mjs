import { chmod, cp, rm } from 'node:fs/promises'
import { existsSync, realpathSync, statSync } from 'node:fs'
import { dirname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const clientRoot = resolve(__dirname, '..')
const stagingRoot = resolve(clientRoot, 'dist-server')
const targetBundlePath = resolve(stagingRoot, 'DicomVisionServer')

function parseArgs() {
  const args = process.argv.slice(2)
  const parsed = {
    bundlePath: process.env.DICOM_VISION_SERVER_BUNDLE_PATH ?? ''
  }

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (arg === '--bundle-path' || arg === '--bundlePath') {
      parsed.bundlePath = args[index + 1] ?? ''
      index += 1
    }
  }

  return parsed
}

function hasServerExecutable(bundlePath) {
  return ['DicomVisionServer.exe', 'DicomVisionServer'].some(name =>
    statSync(resolve(bundlePath, name), { throwIfNoEntry: false })?.isFile()
  )
}

function resolveServerBundlePath(candidatePath) {
  if (!candidatePath || !candidatePath.trim()) {
    throw new Error('Server bundle path is required. Pass --bundle-path or set DICOM_VISION_SERVER_BUNDLE_PATH.')
  }

  const resolvedPath = resolve(candidatePath)
  if (!existsSync(resolvedPath)) {
    throw new Error(`Server bundle path does not exist: ${resolvedPath}`)
  }

  const item = statSync(resolvedPath)
  if (!item.isDirectory()) {
    throw new Error(`Server bundle path must be a directory: ${resolvedPath}`)
  }

  if (hasServerExecutable(resolvedPath)) {
    return resolvedPath
  }

  const nestedBundle = resolve(resolvedPath, 'DicomVisionServer')
  if (existsSync(nestedBundle) && statSync(nestedBundle).isDirectory() && hasServerExecutable(nestedBundle)) {
    return nestedBundle
  }

  throw new Error(
    `Server bundle directory is invalid: ${resolvedPath}. Expected a folder containing DicomVisionServer or DicomVisionServer.exe.`
  )
}

const sourceBundlePath = realpathSync(resolveServerBundlePath(parseArgs().bundlePath))
const existingTarget = existsSync(targetBundlePath) ? realpathSync(targetBundlePath) : targetBundlePath
if (sourceBundlePath !== existingTarget) {
  if (sourceBundlePath.startsWith(existingTarget + sep) || existingTarget.startsWith(sourceBundlePath + sep)) {
    throw new Error('Server bundle and staging directories must not overlap.')
  }
  await rm(targetBundlePath, { recursive: true, force: true })
  // PyInstaller links native libraries by relative path. Node otherwise makes
  // them absolute links back to the build machine.
  await cp(sourceBundlePath, targetBundlePath, { recursive: true, verbatimSymlinks: true })
}

const macExecutablePath = resolve(targetBundlePath, 'DicomVisionServer')
if (existsSync(macExecutablePath)) {
  await chmod(macExecutablePath, 0o755)
}

console.log(`Staged server bundle: ${sourceBundlePath} -> ${targetBundlePath}`)
