import { afterAll, expect, test } from 'bun:test'
import { Context } from 'cordis'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { rootCtx } from '../src/cordis'
import { Hippodamia, rootCtx as rootCtxFromHippodamia } from '../src/hippodamia'
import ServerSettingsManager from '../src/managers/ServerSettingsManager'
import { GroupSettingsManager } from '../src/managers/GroupSettingsManager'
import roomService, { RoomService } from '../src/bot/services/RoomService'

const dirs: string[] = []

function tempDir() {
    const dir = mkdtempSync(join(tmpdir(), 'hip-'))
    dirs.push(dir)
    return dir
}

function tempSettings() {
    const file = join(tempDir(), 'settings.json')
    writeFileSync(file, JSON.stringify({
        api: { port: 3001 },
        mode: 'onebot',
        onebot: { mode: 'null' },
        logging: { level: 'info' },
    }))
    return file
}

afterAll(() => {
    for (const dir of dirs)
        rmSync(dir, { recursive: true, force: true })
})

test('rootCtx 从 src/cordis 与 src/hippodamia 拿到的是同一个对象', () => {
    expect(rootCtxFromHippodamia).toBe(rootCtx)
})

test('serverSettings 落在 rootCtx 上，instance 访问器指向同一实例', () => {
    const settings = new ServerSettingsManager(tempSettings())
    expect(rootCtx.get('serverSettings')).toBe(settings)
    expect(ServerSettingsManager.instance).toBe(settings)
    expect(settings.settings.logging.level).toBe('info')
    // 重复构造幂等
    expect(new ServerSettingsManager()).toBe(settings)
})

test('groupSettings 落在 rootCtx 上，instance 访问器指向同一实例', () => {
    const groups = new GroupSettingsManager({ path: join(tempDir(), 'groups_settings.json') })
    expect(rootCtx.get('groupSettings')).toBe(groups)
    expect(GroupSettingsManager.instance).toBe(groups)
    expect(groups.get().enable).toBe(true)
    expect(new GroupSettingsManager()).toBe(groups)
})

test('rooms 服务挂在 rootCtx 上', () => {
    expect(rootCtx.get('rooms')).toBe(roomService)
    expect(RoomService.instance).toBe(roomService)
})

test('独立 Context 上构造不会污染 rootCtx', () => {
    const sharedSettings = rootCtx.get('serverSettings')!
    const sharedGroups = rootCtx.get('groupSettings')!

    const c = new Context()
    const isolatedSettings = new ServerSettingsManager(tempSettings(), c)
    const isolatedGroups = new GroupSettingsManager({ ctx: c, path: join(tempDir(), 'groups_settings.json') })

    expect(c.get('serverSettings')).toBe(isolatedSettings)
    expect(c.get('groupSettings')).toBe(isolatedGroups)
    expect(isolatedSettings).not.toBe(sharedSettings)
    expect(isolatedGroups).not.toBe(sharedGroups)
    expect(rootCtx.get('serverSettings')).toBe(sharedSettings)
    expect(rootCtx.get('groupSettings')).toBe(sharedGroups)
})

test('Hippodamia 构造把 hippodamia / bot / i18n 放到 rootCtx', () => {
    const app = new Hippodamia()
    expect(rootCtx.get('hippodamia')).toBe(app)
    expect(Hippodamia.instance).toBe(app)
    expect(rootCtx.get('bot')).toBe(app.bot)
    expect(rootCtx.get('i18n')).toBe(app.i18n)
    expect(new Hippodamia()).toBe(app)
})
