# Cordis 快速验证（Spike）

## 目标

验证 Bun 能直接加载 `cordis@3.18.1`，根 `Context` 能接管现有 `Hippodamia` 实例而不改调用方，且 `bun test` 能证明一个房间 fork 卸载后，其定时器、监听和局部服务被回收，而另一个房间不受影响。

生产代码只做[架构分析](./cordis-architecture.md) §6 阶段 1 的第一小步；房间 fork **只存在于测试**，不替换真实房间。

## 最小改动（4 个文件，含锁文件）

| 文件 | 改动 |
| --- | --- |
| `package.json` | 在运行时 `dependencies` 加 `"cordis": "3.18.1"`，不加 `^`，不改任何脚本或其他直接依赖。 |
| `bun.lockb` | 用 Bun 更新现有锁文件，只保留为引入 Cordis 所需的变化，不迁移到 `bun.lock`。 |
| `src/hippodamia.ts` | 在不启动 app 的模块内创建并导出 `rootCtx`，将 `Hippodamia` 单例槽迁到根 ctx。保留构造器、旧 getter 读取方式、logger/bot/i18n 对象及构造顺序。 |
| `tests/cordis.test.ts`（新增） | 用新建的 `Context` 和同一个可复用插件创建两个假房间，验证局部服务、真实 interval 与监听的卸载；不导入 `app.ts`，不接触 DB 或 QQ。 |

`src/hippodamia.ts` 只改实例存取，把下列三处接到原代码上：

```ts
import { Context } from 'cordis'

export const rootCtx = new Context()
declare module 'cordis' {
    interface Context { hippodamia?: Hippodamia }
}

// Hippodamia 类内，替换 static instance 字段。保留公开类型和初始化前的旧行为。
static get instance(): Hippodamia {
    return rootCtx.get('hippodamia')!
}

// constructor() 最前面：
const existing = rootCtx.get('hippodamia')
if (existing) return existing
// 中间仍是原来的 settings → logger → bot → i18n 初始化代码。
// constructor() 最后，替换 Hippodamia.instance = this：
rootCtx.set('hippodamia', this)
```

根 ctx 仅登记原来的组合实例，不把原 `BaseLogger` 单独迁移为 `ctx.logger`。`src/app.ts` 不改：仍先初始化 settings，再 `new Hippodamia()`，后续命令注册、脚本装载、适配器和 HTTP 启动顺序不变；`tests/random_events.ts` 也能绕过 app 直接按旧顺序构造。不要修改 `RoomService.ts` 的索引和冷却、`race.ts` 的指令/计时器/渲染、任何其他路由、`RandomEventComponent` / `RandomEventManager`、`config/scripts/**`、DB、settings、Bot/core 的事件和类型。本次不加 `send`、内容服务、玩法/内容包、热重载或退出钩子。

## 依赖与 v3 注意事项

- **首选 `cordis@3.18.1`**。已在临时空目录用 Windows Bun 1.4.2 验证安装后可直接 `import { Context } from 'cordis'`，不需 CLI、适配层或 v4。该包已依赖同版本 `@cordisjs/core`，不要两个都声明。如果只有外层包入口失败，先在另一个空目录运行 `bun add --exact @cordisjs/core@3.18.1`，再运行 `bun -e 'import { Context } from "@cordisjs/core"; console.log(typeof new Context().isolate)'`；只有 core 可用且同一组测试通过才考虑替代，同时替换 import 和模块扩充名。`amesu` 安装失败不是切换 Cordis 包名的理由。
- **局部服务不会因 `ctx.plugin()` 自动隔离**。§3/§7.5 是期望的房间边界；v3 实测需对每个房间分别 `root.isolate('race')`，再在插件的 `apply` 中 `ctx.set('race', state)`。只隔离 `race` 这一个键；插件用 `reusable: true`，让每次 `apply` 属于各自的 fork，而不是共享 MainScope。`root.emit` 故意用共享总线验证监听回收，不证明事件按房间投递。
- **不要覆盖 Cordis 自带的 `logger`**。这次只用 `hippodamia` 键，旧读取仍是 `Hippodamia.instance.logger`。

## 验收

先在未改动的基线跑 `bun test`、`bun run test:events`、下方的项目级 `tsc` 与 app 打包，记录已有失败。**全量测试要在一次性工作副本中运行**：`tests/db.test.ts` 会写入已跟踪的 `config/dev.sqlite`，不要对工作区的数据库运行它。实施时先在实现工作区运行前两条命令生成并安装锁定依赖；其余命令在包含实现改动的一次性副本中运行（Git Bash，仓库根目录）：

```bash
bun add --exact --lockfile-only cordis@3.18.1 &&
bun install --frozen-lockfile

# 下列检查在一次性副本运行（已安装相同依赖），不改锁文件。
bun -e 'import { Context } from "cordis"; if (typeof new Context().isolate !== "function") throw Error("Cordis v3 import")' &&
bun test tests/cordis.test.ts &&
bun -e 'import Settings from "./src/managers/ServerSettingsManager"; import { Hippodamia, rootCtx } from "./src/hippodamia"; new Settings(); const h = new Hippodamia(); if (Hippodamia.instance !== h || rootCtx.get("hippodamia") !== h || new Hippodamia() !== h) throw Error("singleton identity")' &&
bun test &&
bun run test:events &&
bunx --no-install tsc --noEmit --strict --skipLibCheck --target ES2022 --module ESNext --moduleResolution Bundler tests/cordis.test.ts

# 项目级检查分别与原分支比较。
bunx --no-install tsc --noEmit --emitDeclarationOnly false --module system
bun build src/app.ts --target=bun --outfile=dist/cordis-spike-smoke.js
```

`bun test` 不运行 `tests/random_events.ts`，所以单跑原有 `test:events`。原 `tsconfig.json` 同时设了 `emitDeclarationOnly` 和 `outFile`，直接 `tsc --noEmit` 会报配置错误；命令行覆盖前者和 `module`，不改项目配置。项目 TS `include` 不覆盖新测试，故单查新测试。完整环境中再用一次性配置（`{"mode":"test","api":{"port":3099},"logging":{"level":"info"}}`，端口需空闲）运行 `bun run src/app.ts spike`（配置文件名 `config/settings.spike.json`），确认命令注册完成、脚本正常装载、HTTP 监听，再停止进程；不连接真实 QQ。

**已知基线阻塞：**本机从公共 registry 安装老锁时，现有 `amesu@2.2.0` tarball 返回 404，导致全新安装和 app 打包受阻，类型检查也会报 `amesu` 缺失及其衍生的隐式 `any`；使用已有 `node_modules` 的临时副本，基线 `bun test` 为 5 通过且 `test:events` 退出 0。若仍遇到同样的安装失败，可用现成依赖副本在 Bun 能解析 `cordis` 后单跑 import、目标测试、实例身份和旧测试，记录完整安装、打包、启动未验；不要换 registry 到不明镜像、替换旧依赖或把既有错误算作 Cordis 回归。

### `tests/cordis.test.ts` 骨架

```ts
import { expect, test } from 'bun:test'
import { Context, type Plugin } from 'cordis'

type RoomState = { ticks: number; pings: number }
declare module 'cordis' {
    interface Events { 'spike/room-ping'(): void }
}

const roomProbe: Plugin.Object<Context, RoomState> = {
    reusable: true,
    apply(ctx, state) {
        ctx.set('race', state)
        ctx.on('spike/room-ping', () => { state.pings++ })
        ctx.effect(() => {
            const timer = setInterval(() => { state.ticks++ }, 5)
            return () => clearInterval(timer)
        })
    },
}

async function waitFor(predicate: () => boolean) {
    const deadline = performance.now() + 1000
    while (!predicate() && performance.now() < deadline) await Bun.sleep(5)
    expect(predicate()).toBe(true)
}

test('dispose only releases its room', async () => {
    const root = new Context()
    const a = { ticks: 0, pings: 0 }, b = { ticks: 0, pings: 0 }
    try {
        const A = root.isolate('race').plugin(roomProbe, a)
        const B = root.isolate('race').plugin(roomProbe, b)
        expect(root.get('race')).toBeUndefined()
        expect(A.ctx.get('race')).toBe(a)
        expect(B.ctx.get('race')).toBe(b)
        await waitFor(() => a.ticks > 0 && b.ticks > 0)
        root.emit('spike/room-ping')
        expect([a.pings, b.pings]).toEqual([1, 1])

        A.dispose()
        const afterA = a.ticks, afterB = b.ticks
        expect(A.ctx.get('race')).toBeUndefined()
        expect(B.ctx.get('race')).toBe(b)
        root.emit('spike/room-ping')
        expect([a.pings, b.pings]).toEqual([1, 2])
        await waitFor(() => b.ticks >= afterB + 2)
        expect(a.ticks).toBe(afterA)
    } finally {
        await root.stop()
    }
})
```

用 B 的真实 tick 当对照，而不是只检查 `clearInterval` 被调用或依赖一次固定 sleep；两次发事件都从仍活着的根 ctx 发。

## 失败与回滚

任一 import / 实例身份 / fork 断言失败、B 被 A 一起卸载、出现新增类型或测试错误，或原入口/命令行为退化，都不合入实现。本机既有安装阻塞单独注明，不能宣称全链路已通过。实现单独一笔 commit；如已合入，用 `git revert <spike-implementation-commit>` 恢复原单例和依赖锁，不回退这两份文档，不需要运行时开关或数据库迁移。

## 下一步

§6 阶段 1 只完成「根 ctx 承载一个旧单例，旧入口仍可用」；其它根服务及各自的生命周期还没迁移。真实房间仍按原逻辑运行：先完成阶段 0 的注销能力和 core 事件修正，以及阶段 2 的命令生命周期，再把这次验证过的 fork/清理手法用到阶段 3 的 `RaceRoom`、房间索引和 `send`。阶段 4–5 的总线、玩法和内容分层未开始。
