import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname } from 'node:path'
import {
  createMacBuildEnv, expandMacArch, normalizeReleaseMode, resolveSigningPlan, runElectronBuilder
} from './mac-release-utils.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const clientRoot = resolve(__dirname, '..')
const stagedServerBundlePath = resolve(clientRoot, 'dist-server', 'DicomVisionServer')

function parseArgs() {
  const args = process.argv.slice(2)
  const parsed = {
    serverBundlePath: process.env.DICOM_VISION_SERVER_BUNDLE_PATH ?? '',
    arch: process.arch,
    signMode: 'auto',
    notarizeMode: 'auto',
    skipVerify: false
  }

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (arg === '--server-bundle-path' || arg === '--serverBundlePath') {
      parsed.serverBundlePath = args[index + 1] ?? ''
      index += 1
    } else if (arg === '--arch') {
      const archs = expandMacArch(args[++index])
      if (archs.length !== 1) throw new Error('Package one architecture at a time.')
      parsed.arch = archs[0]
    } else if (arg === '--sign') {
      parsed.signMode = normalizeReleaseMode(args[++index])
    } else if (arg === '--notarize') {
      parsed.notarizeMode = normalizeReleaseMode(args[++index])
    } else if (arg === '--skip-verify') {
      parsed.skipVerify = true
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }

  return parsed
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? clientRoot,
    env: options.env ?? process.env,
    stdio: 'inherit',
    shell: process.platform === 'win32'
  })

  if (result.error) {
    throw result.error
  }
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed with exit code ${result.status}`)
  }
}

function hasMacServerExecutable() {
  return existsSync(resolve(stagedServerBundlePath, 'DicomVisionServer'))
}

if (process.platform !== 'darwin') {
  throw new Error('macOS packaging must be run on macOS because electron-builder cannot create macOS artifacts here.')
}

const args = parseArgs()

run('npm', ['run', 'generate:brand-assets'])
run('npm', ['run', 'build'])

if (args.serverBundlePath.trim()) {
  run('node', [resolve(clientRoot, 'scripts', 'stage-server-bundle.mjs'), '--bundle-path', args.serverBundlePath])
}

if (!existsSync(stagedServerBundlePath) || !hasMacServerExecutable()) {
  throw new Error(
    `macOS server bundle not found: ${stagedServerBundlePath}. Build it first with npm run release:mac or stage it with --server-bundle-path.`
  )
}

const signingPlan = resolveSigningPlan(args)
const buildEnv = createMacBuildEnv({ ...args, signingPlan })
runElectronBuilder([
  '--mac', 'dmg', 'zip', `--${args.arch}`, '--publish', 'never',
  `-c.mac.identity=${signingPlan.identity ?? 'null'}`,
  '-c.afterPack=scripts/mac-after-pack.cjs',
  '-c.afterSign=scripts/mac-after-sign.cjs'
], { env: buildEnv })

if (!args.skipVerify) {
  run('node', [
    resolve(clientRoot, 'scripts', 'verify-mac-artifact.mjs'),
    '--arch', args.arch,
    '--signed', signingPlan.signEnabled ? 'yes' : 'no',
    '--notarized', signingPlan.notarizeEnabled ? 'yes' : 'no',
    '--smoke', 'never'
  ])
  console.log('ZIP and DMG matched. To test an isolated launch, run node scripts/verify-mac-artifact.mjs --arch ' + args.arch + ' --smoke always')
}
