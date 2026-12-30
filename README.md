# DSH Plugin Tools

[DSH 插件开发约定](AGENTS.md)与打包工具。按 Git 提交锁定源码归档和 npm 完整性，只在构建时使用。

## 普通插件

在插件仓库安装固定提交的工具，将 `package:plugin` 设为 `dsh-plugin-pack`。之后沿用 `npm ci` 和 `npm run package:plugin`。

```sh
npm install -D https://codeload.github.com/DshWorkspace/dsh-plugin-tools/tar.gz/<完整提交号>
```

工具在项目根目录读取 Git 状态，有 `build` 脚本时执行一次。按 `package.json` 的 `files` 逐项复制文件与目录，另带 README.md。请显式列出许可证，使用具体路径，避免通配符。暂存目录中执行 `npm pack --ignore-scripts`，GitHub Actions 的仓库地址只写入暂存清单。成功后替换 `artifacts/` 的同版本普通包，保留本版和最多三版历史。可重复传入 `--previous-name 旧包名` 合并清理改名前的归档。

## 定制打包

- 有额外文件清单约束时，在插件脚本中调用 `await packagePlugin({ verify })`。回调接收 npm 实际打进归档的相对路径集合。验证不通过时抛出错误，保留旧包。
- 自行维护多个变体的插件调用 `await writeBuildInfo(项目根目录, 暂存目录)`，将 `build-info.json` 加入暂存清单的 `files`。同一轮打包只生成一次记录。两个函数均从 `dsh-plugin-tools` 导入。
- 记录包含完整提交号 `commit`、工作树状态 `dirty` 和 UTC 时间 `builtAt`。已暂存、未暂存及未忽略的未跟踪文件都算改动。没有 Git 仓库时提交和状态为 `null`。构建信息只用于追溯，判断文件是否相同仍需比较实际内容。

在 Node.js 26.13.1、npm 11.20.0 下验证。安装 Git 和 tar 后运行 `npm test`。
