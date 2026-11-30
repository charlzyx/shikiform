# 0.8.1 不变量与复验

本报告记录候选版必须保留的行为。每节给出前提、命题以及检查方法。有限模型的归纳结论、对当前源码的夹具验证和实现推导分别注明。

## 1. 标志、提交投影与嵌套事务

**前提。** 路径已规范化，取值树无环，写入走引擎 API。标志逐路径解析。局部值来自最高优先级的已设置层，顺序为 effect、JSX、声明或模板。写入 `undefined` 释放 effect 层。

**命题。** 设 `prefix(p)` 是根到 `p` 的路径序列。对 visible、disabled、readOnly，有效值是最接近 `p` 的已设置值，缺省分别是 true、false、false。对 omit，有效值等于 `prefix(p)` 上存在局部值为 true。验证条件是 `visible && !disabled && !readOnly`。

**推导。** [flags.ts](../../packages/core/src/state/flags.ts) 的前三个标志从根遍历到字段，只有明确布尔值替换累积值。omit 在遇到第一个 true 时返回。由路径长度归纳，追加未设置节点保持前三者原值，追加显式布尔值替换前三者，追加 omit:false 保持前缀是否存在 true。

**反例。** 组的 disabled:true 加子字段 disabled:false 允许子字段验证。把 omit 做同样合并会改变提交。组的 omit:true 加子字段 omit:false 仍从提交值删除整组。可见性单独关闭不会跳过提交。

**投影。** [submit-values.ts](../../packages/core/src/engine/submit-values.ts) 在根 omit:true 时返回 `{}`。其他情况下，复制所选根，再删除其内部 own omit:true 的路径。删除一个前缀即删除其所有后代，因而子字段的局部值无法复活被删除的组。对索引顺序有效的数组，先删深层再从右往左移除同层元素，较小的原坐标保持有效。显式 `validate('group.child')` 以该路径本身为投影根，保留它本身，仍去掉内部遗漏后代。多路径验证允许明确选中的子路径覆盖投影中的对应位置。

**事务命题。** 回调同步执行且提交阶段无异常时，独立标量写和反应层标志的可观察结果等于完整快照栈。进入内层复制可见工作状态，成功退出将内层结果交给父层，抛错恢复进入内层之前的父值，最外层成功退出才发布到已提交状态。稿本上的 `$value` 和 `getValue` 可读取工作值。`getSubmitValues()` 投影已提交值。在开发模式下，同一执行段写后读同一标志触发使用错误。

**机械归纳。** [check-invariants.mjs](check-invariants.mjs) 对两种状态表示逐一比较。参考模型保存完整快照栈。日志模型保存已提交元组和每层的最后写入补丁。元组由根 omit、子 omit、一个二值标量组成。标志域为 unset、false、true。补丁另有「未写」元素，能区分不写与显式释放。关系 `project(journal) = snapshots` 对每一层依次覆盖父状态。初值用空栈。可执行检查遍历最大两层的 42,354 个状态及 424,242 条合法转移，逐步检查 `project(stepJournal(s,a)) = stepSnapshots(project(s),a)`。因此从任何允许的初值出发，任意长度且至多两层的合法操作序列保持该关系。内层提交所用的恒等式是 `(base ⊕ parent) ⊕ child = base ⊕ (parent ⊕ child)`，其中 `⊕` 只覆盖已写坐标。

**源码对照。** 脚本从当前 core 源码在内存构建并运行 1,296 条真实引擎轨迹。子字段声明 omit:true，用来区分显式 false 与释放 effect。覆盖根的三种状态、提交与回滚的四种组合、跨层即时读值和已提交投影；额外验证开发模式的标志读回诊断确实回滚。真实引擎的回滚保存和恢复 `writes`、`working`，提交由最外层的 `FormEngine.batch` 交给 scheduler。 [write-buffer.ts](../../packages/core/src/effects/write-buffer.ts) · [form-engine.ts](../../packages/core/src/engine/form-engine.ts) · [scheduler.ts](../../packages/core/src/effects/scheduler.ts)

**排序反例与修复。** 旧的 omit 比较器按数值倒序比较两个索引，其他组合按字典序。这样得到 `1 < 1a < 2 < 1`，无法推出数组删除以原坐标从右往左进行。下例在旧比较器上将 `'1'` 留为 `['B']`，正确结果为 `['C']`。候选版将每段对照 `(类别, 组内位置)` 排序，索引在前且从大到小，普通键按字典序。按首个不同段比较，公共前缀耗尽时后代在前。此为全序，同一数组中大坐标的操作在小坐标之前，删去大坐标后小坐标保持原位。公共 `getSubmitValues()` 对六个声明的 720 种排列执行回归。 [validate-values.test.ts](../../tests/validate-values.test.ts)

```js
import { createForm } from '@shikiform/core'

const paths = ['1.0', '1a.0', '2.0', '2.1', '1.1', '1a.1']
const form = createForm({
  initialValues: { '1': ['A', 'B', 'C'], '2': ['D', 'E', 'F'], '1a': ['G', 'H', 'I'] },
  fields: Object.fromEntries(paths.map((path) => [path, { omit: true }])),
})
console.log(form.getSubmitValues())
```

**重叠选择。** 旧的多路径校验先压缩父数组，再按原坐标写入点名的后代。对 `[1, 2, 3]` 省略 `rows.1` 后选择 `['rows', 'rows.2']` 曾返回 `{ rows: [1, 3, 3] }`。选择字段时还会将一行的值写到另一行。候选版在每条点名路径经过的数组保留原坐标，省略索引留洞。按路径长度归纳，路径上的每个祖先数组都维持原索引，故写入后代时仍命中原行。只选父数组时保持压缩，只选后代时保持原有的坐标与填充规则。显式选中的省略路径仍可取回。回归包含输入顺序变化、内外数组同时留洞，以及同一结果中另一分支继续压缩。 [validate-values.test.ts](../../tests/validate-values.test.ts)

**边界。** 穷举证明属于上述有限抽象，源码对照属于夹具轨迹。异步回调、计算所有权、副作用、引用型值、通知重入和提交阶段抛错不在这个证明内。结构投影和树移动有单独回归。 [validation-contracts.test.ts](../../tests/qa/validation-submit/validation-contracts.test.ts) · [model-based-final.test.ts](../../tests/qa/retest5/model-based-final.test.ts)

## 2. 校验代际与提交

**前提。** 写值经引擎完成，校验以一次传入的取值快照建立上下文。字段可能随结构移动，因此字段对象和当前位置分别追踪。调用方可以忽略 AbortSignal，平台仍能停止等待其结果。

**字段安全性质。** 令一次字段尝试的身份为 `(field, seq, controller)`。异步结果写入该字段的必要条件为 `store.get(field.path) === field && field.asyncSeq === seq && !controller.signal.aborted`。当前 gate 关闭时普通错误写入空数组，警告不发布。字段移走但身份仍存活时，发布使用当前路径。

**推导与对照。** `validateOne` 先取消旧控制器，再递增字段序号。返回的 continuation 先检查未取消及字段身份，应用错误前再次检查。把两次待决 Promise 都绑定到同一字段，让第二次先写入 `new verdict`，第一次稍后给出 `stale verdict`，脚本验证最终只有新结果。移除字段或关闭 gate 时，引擎丢弃相应尝试。仅按同一个 path 文本接收结果会让新占该位置的模型收到旧模型错误。 [validator.ts](../../packages/core/src/validation/validator.ts) · [async-attempt.ts](../../packages/core/src/validation/async-attempt.ts) · [inactive.ts](../../packages/core/src/validation/inactive.ts)

**提交安全性质。** 在 `submitVerdict` 调用成功分支时，signal 未取消，结果代际等于当前全局代际，结果快照与当前值相等，validationVersion 与 resetVersion 相等，且 enumPolicy:error 时 enumVersion 相等。检查与 `finish` 之间没有 `await`。提交者随即按当前 omit 投影取值。正常情况下，若验证期间重置、编辑、换规则或变更错误模式的可用枚举，旧结果无法通过所有条件。用不同的新值和从不正常结束的旧校验，以及通知回调同步启动下一轮 validate 的夹具验证。 [submit-regressions.test.ts](../../tests/submit-regressions.test.ts)

**边界。** 全局代际和字段代际承担不同职责。局部校验被另一范围抢占时，旧字段尝试仍可能是该字段的当前尝试。聚合层会接管覆盖所需范围的新结果或重试，不能用全局序号代替字段身份。上述安全性质也不保证永远变化的数据最终提交成功，或用户绕过引擎原地修改外部实例时会产生新版本。 [scope.ts](../../packages/core/src/validation/scope.ts) · [retest12-validation.test.ts](../../tests/qa/retest/flow/retest12-validation.test.ts)

## 3. 结构订阅、消息缓存与树节点

**前提。** 结构变更通过引擎，路径稳定且由当前 scope 解析。只讨论由订阅或父组件传参触发的更新，React 仍可因上下文或自身状态重新渲染。

**命题。** 对一个打开的结构订阅，快照是该路径的结构版本。该版本变化即是结构订阅者重新求值的输入。消息快照只读取绑定的本路径 errors / warnings。两组消息深度相等时复用前一包装对象，任一变化时才换新，未订阅时使用固定空对象。因此共享数组与树的消息钩子只要保持路径、消息和空态约定，就保留这一快照契约。子字段错误与容器错误仍然是不同的观测。 [notifier.ts](../../packages/core/src/state/notifier.ts) · [use-structure.ts](../../packages/react/src/hooks/use-structure.ts)

**最小反例。** 两棵树各有一个 ID 为 `shared`、位置 `[0]` 的节点，复用同一个 render callback。父组件切换树地址，键和位置相同但绝对绑定路径改变。若 memo 比较只保留键、位置和子树形状，就会继续使用旧路径。候选版比较当前路径、树根路径、子键配置和渲染函数。测试分别锁定重绑定和移动未受影响节点时的渲染隔离。 [fields.tsx](../../packages/react/src/components/fields.tsx) · [tree-field.test.tsx](../../tests/tree-field.test.tsx)

**边界。** 描述的是快照身份和 memo 参数充分条件。订阅合并的实现推导不能代替实际版本的 React 挂载、SSR 或 hydration。旧 React fallback 有自己的同步调度前提，SSR 使用显式且一致的 Form ID。

## 4. 包、格式与发布可重试性

**前提。** 消费者从真实 tarball 安装，在同一解析上下文使用同一物理副本与同一模块格式。两个包同步使用新版本，React 对 Core 是同版本精确依赖。

**命题与检查。** 每种格式内，Core 的主入口与 internal 以及 React 对 Core 的再导出共享同一个实现。React 的主入口与 internal 共享 React context。公开类型分别由 import 和 require 所选的 `.d.ts` 与 `.d.cts` 提供。构建采用共享 chunk，React 把外部 Core 包留给消费者解析。隔离 tarball 检查以 `.mts`、`.cts` 严格类型检查，直接运行 CommonJS SSR 和 ESM 示例，并核查两种格式的依赖隔离。删除其中一种产物、忘记归档，或将 Core 实现重复打入 React，均会违背可复验契约。 [check-docs-package.mjs](../../scripts/check-docs-package.mjs) · [package-context.tsx](../../scripts/fixtures/package-context.tsx)

**最小反例。** 同一进程中从 ESM 入口载入 `Form`、从 CommonJS 入口载入 `Field`。两次加载命中各自的 React Context，字段找不到该表单。两个 Core 的 `EnumSource` 构造器也不同。普通 form 对象可以在部分混合场景通过 `engineOf` 的结构检查，无法推出跨格式组件或类互通。 [CONTRIBUTING.md](../../CONTRIBUTING.md)

**重试性质。** 以已验收 tarball 的 SHA-512 为目标。先核验 Core，再核验 React。同版本已存在且哈希一致可以跳过；公共 registry 明确返回 E404 才继续该包；哈希冲突或其它读错误则停止。每次尝试使用相同 tarball，Core 核验成功后才推进 React，因此部分成功不会令依赖指向未核验的 Core 产物。用只读本地 registry 模拟覆盖部分完成、全部完成、哈希冲突、503。真实凭据、registry 写入及线上可见性延迟没有在该模拟中验证。0.8.0 已发布，候选版本选择核验时两个 0.8.1 查询均为 E404。发布前还需查询实际状态。 [release.mjs](../../scripts/release.mjs) · [preflight.test.ts](../../tests/qa/release/preflight.test.ts)

## 复验

在仓库根执行，依赖用仓库的 lockfile 安装。

```bash
npm ci
node internal/release-0.8.1/check-invariants.mjs
NODE_ENV=production node internal/release-0.8.1/check-invariants.mjs
npm test -- tests/validate-values.test.ts
npm run check:docs
npm run release
```

归纳状态数和转移数判断模型枚举是否完整。源码测试以断言验证夹具结果。打包检查负责独立消费者和发布态入口。删减代码时，这三种证据分别回答模型有无遗漏、有限产品轨迹是否一致、交付包能否被消费者正常加载。
