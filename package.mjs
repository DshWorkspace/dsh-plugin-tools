import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** 只读取项目自己的 Git。一次 status 同时取得分离 HEAD、暂存、未暂存和未跟踪状态。 */
function revision(root) {
  if (!existsSync(join(root, '.git'))) return { commit: null, dirty: null }
  const output = execFileSync('git', [
    '--no-optional-locks', 'status', '--porcelain=v2', '--branch', '--no-ahead-behind',
    '--untracked-files=normal', '-z',
  ], { cwd: root, encoding: 'utf8' })
  const lines = output.split('\0')
  const oid = lines.find(line => line.startsWith('# branch.oid '))?.slice(13)
  return {
    commit: oid === '(initial)' ? null : oid,
    dirty: lines.some(line => line && !line.startsWith('# ')),
  }
}

/** 在暂存目录中记录来源。自定义打包器用同一目录连续生成多个变体时只需调用一次。 */
export async function writeBuildInfo(root, directory) {
  const build = { ...revision(root), builtAt: new Date().toISOString() }
  await writeFile(join(directory, 'build-info.json'), JSON.stringify(build, null, 2) + '\n')
}

// 只处理本插件当前和历史名称的普通包，其他插件及变体不占历史名额。
async function prune(directory, current, names) {
  const history = []
  for (const file of await readdir(directory, { withFileTypes: true })) {
    if (!file.isFile() || file.name === current) continue
    if (!names.some(name => file.name.startsWith(name + '-') &&
      /^\d+\.\d+\.\d+(?:[-+][\w.+-]+)?\.tgz$/.test(file.name.slice(name.length + 1)))) continue
    const path = join(directory, file.name)
    history.push({ path, time: (await stat(path)).mtimeMs })
  }
  for (const old of history.sort((a, b) => b.time - a.time).slice(3)) await rm(old.path)
}

/**
 * 从插件根目录运行。沿用项目自己的 build 和显式 files 清单。
 * npm 在隔离目录打包，只有校验通过后才覆盖旧归档，源码和项目清单始终不变。
 */
export async function packagePlugin({ previousNames = [], verify } = {}) {
  const root = process.cwd()
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  const runtime = join(root, '.runtime')
  const output = join(root, 'artifacts')
  await mkdir(runtime, { recursive: true })
  await mkdir(output, { recursive: true })
  const stage = await mkdtemp(join(runtime, 'pack-'))
  const content = join(stage, 'package')
  const npm = (cwd, args, stdout) => execFileSync(process.execPath, [process.env.npm_execpath, ...args], {
    cwd, encoding: 'utf8', stdio: ['ignore', stdout, 'inherit'],
    env: { ...process.env, npm_config_cache: join(runtime, 'npm-cache'), TMPDIR: stage },
  })
  try {
    await mkdir(content)
    await writeBuildInfo(root, content)
    if (pkg.scripts?.build) npm(root, ['run', 'build'], 'inherit')
    for (const file of new Set([...pkg.files, 'README.md'])) {
      await cp(join(root, file), join(content, file), { recursive: true })
    }
    // CI 原来在工作树中写入发布仓库地址，这会污染构建记录。
    const { GITHUB_ACTIONS, GITHUB_SERVER_URL, GITHUB_REPOSITORY } = process.env
    if (GITHUB_ACTIONS === 'true' && GITHUB_REPOSITORY) {
      pkg.repository = { type: 'git', url: 'git+' + GITHUB_SERVER_URL + '/' + GITHUB_REPOSITORY + '.git' }
    }
    pkg.files.push('build-info.json')
    await writeFile(join(content, 'package.json'), JSON.stringify(pkg, null, 2) + '\n')
    const [archive] = JSON.parse(npm(content, [
      'pack', '--json', '--ignore-scripts', '--pack-destination', stage,
    ], 'pipe'))
    const paths = new Set(archive.files.map(file => file.path))
    if (!paths.has('build-info.json')) throw new Error('安装包缺少构建记录')
    await verify?.(paths)
    const target = join(output, archive.filename)
    await rename(join(stage, archive.filename), target)
    await prune(output, archive.filename, [pkg.name, ...previousNames])
    console.log(target)
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}
