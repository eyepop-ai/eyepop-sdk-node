import { EyePop, PredictionVersion, RelayConfigurationError, RelayRefusedError, SourceOutput, SourceOutputError } from '../../../src/eyepop'
import type { Pop } from '../../../src/eyepop/worker/worker_types'

import { MockServer } from 'jest-mock-server'
import { afterEach, beforeEach, describe, expect, test } from '@jest/globals'
import { v4 as uuidv4 } from 'uuid'

const PERSON: Pop = { components: [{ type: 'inference', ability: 'eyepop.person:latest' } as any] }
const VEHICLE: Pop = { components: [{ type: 'inference', ability: 'eyepop.vehicle:latest' } as any] }

const WEBHOOK: SourceOutput = {
    name: 'crm',
    type: 'webhook',
    webhook: { url: 'https://hooks.example.com/eyepop', headers: { Authorization: 'Bearer hook' } },
    events: ['prediction.selected', 'stream.status_changed'],
}

const ENV = ['EYEPOP_URL', 'EYEPOP_API_KEY', 'EYEPOP_POP_ID', 'EYEPOP_SESSION_UUID', 'EYEPOP_PIPELINE_MODE', 'EYEPOP_LOCAL_MODE', 'EYEPOP_ENV']

async function drain(stream: AsyncIterable<unknown>): Promise<any[]> {
    const results: any[] = []
    for await (const result of stream) {
        results.push(result)
    }
    return results
}

async function rejection(promise: Promise<unknown>): Promise<any> {
    return await promise.then(
        () => {
            throw new Error('resolved without a refusal')
        },
        error => error,
    )
}

function answerPrediction(ctx: any, prediction: Record<string, unknown> = { timestamp: 1, source_width: 1, source_height: 1 }): void {
    ctx.status = 200
    ctx.response.headers['content-type'] = 'application/json'
    ctx.body = JSON.stringify(prediction)
}

describe('source outputs and relayed pipelines (AIW-195)', () => {
    let server: MockServer
    let saved: Record<string, string | undefined>
    const test_api_key = uuidv4()

    beforeEach(async () => {
        saved = Object.fromEntries(ENV.map(name => [name, process.env[name]]))
        ENV.forEach(name => delete process.env[name])
        server = new MockServer()
        await server.start()
    })
    afterEach(async () => {
        await server.stop()
        ENV.forEach(name => (saved[name] === undefined ? delete process.env[name] : (process.env[name] = saved[name])))
    })

    describe('on a worker session', () => {
        const test_pop_id = 'the-pop'
        const test_pipeline_id = 'the-pipeline'

        function prepSession(): void {
            server.post('/v1/auth/authenticate').mockImplementation(ctx => {
                ctx.status = 200
                ctx.response.headers['content-type'] = 'application/json'
                ctx.body = JSON.stringify({ access_token: uuidv4(), expires_in: 1000 * 1000, token_type: 'Bearer' })
            })
            server.get(`/pops/${test_pop_id}/config`).mockImplementation(ctx => {
                ctx.status = 200
                ctx.response.headers['content-type'] = 'application/json'
                ctx.body = JSON.stringify({ base_url: `${server.getURL()}worker/`, pipeline_id: test_pipeline_id })
            })
            server.get(`/worker/pipelines/${test_pipeline_id}`).mockImplementation(ctx => {
                ctx.status = 200
                ctx.response.headers['content-type'] = 'application/json'
                ctx.body = JSON.stringify({ id: test_pipeline_id })
            })
        }

        const workerEndpoint = () => EyePop.workerEndpoint({ eyepopUrl: server.getURL().toString(), auth: { apiKey: test_api_key }, popId: test_pop_id, stopJobs: false, isPipelineMode: false })

        test('a url source carries its outputs and events beside its params', async () => {
            prepSession()
            const bodies: any[] = []
            const route = server.patch(`/worker/pipelines/${test_pipeline_id}/source`).mockImplementation(ctx => {
                // @ts-ignore
                bodies.push(ctx.request.body)
                answerPrediction(ctx)
            })
            const endpoint = workerEndpoint()
            try {
                await endpoint.connect()
                await drain(await endpoint.process({ source: { url: 'rtsp://camera/stream' }, outputs: [WEBHOOK], events: ['prediction.tracked', 'prediction.selected'] }))
                await drain(await endpoint.process({ source: { url: 'https://videos.example/a.mp4' } }))
            } finally {
                await endpoint.disconnect()
            }
            expect(route).toHaveBeenCalledTimes(2)
            expect(bodies[0]['sourceType']).toBe('URL')
            expect(bodies[0]['outputs']).toEqual([WEBHOOK])
            expect(bodies[0]['events']).toEqual(['prediction.tracked', 'prediction.selected'])
            expect(bodies[1]).not.toHaveProperty('outputs')
            expect(bodies[1]).not.toHaveProperty('events')
        })

        test('an asset source and a group of urls carry them too, and an instance takes an mqtt output', async () => {
            prepSession()
            const bodies: any[] = []
            server.patch(`/worker/pipelines/${test_pipeline_id}/source`).mockImplementation(ctx => {
                // @ts-ignore
                bodies.push(ctx.request.body)
                answerPrediction(ctx)
            })
            const mqtt: SourceOutput = { name: 'broker', type: 'mqtt', mqtt: { brokerUrl: 'tcp://broker:1883', topicPrefix: 'eyepop', qos: 1 } }
            const endpoint = workerEndpoint()
            try {
                await endpoint.connect()
                await drain(await endpoint.process({ source: { assetUuid: 'the-asset' }, outputs: [mqtt] }))
                await drain(await endpoint.loadFromGroup(['https://images.example/a.jpg', 'https://images.example/b.jpg'], { outputs: [WEBHOOK], events: ['prediction.made'] }))
            } finally {
                await endpoint.disconnect()
            }
            expect(bodies[0]['sourceType']).toBe('ASSET_UUID')
            expect(bodies[0]['outputs']).toEqual([mqtt])
            expect(bodies[1]['sourceType']).toBe('GROUP')
            expect(bodies[1]['outputs']).toEqual([WEBHOOK])
            expect(bodies[1]['events']).toEqual(['prediction.made'])
            // a group's members take the group's outputs, not their own
            expect(bodies[1]['sources']).toEqual([
                { sourceType: 'URL', url: 'https://images.example/a.jpg' },
                { sourceType: 'URL', url: 'https://images.example/b.jpg' },
            ])
        })

        test('an upload takes no outputs or events, and is refused before it is sent', async () => {
            prepSession()
            const uploadRoute = server.post(`/worker/pipelines/${test_pipeline_id}/source`).mockImplementation(ctx => answerPrediction(ctx))
            const endpoint = workerEndpoint()
            try {
                await endpoint.connect()
                const single = await rejection(endpoint.process({ source: { stream: new Uint8Array([1, 2, 3]), mimeType: 'video/mp4' }, outputs: [WEBHOOK] }))
                const group = await rejection(endpoint.uploadStreamGroup([new Uint8Array([1])], ['image/jpeg'], { events: ['prediction.made'] }))
                expect(single).toBeInstanceOf(SourceOutputError)
                expect(single.path).toBe('outputs')
                expect(group).toBeInstanceOf(SourceOutputError)
                expect(group.path).toBe('events')
            } finally {
                await endpoint.disconnect()
            }
            expect(uploadRoute).toHaveBeenCalledTimes(0)
        })

        test('an output the instance refuses is refused before anything is sent', async () => {
            prepSession()
            const route = server.patch(`/worker/pipelines/${test_pipeline_id}/source`).mockImplementation(ctx => answerPrediction(ctx))
            const endpoint = workerEndpoint()
            try {
                await endpoint.connect()
                const noUrl = await rejection(endpoint.process({ source: { url: 'https://videos.example/a.mp4' }, outputs: [{ name: 'hook', type: 'webhook', webhook: { url: '' } }] }))
                expect(noUrl.path).toBe('outputs[0].webhook.url')
                const twice = await rejection(endpoint.process({ source: { url: 'https://videos.example/a.mp4' }, outputs: [WEBHOOK, WEBHOOK] }))
                expect(twice.path).toBe('outputs[1].name')
            } finally {
                await endpoint.disconnect()
            }
            expect(route).toHaveBeenCalledTimes(0)
        })

        test('a prediction of a caught-up backlog keeps its backlog member', async () => {
            prepSession()
            server.patch(`/worker/pipelines/${test_pipeline_id}/source`).mockImplementation(ctx => answerPrediction(ctx, { backlog: true, timestamp: 1, source_width: 1, source_height: 1 }))
            const endpoint = workerEndpoint()
            try {
                await endpoint.connect()
                const [prediction] = await drain(await endpoint.process({ source: { url: 'https://videos.example/a.mp4' } }))
                expect(prediction.backlog).toBe(true)
            } finally {
                await endpoint.disconnect()
            }
        })

        test('relay is refused against a cloud endpoint', () => {
            let error: any
            try {
                EyePop.workerEndpoint({ eyepopUrl: server.getURL().toString(), auth: { apiKey: test_api_key }, isPipelineMode: false, relay: true, pop: PERSON })
            } catch (e) {
                error = e
            }
            expect(error).toBeInstanceOf(RelayConfigurationError)
            expect(error.problem).toBe('not_local')
        })
    })

    describe('a relayed pipeline on an on-premise instance', () => {
        // the auth makes the endpoint local without isLocalMode, which would point it at 127.0.0.1:8080
        const localEndpoint = (pop: Pop | undefined = PERSON) => EyePop.workerEndpoint({ eyepopUrl: server.getURL().toString(), auth: { isLocal: true }, isPipelineMode: false, relay: true, pop })

        test('isLocalMode with relay and no pop is refused at construction', () => {
            let error: any
            try {
                EyePop.workerEndpoint({ isLocalMode: true, isPipelineMode: false, relay: true })
            } catch (e) {
                error = e
            }
            expect(error).toBeInstanceOf(RelayConfigurationError)
            expect(error.problem).toBe('no_pop')
        })

        test('starts with POST /pipelines {pop, relay: true}, asks for prediction version 4 and stops its pipeline on disconnect', async () => {
            const creates: any[] = []
            const createRoute = server.post('/pipelines').mockImplementation(ctx => {
                // @ts-ignore
                creates.push(ctx.request.body)
                ctx.status = 200
                ctx.response.headers['content-type'] = 'application/json'
                ctx.body = JSON.stringify({ id: 'relayed-1', state: 'running' })
            })
            const sessionRoute = server.post('/v1/sessions').mockImplementation(ctx => {
                ctx.status = 500
            })
            const bodies: any[] = []
            server.patch('/pipelines/relayed-1/source').mockImplementation(ctx => {
                // @ts-ignore
                bodies.push(ctx.request.body)
                answerPrediction(ctx)
            })
            const stopRoute = server.delete('/pipelines/relayed-1').mockImplementation(ctx => {
                ctx.status = 204
            })
            const endpoint = localEndpoint()
            try {
                await endpoint.connect()
                expect((await endpoint.session()).pipelineId).toBe('relayed-1')
                await drain(await endpoint.process({ source: { url: 'rtsp://camera/stream' }, outputs: [WEBHOOK] }))
                expect(endpoint.pop()).toEqual(PERSON)
            } finally {
                await endpoint.disconnect()
            }
            expect(createRoute).toHaveBeenCalledTimes(1)
            expect(sessionRoute).toHaveBeenCalledTimes(0)
            expect(creates[0]['pop']).toEqual(PERSON)
            expect(creates[0]['relay']).toBe(true)
            expect(bodies[0]['version']).toBe(PredictionVersion.V4)
            expect(bodies[0]['outputs']).toEqual([WEBHOOK])
            expect(stopRoute).toHaveBeenCalledTimes(1)
        })

        test("a relayed source's outputs are checked with the cloud's rules", async () => {
            server.post('/pipelines').mockImplementation(ctx => {
                ctx.status = 200
                ctx.response.headers['content-type'] = 'application/json'
                ctx.body = JSON.stringify({ id: 'relayed-2' })
            })
            const sourceRoute = server.patch('/pipelines/relayed-2/source').mockImplementation(ctx => answerPrediction(ctx))
            server.delete('/pipelines/relayed-2').mockImplementation(ctx => {
                ctx.status = 204
            })
            const endpoint = localEndpoint()
            try {
                await endpoint.connect()
                const error = await rejection(endpoint.process({ source: { url: 'https://videos.example/a.mp4' }, outputs: [{ name: 'nats', type: 'nats', nats: { url: 'nats://bus:4222' } }] }))
                expect(error).toBeInstanceOf(SourceOutputError)
                expect(error.path).toBe('outputs[0].type')
            } finally {
                await endpoint.disconnect()
            }
            expect(sourceRoute).toHaveBeenCalledTimes(0)
        })

        test('an instance whose pop is fixed refuses it, and connect rejects with RelayRefusedError', async () => {
            server.post('/pipelines').mockImplementation(ctx => {
                ctx.status = 400
                ctx.response.headers['content-type'] = 'text/plain'
                ctx.body = 'a session whose pop is fixed runs its pipelines on its own models and relays none'
            })
            const endpoint = localEndpoint()
            try {
                const error = await rejection(endpoint.connect())
                expect(error).toBeInstanceOf(RelayRefusedError)
                expect(error.status).toBe(400)
                expect(error.serverMessage).toContain('pop is fixed')
                expect(error.message).toContain('without a fixed pop')
            } finally {
                await endpoint.disconnect()
            }
        })

        test('changePop stops the relayed pipeline and starts another with the new pop', async () => {
            const creates: any[] = []
            server.post('/pipelines').mockImplementation(ctx => {
                // @ts-ignore
                creates.push(ctx.request.body)
                ctx.status = 200
                ctx.response.headers['content-type'] = 'application/json'
                ctx.body = JSON.stringify({ id: `relayed-${creates.length}` })
            })
            const firstStop = server.delete('/pipelines/relayed-1').mockImplementation(ctx => {
                ctx.status = 204
            })
            const secondStop = server.delete('/pipelines/relayed-2').mockImplementation(ctx => {
                ctx.status = 204
            })
            const endpoint = localEndpoint()
            try {
                await endpoint.connect()
                await endpoint.changePop(VEHICLE)
                expect((await endpoint.session()).pipelineId).toBe('relayed-2')
                expect(endpoint.pop()).toEqual(VEHICLE)
            } finally {
                await endpoint.disconnect()
            }
            expect(creates.map(create => create['pop'])).toEqual([PERSON, VEHICLE])
            expect(creates.every(create => create['relay'] === true)).toBe(true)
            expect(firstStop).toHaveBeenCalledTimes(1)
            expect(secondStop).toHaveBeenCalledTimes(1)
        })

        test('changePop during a relayed start waits for it, then replaces its pipeline', async () => {
            const creates: any[] = []
            let releaseFirst = () => {}
            const firstHeld = new Promise<void>(resolve => (releaseFirst = resolve))
            server.post('/pipelines').mockImplementation(async ctx => {
                // @ts-ignore
                creates.push(ctx.request.body)
                const n = creates.length
                if (n == 1) {
                    await firstHeld
                }
                ctx.status = 200
                ctx.response.headers['content-type'] = 'application/json'
                ctx.body = JSON.stringify({ id: `relayed-${n}` })
            })
            const firstStop = server.delete('/pipelines/relayed-1').mockImplementation(ctx => {
                ctx.status = 204
            })
            server.delete('/pipelines/relayed-2').mockImplementation(ctx => {
                ctx.status = 204
            })
            const endpoint = localEndpoint()
            try {
                const connecting = endpoint.connect()
                while (creates.length == 0) {
                    await new Promise(resolve => setTimeout(resolve, 5))
                }
                const changing = endpoint.changePop(VEHICLE)
                await new Promise(resolve => setTimeout(resolve, 20))
                releaseFirst()
                await connecting
                await changing
                expect((await endpoint.session()).pipelineId).toBe('relayed-2')
                expect(endpoint.pop()).toEqual(VEHICLE)
            } finally {
                await endpoint.disconnect()
            }
            expect(creates.map(create => create['pop'])).toEqual([PERSON, VEHICLE])
            // the pipeline of the old pop is stopped, not left to idle out
            expect(firstStop).toHaveBeenCalledTimes(1)
        })

        test('two changePop calls at once replace the pipeline one after the other', async () => {
            const creates: any[] = []
            server.post('/pipelines').mockImplementation(async ctx => {
                // @ts-ignore
                creates.push(ctx.request.body)
                const n = creates.length
                await new Promise(resolve => setTimeout(resolve, 10))
                ctx.status = 200
                ctx.response.headers['content-type'] = 'application/json'
                ctx.body = JSON.stringify({ id: `relayed-${n}` })
            })
            const stops = [1, 2, 3].map(n =>
                server.delete(`/pipelines/relayed-${n}`).mockImplementation(ctx => {
                    ctx.status = 204
                }),
            )
            const COUNTER: Pop = { components: [{ type: 'inference', ability: 'eyepop.counter:latest' } as any] }
            const endpoint = localEndpoint()
            try {
                await endpoint.connect()
                await Promise.all([endpoint.changePop(VEHICLE), endpoint.changePop(COUNTER)])
                expect((await endpoint.session()).pipelineId).toBe('relayed-3')
                expect(endpoint.pop()).toEqual(COUNTER)
            } finally {
                await endpoint.disconnect()
            }
            expect(creates.map(create => create['pop'])).toEqual([PERSON, VEHICLE, COUNTER])
            // each pipeline is stopped once: none is left to idle out, none is deleted twice
            stops.forEach(stop => expect(stop).toHaveBeenCalledTimes(1))
        })

        test('a group request after a failed changePop starts a relayed pipeline of the previous pop again', async () => {
            const creates: any[] = []
            server.post('/pipelines').mockImplementation(ctx => {
                // @ts-ignore
                creates.push(ctx.request.body)
                if (creates.length == 2) {
                    ctx.status = 503
                    ctx.body = 'no room'
                    return
                }
                ctx.status = 200
                ctx.response.headers['content-type'] = 'application/json'
                ctx.body = JSON.stringify({ id: `relayed-${creates.length}` })
            })
            server.delete('/pipelines/relayed-1').mockImplementation(ctx => {
                ctx.status = 204
            })
            server.delete('/pipelines/relayed-3').mockImplementation(ctx => {
                ctx.status = 204
            })
            const groupRoute = server.patch('/pipelines/relayed-3/source').mockImplementation(ctx => answerPrediction(ctx))
            const endpoint = localEndpoint()
            try {
                await endpoint.connect()
                const error = await rejection(endpoint.changePop(VEHICLE))
                expect(error).toBeInstanceOf(RelayRefusedError)
                await drain(await endpoint.loadFromGroup(['https://images.example/a.jpg']))
            } finally {
                await endpoint.disconnect()
            }
            expect(creates.map(create => create['pop'])).toEqual([PERSON, VEHICLE, PERSON])
            expect(groupRoute).toHaveBeenCalledTimes(1)
        })
    })
})
