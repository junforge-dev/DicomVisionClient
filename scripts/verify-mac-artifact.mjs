import { mkdtemp, readFile, rm, rmdir } from 'node:fs/promises'
import { existsSync, statSync } from 'node:fs'
import { compareApps, describeApp } from './mac-bundle-contents.mjs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  assertMacOS,
  clientRoot,
  getExpectedMacArtifactPath,
  getHostMacArch,
  getPackageVersion,
  normalizeMacArch,
  outputRoot,
  readCommand,
  run
} from './mac-release-utils.mjs'

function parseArgs() {
  const args = process.argv.slice(2)
  const parsed = {
    arch: normalizeMacArch(process.env.DICOM_VISION_MAC_ARCH || 'host'),
    signed: false,
    notarized: false,
    smoke: 'auto'
  }

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (arg === '--arch') {
      parsed.arch = normalizeMacArch(args[index + 1] ?? 'host')
      index += 1
    } else if (arg === '--signed') {
      parsed.signed = (args[index + 1] ?? '').toLowerCase() === 'yes'
      index += 1
    } else if (arg === '--notarized') {
      parsed.notarized = (args[index + 1] ?? '').toLowerCase() === 'yes'
      index += 1
    } else if (arg === '--smoke') {
      parsed.smoke = (args[index + 1] ?? 'auto').toLowerCase()
      index += 1
    }
  }

  if (!['auto', 'never', 'always'].includes(parsed.smoke)) throw new Error('Invalid smoke mode')
  if (parsed.arch === 'all') {
    throw new Error('verify-mac-artifact verifies one architecture at a time.')
  }
  if (parsed.arch === 'host') {
    parsed.arch = getHostMacArch()
  }

  return parsed
}

function assertFileExists(path, label) {
  if (!existsSync(path)) {
    throw new Error(`${label} was not found: ${path}`)
  }
  if (!statSync(path).isFile()) {
    throw new Error(`${label} is not a file: ${path}`)
  }
}

function assertDirectoryExists(path, label) {
  if (!existsSync(path)) {
    throw new Error(`${label} was not found: ${path}`)
  }
  if (!statSync(path).isDirectory()) {
    throw new Error(`${label} is not a directory: ${path}`)
  }
}

function assertExecutableArchitecture(executablePath, arch) {
  const fileResult = readCommand('file', [executablePath])
  if (!fileResult.ok) {
    throw new Error(`Failed to inspect executable architecture: ${fileResult.stderr}`)
  }

  const expectedToken = arch === 'x64' ? 'x86_64' : 'arm64'
  if (!fileResult.stdout.includes(expectedToken)) {
    throw new Error(`Expected ${expectedToken} executable, but file reported: ${fileResult.stdout}`)
  }
}

function verifyAppBundle(appPath, args) {
  const appExecutablePath = join(appPath, 'Contents', 'MacOS', 'DicomVision')
  const serverExecutablePath = join(appPath, 'Contents', 'Resources', 'server', 'DicomVisionServer')

  assertDirectoryExists(appPath, 'App bundle')
  const metadata = readCommand('plutil', [
    '-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', join(appPath, 'Contents', 'Info.plist')
  ])
  if (!metadata.ok || metadata.stdout.trim() !== getPackageVersion()) {
    throw new Error('Unexpected packaged app version in ' + appPath)
  }
  assertFileExists(join(appPath, 'Contents', 'Resources', 'app.asar'), 'Reader resources')
  assertFileExists(appExecutablePath, 'App executable')
  assertFileExists(serverExecutablePath, 'Embedded backend executable')
  assertExecutableArchitecture(appExecutablePath, args.arch)
  assertExecutableArchitecture(serverExecutablePath, args.arch)

  if (args.signed) {
    run('codesign', ['--verify', '--deep', '--strict', '--verbose=2', appPath])
    run('codesign', ['--verify', '--strict', '--verbose=2', serverExecutablePath])
    run('spctl', ['--assess', '--type', 'execute', '--verbose=2', appPath], { allowFailure: true })
  }

  if (args.notarized) {
    run('xcrun', ['stapler', 'validate', appPath])
  }
}

function findBuiltAppPath(arch) {
  const candidates = [
    resolve(outputRoot, `mac-${arch}`, 'DicomVision.app'),
    resolve(outputRoot, arch === 'x64' ? 'mac' : `mac-${arch}`, 'DicomVision.app'),
    resolve(outputRoot, 'mac', 'DicomVision.app')
  ]
  return candidates.find((candidate) => existsSync(candidate)) ?? null
}

async function verifyDmg(dmgPath, args, reference) {
  const mountRoot = await mkdtemp(join(tmpdir(), 'dicomvision-dmg-'))
  let mounted = false
  try {
    run('hdiutil', ['attach', dmgPath, '-nobrowse', '-noautoopen', '-readonly', '-mountpoint', mountRoot])
    mounted = true
    const mountedAppPath = join(mountRoot, 'DicomVision.app')
    verifyAppBundle(mountedAppPath, args)
    compareApps(reference, describeApp(mountedAppPath))
  } finally {
    if (mounted) run('hdiutil', ['detach', mountRoot])
    await rmdir(mountRoot)
  }
}

function shouldRunSmoke(args) {
  if (args.smoke === 'never') {
    return false
  }
  if (args.smoke === 'always') {
    return true
  }
  return args.arch === getHostMacArch()
}

async function runSmokeTest(appPath) {
  // Launch Services can report success even when the child fails to start.
  // The app writes a receipt only after its embedded service has also stopped.
  const profile = await mkdtemp(join(tmpdir(), 'dicomvision-startup-'))
  try {
    run('/usr/bin/open', [
      '-gnW',
      '--env', 'DICOM_VISION_DESKTOP_SMOKE=1',
      '--env', 'DICOM_VISION_SERVER_ORIGIN=',
      '--env', 'DICOM_VISION_USER_DATA_DIR=' + profile,
      '--env', 'HOME=' + profile,
      '--env', 'CFFIXED_USER_HOME=' + profile,
      '--env', 'TMPDIR=' + profile,
      '--env', 'NO_PROXY=localhost,127.0.0.1,::1',
      ...(process.env.VOXPLANE_TEST_SCREEN ? ['--env', 'VOXPLANE_TEST_SCREEN=' + process.env.VOXPLANE_TEST_SCREEN] : []),
      appPath, '--args', '--smoke-test'
    ], { timeoutMs: 120000 })
    const version = await readFile(join(profile, 'reader-startup.ok'), 'utf8').catch(() => '')
    if (version !== getPackageVersion()) throw new Error('Packaged reader startup was not confirmed')
    console.log('Verified packaged reader startup and backend shutdown')
  } finally {
    await rm(profile, { recursive: true, force: true })
  }
}

const args = parseArgs()
assertMacOS()

const artifactPath = (ext) => {
  const archPath = getExpectedMacArtifactPath(args.arch, ext)
  return existsSync(archPath) ? archPath : resolve(outputRoot, `DicomVision-${getPackageVersion()}-Setup.${ext}`)
}
const dmgPath = artifactPath('dmg')
const zipPath = artifactPath('zip')
assertFileExists(dmgPath, 'macOS DMG artifact')
assertFileExists(zipPath, 'macOS ZIP artifact')

const extracted = await mkdtemp(join(tmpdir(), 'dicomvision-zip-'))
try {
  run('ditto', ['-x', '-k', zipPath, extracted])
  const zipApp = join(extracted, 'DicomVision.app')
  verifyAppBundle(zipApp, args)
  const contents = describeApp(zipApp)
  const builtAppPath = findBuiltAppPath(args.arch)
  if (builtAppPath) {
    verifyAppBundle(builtAppPath, args)
    compareApps(contents, describeApp(builtAppPath))
  }
  await verifyDmg(dmgPath, args, contents)
  if (shouldRunSmoke(args)) await runSmokeTest(zipApp)
  console.log(`Verified macOS artifacts for ${args.arch} (${contents.size} entries)`)
} finally {
  await rm(extracted, { recursive: true, force: true })
}
