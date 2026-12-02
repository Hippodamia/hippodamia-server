import { expect, test } from 'bun:test'
import { Bot, type BaseLogger } from '@hippodamia/bot'
import { Context } from 'cordis'

import { CommandRegistry } from '../src/cordis/commands'

const noop = () => { }

function fakeLogger(): BaseLogger {
    return { level: 'silent', fatal: noop, error: noop, warn: noop, info: noop, debug: noop, trace: noop }
}

function newBot() {
    return new Bot({ logger: fakeLogger() })
}

function emit(bot: Bot, text: string) {
    bot.emit('command', { user: { id: 'u1' }, channel: { id: 'c1' }, command_text: text })
}

function raceCommands(hits: string[]): Array<[string, (ctx: any) => void]> {
    return [
        ['race create <mode>', () => { hits.push('create') }],
        ['race join <nick>', (ctx) => { hits.push('join:' + ctx.args.nick) }],
        ['ping <str>', () => { hits.push('ping') }],
    ]
}

test('注册的命令能命中，参数解析正常', () => {
    const bot = newBot()
    const hits: string[] = []
    new CommandRegistry(bot).addAll(raceCommands(hits))

    emit(bot, '/race join nick')

    expect(hits).toEqual(['join:nick'])
})

test('共根命令合并成一棵树，差集归属依然正确', () => {
    const bot = newBot()
    const registry = new CommandRegistry(bot)
    registry.addAll(raceCommands([]))

    const roots = bot.commands.filter(command => command.name === 'race')
    expect(roots.length).toBe(1)
    expect(roots[0].subCommands.map(sub => sub.name)).toEqual(['create', 'join'])

    // 差集归属：根对象只算一次，子命令各自归属
    registry.dispose()
    expect(bot.commands.find(command => command.name === 'race')).toBeUndefined()
    expect(bot.commands.find(command => command.name === 'ping')).toBeUndefined()
})

test('dispose 之后命令不再被调用，根命令被剪掉', () => {
    const bot = newBot()
    const hits: string[] = []
    const registry = new CommandRegistry(bot)
    registry.addAll(raceCommands(hits))

    registry.dispose()

    emit(bot, '/race join nick')
    expect(hits).toEqual([])
    expect(bot.commands.find(command => command.name === 'race')).toBeUndefined()
    expect(bot.commands.length).toBe(0)
})

test('dispose 之后可以重新 add，命令再次可用', () => {
    const bot = newBot()
    const hits: string[] = []
    const registry = new CommandRegistry(bot)
    registry.addAll(raceCommands(hits))
    registry.dispose()

    registry.addAll(raceCommands(hits))
    emit(bot, '/race join nick')

    expect(hits).toEqual(['join:nick'])
})

test('随作用域回收：ctx.stop 后命令消失，别的 ctx 不受影响', async () => {
    const ctxBot = newBot()
    const ctxRegistry = new CommandRegistry(ctxBot)
    const ctxHits: string[] = []

    const ctx = new Context()
    ctx.set('bot', ctxBot)
    ctx.effect(() => {
        ctxRegistry.addAll(raceCommands(ctxHits))
        return () => ctxRegistry.dispose()
    })
    emit(ctxBot, '/ping 1')
    expect(ctxHits).toEqual(['ping'])

    const otherBot = newBot()
    const otherRegistry = new CommandRegistry(otherBot)
    const otherHits: string[] = []
    const other = new Context()
    other.set('bot', otherBot)
    other.effect(() => {
        otherRegistry.addAll(raceCommands(otherHits))
        return () => otherRegistry.dispose()
    })

    try {
        await ctx.stop()
        emit(ctxBot, '/ping 1')
        expect(ctxHits).toEqual(['ping'])
        expect(ctxBot.commands.length).toBe(0)

        emit(otherBot, '/race join nick')
        expect(otherHits).toEqual(['join:nick'])
    } finally {
        await other.stop()
    }
})
