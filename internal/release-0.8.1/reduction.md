# 0.8.1 减半实验

在提交 `86549331fc4a193d3d43fc7375000a7c1ba7ecba` 的独立副本上做了两次删除实验。全仓删去 **50.60%** 后，两份 npm 包仍逐字节匹配，但文档与验证能力丢失。仅对发布源码删去 **49.97%** 后，核心包无法构建。这两个候选均未带入交付树。另有一个通过迁移回归测试的局部重构，净减 9 行。

## 分母

用 `git archive` 冻结 HEAD，按普通文件计数。物理行数含注释和空行，末尾未换行的非空文本计一行。含 NUL 或无法按 UTF-8 解码的 3 个文件计入文件数，文本行数计零。下表只统计当时受版本控制的文件，所有安装依赖和本地构建产物均在计数后产生。

| 范围 | 文件 | 文本物理行 |
|---|---:|---:|
| 全仓 | 732 | 111,157 |
| 双包 `packages/{core,react}/src/**/*.{ts,tsx}` | 93 | 16,242 |
| 其中 core | 60 | 10,717 |
| 其中 React | 33 | 5,525 |
| 整个 docs-site，含锁文件 | 289 | 46,713 |
| tests | 168 | 28,804 |
| e2e | 27 | 1,733 |
| archive | 77 | 4,963 |

复算基线时从仓库根目录运行以下命令。环境为 Node 26.12.1、npm 11.20.0；依赖来自本机已安装的工作区，实验复用了该环境，未验证重新安装。

```sh
repo=$PWD
rev=86549331fc4a193d3d43fc7375000a7c1ba7ecba
base=$(mktemp -d)
git archive "$rev" | tar -x -C "$base"
python3 - "$base" <<'PY'
from pathlib import Path
import sys
root = Path(sys.argv[1])
for label, files in [
    ("all", root.rglob("*")),
    ("core", (root / "packages/core/src").rglob("*.ts*")),
    ("react", (root / "packages/react/src").rglob("*.ts*")),
]:
    count = lines = binary = 0
    for f in files:
        if not f.is_file():
            continue
        count += 1
        data = f.read_bytes()
        try:
            data.decode("utf-8")
        except UnicodeDecodeError:
            binary += 1
            continue
        if b"\0" in data:
            binary += 1
            continue
        lines += data.count(b"\n") + int(bool(data) and not data.endswith(b"\n"))
    print(label, count, lines, binary)
PY
cp -a "$repo/node_modules" "$base/node_modules"
```

## 全仓文件裁剪

作为“保留发布包即可减半”的实测，移出全部历史归档、单元测试、端到端测试和双语文档内容，共 389 个文件、56,240 行，剩余 343 个文件、54,917 行。比较时保留了包源码、打包脚本、根目录与站点锁文件。裁剪前后分别运行双包构建，比较 npm tarball 的 SHA-512。裁剪后的实际 tgz 与基线打包摘要一致。

| 可观察结果 | 基线 | 裁剪后 |
|---|---|---|
| core 0.8.0 包 | 23 文件，529,122 字节 | 相同 SHA-512 |
| react 0.8.0 包 | 23 文件，310,457 字节 | 相同 SHA-512 |
| 可执行文档示例清单 | 166 项 | 缺少教程，清单生成器以 1 退出 |
| API 引用检查 | 通过，覆盖 18 个公开 React hooks 及其他已列入口 | 缺少 `reference/exports.json`，以 1 退出 |
| 提交回归测试 | 9 项通过 | Vitest 未发现测试，以 1 退出 |
| Playwright 用例发现 | 25 文件、87 项 | 0 文件、0 项，以 1 退出 |

在上一步创建的临时副本中复跑。以下 `mv` 只移动这个副本中的文件。

```sh
evidence=$(mktemp -d)
removed=$(mktemp -d)
cd "$base"
npm run build:lib
npm pack --dry-run --json -w @shikiform/core -w @shikiform/react > "$evidence/before.json"
npm run check:api
node scripts/check-docs-package.mjs --list > "$evidence/examples.json"
node_modules/.bin/vitest run tests/submit-regressions.test.ts
node_modules/.bin/playwright test --list
mv archive tests e2e "$removed"
mv docs-site/src/content/docs "$removed/site-docs"
npm run build:lib
npm pack --pack-destination "$evidence" --json -w @shikiform/core -w @shikiform/react > "$evidence/after.json"
node --input-type=module - "$evidence" <<'JS'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
const dir = process.argv[2]
for (const pkg of JSON.parse(readFileSync(path.join(dir, 'before.json')))) {
  const bytes = readFileSync(path.join(dir, pkg.filename))
  const digest = createHash('sha512').update(bytes).digest('base64')
  assert.equal('sha512-' + digest, pkg.integrity)
}
JS
npm run check:api
node scripts/check-docs-package.mjs --list
node_modules/.bin/vitest run tests/submit-regressions.test.ts
node_modules/.bin/playwright test --list
```

## 发布源码裁剪与静态闭包

从两个包的 `index.ts` 和 `internal.ts` 出发，用 TypeScript 解析静态 import/export，包含类型边和包别名。93 个源码文件全部可达。按收到的导入边数从少到多排序，平局按路径排序，保留四个入口；在 8,121 行额度内逐个移出可放下的整文件。实际移出 **55 个文件、8,116 行**，保留所有文档、测试和构建脚本。第一道 `npm run build:lib` 即退出 1，例如 core 入口无法解析 `./engine/create`、`./effects/define-effects` 和 `./enum/enum-pretty`。这排除了该低引用文件裁剪方案；可达只说明存在源码依赖，无法推出文件内每个声明都必需。

复跑时使用**新的临时副本**，以下脚本在临时目录内移动候选文件。

```sh
cd "$repo"
sourcecut=$(mktemp -d)
cutfiles=$(mktemp -d)
git archive "$rev" | tar -x -C "$sourcecut"
ln -s "$base/node_modules" "$sourcecut/node_modules"
node --input-type=module - "$sourcecut" "$cutfiles" <<'JS'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
const [root, stash] = process.argv.slice(2)
const entries = ['core', 'react'].flatMap(pkg =>
  ['index', 'internal'].map(name => path.join(root, 'packages', pkg, 'src', name + '.ts')))
const options = { moduleResolution: ts.ModuleResolutionKind.Bundler, baseUrl: root, paths: {} }
for (const pkg of ['core', 'react']) {
  options.paths['@shikiform/' + pkg] = ['packages/' + pkg + '/src/index.ts']
  options.paths['@shikiform/' + pkg + '/internal'] = ['packages/' + pkg + '/src/internal.ts']
}
const queue = [...entries], seen = new Set(), incoming = new Map()
while (queue.length) {
  const file = queue.pop()
  if (seen.has(file)) continue
  seen.add(file)
  const ast = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
  for (const node of ast.statements) {
    if (!(ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) || !node.moduleSpecifier) continue
    const target = ts.resolveModuleName(node.moduleSpecifier.text, file, options, ts.sys).resolvedModule?.resolvedFileName
    if (!target?.startsWith(path.join(root, 'packages') + path.sep)) continue
    queue.push(target)
    incoming.set(target, (incoming.get(target) ?? 0) + 1)
  }
}
const candidates = [...seen].filter(file => !entries.includes(file)).sort((a, b) =>
  incoming.get(a) - incoming.get(b) || (a < b ? -1 : 1))
let remaining = 8121, moved = 0
for (const file of candidates) {
  const text = fs.readFileSync(file, 'utf8')
  const lines = text.split('\n').length - Number(text.endsWith('\n'))
  if (lines > remaining) continue
  const dest = path.join(stash, path.relative(root, file))
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  fs.renameSync(file, dest)
  remaining -= lines
  moved++
}
console.log({ reachable: seen.size, moved, removedLines: 8121 - remaining })
JS
(cd "$sourcecut" && npm run build:lib)
```

## 克隆与可读重构

冻结树内逐文件计算 SHA-256，同内容且超过 10 行的整文件仅有根目录及两个包的 LICENSE，每份 21 行。直接删除包内文件会改变 tarball 的许可材料。MDX 里另有 434 个 fenced block，正文共 13,288 行。按围栏元信息和正文完全相同分组，376 种不同，理论最多省 241 行重复正文，尚未扣除引用与加载代码。这里不把翻译不同、行名不同或逻辑相似的内容算作精确克隆。

逐行去空白与注释后，发布源码八行连续窗口找到数组/树迁移的共同前缀。另两处跨文件窗口为 React 数组/树订阅和两个 React 入口的类型导出清单。React 订阅由并行评审处理。对行迁移的尝试已在独立基线副本运行，三个文件从 534 行降到 **525 行**。调序会改变订阅，因此仅提取连续的共同步骤：先排队现有值变更，然后迁移字段、通知声明层、迁移订阅，最后迁移 UI 标识。数组脏索引与树脏位置的计算仍分别执行。该实验对同一参数执行同一有序基本操作，返回同一组移动路径；这个局部控制流等价性论证不涵盖整个库。5 文件、72 项回归通过。此候选的完整补丁附在下方，未在主工作区落地。

复跑时把附录中的 diff 保存为一个补丁文件，在另一个解包后的临时基线运行 `git apply --unidiff-zero /path/to/migration.patch`。用上面的安装依赖运行以下回归。

```sh
node_modules/.bin/vitest run \
  tests/qa/retest/core/structure.test.ts \
  tests/qa/retest/core/retest4-structure.test.ts \
  tests/qa/retest/flow/retest5-journal.test.ts \
  tests/qa/retest3/model-based.test.ts \
  tests/qa/retest4/model-based-fresh.test.ts
```

## 范围

构建与哈希相等针对冻结提交的 0.8.0 双包。Playwright 行记录用例发现结果。这两次裁剪给出了具体失败反例，未建立任意重写无法减半的下界，也未对第三方回调、所有并发交错及全部 API 使用方式作全称证明。当前候选的集成测试与发版结论由同目录的评审报告记录。

<details>
<summary>临时迁移重构的统一补丁</summary>

```diff
--- a/packages/core/src/structure/arrays.ts
+++ b/packages/core/src/structure/arrays.ts
@@ -11 +11 @@
-import { movedFieldPaths, priorRowPath, reindexById, type RowTransition } from './migrate'
+import { migrateFields, priorRowPath, type RowTransition } from './migrate'
@@ -220,8 +220 @@
-    const [oldIds, newIds] = transition()
-    // Queue row-relative value edits while their readers still use the pre-move paths.
-    if (scheduler.valueCommit) scheduler.enqueueFromDirty()
-    const reindexed = reindexById(store.fields, oldIds, newIds)
-    const moved = movedFieldPaths(reindexed)
-    store.onReindex?.(reindexed, oldIds, newIds)
-    scheduler.reindexRows(oldIds, newIds)
-    store.onReindexIds?.(oldIds, newIds)
+    const moved = migrateFields(store, scheduler, transition)
--- a/packages/core/src/structure/trees.ts
+++ b/packages/core/src/structure/trees.ts
@@ -7 +7 @@
-import { movedFieldPaths, priorRowPath, reindexById, type RowTransition } from './migrate'
+import { migrateFields, priorRowPath, type RowTransition } from './migrate'
@@ -158,7 +158 @@
-    const [oldIds, newIds] = transition()
-    if (scheduler.valueCommit) scheduler.enqueueFromDirty()
-    const reindexed = reindexById(store.fields, oldIds, newIds)
-    const moved = movedFieldPaths(reindexed)
-    store.onReindex?.(reindexed, oldIds, newIds)
-    scheduler.reindexRows(oldIds, newIds)
-    store.onReindexIds?.(oldIds, newIds)
+    const moved = migrateFields(store, scheduler, transition)
--- a/packages/core/src/structure/migrate.ts
+++ b/packages/core/src/structure/migrate.ts
@@ -0,0 +1,2 @@
+import type { FieldStore } from '../state/field-store'
+import type { Scheduler } from '../effects/scheduler'
@@ -40,3 +42,6 @@
-/** Exact paths whose field state moved with a model or was dropped. */
-export function movedFieldPaths(index: Reindexed): Set<string> {
-  const paths = new Set(index.dropped.map((model) => model.path))
+/** Preserve row-bound state and subscriptions before committing the new value tree. */
+export function migrateFields(store: FieldStore, scheduler: Scheduler, transition: RowTransition): Set<string> {
+  const [oldIds, newIds] = transition()
+  if (scheduler.valueCommit) scheduler.enqueueFromDirty()
+  const index = reindexKeyed(store.fields, (model) => model.path, oldIds, newIds)
+  const moved = new Set(index.dropped.map((model) => model.path))
@@ -44,2 +49,2 @@
-    paths.add(from)
-    paths.add(model.path)
+    moved.add(from)
+    moved.add(model.path)
@@ -47,5 +52,4 @@
-  return paths
-}
-
-export function reindexById(fields: Map<string, FieldModel>, oldIds: ReadonlyMap<string, string>, newIds: ReadonlyMap<string, string>): Reindexed {
-  return reindexKeyed(fields, (model) => model.path, oldIds, newIds)
+  store.onReindex?.(index, oldIds, newIds)
+  scheduler.reindexRows(oldIds, newIds)
+  store.onReindexIds?.(oldIds, newIds)
+  return moved
@@ -55 +59 @@
- * {@link reindexById} for any map of path-carrying models whose key is derived from the path (`keyOf`): named UI
+ * Reindex any map of path-carrying models whose key is derived from the path (`keyOf`): named UI
```

</details>
