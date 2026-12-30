import { lstat, mkdtemp, readFile, realpath, rm, rmdir } from 'node:fs/promises'
import { existsSync, realpathSync, statSync } from 'node:fs'
import { compareApps, describeApp } from './mac-bundle-contents.mjs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  assertMacOS,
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
      parsed.smoke = (args[index + 1] ?? '').toLowerCase()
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

export function checkSmokeLaunch(profile, args, env) {
  const roots = [env.HOME, env.CFFIXED_USER_HOME, env.TMPDIR, env.DICOM_VISION_USER_DATA_DIR,
    env.XDG_CONFIG_HOME, env.XDG_CACHE_HOME, env.XDG_DATA_HOME]
  const profiles = args.filter(arg => arg.startsWith('--user-data-dir'))
  if (!isAbsolute(profile) || !args.includes('--smoke-test') || env.DICOM_VISION_DESKTOP_SMOKE !== '1'
    || profiles.length !== 1 || profiles[0] !== '--user-data-dir=' + profile
    || roots.some(path => path !== profile)) {
    throw new Error('Missing or inconsistent isolated reader startup settings')
  }
}

export async function runSmokeTest(appPath) {
  // Launch Services may drop the environment or arguments and launch the normal
  // reader. Pass both directly to this copy, with a second profile override for Chromium.
  const executable = join(await realpath(appPath), 'Contents', 'MacOS', 'DicomVision')
  if (!(await lstat(executable)).isFile() || (await realpath(executable)) !== executable) {
    throw new Error('Expected a regular reader executable inside the verified bundle')
  }
  const profile = await mkdtemp(join(await realpath(tmpdir()), 'dicomvision-startup-'))
  try {
    const args = ['--smoke-test', '--user-data-dir=' + profile, '--disable-background-networking']
    const env = {
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
      HOME: profile, CFFIXED_USER_HOME: profile, TMPDIR: profile,
      XDG_CONFIG_HOME: profile, XDG_CACHE_HOME: profile, XDG_DATA_HOME: profile,
      DICOM_VISION_DESKTOP_SMOKE: '1', DICOM_VISION_USER_DATA_DIR: profile,
      DICOM_VISION_SERVER_ORIGIN: '', NO_PROXY: 'localhost,127.0.0.1,::1',
      ...(process.env.VOXPLANE_TEST_SCREEN ? { VOXPLANE_TEST_SCREEN: process.env.VOXPLANE_TEST_SCREEN } : {})
    }
    checkSmokeLaunch(profile, args, env)
    run(executable, args, { cwd: profile, env, timeoutMs: 120000 })
    // The reader only writes this receipt after its own backend has stopped.
    const version = await readFile(join(profile, 'reader-startup.ok'), 'utf8').catch(() => '')
    if (version !== getPackageVersion()) throw new Error('Packaged reader startup was not confirmed')
    console.log('Verified packaged reader startup and backend shutdown')
  } finally {
    await rm(profile, { recursive: true, force: true })
  }
}

async function main() {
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
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await main()
