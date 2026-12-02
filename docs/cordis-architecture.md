# 引入 Cordis 与插件化改造分析

> 目标：把 hippodamia-server 从「单例 + import 直连」改成「上下文 + 服务 + 可卸载作用域」，
> 并回答三个问题：房间如何进上下文、随机事件组件如何变成一个 Cordis 单元、玩法与内容谁该是插件。

---

## 0. 结论先行

| 问题 | 结论 |
|---|---|
| Race House（房间） | **房间 = 一个 Cordis 作用域（scope）**，通过 `ctx.plugin(RaceRoom, opts)` 创建，`scope.dispose()` 即结束。Race / Horse / Buff 不进上下文，是房间作用域持有的**纯数据**。 |
| 随机事件组件 | 拆成三件：`content` **服务**（注册表）、`mode-random-event` **玩法插件**（概率与选卡，替换 `RandomEventComponent`）、`pack-*` **内容包插件**（脚本装载）。`race.components[]` 由**房间 ctx 本身**取代。 |
| 玩法 vs 内容 | **玩法 = 插件（scope）；卡包 = 插件（scope）；单张卡 = 数据（不是 scope）**。判据见 §5。 |

一句话模型：**有生命周期的东西进 ctx（服务 or 作用域），没有生命周期的值不进 ctx。**

---

## 1. 现状：散落在代码里的硬耦合

| # | 耦合点 | 位置 | 为什么挡路 |
|---|---|---|---|
| 1 | 全局单例 | `src/hippodamia.ts:14`、`GroupSettingsManager.ts:13`、`ServerSettingsManager.ts:37`、`RandomEventManager.ts:15` | 无法替换、无法隔离测试、加载顺序靠 import 顺序 |
| 2 | 模块级单例 | `src/bot/services/RoomService.ts:74` | 同上，且不被任何容器持有 |
| 3 | 玩法选择靠 switch | `src/bot/routes/games/race.ts:63-73` | 加一个玩法要改路由文件 |
| 4 | 组件挂载靠手工 push | `race.ts:69` `race.components.push(new RandomEventComponent(...))` | 组件的生命周期跟着 race 对象裸奔，没有任何回收机制 |
| 5 | 房间定时器写在命令处理函数里 | `race.ts:151` `setInterval` | 只在正常结束路径上 `clearInterval`；异常/重进房间会泄漏，且房间逻辑和指令逻辑缠在一起 |
| 6 | 脚本靠 `vm` + `require` 拿单例 | `RandomEventManager.ts:64-88` | 卡脚本只能 `require("../../../src/...")` 反向依赖宿主，且脚本是**完全受信的**（能 require 任意 src 模块） |
| 7 | 命令注册无注销能力 | `app.ts:144-196`，`@hippodamia/bot` 的 `Bot.cmd` 只增不减 | 任何「插件卸载/热重载」都会残留命令 → **插件化最大漏点**，必须先补 |
| 8 | 发消息只能靠命令上下文的 `ctx.reply` 闭包 | `Context.reply` 是唯一出口 | 房间要独立于命令运行、自己按间隔推送，缺一个 `send(target, text)` 服务 |

顺带两个 core 侧必须先修的 bug（插件化后会被放大，因为事件总线换成了 ctx）：

- `@hippodamia/core/src/Race.ts:36`：`onRaceRoundStart` 里发的是 `"round.start"` 的位置发了 `"round.end"`，`round.start` 永不触发。
- `@hippodamia/core/src/Track.ts:34`：`track.round.end` 发在 `horses` 循环**内部**，N 匹马发 N 次；`track.round.start` 从未发出。

---

## 2. Cordis 的原语 → 本项目的映射

采用 **cordis v3.18.1**（koishi 在用的稳定版；v4 还是 `4.0.0-rc.x`，API 有变，不建议现在跟）。

| Cordis 原语 | 语义 | 本项目对应物 |
|---|---|---|
| `ctx.set(name, value)` / `ctx.plugin(ServiceClass)` | 服务：挂在上下文上、子作用域可见、随作用域卸载 | bot、i18n、db、settings、rooms、content、updater、render |
| `ctx.plugin(plugin, config)` → `ForkScope` | 插件实例：有独立生命周期、配置、依赖、可 `dispose`/`update` | 房间、玩法、内容包 |
| `inject: ['race']` | 依赖未就绪就不加载，就绪后自动加载，消失后自动卸载 | 玩法插件只在房间里加载 |
| `ctx.on / ctx.emit` | 事件：注册随作用域回收 | 取代 `race.components[]` |
| `ctx.effect(cb)` | 返回 dispose，绑定作用域 | 定时器、文件监听、命令注册、内容注册 |
| `scope.update(config)` / `restart()` | 配置热重载 | 终于能给 `reload random_events` 写上实现 |

`ctx` 本身只做三件事：**它是服务容器、它是事件总线、它是生命周期边界**。不要把它当 IoC 万能胶到处塞。

---

## 3. Q1：Race House 等基本单元如何进入 Cordis 上下文

### 3.1 先分档，别一刀切

| 单元 | 性质 | 归属 | 理由 |
|---|---|---|---|
| `Room`（一个频道一个赛场） | **有生命周期的实例** | 一个 `ForkScope` | 开局创建、结束销毁，还要带定时器和监听 |
| `Race` / `Horse` / `Track` / `Segment` / `Buff` | **值对象** | 房间作用域里的普通字段 | 每回合都在变，无独立配置、无依赖、无卸载语义。套 ctx 只是噪音 |
| `RoomService`（按 channelId 找房间 + 冷却） | 跨房间共享的**服务** | 根 ctx | 生命周期 = 进程 |
| `Bot` / `i18n` / `db` / `GroupSettings` | 跨切面**服务** | 根 ctx | 同上 |

一句话：**房间不是服务，房间是一个作用域；服务只存放「跨房间共享的索引与策略」。**

### 3.2 三个可选方案

| 方案 | 做法 | 代价 | 结论 |
|---|---|---|---|
| A | `RoomService` 只把 `Room` 存进 Map（现状 + 服务化） | 最小改动，但 interval / 监听 / 组件仍然裸奔，没解决 §1 的 #4 #5 | 只能当第 1 步 |
| **B（推荐）** | `RoomService` 管索引与冷却；每个房间 `ctx.plugin(RaceRoom, opts)` 拿到自己的 scope；`Race` 作为该 scope 的**局部服务** `ctx.set('race', race)` | 每房间 1 个 ctx + 1 个 ForkScope（几十字节级别，可忽略） | 房间的结束 = `scope.dispose()`，一切自动回收 |
| C | 用 `ctx.isolate()` 给每个房间隔离一整套服务副本 | 过度设计：房间不需要独立 bot/db | 否 |

### 3.3 推荐形态（示意代码）

```ts
// src/cordis/services/rooms.ts
export class RoomsService extends Service {
  static inject = ['bot', 'settings', 'content'] // 依赖由 cordis 保证，不用手写 new
  static provide = ['rooms']
  private scopes = new Map<string, ForkScope>()
  private cooldown = new Map<string, number>()

  get(channelId: string) { return this.scopes.get(channelId) }

  create(opts: RoomOptions) {
    if (this.scopes.has(opts.channelId)) throw new Error('existing room')
    if (Date.now() < (this.cooldown.get(opts.channelId) ?? 0)) throw new Error('cd limit')
    const scope = this.ctx.plugin(RaceRoom, opts)   // ★ 房间就是一个插件实例
    this.scopes.set(opts.channelId, scope)
    scope.ctx.on('room.end', () => {                 // 房间自己宣告结束
      this.scopes.delete(opts.channelId)
      this.cooldown.set(opts.channelId, Date.now() + this.settings.cd(opts.channelId))
      scope.dispose()
    })
    return scope
  }
}
```

```ts
// src/cordis/plugins/race-room.ts
export const RaceRoom: Plugin.Object<Context, RoomOptions> = {
  name: 'race-room',
  inject: ['bot', 'send', 'settings', 'content'],
  apply(ctx, opts) {
    const race = new Race(opts.config)
    const joiners = new Map<string, { id: string }>()   // 加入阶段的玩家

    // ★ 关键：race.components[] 由房间 ctx 取代，事件直接进 cordis 总线
    race.components.push(ctx as any as HipComponent)

    // ★ race 是本房间的局部服务，子插件 inject: ['race'] 即可只在房间里加载
    ctx.set('race', race)
    ctx.set('room', { channelId: opts.channelId, race })

    // 定时推进：随 scope 一起回收，异常路径也不会漏
    ctx.effect(() => {
      const t = setInterval(() => tick(), opts.config.interval * 1000)
      return () => clearInterval(t)
    })

    const tick = () => {
      try { race.next() } catch (e) { ctx.emit('room.error', e); return ctx.emit('room.end') }
      ctx.send(opts.channelId, ctx.render.race(race))    // 不再借用命令上下文的 reply
      if (race.ended) ctx.emit('room.end')
    }

    ctx.emit('room.start', race)
  },
}
```

### 3.4 语义上拿到什么

1. **卸载即清理**：`scope.dispose()` 会带着 interval、`ctx.on` 监听、`ctx.effect` 内容注册、局部服务一起消失。现状 `RoomService.removeRoom` 只删数组元素。
2. **房间内的玩法可依赖房间**：`inject: ['race']` 让玩法插件「有房间才存在」，不需要 `if (!race) return`。
3. **进程退出/重载干净**：`ctx.plugin` 返回的 scope 可枚举，能统一 `dispose`，Bun `--hot` 下不留僵尸定时器。
4. **测试可隔离**：`new Context()` + 假 adapter 就能跑一场完整比赛，不必启动整个 app。

### 3.5 房间作用域里该放什么、不该放什么

放：`race`（局部服务）、房间级玩法插件、房间级监听、渲染上下文、房间的计时器。
不放：`bot`、`db`、`settings`、`content` 注册表（这些是根服务的引用，不要去 `ctx.set` 副本）。
**不要把 Horse 挂到 ctx 上**——`Horse` 每回合都在新建/变化，是值对象。

---

## 4. Q2：`RandomEventComponent` 如何改造为一个 Cordis 单元

### 4.1 现在这个组件混了三件职责

`src/components/random-events/RandomEventComponent.ts`：

1. **订阅**：`on('horse.round.start', ...)` —— 属于「玩法」
2. **策略**：`if (Math.random() < 0.5)` + `manager.getRandom()` —— 属于「玩法配置」
3. **取内容**：`IContentManager` —— 属于「内容注册表」

`RandomEventManager` 又多担了一件：**脚本装载器**（`vm` 读文件、执行、`register`）。

一分四：

```
content 服务      ← 注册表（原 RandomEventManager 的 Map 部分）
mode-random-event ← 玩法插件（原 RandomEventComponent 全部 + 概率配置）
pack-* 插件       ← 内容包（一个 .js 文件 = 一个包，装载卡进 content）
script-loader     ← 装载器插件（替代 vm 那套，负责 import 文件 + 热重载）
```

### 4.2 `content` 服务（唯一的注册入口）

```ts
export class ContentService<T extends IContent> extends Service {
  static provide = ['content']
  private items = new Map<string, T>()

  register(item: T) {                        // ★ 返回 dispose，注册权随注册者回收
    this.items.set(item.name, item)
    return () => this.items.delete(item.name)
  }
  get(name: string) { return this.items.get(name) }
  all() { return [...this.items.values()] }
  random(filter: (c: T) => boolean = () => true) {
    const pool = this.all().filter(filter)
    return pool[Math.floor(Math.random() * pool.length)]
  }
}
```

`register` 返回 dispose 是整个设计的关键点：**谁注册、谁负责注销**，内容包一卸载，卡就从池子里消失，不需要任何人手动清理 Map。

### 4.3 玩法插件（1:1 替换 `RandomEventComponent`）

```ts
export interface RandomEventModeConfig {
  chance: number          // 原代码里硬编码的 0.5
  exclude?: string[]      // 已存在于 GameModeSetting
  minPlayers?: number
}

export const RandomEventMode: Plugin.Object<Context, RandomEventModeConfig> = {
  name: 'mode-random-event',
  inject: ['content', 'race'],                  // 只在房间作用域内加载
  apply(ctx, config) {
    ctx.on('horse.round.start', (race, horse) => {
      if (Math.random() >= config.chance) return
      const card = ctx.content.random(c => !config.exclude?.includes(c.name))
      if (!card) return
      card.handler(race, horse)
      ctx.emit('content.fired', { card, race, horse })   // 成就/统计/掉落 从这里挂进来
    })
  },
}
```

对比现状的收益：

| 现状 | 改造后 |
|---|---|
| 概率写死在组件里 | `GroupSetting.game.random.chance` 直接是插件 config，`scope.update()` 即可热改 |
| 每场比赛 `new RandomEventComponent(manager)` 手工 push | `ctx.plugin(RandomEventMode, modeConfig)`，玩法由 mode 配置决定 |
| 卸载无法做 | `scope.dispose()` 移除监听 |
| 事件名必须是 `HipEmitterTypes` 里写死的 | 玩法还能监听 cordis 自有事件（`room.end`、`content.fired`） |

### 4.4 `race.components[]` 怎么办（core 侧最小改动）

`HipComponent` 的实际用法只有一处：`x.emit(name, ...args)`（`Horse.ts:112,145` / `Race.ts:36,40` / `Track.ts:34`）。而 cordis 的 `Context` 恰好有 `emit/on/off/once`。

**最小改动**：把 core 的类型从「必须是 EventEmitter」放宽到「只要有个 emit」：

```ts
// @hippodamia/core/src/HipComponent.ts
export interface HipEmitter {
  name?: string
  emit(event: keyof HipEmitterTypes | string, ...args: any[]): void
}
// Race.components: HipEmitter[]
```

然后 `race.components.push(roomCtx)`，**一行桥接，不引入适配层**。反过来（保留 components 再写一个转发组件）要多一层对象且生命周期仍然挂在 race 上，不值得。

顺序建议：先修 §1 的两个事件 bug，再换总线，否则玩法插件监听 `round.start` 会永远收不到。

### 4.5 装载器：从 `vm` 到插件模块

现状卡脚本靠 `vm.createContext({ RandomEventManager, HorseUtils, HorseStatus })` + 文件里 `require("../../../src/...")`。插件化后这个反向依赖**直接消失**：脚本拿到的是 `ctx`。

```js
// config/scripts/random_events/wohoo.js  改造后
export const name = 'pack-wohoo'
export const inject = ['content']

export function apply(ctx) {
  for (const card of cards) ctx.effect(() => ctx.content.register(card))
}
export const cards = [normal_woohoo_power, gold_woohoo_power, /* ... */]
```

装载器（替代 `loadRandomEvents`）：

```ts
export const ScriptLoader: Plugin.Object<Context, { dir: string }> = {
  name: 'script-loader',
  inject: ['content'],
  apply(ctx, { dir }) {
    const packs = new Map<string, ForkScope>()
    const load = async (file: string) => {
      const mod = await import(pathToFileURL(file).href + `?t=${Date.now()}`)
      packs.set(file, ctx.plugin(mod, mod.config))
    }
    ctx.effect(() => {
      for (const file of getFilesRecursively(dir).filter(f => f.endsWith('.js'))) load(file)
      const w = fs.watch(dir, { recursive: true }, (_, f) => {
        const file = path.join(dir, f)
        packs.get(file)?.dispose()          // ★ 只重载这一个包
        packs.delete(file)
        load(file)
      })
      return () => w.close()
    })
  },
}
```

`reload random_events` 那个空命令（`app.ts:167`）到这里才第一次真的有实现：`packs.get(file).restart()`。

**代价要认**：`import` 取代 `vm` 后，官方脚本从「沙箱里能 require src」变成「普通 ES 模块」，需要 `bun --hot` 之外自己做缓存失效（上面用 `?t=`），并且**服务端脚本就拥有了完整进程权限**——比现在还大。这是放弃沙箱换热重载的自觉取舍，不是顺手优化。

---

## 5. Q3：玩法是插件，还是把玩法里的卡/内容单元做成 Cordis 元素？

### 5.1 判据（用这四个问题过一遍任何候选单元）

1. **它有独立的生命周期吗？**（会启动/结束/被换掉）
2. **它需要等待别的服务就绪吗？**（`inject` 有实际意义吗）
3. **它需要独立配置并热更新吗？**
4. **它需要被单独卸载/重载吗？**（比如按文件重载）

四个都否 → **它只是数据**，给它建 scope 是纯开销。

### 5.2 落到本项目

| 单元 | 有生命周期 | 等依赖 | 要配置 | 要单独重载 | 判定 |
|---|---|---|---|---|---|
| 玩法（random 模式、未来的装备/天气/道具模式） | ✅ 每场加载 | ✅ 要 content/race | ✅ 概率、排除表、人数 | ✅ 换玩法 | **插件** |
| 卡包（一个 `.js` 文件 / 一个内容 DLC） | ✅ 可启用禁用 | ✅ 要 content | 少量（权重开关） | ✅ 文件热重载、官方包被 updater 覆盖 | **插件** |
| 单张卡（`normal_woohoo_power`） | ❌ 只在 handler 调用瞬间存在 | ❌ | ❌ | ❌ | **数据** |
| Buff 定义 | ❌ | ❌ | ❌ | ❌ | **数据** |

数量感：现在 `wohoo.js` 一个文件 14 张卡，全部脚本加起来是几十张。给每张卡一个 `ForkScope` = 每张一个 proxy context + 一份 disposables 数组 + 一次 registry 查找。**换来的能力是 0**（卡没有可卸载的副作用，它本身就是副作用的内容）。这就是「玩法 = 插件，卡 = 数据」的直接理由。

### 5.3 那卡要怎么被「插件化」地管理？

三层职责写清楚，别混：

```
玩法插件      决定「什么时候、抽几张、概率多少、抽哪一类」   ← 策略
内容包插件    决定「提供给这个世界的卡片集合是什么」         ← 供给 + 生命周期
卡（数据）    决定「抽到之后具体做什么」                    ← 内容
```

于是加一个新玩法的成本 = 写一个插件 + 在 mode 配置里注册；加一批新卡的成本 = 丢一个 `.js` 文件进目录（loader 自动当插件挂上）。**这两件事互不影响**，这就是分层的意义。

### 5.4 什么情况下「单张卡」才值得升级成插件

只有一种：**卡自己开始需要宿主能力**。例如

- 卡要开一个跨回合的定时器（`ctx.effect(() => { const t = setInterval(...); return () => clearInterval(t) })`）
- 卡要等某个服务（比如「商店折扣服务」「天气服务」）就绪才生效
- 卡要读写自己的持久化配置

这时正确做法**不是**把卡变成插件，而是让卡声明需求：

```js
{ name: 'x.y', require: ['weather'], handler(race, horse, services) { ... } }
```

由玩法插件在装载时过滤/注入——因为**依赖判定属于玩法策略，不属于卡**。让 cordis 去管几百张卡的 inject，等于把注册表的职责交给了框架，反而更难调试（一张卡因为依赖缺失静默消失，没人知道）。

### 5.5 一个反例，说明为什么不该反过来做

如果「一个玩法 = 一张卡 = 一个 Cordis 元素」，那么 `charity` 玩法想「复用随机事件里 30% 的正面卡」时：卡是独立 scope，要么跨 scope 引用（作用域泄漏），要么复制注册（内容重复）。而「卡是数据」时，玩法只需要 `ctx.content.random(c => c.type === Positive)`——**内容可被任意玩法按标签挑选**，这是内容型项目的核心复用点，不能被作用域切碎。

---

## 6. 迁移路线（每步都能跑、都能发版）

| 阶段 | 内容 | 产出 |
|---|---|---|
| 0 前置 | `Bot` 加 `removeCommand(text)`（或 `cmd` 返回 dispose）；修 `Race.ts:36` / `Track.ts:34` 事件 bug；core 的 `HipComponent` → `HipEmitter` 类型放宽 | 卸载能力 + 事件正确性 |
| 1 容器化 | `app.ts` 顶部 `const ctx = new Context()`；`logger/settings/bot/i18n/db/rooms/content` 逐个变成 `ctx.plugin(XxxService)`；旧单例保留 `static get instance() { return rootCtx.x }` 兼容 getter | 零改动调用方，全局单例退化成访问器 |
| 2 命令插件化 | 每个 `bot.cmd(...)` 收进对应插件，用 `ctx.effect(() => registerCmd(...))` 包住；`RouteWithEnabled/Permission/Group` 变成注册辅助函数 | 命令可随插件卸载 |
| 3 房间作用域 | `RaceRoom` 插件 + `RoomsService`；`startRace` 里的 `setInterval` 移入房间 `ctx.effect`；新增 `send` 服务替代跨上下文的 `reply` 闭包 | §1 #4 #5 #8 解决 |
| 4 总线切换 | `race.components.push(roomCtx)`；`RandomEventComponent` 删除，改 `RandomEventMode` 插件 | §1 #3 #4 解决 |
| 5 内容分层 | `content` 服务 + `pack-*` 插件 + `ScriptLoader`；`RandomEventManager` 删除；`reload random_events` 补实现 | §1 #6 解决，热重载可用 |

阶段 1-2 完全可以先合，收益立刻可见（模块边界变清楚）；阶段 5 才是真正把「内容」和「引擎」切开，风险和收益都最大。

### 6.1 进度与前置阻塞（截至 `b802b39`）

**已完成**

| 阶段 | 提交 | 做了什么 | 测试 |
|---|---|---|---|
| 快速验证 | `baf09a9` | `rootCtx` 承载 `Hippodamia` 单例；房间 fork 的 `isolate('race')` + `ctx.effect` 回收手法被验证 | `tests/cordis.test.ts` |
| 1 容器化（部分） | `9a5a0eb` | `serverSettings` / `groupSettings` / `rooms` / `bot` / `i18n` 挂根 ctx，旧单例退化为 `static get instance()` 访问器 | `tests/cordis-services.test.ts` |
| 2 命令生命周期 | `b802b39` | `CommandRegistry`（注册前后可达对象差集判定归属 + 递归剪枝 + 可重入），`app.ts` 全部命令注册收进 `rootCtx.effect` | `tests/cordis-commands.test.ts` |

阶段 0 的「命令注销能力」由本仓库的 `CommandRegistry` 覆盖，**不需要**改 `@hippodamia/bot`。已知局限：共享同一根命令链的两个插件，先 `dispose` 的一方会连带剪掉后注册的兄弟命令；`bot.regex` / `bot.middlewares` 的注销未做。

**前置阻塞（在 `@hippodamia/core@1.0.5`，本仓库不可改）**

- `Race.ts:36`：`onRaceRoundStart` 里位置是 `round.start` 却发了 `"round.end"`，`round.start` 永不触发。
- `Track.ts:34`：`track.round.end` 发在 `horses` 循环内部（N 匹马发 N 次），`track.round.start` 从未发出。
- `HipComponent` 需要放宽成「只要有 `emit`」的 `HipEmitter`，才能让 `race.components.push(roomCtx)` 一行桥接。

阶段 4（总线切换）之前必须先在 core 侧修掉这三项，否则玩法插件监听 `round.start` 永远收不到事件。阶段 3 可以先做（它只依赖房间作用域与定时器，不依赖事件修复）。

**环境阻塞（非代码问题）**：`amesu@2.2.0` 在 registry.npmjs.org 上的 tarball 404（该包元数据 0 个版本），而 `src/adapters/QQGroupAdapter.ts` 依赖它 —— 完整 `bun install`、`bun build src/app.ts`、`bun run src/app.ts` 在本机都无法执行，所有验证只到测试与 `tsc` 级别。

---

## 7. 风险与取舍

1. **cordis 版本**：锁 `3.18.1`。v4 是 RC，`fiber`/`effect` API 有变动，跟 koishi 生态对齐的意义也不大（本项目不复用 koishi 插件）。
2. **`logger` 名字冲突**：`cordis` 的 `Context` 自带 `logger` 服务（`@cordisjs/logger`）。项目现有的 `BaseLogger`（nanolg/bunyan）不要硬塞同名服务，二选一：直接用 `ctx.logger(name)`，或注册成 `hipLog` / 在 `BaseLogger` 外面包一层。**别两个都叫 logger**。
3. **性能**：每房间一个 ctx 的成本可以忽略；但**别按玩家/按回合建 ctx**（`Horse` 每回合新建，那是值对象）。这条界线越过去，proxy 和 registry 的查找会变成热路径。
4. **沙箱丢失**：`vm` → `import` 之后脚本获得完整进程权限。如果将来要开放第三方脚本，需要在 loader 里重新引入隔离（`worker`），不要假装没有这个变化。
5. **`ctx.set('race', race)` 的作用域语义**：局部服务只在该 fork 及其子作用域可见。别在根 ctx 上 `set` 房间相关的东西，否则 `inject: ['race']` 会在房间外也成立，玩法就漏到全局了。
6. **不要给数据套 ctx**：`Race` / `Horse` / `Buff` / shops / 实体对象一律保持 pure。这条是本次改造最容易滑出去的地方。

---

## 8. 一页速查

```
根 ctx
├─ log / settings / i18n / db / send / render   服务（进程级）
├─ bot                                           服务（适配器 + 命令）
├─ content（randomEvents / buffs / items）       服务（注册表，register→dispose）
├─ rooms                                         服务（索引 + 冷却，持有房间 scope）
│   └─ scope(race-room, {channelId, config})     房间作用域
│       ├─ ctx.set('race', race)                 局部服务
│       ├─ ctx.push 进 race.components            事件总线桥
│       ├─ scope(mode-xxx, modeConfig)            玩法插件（inject: race）
│       ├─ scope(pack-yyy)                        内容包插件（inject: content，卡是数据）
│       └─ effect(interval / send / 清理)
└─ updater                                       服务（官方文件覆盖）
```
