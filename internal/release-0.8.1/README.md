# ShikiForm 0.8.1 投产评审

基线为 `main@86549331`。本次交付包含无 React 依赖的表单引擎、支持 React 16.8 至 19 的绑定包，以及双语静态文档和可编辑示例。按客户端表单库验收，覆盖用户输入、异步联动、校验、提交和独立 npm 消费者。浏览器性能的观测限于仓库已有的数据规模、虚拟窗口和渲染次数断言。

## 评审计划与分工

| aboard | 审查对象 | 验收方式 |
|---|---|---|
| QA-87.1 | core 状态写入、异步校验、提交投影 | 构造可控 Promise，穿插规则、字段状态及值变更；检查最终回调、错误与提交值 |
| QA-87.2 | React 生命周期、树节点和高级 Hooks | 切换表单数据、树路径、请求参数和渲染位置；检查回调、缓存与绑定对象 |
| QA-87.3 | 版本、双格式导出和发布重试 | 检查实际 tarball、严格 TypeScript 消费、ESM/CJS 渲染、版本冲突与中断恢复 |
| QA-87.4 | 整体验收 | 隔离安装两个锁文件，运行仓库质量门，安装实际 tarball 并测试四个 React 版本 |
| QA-87.5 | 代码删减 | 固定行数分母，比较裁剪前后的构建、产物哈希与质量门；保留能验证等价的简化 |
| QA-87.6 | 不变量 | 列明输入范围、前提、证明或反例，把有限模型与实际引擎对照 |

并发和状态的问题由两名 GPT-6.2 Astra 子代理检查，发布和打包由一名 GPT-6.2 Sol 子代理检查。主任务负责独立消费者、依赖审计和最终复验。子任务之间交叉复核提交行为。放行条件包括已确认的数据错误或提交挂起均有回归，候选包的公开入口、文档和浏览器流程均可运行。

## 修复与复核

- **提交判定。** 旧版本可能在校验期间将字段改成必填后，仍把空值交给 `onValid`。规则和可编辑状态变化现会使旧判定失效。替换或撤销正在执行的规则会取消该字段的旧请求，仍生效的兄弟字段继续校验。整表替换也会清理旧值对应的服务端错误。[提交回归](../../tests/submit-regressions.test.ts) · [外部错误回归](../../tests/state-api.test.tsx)
- **数组投影。** 混合数字键和字符串键会使旧排序不满足传递性，省略数组元素时可能留下错误的行。新的顺序覆盖了最小复现的全部 720 种声明排列。多路径校验同时点名数组和其中一行时，保留显式选择依赖的原下标，避免将一个对象的字段覆盖到另一行。[投影回归](../../tests/validate-values.test.ts)
- **React 状态。** 同形、同 ID 的树从一个路径切换到另一个路径时，手写缓存会留下旧字段。已移除该缓存，保留节点的 memo 比较。受控表单从外部重置并触发联动时，避免把派生结果作为新的用户编辑回调。[树回归](../../tests/tree-field.test.tsx) · [受控表单回归](../../tests/use-form-on-values-change.test.tsx)
- **业务 Hooks。** 不同查询表的缓存键现按实例区分，重试使用对应查询的分页和筛选参数。复制结果保留自定义类实例。联想输入和懒加载级联对同步抛错与异步拒绝使用一致的错误处理。[查询回归](../../tests/query-table.test.tsx) · [输入回归](../../tests/pro-inputs.test.tsx)
- **消费与发布。** 公开 npm 已使用两包的 0.8.0，本地准备了下一个补丁号 0.8.1，并对齐 React 包对 core 的精确依赖。旧版 React 类型下的组件返回类型已修复。发布演练核对归档入口、声明和完整性，贡献指南覆盖部分发布后的恢复。[类型声明](../../packages/react/src/factory/typed.tsx) · [发布流程](../../CONTRIBUTING.md)
- **文档和开发依赖。** 文档预览与契约检查共用围栏识别和示例 ID，避免 `live` 示例漏编和不同路径的 ID 相撞。修正了文档关于循环引用必定抛错的描述。更新了测试环境 happy-dom、站点构建与 OG 图片依赖，并按新 Nimbus 契约生成自定义 `llms.txt` 的正文。[围栏回归](../../tests/docs-contract.test.ts) · [引擎参考](../../docs-site/src/content/docs/reference/core.mdx)

删减的两个失败候选、差分结果和实验边界见[减半实验](reduction.md)。可执行的有限模型、实现推导、反例和未证范围见[不变量报告](invariants.md)。

## 最终计量

| 范围 | 基线 | 候选 | 净变化 |
|---|---:|---:|---:|
| core 生产 TS/TSX | 10,717 行 | 10,703 行 | −14 |
| React 生产 TS/TSX | 5,525 行 | 5,464 行 | −61 |
| 两包生产源码合计 | 16,242 行 | 16,167 行 | −75（−0.46%） |
| core 归档 | 529,122 B | 529,575 B | +453 B |
| React 归档 | 310,457 B | 308,298 B | −2,159 B |

两个包合计减少 1,706 B。站点 Vite 插件、共享解析、入口配置和 Vitest 导入插件合计另减 120 行。以上计量按物理行或实际归档字节统计。全仓包含新增回归、评审材料和锁文件，行数整体增加。归档差额也含正确性修复与版本元数据。

## 本地验收结果

使用 Node 22.23.4 / npm 10.9.9 验证部署工具链，在隔离目录按根目录与文档站的锁文件分别运行 `npm ci`。最终候选经过 TypeScript、API 引用、库与站点构建、77 份站点文档 lint、166 次打包示例 SSR、5 个 ESM 上下文契约和 CommonJS 消费检查。162 个测试文件中 1,816 项通过，另有 2 项仓库已登记的预期失败。生产静态站预览上的 87 项 Chromium 端到端测试全部通过。为避开本机已有的 4321 服务，验收用独立预览端口 18433。四个独立 React 消费者的本地安装文件与归档逐字节相同，四种旧新版类型均通过 strict NodeNext。

唯一的预期失败 QA-55 在开发和生产模式各一项。控件如果在 render 中调用 `onChange`，被 React 放弃的那次渲染仍可改写表单。业务控件应在交互事件或 effect 中写值。[现有回归](../../tests/qa/edge-api/field-rebinding.test.tsx)

公共 npm 的 audit 对发布运行时依赖和文档站锁文件均报告零项。根目录开发工具链仍报告一个 esbuild 低危告警，涉及 Windows 开发服务器；此版本来自 tsup 的构建依赖。实际托管部署、远端生产流量、Safari 和 Firefox 均在本次验收范围之外。[esbuild 公告](https://github.com/advisories/GHSA-g7r4-m6w7-qqqr)

`npm run release` 仅执行 dry-run。其 SHA-512 与随后打包和独立消费者验证所用的归档一致。候选包在本机保留，发布决定待项目负责人确认。

## 复跑独立消费者

从仓库根目录执行下列命令。每个临时目录仅安装一对 React/ReactDOM 及对应主版本的类型。夹具在原生 Node 中验证 SSR，在真实 Chromium 中挂载控件、点击、读取提交值和卸载。最后以 TypeScript 的严格 NodeNext 配置检查类型，未启用 skipLibCheck。

```sh
set -eu
repo=$PWD
packs=$(mktemp -d)
npm run build:lib
npm pack --workspace @shikiform/core --workspace @shikiform/react --ignore-scripts --pack-destination "$packs"
npm exec -- playwright install chromium
for version in 16.8.0 17.0.2 18.3.1 19.3.1; do
  consumer=$(mktemp -d)
  (
    cd "$consumer"
    npm init -y >/dev/null
    major=${version%%.*}
    npm install --ignore-scripts "$packs"/*.tgz "react@$version" "react-dom@$version" "@types/react@$major" "@types/react-dom@$major"
    cp "$repo/internal/release-0.8.1/consumer.cjs" "$repo/internal/release-0.8.1/consumer.mts" .
    QA_TOOLING="$repo" NODE_ENV=production node consumer.cjs
    "$repo/node_modules/.bin/tsc" --strict --noEmit --module nodenext --target es2022 consumer.mts
  )
done
```
