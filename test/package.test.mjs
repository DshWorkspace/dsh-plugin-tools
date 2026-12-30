import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { verifyArtifacts } from '../build-info.mjs'
import { writeBuildInfo } from '../package.mjs'

const runtime = resolve(import.meta.dirname, '../.runtime')

async function fixture(t) {
  await mkdir(runtime, { recursive: true })
  const dir = await mkdtemp(join(runtime, 'test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const env = {
    ...process.env, GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com',
    GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: 'test/plugin', GITHUB_SERVER_URL: 'https://github.com',
    npm_config_cache: join(dir, '.runtime/cache'),
  }
  const run = (command, ...args) => execFileSync(command, args, {
    cwd: dir, env, encoding: 'utf8', stdio: 'pipe',
  }).trim()
  const git = (...args) => run('git', ...args)
  const put = (path, data) => writeFile(join(dir, path), data)
  const pack = () => run(process.execPath, process.env.npm_execpath, 'run', 'package:plugin')
  await put('.gitignore', '.runtime/\nartifacts/\ndist/\n')
  await put('package.json', JSON.stringify({
    name: 'sample', version: '1.0.0', files: ['dist/client.js', 'host.js'],
    scripts: {
      build: 'node build.mjs', prepack: 'exit 1',
      'package:plugin': 'node ../../cli.mjs --previous-name old-sample',
    },
  }))
  await put('README.md', '# 插件')
  await put('host.js', 'export const value = 1')
  await put('build.mjs', "import { mkdirSync, writeFileSync } from 'node:fs'; mkdirSync('dist',{recursive:true}); writeFileSync('dist/client.js','built')")
  git('init', '-q', '-b', 'main')
  git('add', '.')
  git('commit', '-qm', 'init')
  return { dir, git, pack, put, run }
}

test('分离 HEAD、CI 仓库地址、普通包覆盖、历史包与源码隔离', async t => {
  const { dir, git, pack, put, run } = await fixture(t)
  const head = git('rev-parse', 'HEAD')
  git('switch', '--detach', '-q')
  await mkdir(join(dir, 'artifacts'))
  for (const name of ['old-sample-0.0.1','sample-0.0.2','sample-0.0.3','sample-0.0.4','sample-min-1.0.0','another-1.0.0']) {
    await put('artifacts/' + name + '.tgz', 'old')
  }
  const file = 'artifacts/sample-1.0.0.tgz'
  const extract = path => run('tar', '-xOzf', file, 'package/' + path)
  const record = () => JSON.parse(extract('build-info.json'))
  pack()
  assert.equal(extract('dist/client.js'), 'built')
  assert.equal(JSON.parse(extract('package.json')).repository.url, 'git+https://github.com/test/plugin.git')
  assert.equal(record().commit, head)
  assert.equal(record().dirty, false)
  assert.ok(Number.isFinite(Date.parse(record().builtAt)))
  assert.equal(git('status', '--porcelain'), '')
  const files = await readdir(join(dir, 'artifacts'))
  assert.equal(files.length, 6)
  assert(files.includes('sample-min-1.0.0.tgz') && files.includes('another-1.0.0.tgz'))
  await put('host.js', 'modified')
  pack()
  assert.deepEqual([extract('host.js'), record().dirty, record().commit], ['modified', true, head])
  const last = await readFile(join(dir, file))
  await put('build.mjs', 'process.exit(1)')
  assert.throws(pack)
  assert.deepEqual(await readFile(join(dir, file)), last)
})

test('未跟踪、已暂存和不属于 Git 的目录都不会误报干净提交', async t => {
  const { dir, git, put } = await fixture(t)
  const target = join(dir, '.runtime')
  await mkdir(target)
  const inspect = async root => {
    await writeBuildInfo(root, target)
    return JSON.parse(await readFile(join(target, 'build-info.json')))
  }
  await put('new', 'test')
  assert.equal((await inspect(dir)).dirty, true)
  git('add', 'new')
  assert.equal((await inspect(dir)).dirty, true)
  assert.equal((await inspect(target)).commit, null)
})

test('纯 Host 插件可以检查成品清单，拒绝后保留旧包', async t => {
  const { dir, put, pack } = await fixture(t)
  const file = join(dir, 'artifacts/sample-1.0.0.tgz')
  const manifest = JSON.parse(await readFile(join(dir, 'package.json')))
  manifest.scripts = { 'package:plugin': 'node verify.mjs' }
  manifest.files = ['host.js']
  await put('package.json', JSON.stringify(manifest))
  await put('verify.mjs', [
    "import { packagePlugin } from '../../package.mjs'",
    "await packagePlugin({ verify(files) { if (files.has('extra.js')) throw Error('unexpected file') } })",
  ].join('\n'))
  pack()
  const first = await readFile(file)
  await put('extra.js', 'test')
  manifest.files.push('extra.js')
  await put('package.json', JSON.stringify(manifest))
  assert.throws(pack, /unexpected file/)
  assert.deepEqual(await readFile(file), first)
})

test('独立命令保留构建时的提交和改动，暂存与正式文件分别核对摘要', async t => {
  const { dir, git, run, put } = await fixture(t)
  const head = git('rev-parse', 'HEAD')
  await mkdir(join(dir, '.runtime'))
  const path = join(dir, '.runtime/dsh-build-info')
  await symlink(resolve(import.meta.dirname, '../build-info.mjs'), path)
  const cli = (...args) => run(process.execPath, path, ...args)
  await put('host.js', 'changed')
  cli('capture', '.runtime/start')
  const start = JSON.parse(await readFile(join(dir, '.runtime/start/build-info.json')))
  assert.equal(start.commit, head)
  assert.equal(start.dirty, true)
  git('commit', '-qam', 'after capture')
  await put('.runtime/program.exe', 'tested')
  cli('record', '.runtime/start', '.runtime', 'program.exe')
  cli('verify', '.runtime', 'program.exe')
  await mkdir(join(dir, 'artifacts/Portable'), { recursive: true })
  await put('artifacts/Portable/App.exe', 'tested')
  await put('artifacts/app.zip', 'compressed')
  cli('record', '.runtime', 'artifacts', 'Portable\\App.exe', 'app.zip')
  const read = () => verifyArtifacts(join(dir, 'artifacts'), ['Portable/App.exe', 'app.zip'])
  const build = await read()
  assert.deepEqual(build, { ...start, sha256: {
    'Portable/App.exe': hash('sha256', 'tested'), 'app.zip': hash('sha256', 'compressed'),
  } })
  await put('.runtime/program.exe', 'replaced')
  assert.throws(() => cli('verify', '.runtime', 'program.exe'), /SHA-256/)
  assert.throws(() => cli('record', '.runtime', 'artifacts', 'missing'), /ENOENT/)
  assert.deepEqual(await read(), build)
  await put('artifacts/app.zip', 'changed')
  await assert.rejects(read(), /app.zip.*SHA-256/)
  await assert.rejects(verifyArtifacts(join(dir, 'artifacts'), ['unknown']), /缺少 SHA-256/)
})
