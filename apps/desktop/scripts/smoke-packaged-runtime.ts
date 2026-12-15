/** Validate the assembled application, including native Office conversion outside ASAR. */
import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { desktopAppBundleName, desktopExecutableName } from '../src/jarvis-brand.ts'
import { desktopArtifactOutput, resolveDesktopBuildTarget, resolveDesktopTargetBuildPaths, unpackedDesktopPaths } from './desktop-build-paths.mjs'
import { readDesktopRuntime, verifyDesktopRuntime } from '../src/runtime-tree.ts'
import { verifyWindowsCode } from './windows-runtime-signature.mjs'
import { smokePreparedRuntime } from './smoke-prepared-runtime.ts'
import { resolveDesktopPackageTarget } from './package-target.ts'

const paths = resolveDesktopTargetBuildPaths()
const { values } = parseArgs({ options: { unsigned: { type: 'boolean', default: false }, 'skip-notarization': { type: 'boolean', default: false } }, allowPositionals: false })
const target = resolveDesktopBuildTarget()
// Packaged paths follow electron-builder's executableName/productFilename stem.
const windows = target === 'win-x64'
const appBundleName = desktopAppBundleName()
const executableName = desktopExecutableName(undefined, windows ? 'win32' : 'darwin')
const artifacts = desktopArtifactOutput(paths, { unsigned: values.unsigned, skipNotarization: values['skip-notarization'] }).directory
const { executable, resources } = target === 'linux-x64'
  ? unpackedDesktopPaths(artifacts, target)
  : {
    resources: join(
      windows ? join(artifacts, 'win-unpacked') : join(artifacts, target === 'mac-arm64' ? 'mac-arm64' : 'mac', appBundleName, 'Contents'),
      windows ? 'resources' : 'Resources',
    ),
    executable: windows
      ? join(artifacts, 'win-unpacked', `${executableName}.exe`)
      : join(artifacts, target === 'mac-arm64' ? 'mac-arm64' : 'mac', appBundleName, 'Contents', 'MacOS', executableName),
  }
const descriptor = await verifyDesktopRuntime(paths.dsh, readDesktopRuntime(paths.dsh).release.version,
  resolveDesktopPackageTarget(target))
if (windows && !values.unsigned) await verifyWindowsCode(dirname(executable))
await smokePreparedRuntime(join(resources, 'app.asar', 'dsh'), executable, join(resources, 'runtime'), descriptor)
