import type { Bot, Command, CommandConfig } from '@hippodamia/bot'

type Handler = (ctx: any) => void

/** 深度收集命令树里所有可达的 Command 对象 */
function collect(commands: Command[], into = new Set<Command>()): Set<Command> {
    for (const command of commands) {
        into.add(command)
        collect(command.subCommands, into)
    }
    return into
}

/**
 * 可注销的命令注册器。
 * 归属靠「注册前后可达对象集合的差集」判定：bot.cmd 会丢弃与新根命令重名的解析结果，
 * 只把子命令并进既有根，所以返回值/入参都不是我们自己创建的对象。
 */
export class CommandRegistry {
    private owned = new Set<Command>()

    constructor(private bot: Bot) {}

    add(spec: string | CommandConfig, handler: Handler): void {
        const before = collect(this.bot.commands)
        if (typeof spec === 'string')
            this.bot.cmd(spec, handler)
        else
            this.bot.cmd(spec, handler)
        for (const command of collect(this.bot.commands))
            if (!before.has(command))
                this.owned.add(command)
    }

    addAll(list: Array<[string | CommandConfig, Handler]>): void {
        for (const [spec, handler] of list)
            this.add(spec, handler)
    }

    dispose(): void {
        // shortcut: 两个插件共享同一根命令链时，先 dispose 的一方会连带剪掉后注册的兄弟命令，等真出现共享根命令再按每条 ownership 只剪自己那条链
        const prune = (commands: Command[]): Command[] => commands.filter(command => {
            if (this.owned.has(command))
                return false
            command.subCommands = prune(command.subCommands)
            return true
        })
        this.bot.commands = prune(this.bot.commands)
        this.owned.clear()
        // shortcut: bot.regex / bot.middlewares 的注销没做，等有插件真的在运行期反复注册时再补
    }
}
