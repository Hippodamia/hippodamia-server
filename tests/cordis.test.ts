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
