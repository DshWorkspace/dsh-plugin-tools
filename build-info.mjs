#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, existsSync, realpathSync } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** 只读取项目自己的 Git。一次 status 同时取得分离 HEAD、暂存、未暂存和未跟踪状态。 */
function revision(root) {
  if (!existsSync(join(root, '.git'))) return { commit: null, dirty: null }
  // Git for Windows 无法从工作树恢复 WSL 索引中的可执行位，仍须保留真实内容和暂存区差异。
  const mode = process.platform === 'win32' ? ['-c', 'core.filemode=false'] : []
  const output = execFileSync('git', [
    ...mode,
    '--no-optional-locks', 'status', '--porcelain=v2', '--branch', '--no-ahead-behind',
    '--untracked-files=normal', '-z',
  ], { cwd: root, encoding: 'utf8' })
  const lines = output.split('\0')
  const oid = lines.find(line => line.startsWith('# branch.oid '))?.slice(13)
  return {
    commit: !oid || oid === '(initial)' ? null : oid,
    dirty: lines.some(line => line && !line.startsWith('# ')),
  }
}

async function save(directory, build) {
  await mkdir(directory, { recursive: true })
  const temp = join(directory, '.build-info-' + randomUUID())
  try {
    await writeFile(temp, JSON.stringify(build, null, 2) + '\n')
    await rename(temp, join(directory, 'build-info.json'))
  } finally {
    await rm(temp, { force: true })
  }
}

/** 在构建前记录来源。暂存和最终打包可分开执行，多个变体共用同一份记录。 */
export async function writeBuildInfo(root, directory) {
  await save(directory, { ...revision(root), builtAt: new Date().toISOString() })
}

/** 插件内嵌记录和独立产物的来源格式相同，摘要另由 verifyArtifacts 检查。 */
export function parseBuildInfo(text) {
  const build = JSON.parse(text)
  if ((build.commit !== null && (typeof build.commit !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(build.commit))) ||
      (typeof build.dirty !== 'boolean' && !(build.commit === null && build.dirty === null)) ||
      typeof build.builtAt !== 'string' || !Number.isFinite(Date.parse(build.builtAt))) {
    throw new Error('构建记录无效')
  }
  return build
}

async function load(directory) {
  return parseBuildInfo(await readFile(join(directory, 'build-info.json'), 'utf8'))
}

async function checksum(directory, file) {
  const digest = createHash('sha256')
  for await (const chunk of createReadStream(join(directory, file))) digest.update(chunk)
  return digest.digest('hex')
}

/** 只读调用方指定的相对路径，不根据外部记录决定读取哪些文件。 */
export async function verifyArtifacts(directory, files) {
  const build = await load(directory)
  for (const file of files) {
    if (!build.sha256?.[file]) throw new Error(file + ' 缺少 SHA-256')
    if (await checksum(directory, file) !== build.sha256[file]) throw new Error(file + ' 的 SHA-256 不符')
  }
  return build
}

// 正式打包沿用暂存时的来源，不能用发布时的 HEAD 重新标记上一次编译的文件。
async function record(source, directory, files) {
  const { commit, dirty, builtAt } = await load(source)
  const sha256 = {}
  for (const file of files) sha256[file] = await checksum(directory, file)
  await save(directory, { commit, dirty, builtAt, sha256 })
}

async function main([action, ...args]) {
  if (action === 'capture' && args.length === 1) return writeBuildInfo(process.cwd(), args[0])
  const source = action === 'record' && args.shift()
  const directory = args.shift()
  if (!directory || !args.length || !['record', 'verify'].includes(action)) {
    throw new Error('用法：dsh-build-info capture <目录> | record <来源目录> <产物目录> <文件...> | verify <产物目录> <文件...>')
  }
  const files = args.map(path => path.replaceAll('\\', '/'))
  if (action === 'record') return record(source, directory, files)
  await verifyArtifacts(directory, files)
}

// npm 的 bin 在 Unix 上通过符号链接启动。
if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === import.meta.filename) {
  await main(process.argv.slice(2)).catch(error => {
    console.error(error.message)
    process.exitCode = 1
  })
}
