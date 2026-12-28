import {
    EyePop,
    PIPELINE_SOCKETS,
    PipelineBackend,
    PipelineCommandError,
    PipelineConfigurationError,
    PipelineSocketClosedError,
    PipelineSourceError,
    RecordingQuality,
    Pop,
    RelayConfigurationError,
    SourceOutput,
    SourceOutputError,
    Prediction,
    ResultStream,
    SessionBackend,
    VideoMode,
    WorkerEndpoint,
} from '../../../src/eyepop'
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pino } from 'pino'
import { FakePipelineApi, FakeSocket, pops, prediction, sources } from './pipeline_fake'

const PERSON: Pop = { components: [{ type: 'inference', ability: 'eyepop.person:latest' } as any] }
const VEHICLE: Pop = { components: [{ type: 'inference', ability: 'eyepop.vehicle:latest' } as any] }

const ENV = ['EYEPOP_URL', 'EYEPOP_API_KEY', 'EYEPOP_POP_ID', 'EYEPOP_SESSION_UUID', 'EYEPOP_SESSION_NAME', 'EYEPOP_PIPELINE_IMAGE', 'EYEPOP_PIPELINE_VERSION', 'EYEPOP_PIPELINE_MODE', 'EYEPOP_LOCAL_MODE', 'EYEPOP_ENV']

async function all(stream: ResultStream): Promise<Prediction[]> {
    const results: Prediction[] = []
    for await (const result of stream) {
        results.push(result)
    }
    return results
}

function refusal(construct: () => unknown): unknown {
    try {
        construct()
    } catch (error) {
        return error
    }
    throw new Error('constructed without a refusal')
}

async function eventually(check: () => boolean, ms: number = 2000): Promise<void> {
    const deadline = Date.now() + ms
    while (!check()) {
        if (Date.now() > deadline) {
            throw new Error('condition not met in time')
        }
        await new Promise(resolve => setTimeout(resolve, 5))
    }
}

describe('pipeline mode (SDK-27)', () => {
    let fake: FakePipelineApi
    let saved: Record<string, string | undefined>
    let warnings: string[]
    let tmp: string

    beforeEach(async () => {
        saved = Object.fromEntries(ENV.map(name => [name, process.env[name]]))
        ENV.forEach(name => delete process.env[name])
        fake = new FakePipelineApi()
        await fake.start()
        warnings = []
        tmp = mkdtempSync(join(tmpdir(), 'pipeline-mode-'))
    })

    afterEach(async () => {
        await fake.stop()
        ENV.forEach(name => (saved[name] === undefined ? delete process.env[name] : (process.env[name] = saved[name])))
    })

    const inPipelineMode = (endpoint: unknown): boolean => endpoint instanceof WorkerEndpoint && endpoint.backend() instanceof PipelineBackend

    function endpoint(options: Record<string, any> = {}): WorkerEndpoint {
        const logger = pino({ level: 'warn' }, { write: (line: string) => warnings.push(JSON.parse(line).msg) })
        const created = EyePop.workerEndpoint({ eyepopUrl: fake.url, apiKey: 'the api key', isPipelineMode: true, logger, ...options })
        expect(inPipelineMode(created)).toBe(true)
        return created
    }

    function file(name: string, content: string): string {
        const path = join(tmp, name)
        writeFileSync(path, content)
        return path
    }

    const only = (): FakeSocket => fake.sockets[0] as FakeSocket

    // 1. Selection

    test('is selected by the option or the environment', () => {
        expect(inPipelineMode(EyePop.workerEndpoint({ accessToken: 't', isPipelineMode: true }))).toBe(true)
        process.env['EYEPOP_PIPELINE_MODE'] = 'true'
        expect(inPipelineMode(EyePop.workerEndpoint({ accessToken: 't' }))).toBe(true)
        const session = EyePop.workerEndpoint({ accessToken: 't', isPipelineMode: false })
        expect(inPipelineMode(session)).toBe(false)
        expect(session.backend()).toBeInstanceOf(SessionBackend)
    })

    test('is the default: no option and no environment selects pipeline mode', () => {
        expect(inPipelineMode(EyePop.workerEndpoint({ accessToken: 't' }))).toBe(true)
        process.env['EYEPOP_PIPELINE_MODE'] = 'false'
        expect(EyePop.workerEndpoint({ accessToken: 't' }).backend()).toBeInstanceOf(SessionBackend)
        expect(inPipelineMode(EyePop.workerEndpoint({ accessToken: 't', isPipelineMode: true }))).toBe(true)
    })

    // An on-premise instance serves worker sessions only: local mode means one on 127.0.0.1:8080
    // unless the options name a local pipeline API.
    test('local mode alone reaches the on-premise instance as a worker session', () => {
        const byOption = EyePop.workerEndpoint({ isLocalMode: true })
        process.env['EYEPOP_LOCAL_MODE'] = 'true'
        const byEnvironment = EyePop.workerEndpoint({})
        for (const local of [byOption, byEnvironment]) {
            expect(inPipelineMode(local)).toBe(false)
            expect(local.backend()).toBeInstanceOf(SessionBackend)
            expect((local as any)._options.eyepopUrl).toBe('http://127.0.0.1:8080')
        }
    })

    test.each([
        ['the option', { isPipelineMode: true }, {}],
        ['EYEPOP_PIPELINE_MODE', {}, { EYEPOP_PIPELINE_MODE: 'true' }],
        ['pipelineApiUrl', { pipelineApiUrl: 'http://127.0.0.1:9100' }, {}],
        ['EYEPOP_ENV=local', {}, { EYEPOP_ENV: 'local' }],
    ])('local mode reaches a local pipeline API when %s says so', (_name, options, env) => {
        Object.assign(process.env, env)
        expect(inPipelineMode(EyePop.workerEndpoint({ isLocalMode: true, ...options }))).toBe(true)
    })

    test('an empty EYEPOP_PIPELINE_MODE is unset, so the default holds', () => {
        process.env['EYEPOP_PIPELINE_MODE'] = ''
        expect(inPipelineMode(EyePop.workerEndpoint({ accessToken: 't' }))).toBe(true)
    })

    test.each(['ture', 'enabled', '0'])('EYEPOP_PIPELINE_MODE=%s is refused rather than read as a worker session', value => {
        process.env['EYEPOP_PIPELINE_MODE'] = value
        expect(() => EyePop.workerEndpoint({ accessToken: 't' })).toThrow('EYEPOP_PIPELINE_MODE')
    })

    test.each(['no', 'FALSE'])('EYEPOP_PIPELINE_MODE=%s selects a worker session', value => {
        process.env['EYEPOP_PIPELINE_MODE'] = value
        expect(EyePop.workerEndpoint({ accessToken: 't' }).backend()).toBeInstanceOf(SessionBackend)
    })

    describe('EYEPOP_ENV picks the pipeline API', () => {
        const urlOf = (options: Record<string, any> = {}): unknown => (EyePop.workerEndpoint({ accessToken: 't', ...options }) as any)._options.pipelineApiUrl

        test.each([
            ['staging', 'https://pipeline.staging.eyepop.xyz'],
            ['production', 'https://pipeline.eyepop.ai'],
            ['Staging', 'https://pipeline.staging.eyepop.xyz'],
        ])('%s maps to %s', (name, url) => {
            process.env['EYEPOP_ENV'] = name
            expect(urlOf()).toBe(url)
        })

        test('unset leaves the compute API to name it', () => {
            expect(urlOf()).toBeUndefined()
        })

        test.each(['dev', 'constructor', 'toString', '__proto__'])('an unknown name, %s, is refused', name => {
            process.env['EYEPOP_ENV'] = name
            expect(refusal(() => EyePop.workerEndpoint({ accessToken: 't' }))).toMatchObject({ problem: 'no_pipeline_api_url' })
        })

        test('local mode wins over EYEPOP_ENV: one origin for the HTTP calls and the socket', () => {
            process.env['EYEPOP_ENV'] = 'staging'
            expect(urlOf({ isLocalMode: true })).toBeUndefined()
        })

        test.each([
            ['staging', 'https://compute.staging.eyepop.xyz'],
            ['production', 'https://compute.eyepop.ai'],
        ])('%s also picks the compute API that mints the token', (name, url) => {
            process.env['EYEPOP_ENV'] = name
            expect((EyePop.workerEndpoint({ accessToken: 't' }) as any)._options.eyepopUrl).toBe(url)
        })

        test('local is local mode: no compute API, one origin for the HTTP calls and the socket', () => {
            process.env['EYEPOP_ENV'] = 'local'
            const options = (EyePop.workerEndpoint({}) as any)._options
            expect(options.isLocalMode).toBe(true)
            expect(options.eyepopUrl).toBe('http://127.0.0.1:9002')
            expect(options.pipelineApiUrl).toBeUndefined()
        })

        test('the compute API of EYEPOP_ENV applies when the pipelineApiUrl option names the pipeline API', () => {
            process.env['EYEPOP_ENV'] = 'staging'
            const options = (EyePop.workerEndpoint({ accessToken: 't', pipelineApiUrl: 'https://pipeline.example.test' }) as any)._options
            expect(options.pipelineApiUrl).toBe('https://pipeline.example.test')
            expect(options.eyepopUrl).toBe('https://compute.staging.eyepop.xyz')
        })

        test('eyepopUrl and EYEPOP_URL win over the compute API of EYEPOP_ENV', () => {
            process.env['EYEPOP_ENV'] = 'staging'
            expect((EyePop.workerEndpoint({ accessToken: 't', eyepopUrl: 'https://compute.example.test' }) as any)._options.eyepopUrl).toBe('https://compute.example.test')
            process.env['EYEPOP_URL'] = 'https://compute.env.test'
            expect((EyePop.workerEndpoint({ accessToken: 't' }) as any)._options.eyepopUrl).toBe('https://compute.env.test')
        })

        test('the pipelineApiUrl option wins over EYEPOP_ENV', () => {
            process.env['EYEPOP_ENV'] = 'staging'
            expect(urlOf({ pipelineApiUrl: 'https://pipeline.example.test' })).toBe('https://pipeline.example.test')
        })
    })

    test.each([{ popId: 'a-named-pop' }, { sessionUuid: 'a-session' }, { sessionName: 'a-name' }, { pipelineImage: 'an-image' }, { pipelineVersion: '4.8.0' }, { jobQueueLength: 257 }])(
        'refuses %p, which only a worker session has',
        option => {
            expect(() => EyePop.workerEndpoint({ apiKey: 'k', isPipelineMode: true, ...option })).toThrow(PipelineConfigurationError)
        },
    )

    test.each([0, -1, 1.5])('refuses pipelineSockets %p', pipelineSockets => {
        expect(() => EyePop.workerEndpoint({ apiKey: 'k', isPipelineMode: true, pipelineSockets })).toThrow(PipelineConfigurationError)
    })

    test('a pipeline mode endpoint built directly holds 256 jobs and leaves the options as they were', () => {
        const options = { eyepopUrl: fake.url, accessToken: 't', isPipelineMode: true }
        const direct = new WorkerEndpoint(options)
        expect(direct.pendingJobs()).toBe(0)
        expect((direct as any)._limit.getPermits()).toBe(256)
        expect(options).toEqual({ eyepopUrl: fake.url, accessToken: 't', isPipelineMode: true })
    })

    test('refuses a session named by the environment', () => {
        process.env['EYEPOP_SESSION_UUID'] = 'a-session'
        expect(refusal(() => EyePop.workerEndpoint({ apiKey: 'k', isPipelineMode: true }))).toMatchObject({ problem: 'session_options', options: ['sessionUuid'] })
    })

    test.each([
        ['EYEPOP_SESSION_UUID', 'sessionUuid'],
        ['EYEPOP_POP_ID', 'popId'],
        ['EYEPOP_SESSION_NAME', 'sessionName'],
        ['EYEPOP_PIPELINE_IMAGE', 'pipelineImage'],
        ['EYEPOP_PIPELINE_VERSION', 'pipelineVersion'],
    ])('by default, refuses %s: a worker session needs isPipelineMode: false', (name, option) => {
        process.env[name] = 'a-value'
        expect(refusal(() => EyePop.workerEndpoint({ apiKey: 'k' }))).toMatchObject({ problem: 'session_options', options: [option] })
        expect(EyePop.workerEndpoint({ apiKey: 'k', isPipelineMode: false }).backend()).toBeInstanceOf(SessionBackend)
    })

    test('takes the pipeline API url from the compute API configs', async () => {
        const ep = endpoint()
        await ep.connect()
        expect((await ep.session()).baseUrl).toBe(fake.url)
        await ep.disconnect()
        expect(fake.sockets).toHaveLength(1)
        expect(fake.configAuthorizations).toEqual(['Bearer minted-1'])
    })

    test('a compute API without a pipeline API fails the connect naming the key', async () => {
        fake.pipelineApiUrl = null
        await expect(endpoint().connect()).rejects.toMatchObject({ problem: 'no_pipeline_api_url' })
    })

    test('plain http to a pipeline API off loopback is refused', async () => {
        fake.pipelineApiUrl = 'http://pipeline.example'
        await expect(endpoint().connect()).rejects.toMatchObject({ problem: 'insecure_url' })
    })

    test('local mode takes eyepopUrl as the pipeline API and sends no credential', async () => {
        const ep = EyePop.workerEndpoint({ eyepopUrl: fake.url, isPipelineMode: true, isLocalMode: true })
        await ep.connect()
        expect(await all(await ep.process({ source: { url: 'https://images.example/a.jpg' } }))).toEqual([prediction(0), prediction(1)])
        await ep.disconnect()
        expect(only().authorization).toBeUndefined()
        expect(only().protocols).toEqual(['eyepop.v1'])
    })

    // 2. Source options

    test('motion detection goes on the setSource with the instance names (BUG-327)', async () => {
        const ep = endpoint()
        await ep.connect()
        const motionDetect = { motionDetect: true, motionSensitivity: 0.4, motionThreshold: 12, motionGap: 1, motionGridX: 4, motionGridY: 3 }
        await all(await ep.process({ source: { url: 'https://videos.example/a.mp4' }, motionDetect }))
        await all(await ep.process({ source: { path: file('image.jpg', 'jpeg bytes') }, motionDetect: { motionDetect: true, motionGap: 2 } }))
        await all(await ep.process({ source: { url: 'https://videos.example/b.mp4' } }))
        await ep.disconnect()
        const [url, upload, plain] = sources(only()) as [Record<string, any>, Record<string, any>, Record<string, any>]
        expect(url).toMatchObject(motionDetect)
        expect(url['motionDetect']).toBe(true)
        // an unset member is not sent, so the pop's defaults apply; a combined upload carries them in its header
        expect(only().combined).toEqual([upload['id']])
        expect(Object.keys(upload).filter(key => key.startsWith('motion'))).toEqual(['motionDetect', 'motionGap'])
        expect(upload['motionGap']).toBe(2)
        expect(Object.keys(plain).filter(key => key.startsWith('motion'))).toEqual([])
        expect(warnings).toEqual([])
    })

    test('targetResolution goes on the setSource, and is not sent when unset (AIW-195)', async () => {
        const ep = endpoint()
        await ep.connect()
        await all(await ep.process({ source: { url: 'https://videos.example/a.mp4' }, targetResolution: { width: 1280, height: 720 } }))
        await all(await ep.process({ source: { url: 'https://videos.example/b.mp4' } }))
        await ep.disconnect()
        const [first, second] = sources(only()) as [Record<string, any>, Record<string, any>]
        expect(first['targetResolution']).toEqual({ width: 1280, height: 720 })
        expect(second).not.toHaveProperty('targetResolution')
        expect(warnings).toEqual([])
    })

    test('outputs and events go on the setSource of every kind of source, and are not sent when unset (AIW-195)', async () => {
        const outputs: SourceOutput[] = [
            {
                name: 'crm',
                type: 'webhook',
                webhook: { url: 'https://hooks.example.com/eyepop', headers: { Authorization: 'Bearer hook' } },
                events: ['prediction.selected', 'stream.status_changed'],
                batch: { maxEvents: 10, maxDelay: '2s' },
                retry: { initialBackoff: '2s', maxBackoff: '30s', giveUpAfter: '5m' },
            },
        ]
        const ep = endpoint()
        await ep.connect()
        await all(await ep.process({ source: { url: 'https://videos.example/live.m3u8' }, outputs, events: ['prediction.tracked', 'prediction.selected'] }))
        await all(await ep.process({ source: { path: file('image.jpg', 'jpeg bytes') }, outputs }))
        await all(await ep.loadFromGroup(['https://images.example/a.jpg', 'https://images.example/b.jpg'], { events: ['prediction.made'] }))
        await all(await ep.process({ source: { url: 'https://videos.example/b.mp4' } }))
        await ep.disconnect()
        const [live, upload, group, plain] = sources(only()) as Record<string, any>[]
        expect(live!['outputs']).toEqual(outputs)
        expect(live!['events']).toEqual(['prediction.tracked', 'prediction.selected'])
        // a combined upload carries them in its header
        expect(only().combined).toEqual([upload!['id']])
        expect(upload!['outputs']).toEqual(outputs)
        expect(upload).not.toHaveProperty('events')
        expect(group!['events']).toEqual(['prediction.made'])
        expect(group).not.toHaveProperty('outputs')
        expect(plain).not.toHaveProperty('outputs')
        expect(plain).not.toHaveProperty('events')
    })

    test.each([
        ['an mqtt output', { outputs: [{ name: 'broker', type: 'mqtt', mqtt: { brokerUrl: 'tcp://broker:1883' } }] }, 'outputs[0].type'],
        ['an instance-only event', { outputs: [{ name: 'hook', type: 'webhook', webhook: { url: 'https://hooks.example.com' }, events: ['track.started'] }] }, 'outputs[0].events[0]'],
        ['made with tracked on an output', { outputs: [{ name: 'hook', type: 'webhook', webhook: { url: 'https://hooks.example.com' }, events: ['prediction.made', 'prediction.tracked'] }] }, 'outputs[0].events[1]'],
        ['made with tracked for the caller', { events: ['prediction.made', 'prediction.tracked'] }, 'events[1]'],
    ])('%s is refused before anything is sent (AIW-195)', async (_name, params, path) => {
        const ep = endpoint()
        await ep.connect()
        const error = await ep.process({ source: { url: 'https://videos.example/a.mp4' }, ...(params as any) }).then(
            () => null,
            e => e,
        )
        await ep.disconnect()
        expect(error).toBeInstanceOf(SourceOutputError)
        expect((error as SourceOutputError).path).toBe(path)
        expect(sources(only())).toEqual([])
    })

    test('a group, or an image upload, must take prediction.made in its events (AIW-195)', async () => {
        const ep = endpoint()
        await ep.connect()
        const group = await ep.loadFromGroup(['https://images.example/a.jpg'], { events: ['prediction.selected'] }).then(
            () => null,
            e => e,
        )
        const image = await ep.process({ source: { stream: new Uint8Array([1, 2, 3]), mimeType: 'image/jpeg' }, events: ['prediction.tracked'] }).then(
            () => null,
            e => e,
        )
        await ep.disconnect()
        expect((group as SourceOutputError).path).toBe('events')
        expect((image as SourceOutputError).path).toBe('events')
        expect(sources(only())).toEqual([])
    })

    test('relay is refused in pipeline mode (AIW-195)', () => {
        const error = refusal(() => EyePop.workerEndpoint({ eyepopUrl: fake.url, apiKey: 'the api key', isPipelineMode: true, isLocalMode: true, relay: true, pop: PERSON }))
        expect(error).toBeInstanceOf(RelayConfigurationError)
        expect((error as RelayConfigurationError).problem).toBe('pipeline_mode')
    })

    test('mediaCacheSeconds and mediaCacheReencode go on the setSource, and a recording job gets its mediaId (spec 024)', async () => {
        const ep = endpoint()
        await ep.connect()
        const recorded = await ep.process({ source: { url: 'https://videos.example/a.mp4' }, mediaCacheSeconds: 600, mediaCacheReencode: true, recordingQuality: RecordingQuality.HIGHEST })
        await all(recorded)
        const plain = await ep.process({ source: { url: 'https://videos.example/b.mp4' } })
        await all(plain)
        await ep.disconnect()
        const [first, second] = sources(only()) as [Record<string, any>, Record<string, any>]
        expect(first['mediaCacheSeconds']).toBe(600)
        expect(first['mediaCacheReencode']).toBe(true)
        expect(second).not.toHaveProperty('mediaCacheSeconds')
        expect(second).not.toHaveProperty('mediaCacheReencode')
        expect(first['recordingQuality']).toBe('highest')
        expect(second).not.toHaveProperty('recordingQuality')
        expect(recorded.mediaId).toBe(`v1.media-of-${first['id']}`)
        expect(plain.mediaId).toBeUndefined()
        expect(warnings).toEqual([])
    })

    test('the motion-only recording members go on the setSource only when set (eyepop-pipeline#538)', async () => {
        const ep = endpoint()
        await ep.connect()
        const motionDetect = { motionDetect: true, motionGap: 3 }
        await all(await ep.process({ source: { url: 'https://videos.example/a.mp4' }, motionDetect, mediaCacheSeconds: 600, mediaCacheReencode: true, recordMotionOnly: true, motionPreRoll: 1.5, motionPostRoll: 60 }))
        await all(await ep.process({ source: { url: 'https://videos.example/b.mp4' }, motionDetect, mediaCacheSeconds: 600, mediaCacheReencode: true, recordMotionOnly: true }))
        await all(await ep.process({ source: { url: 'https://videos.example/c.mp4' }, mediaCacheSeconds: 600 }))
        await ep.disconnect()
        const [first, second, third] = sources(only()) as [Record<string, any>, Record<string, any>, Record<string, any>]
        expect(first).toMatchObject({ recordMotionOnly: true, motionPreRoll: 1.5, motionPostRoll: 60 })
        expect(second['recordMotionOnly']).toBe(true)
        expect(second).not.toHaveProperty('motionPreRoll')
        expect(second).not.toHaveProperty('motionPostRoll')
        expect(third).not.toHaveProperty('recordMotionOnly')
    })

    test('the rolls alone need only motionDetect and no recording (eyepop-pipeline#538)', async () => {
        const ep = endpoint()
        await ep.connect()
        await all(await ep.process({ source: { url: 'https://videos.example/a.mp4' }, motionDetect: { motionDetect: true }, motionPreRoll: 0.5, motionPostRoll: 3 }))
        await ep.disconnect()
        const [first] = sources(only()) as [Record<string, any>]
        expect(first).toMatchObject({ motionPreRoll: 0.5, motionPostRoll: 3 })
        expect(first).not.toHaveProperty('recordMotionOnly')
    })

    test('recordMotionOnly needs no mediaCacheReencode: it is left to the server to turn on', async () => {
        const ep = endpoint()
        await ep.connect()
        await all(await ep.process({ source: { url: 'https://videos.example/a.mp4' }, motionDetect: { motionDetect: true }, mediaCacheSeconds: 600, recordMotionOnly: true }))
        await ep.disconnect()
        const [first] = sources(only()) as [Record<string, any>]
        expect(first['recordMotionOnly']).toBe(true)
        expect(first).not.toHaveProperty('mediaCacheReencode')
    })

    test('rolls in motionDetect go on the setSource, and a roll on the source wins over them', async () => {
        const ep = endpoint()
        await ep.connect()
        const motionDetect = { motionDetect: true, motionPreRoll: 2, motionPostRoll: 4 }
        await all(await ep.process({ source: { url: 'https://videos.example/a.mp4' }, motionDetect }))
        await all(await ep.process({ source: { url: 'https://videos.example/b.mp4' }, motionDetect, motionPreRoll: 1 }))
        await ep.disconnect()
        const [first, second] = sources(only()) as [Record<string, any>, Record<string, any>]
        expect(first).toMatchObject({ motionPreRoll: 2, motionPostRoll: 4 })
        expect(second).toMatchObject({ motionPreRoll: 1, motionPostRoll: 4 })
    })

    test.each([
        ['recordMotionOnly', { recordMotionOnly: true, mediaCacheSeconds: 600 }],
        ['the rolls', { motionPreRoll: 1, motionPostRoll: 2 }],
    ])('%s goes without motionDetect on the source: the Pop may turn motion detection on', async (_name, params) => {
        const ep = endpoint()
        await ep.connect()
        await ep.changePop({ components: [], defaults: { motionDetect: true } })
        await all(await ep.process({ source: { url: 'https://videos.example/a.mp4' }, ...params }))
        await ep.disconnect()
        const [first] = sources(only()) as [Record<string, any>]
        expect(first).toMatchObject(params)
        expect(first).not.toHaveProperty('motionDetect')
    })

    // Each refusal is pinned to its member by a request that differs only there and is accepted
    const motion = { motionDetect: true }
    const recorded = { recordMotionOnly: true, mediaCacheReencode: true, mediaCacheSeconds: 600 }
    test.each([
        ['with re-encoding off', { ...recorded, motionDetect: motion, mediaCacheReencode: false }, { ...recorded, motionDetect: motion }],
        ['on a source that does not record', { ...recorded, motionDetect: motion, mediaCacheSeconds: undefined }, { ...recorded, motionDetect: motion }],
        ['a pre-roll in motionDetect above 60', { motionDetect: { motionDetect: true, motionPreRoll: 61 } }, { motionDetect: { motionDetect: true, motionPreRoll: 60 } }],
        ['a null pre-roll beside one in motionDetect', { motionDetect: { motionDetect: true, motionPreRoll: 2 }, motionPreRoll: null }, { motionDetect: { motionDetect: true, motionPreRoll: 2 } }],
        ['a pre-roll below 0', { ...recorded, motionDetect: motion, motionPreRoll: -1 }, { ...recorded, motionDetect: motion, motionPreRoll: 0 }],
        ['a post-roll above 60', { ...recorded, motionDetect: motion, motionPostRoll: 61 }, { ...recorded, motionDetect: motion, motionPostRoll: 60 }],
    ])('motion-only recording %s is refused before anything is sent', async (_name, params, accepted) => {
        const ep = endpoint()
        await ep.connect()
        const refused = (await ep.process({ source: { url: 'https://videos.example/a.mp4' }, ...(params as any) }).then(
            () => null,
            error => error,
        )) as PipelineCommandError | null
        expect(refused).toBeInstanceOf(PipelineCommandError)
        expect(refused?.error).toBe('invalid_request')
        expect(sources(only())).toEqual([])
        await all(await ep.process({ source: { url: 'https://videos.example/a.mp4' }, ...(accepted as any) }))
        await ep.disconnect()
        expect(sources(only())).toHaveLength(1)
    })

    test.each([
        ['recordMotionOnly', { ...recorded, motionDetect: motion }],
        ['recordMotionOnly: false', { recordMotionOnly: false }],
        ['motionPreRoll', { motionDetect: motion, motionPreRoll: 1 }],
        ['motionPostRoll', { motionDetect: motion, motionPostRoll: 1 }],
    ])('a group with %s is refused before anything is sent, and one without it is taken', async (_name, params) => {
        const ep = endpoint()
        await ep.connect()
        const refused = await ep.loadFromGroup(['https://images.example/a.jpg'], params as any).then(
            () => null,
            error => error,
        )
        expect(refused).toBeInstanceOf(PipelineCommandError)
        expect(refused.error).toBe('invalid_request')
        expect(sources(only())).toEqual([])
        await all(await ep.loadFromGroup(['https://images.example/a.jpg']))
        await ep.disconnect()
        expect(sources(only())).toHaveLength(1)
    })

    test('motion-only recording is accepted for a dataset recording with the roll edges', async () => {
        const ep = endpoint()
        await ep.connect()
        await all(await ep.process({ source: { url: 'https://videos.example/a.mp4' }, motionDetect: { motionDetect: true }, mediaCacheReencode: true, dataset: { uuid: '06b22d203f8f776b80006951157417ea' }, recordMotionOnly: true, motionPreRoll: 0, motionPostRoll: 60 }))
        await ep.disconnect()
        expect((sources(only())[0] as Record<string, any>)['motionPostRoll']).toBe(60)
    })

    test('a warning about a source reaches its job and the log, and the source runs on (spec 024)', async () => {
        const gap = {
            message: 'the source went 12.0 s without a keyframe',
            info: { code: 'media_cache_gop_too_long', level: 'warn', gap_ms: 12000, threshold_ms: 10000 },
        }
        fake.warnings = [gap]
        const ep = endpoint()
        await ep.connect()
        const job = await ep.process({ source: { url: 'https://videos.example/a.mp4' }, mediaCacheSeconds: 600 })
        expect(await all(job)).toHaveLength(fake.frames)
        await ep.disconnect()
        expect(job.warnings).toEqual([gap])
        expect(warnings.some(line => line.includes('12.0 s without a keyframe'))).toBe(true)
    })

    describe('realTime (eyepop-pipeline#480)', () => {
        function camera(...pieces: string[]): ReadableStream<Uint8Array> {
            return new ReadableStream<Uint8Array>({
                start(controller) {
                    pieces.forEach(piece => controller.enqueue(new TextEncoder().encode(piece)))
                    controller.close()
                },
            })
        }

        async function first(stream: ResultStream): Promise<Prediction | undefined> {
            const result = (await stream[Symbol.asyncIterator]().next()).value
            stream.cancel()
            return result
        }

        const allSources = (): Record<string, any>[] => fake.sockets.flatMap(socket => sources(socket))
        const media = (id: string): string | undefined =>
            fake.sockets.map(socket => socket.media.get(id)?.get(null)?.toString()).find(m => m !== undefined)

        test('a live upload refused overloaded goes again with its whole stream', async () => {
            fake.overloadedLive = 1
            const ep = endpoint()
            await ep.connect()
            expect(await first(await ep.process({ source: { stream: camera('whole ', 'stream'), mimeType: 'video/mp2t', live: true, realTime: true } }))).toEqual(prediction(0))
            await ep.disconnect()
            const [refused, retried] = allSources()
            expect(media(refused?.['id'])).toBeUndefined()
            expect(media(retried?.['id'])).toBe('whole stream')
        })

        test('a live upload refused overloaded whose next socket is refused cancels its stream unread', async () => {
            fake.overloadedLive = 1
            const ep = endpoint()
            await ep.connect()
            fake.upgradeAnswers.push({ status: 404 })
            let pulled = false
            let cancelled = false
            const stream = new ReadableStream<Uint8Array>({
                pull() {
                    pulled = true
                },
                cancel() {
                    cancelled = true
                },
            }, { highWaterMark: 0 })
            await expect(all(await ep.process({ source: { stream, mimeType: 'video/mp2t', live: true } }))).rejects.toThrow()
            await eventually(() => cancelled)
            expect(pulled).toBe(false)
            await ep.disconnect()
        })

        test('a path refused before its send lets go of its opened file', async () => {
            fake.refusals = ['invalid_request']
            let cancelled = false
            const resolvePath = async () => ({
                stream: new ReadableStream<Uint8Array>({ cancel: () => void (cancelled = true) }, { highWaterMark: 0 }),
                mimeType: 'video/mp4',
                size: undefined,
            })
            const ep = endpoint({ platformSupport: { resolvePath } })
            await ep.connect()
            await expect(all(await ep.process({ source: { path: '/a/clip.mp4' } }))).rejects.toThrow(PipelineCommandError)
            await eventually(() => cancelled)
            await ep.disconnect()
        })

        test('a live upload says realTime unless it says paced, and never both (AIW-201)', async () => {
            const ep = endpoint()
            await ep.connect()
            expect(await first(await ep.process({ source: { stream: camera('cam'), mimeType: 'video/mp2t', live: true } }))).toEqual(prediction(0))
            expect(await first(await ep.process({ source: { stream: camera('recorded'), mimeType: 'video/mp2t', live: true, paced: true } }))).toEqual(prediction(0))
            expect(await first(await ep.process({ source: { stream: camera('marked'), mimeType: 'video/mp2t', live: true, realTime: true } }))).toEqual(prediction(0))
            expect(await first(await ep.process({ source: { stream: camera('old paced'), mimeType: 'video/mp2t', live: true, realTime: false } }))).toEqual(prediction(0))
            await all(await ep.process({ source: { stream: camera('file'), mimeType: 'video/mp2t' } }))
            await ep.disconnect()
            // a live source holds its socket, so each went on its own: find them by their bytes
            const by = (bytes: string) => allSources().find(source => media(source['id']) === bytes) as Record<string, any>
            const members = (source: Record<string, any>) => [source['live'], source['paced'], source['realTime']]
            expect(members(by('cam'))).toEqual([true, undefined, true])
            expect(members(by('recorded'))).toEqual([true, true, undefined])
            expect(members(by('marked'))).toEqual([true, undefined, true])
            expect(members(by('old paced'))).toEqual([true, true, undefined])
            expect(members(by('file'))).toEqual([undefined, undefined, undefined])
            expect(warnings).toEqual([])
        })

        test.each([
            ['realTime without live', { realTime: true }],
            ['paced without live', { paced: true }],
            ['paced with realTime', { live: true, paced: true, realTime: true }],
            ['paced: false with realTime: false', { live: true, paced: false, realTime: false }],
        ])('%s rejects before anything is sent', async (_, options) => {
            const ep = endpoint()
            await ep.connect()
            const refused = ep.process({ source: { stream: camera('x'), mimeType: 'video/mp2t', ...options } })
            await expect(refused).rejects.toBeInstanceOf(PipelineCommandError)
            await expect(refused).rejects.toMatchObject({ error: 'invalid_request' })
            await ep.disconnect()
            expect(allSources()).toEqual([])
        })

        test('an older pipeline API gets the paced live upload again without paced, and the stream loses no bytes', async () => {
            fake.knowsPaced = false
            const ep = endpoint()
            await ep.connect()
            expect(await first(await ep.process({ source: { stream: camera('first ', 'file'), mimeType: 'video/mp2t', live: true, paced: true } }))).toEqual(prediction(0))
            expect(await first(await ep.process({ source: { stream: camera('second'), mimeType: 'video/mp2t', live: true, paced: true } }))).toEqual(prediction(0))
            await ep.disconnect()
            const [refused, ...sent] = allSources()
            expect(refused?.['paced']).toBe(true)
            expect(media(refused?.['id'])).toBeUndefined()
            expect(sent.map(source => 'paced' in source || 'realTime' in source)).toEqual([false, false])
            expect(sent.map(source => media(source['id'])).sort()).toEqual(['first file', 'second'])
            expect(warnings.filter(line => line.includes('does not take paced'))).toHaveLength(1)
        })

        test('an older pipeline API gets the live upload again without realTime, and the stream loses no bytes', async () => {
            fake.knowsRealTime = false
            const ep = endpoint()
            await ep.connect()
            expect(await first(await ep.process({ source: { stream: camera('first ', 'camera'), mimeType: 'video/mp2t', live: true, realTime: true } }))).toEqual(prediction(0))
            expect(await first(await ep.process({ source: { stream: camera('second'), mimeType: 'video/mp2t', live: true, realTime: true } }))).toEqual(prediction(0))
            await ep.disconnect()
            const [refused, ...sent] = allSources()
            expect(refused?.['realTime']).toBe(true)
            expect(media(refused?.['id'])).toBeUndefined()
            expect(sent.map(source => 'realTime' in source)).toEqual([false, false])
            expect(sent.map(source => media(source['id'])).sort()).toEqual(['first camera', 'second'])
            expect(warnings.filter(line => line.includes('does not take realTime'))).toHaveLength(1)
        })

        test('live uploads refused together for realTime each go again', async () => {
            fake.knowsRealTime = false
            const ep = endpoint()
            await ep.connect()
            const jobs = await Promise.all([0, 1].map(n => ep.process({ source: { stream: camera(`cam ${n}`), mimeType: 'video/mp2t', live: true, realTime: true } })))
            for (const job of jobs) {
                expect(await first(job)).toEqual(prediction(0))
            }
            await ep.disconnect()
            expect(allSources().filter(source => !('realTime' in source))).toHaveLength(2)
            expect(warnings.filter(line => line.includes('does not take realTime'))).toHaveLength(1)
        })

        test('another invalid_request on a realTime upload still rejects', async () => {
            fake.refusals = ['invalid_request']
            const ep = endpoint()
            await ep.connect()
            await expect(all(await ep.process({ source: { stream: camera('x'), mimeType: 'video/mp2t', live: true, realTime: true } }))).rejects.toThrow(PipelineCommandError)
            await ep.disconnect()
            expect(allSources()).toHaveLength(1)
        })
    })

    test('videoMode goes on an upload’s setSource (AWSU-317)', async () => {
        const ep = endpoint()
        await ep.connect()
        await all(await ep.process({ source: { path: file('clip.mp4', 'mp4 bytes'), videoMode: VideoMode.STREAM } }))
        const stream = new ReadableStream<Uint8Array>({
            start(controller) {
                controller.enqueue(new TextEncoder().encode('video bytes'))
                controller.close()
            },
        })
        await all(await ep.process({ source: { stream, mimeType: 'video/mp4', videoMode: VideoMode.BUFFER } }))
        await all(await ep.process({ source: { path: file('other.mp4', 'mp4 bytes') } }))
        await ep.disconnect()
        const [combined, chunked, unset] = sources(only()) as [Record<string, any>, Record<string, any>, Record<string, any>]
        expect(combined['videoMode']).toBe('stream')
        expect(chunked['videoMode']).toBe('buffer')
        expect(only().combined).toEqual([combined['id'], unset['id']])
        // unset, the pipeline API buffers a video upload that is not live
        expect('videoMode' in unset).toBe(false)
        expect(warnings).toEqual([])
    })

    test.each([
        ['uploadGroup', (ep: WorkerEndpoint, motionDetect: any, path: string) => ep.uploadGroup([path, path], { motionDetect })],
        ['loadFromGroup', (ep: WorkerEndpoint, motionDetect: any) => ep.loadFromGroup(['https://images.example/a.jpg'], { motionDetect })],
        [
            'uploadStreamGroup',
            (ep: WorkerEndpoint, motionDetect: any) => ep.uploadStreamGroup([new Blob(['one'])], ['image/png'], { motionDetect }),
        ],
    ])('%s with motion detection is refused before anything is sent (BUG-327)', async (_name, submit) => {
        const ep = endpoint()
        await ep.connect()
        for (const motionDetect of [{ motionDetect: true }, { motionDetect: false }, { motionGap: 1 }]) {
            const refused = submit(ep, motionDetect, file('a.png', 'one'))
            await expect(refused).rejects.toBeInstanceOf(PipelineCommandError)
            await expect(refused).rejects.toMatchObject({ error: 'invalid_request' })
        }
        // the refusal holds no slot of the endpoint
        expect(await all(await submit(ep, undefined, file('a.png', 'one')))).toEqual([prediction(0), prediction(1)])
        await ep.disconnect()
        expect(sources(only())).toHaveLength(1)
        expect(Object.keys(sources(only())[0] as object).filter(key => key.startsWith('motion'))).toEqual([])
    })

    test('an option not sent warns once per endpoint', async () => {
        const ep = endpoint()
        await ep.connect()
        for (let i = 0; i < 2; i++) {
            await all(await ep.process({ source: { url: 'https://images.example/a.jpg' }, rtspForceNonCompliantUrl: true } as any))
        }
        await ep.disconnect()
        expect(warnings).toEqual(['rtspForceNonCompliantUrl is not sent to the pipeline API and has no effect in pipeline mode'])
        expect(sources(only()).every(s => s['rtspForceNonCompliantUrl'] === undefined)).toBe(true)
    })

    // 3. Session-era methods and the pop

    test('connect opens the socket with the bearer token and sets the pop', async () => {
        const ep = endpoint({ pop: PERSON })
        await ep.connect()
        await ep.disconnect()
        expect(only().protocols).toEqual(['eyepop.v1'])
        expect(only().authorization).toBe('Bearer minted-1')
        expect(pops(only())).toEqual([PERSON])
        expect(fake.exchanges).toEqual(['Bearer the api key'])
    })

    test('changePop sets the pop, and a refused pop rejects and keeps the last one', async () => {
        const ep = endpoint({ pop: PERSON })
        await ep.connect()
        await ep.changePop(VEHICLE)
        expect(ep.pop()).toEqual(VEHICLE)
        fake.popError = 'invalid_request'
        await expect(ep.changePop(PERSON)).rejects.toMatchObject({ error: 'invalid_request' })
        expect(ep.pop()).toEqual(VEHICLE)
        await ep.disconnect()
    })

    // 4. Lifecycle

    test('after an idle close the next job reconnects and sets the pop again', async () => {
        fake.idleAfterDone = true
        const ep = endpoint({ pop: PERSON })
        await ep.connect()
        await all(await ep.process({ source: { url: 'https://images.example/a.jpg' } }))
        await new Promise(resolve => setTimeout(resolve, 50))
        expect(await all(await ep.process({ source: { url: 'https://images.example/b.jpg' } }))).toEqual([prediction(0), prediction(1)])
        await ep.disconnect()
        expect(fake.sockets).toHaveLength(2)
        expect(pops(fake.sockets[1] as FakeSocket)).toEqual([PERSON])
    })

    test('credential_expired reconnects at once with a new token', async () => {
        fake.closes.set(1, [1008, 'credential_expired'])
        const ep = endpoint({ pop: PERSON })
        await ep.connect()
        await expect(all(await ep.process({ source: { url: 'https://images.example/a.jpg' } }))).rejects.toThrow(PipelineSocketClosedError)
        await eventually(() => fake.sockets.length === 2 && pops(fake.sockets[1] as FakeSocket).length === 1)
        expect(fake.sockets.map(s => s.authorization)).toEqual(['Bearer minted-1', 'Bearer minted-2'])
        expect(sources(fake.sockets[1] as FakeSocket)).toEqual([])
        await ep.disconnect()
    })

    test('a job in flight when the pipeline stops fails with the close and is not sent again', async () => {
        fake.closes.set(1, [1011, 'pipeline_stopped'])
        const ep = endpoint()
        await ep.connect()
        const failed = await all(await ep.process({ source: { url: 'https://images.example/a.jpg' } })).catch(e => e)
        expect(failed).toBeInstanceOf(PipelineSocketClosedError)
        expect([failed.code, failed.reason]).toEqual([1011, 'pipeline_stopped'])
        expect(await all(await ep.process({ source: { url: 'https://images.example/b.jpg' } }))).toEqual([prediction(0), prediction(1)])
        await ep.disconnect()
        expect(sources(fake.sockets[1] as FakeSocket).map(s => s['url'])).toEqual(['https://images.example/b.jpg'])
    })

    test('the upgrade waits through 503 with Retry-After', async () => {
        fake.upgradeAnswers.push({ status: 503, headers: { 'Retry-After': '0' } })
        const ep = endpoint()
        await ep.connect()
        await ep.disconnect()
        expect(fake.sockets).toHaveLength(1)
    })

    test('a 401 on the upgrade authenticates again', async () => {
        fake.upgradeAnswers.push({ status: 401 })
        const ep = endpoint()
        await ep.connect()
        await ep.disconnect()
        expect(only().authorization).toBe('Bearer minted-2')
    })

    test('a 401 on the configs authenticates again', async () => {
        fake.configAnswers.push(401)
        const ep = endpoint()
        await ep.connect()
        await ep.disconnect()
        expect(fake.configAuthorizations).toEqual(['Bearer minted-1', 'Bearer minted-2'])
    })

    test('a live source refused overloaded goes once more on a new socket, and twice raises', async () => {
        fake.overloadedLive = 1
        const ep = endpoint()
        await ep.connect()
        const live = await ep.process({ source: { url: 'rtsp://camera.example/stream' } })
        const iterator = live[Symbol.asyncIterator]()
        expect((await iterator.next()).value).toEqual(prediction(0))
        live.cancel()
        expect(fake.sockets).toHaveLength(2)

        fake.overloadedLive = 2
        await expect(all(await ep.process({ source: { url: 'rtsp://camera.example/other' } }))).rejects.toThrow(PipelineCommandError)
        await ep.disconnect()
    })

    test('closes one after another wait longer before each reconnect', async () => {
        // Every socket is closed 1001 shutting_down as it opens: the first reconnect is at once, the
        // next waits a second, the one after two
        fake.closeOnOpen = [1001, 'shutting_down']
        const ep = endpoint()
        await ep.connect()
        await new Promise(resolve => setTimeout(resolve, 500))
        expect(fake.sockets).toHaveLength(2)
        await new Promise(resolve => setTimeout(resolve, 1000))
        expect(fake.sockets).toHaveLength(3)
        await new Promise(resolve => setTimeout(resolve, 1000))
        expect(fake.sockets).toHaveLength(3)
        await ep.disconnect()
    })

    test('a job cancelled before its turn never sends its setSource', async () => {
        const ep = endpoint()
        await ep.connect()
        // the setPop holds the line until it is answered; the job submitted after it waits its turn
        fake.popDelayMs = 200
        const changing = ep.changePop(PERSON)
        const job = await ep.process({ source: { url: 'https://images.example/never.jpg' } })
        job.cancel()
        await changing
        expect(await all(job)).toEqual([])
        await ep.disconnect()
        expect(sources(only())).toEqual([])
    })

    test('a cancelled live job stops its source on the pipeline, and the next job plays', async () => {
        const ep = endpoint()
        await ep.connect()
        const live = await ep.process({ source: { url: 'rtsp://camera.example/stream' } })
        expect((await live[Symbol.asyncIterator]().next()).value).toEqual(prediction(0))
        live.cancel()
        // the live source no longer holds the pipeline's queue
        expect(await all(await ep.process({ source: { url: 'https://images.example/a.jpg' } }))).toEqual([prediction(0), prediction(1)])
        await ep.disconnect()
        expect(only().commands).toContainEqual({ type: 'stopSource', id: sources(only())[0]?.['id'] })
    })

    test('cancelling against a pipeline API without stopSource still ends the job', async () => {
        fake.knowsStopSource = false
        const ep = endpoint()
        await ep.connect()
        const live = await ep.process({ source: { url: 'rtsp://camera.example/stream' } })
        const iterator = live[Symbol.asyncIterator]()
        expect((await iterator.next()).value).toEqual(prediction(0))
        live.cancel()
        expect((await iterator.next()).done).toBe(true)
        await ep.disconnect()
    })

    test('a source that ends with an error rejects', async () => {
        const ep = endpoint()
        await ep.connect()
        await expect(all(await ep.process({ source: { url: 'https://images.example/bad.jpg' } }))).rejects.toThrow(PipelineSourceError)
        await ep.disconnect()
    })

    // 5. Uploads

    test('a small file goes combined', async () => {
        const ep = endpoint()
        await ep.connect()
        expect(await all(await ep.process({ source: { path: file('image.jpg', 'jpeg bytes') } }))).toEqual([prediction(0), prediction(1)])
        await ep.disconnect()
        const [source] = sources(only()) as [Record<string, any>]
        expect(source['upload']).toEqual({ contentType: 'image/jpeg' })
        expect(only().combined).toEqual([source['id']])
        expect(only().media.get(source['id'])?.get(null)?.toString()).toBe('jpeg bytes')
    })

    test('a stream of unknown size goes in chunks within the credit', async () => {
        fake.window = 3
        const stream = new ReadableStream<Uint8Array>({
            start(controller) {
                controller.enqueue(new TextEncoder().encode('video '))
                controller.enqueue(new TextEncoder().encode('bytes'))
                controller.close()
            },
        })
        const ep = endpoint()
        await ep.connect()
        await all(await ep.process({ source: { stream, mimeType: 'video/mp4' } }))
        await ep.disconnect()
        const [source] = sources(only()) as [Record<string, any>]
        expect(only().combined).toEqual([])
        expect(only().media.get(source['id'])?.get(null)?.toString()).toBe('video bytes')
        expect(only().commands).toContainEqual({ type: 'uploaded', id: source['id'] })
    })

    test('a group of files goes combined with each member’s bytes', async () => {
        const ep = endpoint()
        await ep.connect()
        await all(await ep.uploadGroup([file('a.png', 'one'), file('b.jpg', 'two2')]))
        await ep.disconnect()
        const [source] = sources(only()) as [Record<string, any>]
        expect(source['group']).toEqual([{ upload: { contentType: 'image/png', bytes: 3 } }, { upload: { contentType: 'image/jpeg', bytes: 4 } }])
        expect(only().media.get(source['id'])?.get(1)?.toString()).toBe('two2')
    })

    test('a group of streams uploads each member in chunks', async () => {
        const streamOf = (text: string) =>
            new ReadableStream<Uint8Array>({
                start(controller) {
                    controller.enqueue(new TextEncoder().encode(text))
                    controller.close()
                },
            })
        const ep = endpoint()
        await ep.connect()
        await all(await ep.uploadStreamGroup([streamOf('first'), streamOf('second')], ['image/png', 'image/jpeg']))
        await ep.disconnect()
        const [source] = sources(only()) as [Record<string, any>]
        expect(source['group']).toEqual([{ upload: { contentType: 'image/png' } }, { upload: { contentType: 'image/jpeg' } }])
        expect(only().media.get(source['id'])?.get(0)?.toString()).toBe('first')
        expect(only().commands).toContainEqual({ type: 'uploaded', id: source['id'], member: 1 })
    })

    test('loadFromGroup and an asset name their source; no version or mode is sent', async () => {
        const ep = endpoint()
        await ep.connect()
        await all(await ep.loadFromGroup(['https://images.example/a.jpg', 'https://images.example/b.jpg']))
        await all(await ep.process({ source: { assetUuid: 'an-asset' } }))
        await ep.disconnect()
        const [group, asset] = sources(only()) as [Record<string, any>, Record<string, any>]
        expect(group['group']).toEqual([{ url: 'https://images.example/a.jpg' }, { url: 'https://images.example/b.jpg' }])
        expect(asset['assetUuid']).toBe('an-asset')
        expect(group['mode']).toBeUndefined()
        expect(group['version']).toBeUndefined()
    })

    describe('an upload that ends early sends its uploaded, so the next upload on the socket goes', () => {
        const streamOf = (text: string) =>
            new ReadableStream<Uint8Array>({
                start(controller) {
                    controller.enqueue(new TextEncoder().encode(text))
                    controller.close()
                },
            })

        // Fails the test instead of hanging it when the socket's upload line is stuck.
        async function within<T>(promise: Promise<T>, ms: number = 2000): Promise<T> {
            let timer: ReturnType<typeof setTimeout> | undefined
            const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error('the upload line is stuck')), ms)))
            try {
                return await Promise.race([promise, late])
            } finally {
                clearTimeout(timer)
            }
        }

        beforeEach(() => {
            // The client sends its whole credit, and the source ends before it gets any more.
            fake.window = 4
            fake.returnCredit = false
        })

        test('after its source ended with an error', async () => {
            fake.failUploadAfter = 4
            const ep = endpoint({ pipelineSockets: 1 })
            await ep.connect()
            await expect(all(await ep.process({ source: { stream: streamOf('ten bytes!'), mimeType: 'video/mp4' } }))).rejects.toThrow(PipelineSourceError)
            fake.failUploadAfter = null
            fake.returnCredit = true
            expect(await within(all(await ep.process({ source: { stream: streamOf('second'), mimeType: 'video/mp4' } })))).toEqual([prediction(0), prediction(1)])
            await ep.disconnect()
            const [failed, second] = sources(only()) as [Record<string, any>, Record<string, any>]
            expect(only().commands).toContainEqual({ type: 'uploaded', id: failed['id'] })
            expect(only().media.get(second['id'])?.get(null)?.toString()).toBe('second')
            expect(fake.sockets).toHaveLength(1)
        })

        test('for the group member that was sending', async () => {
            fake.failUploadAfter = 4
            const ep = endpoint({ pipelineSockets: 1 })
            await ep.connect()
            await expect(all(await ep.uploadStreamGroup([streamOf('ten bytes!'), streamOf('other')], ['image/png', 'image/png']))).rejects.toThrow(PipelineSourceError)
            fake.failUploadAfter = null
            fake.returnCredit = true
            expect(await within(all(await ep.process({ source: { stream: streamOf('second'), mimeType: 'video/mp4' } })))).toEqual([prediction(0), prediction(1)])
            await ep.disconnect()
            const id = sources(only())[0]?.['id']
            const uploaded = only().commands.filter(c => c['type'] === 'uploaded' && c['id'] === id)
            // the member that never got its send left the line with its source
            expect(uploaded).toEqual([{ type: 'uploaded', id, member: 0 }])
        })

        test('after its job was cancelled', async () => {
            const ep = endpoint({ pipelineSockets: 1 })
            await ep.connect()
            const cancelled = await ep.process({ source: { stream: streamOf('ten bytes!'), mimeType: 'video/mp4' } })
            const id = await within(
                (async () => {
                    await eventually(() => (only().media.get(sources(only())[0]?.['id'])?.get(null)?.length ?? 0) === 4)
                    return sources(only())[0]?.['id']
                })(),
            )
            cancelled.cancel()
            fake.returnCredit = true
            expect(await within(all(await ep.process({ source: { stream: streamOf('second'), mimeType: 'video/mp4' } })))).toEqual([prediction(0), prediction(1)])
            await ep.disconnect()
            expect(only().commands).toContainEqual({ type: 'stopSource', id })
            expect(only().commands).toContainEqual({ type: 'uploaded', id })
        })

        // A caller's stream that sends its first bytes and then neither sends more nor closes.
        const stalled = (text: string) =>
            new ReadableStream<Uint8Array>({
                start(controller) {
                    controller.enqueue(new TextEncoder().encode(text))
                },
            })

        test('while the stream waits for its next chunk, once its source ended', async () => {
            fake.returnCredit = true
            fake.window = 16
            fake.failUploadAfter = 4
            const ep = endpoint({ pipelineSockets: 1 })
            await ep.connect()
            await expect(within(all(await ep.process({ source: { stream: stalled('four'), mimeType: 'video/mp4' } })))).rejects.toThrow(PipelineSourceError)
            fake.failUploadAfter = null
            expect(await within(all(await ep.process({ source: { stream: streamOf('second'), mimeType: 'video/mp4' } })))).toEqual([prediction(0), prediction(1)])
            await ep.disconnect()
            const failed = sources(only())[0]?.['id']
            expect(only().commands).toContainEqual({ type: 'uploaded', id: failed })
        })

        test('while the stream waits for its next chunk, once its job was cancelled', async () => {
            fake.returnCredit = true
            fake.window = 16
            const ep = endpoint({ pipelineSockets: 1 })
            await ep.connect()
            const cancelled = await ep.process({ source: { stream: stalled('four'), mimeType: 'video/mp4' } })
            await within(eventually(() => (only().media.get(sources(only())[0]?.['id'])?.get(null)?.length ?? 0) === 4))
            const id = sources(only())[0]?.['id']
            cancelled.cancel()
            expect(await within(all(cancelled))).toEqual([])
            expect(await within(all(await ep.process({ source: { stream: streamOf('second'), mimeType: 'video/mp4' } })))).toEqual([prediction(0), prediction(1)])
            await within(ep.disconnect())
            expect(only().commands).toContainEqual({ type: 'stopSource', id })
            expect(only().commands).toContainEqual({ type: 'uploaded', id })
        })

        test('a stream whose job is cancelled before its send is cancelled, never read', async () => {
            fake.returnCredit = true
            fake.window = 16
            const ep = endpoint({ pipelineSockets: 1 })
            await ep.connect()
            // the first upload holds the socket's upload line, so the second waits for its send
            const holding = await ep.process({ source: { stream: stalled('four'), mimeType: 'video/mp4' } })
            await within(eventually(() => (only().media.get(sources(only())[0]?.['id'])?.get(null)?.length ?? 0) === 4))
            let pulled = false
            let cancelledWith: unknown = 'not cancelled'
            const waiting = new ReadableStream<Uint8Array>({
                pull() {
                    pulled = true
                },
                cancel(reason) {
                    cancelledWith = reason
                },
            }, { highWaterMark: 0 })
            const second = await ep.process({ source: { stream: waiting, mimeType: 'video/mp4' } })
            await within(eventually(() => sources(only()).length === 2))
            second.cancel()
            expect(await within(all(second))).toEqual([])
            await within(eventually(() => cancelledWith !== 'not cancelled'))
            expect(pulled).toBe(false)
            holding.cancel()
            await within(all(holding))
            await within(ep.disconnect())
        })

        test('a stream whose job is cancelled before its setSource goes is cancelled, never read', async () => {
            fake.popDelayMs = 300
            const ep = endpoint({ pipelineSockets: 1 })
            await ep.connect()
            let pulled = false
            let cancelled = false
            const waiting = new ReadableStream<Uint8Array>({
                pull() {
                    pulled = true
                },
                cancel() {
                    cancelled = true
                },
            }, { highWaterMark: 0 })
            // a pop change holds the send chain, so the job waits before its setSource
            const changing = ep.changePop(VEHICLE)
            const job = await ep.process({ source: { stream: waiting, mimeType: 'video/mp4' } })
            job.cancel()
            expect(await within(all(job))).toEqual([])
            await within(eventually(() => cancelled))
            expect(pulled).toBe(false)
            await changing
            await within(ep.disconnect())
            expect(sources(only())).toEqual([])
        })

        test('a stream whose cancel never settles does not hold back its job\'s end', async () => {
            fake.returnCredit = true
            fake.window = 16
            fake.failUploadAfter = 4
            const ep = endpoint({ pipelineSockets: 1 })
            await ep.connect()
            const never = new ReadableStream<Uint8Array>({ cancel: () => new Promise<void>(() => undefined) }, { highWaterMark: 0 })
            const job = await ep.uploadStreamGroup([streamOf('ten bytes!'), never], ['image/jpeg', 'image/jpeg'])
            await expect(within(all(job))).rejects.toThrow(PipelineSourceError)
            await within(ep.disconnect())
        })

        test('a stream whose job is cancelled while it waits for credit is cancelled', async () => {
            fake.returnCredit = false
            fake.window = 4
            const ep = endpoint({ pipelineSockets: 1 })
            await ep.connect()
            let cancelled = false
            const big = new ReadableStream<Uint8Array>({
                start(controller) {
                    controller.enqueue(new TextEncoder().encode('more than four bytes'))
                },
                cancel() {
                    cancelled = true
                },
            })
            const job = await ep.process({ source: { stream: big, mimeType: 'video/mp4' } })
            await within(eventually(() => (only().media.get(sources(only())[0]?.['id'])?.get(null)?.length ?? 0) === 4))
            job.cancel()
            expect(await within(all(job))).toEqual([])
            await within(eventually(() => cancelled))
            await within(ep.disconnect())
        })

        test('a pipeline API that refuses the late uploaded fails neither a job nor the socket', async () => {
            fake.failUploadAfter = 4
            fake.dropEndedUploads = true
            const ep = endpoint({ pipelineSockets: 1 })
            await ep.connect()
            await expect(all(await ep.process({ source: { stream: streamOf('ten bytes!'), mimeType: 'video/mp4' } }))).rejects.toThrow(PipelineSourceError)
            fake.failUploadAfter = null
            fake.returnCredit = true
            for (const text of ['second', 'third']) {
                expect(await within(all(await ep.process({ source: { stream: streamOf(text), mimeType: 'video/mp4' } })))).toEqual([prediction(0), prediction(1)])
            }
            await ep.disconnect()
            const failed = sources(only())[0]?.['id']
            expect(only().commands).toContainEqual({ type: 'uploaded', id: failed })
            expect(fake.sockets).toHaveLength(1)
            expect(warnings).toEqual([])
        })
    })

    // 6. Concurrency

    test('jobs go out in submission order on one socket', async () => {
        const urls = [0, 1, 2, 3, 4].map(n => `https://images.example/${n}.jpg`)
        const ep = endpoint({ pipelineSockets: 1 })
        await ep.connect()
        const jobs = [await ep.process({ source: { path: file('image.jpg', 'jpeg') } })]
        for (const url of urls) {
            jobs.push(await ep.process({ source: { url } }))
        }
        const results = await Promise.all(jobs.map(all))
        await ep.disconnect()
        expect(results.every(r => r.length === 2)).toBe(true)
        expect(fake.sockets).toHaveLength(1)
        expect(sources(only()).map(s => s['url'])).toEqual([undefined, ...urls])
    })

    test('queue_full with no other source open rejects', async () => {
        fake.refusals.push('queue_full')
        const ep = endpoint({ pipelineSockets: 1 })
        await ep.connect()
        const refused = await all(await ep.process({ source: { url: 'https://images.example/a.jpg' } })).catch(e => e)
        expect(refused).toBeInstanceOf(PipelineCommandError)
        expect(refused.error).toBe('queue_full')
        await ep.disconnect()
    })

    test('a source refused queue_full goes again once another ended', async () => {
        fake.queueFullAt = 2
        fake.sourceDelayMs = 20
        const urls = Array.from({ length: 30 }, (_, n) => `https://images.example/${n}.jpg`)
        const ep = endpoint({ pipelineSockets: 1 })
        await ep.connect()
        const jobs = []
        for (const url of urls) {
            jobs.push(await ep.process({ source: { url } }))
        }
        const results = await Promise.all(jobs.map(all))
        await ep.disconnect()
        expect(results.every(r => r.length === 2)).toBe(true)
        expect(fake.queueFullRefused).toBeGreaterThan(0)
        // While the socket is full each end lets one send go, so no source is refused twice.
        expect(fake.queueFullRefused).toBeLessThanOrEqual(urls.length)
        expect(fake.sockets).toHaveLength(1)
        const sent = sources(only()).map(s => s['url'])
        expect([...new Set(sent)].sort()).toEqual([...urls].sort())
        expect(sent).toHaveLength(urls.length + fake.queueFullRefused)
    })

    test('the end of a cancelled source lets a source refused queue_full go', async () => {
        fake.queueFullAt = 1
        fake.sourceDelayMs = 300
        const ep = endpoint({ pipelineSockets: 1 })
        await ep.connect()
        const slow = await ep.process({ source: { url: 'https://images.example/slow.jpg' } })
        const image = await ep.process({ source: { url: 'https://images.example/a.jpg' } })
        await eventually(() => fake.queueFullRefused === 1)
        slow.cancel()
        expect(await all(image)).toEqual([prediction(0), prediction(1)])
        await ep.disconnect()
    })

    test('a job cancelled while it waits for room ends at once', async () => {
        fake.queueFullAt = 1
        fake.sourceDelayMs = 300
        const ep = endpoint({ pipelineSockets: 1 })
        await ep.connect()
        const slow = await ep.process({ source: { url: 'https://images.example/slow.jpg' } })
        const image = await ep.process({ source: { url: 'https://images.example/a.jpg' } })
        await eventually(() => fake.queueFullRefused === 1)
        image.cancel()
        expect(await all(image)).toEqual([])
        // only the slow job runs on
        await eventually(() => ep.pendingJobs() === 1)
        expect(await all(slow)).toEqual([prediction(0), prediction(1)])
        await ep.disconnect()
        expect(fake.queueFullRefused).toBe(1)
        expect(sources(only()).map(s => s['url'])).toEqual(['https://images.example/slow.jpg', 'https://images.example/a.jpg'])
    })

    test('a source cancelled before its queue_full refusal arrives is not counted as open', async () => {
        fake.queueFullAt = 1
        fake.queueFullDelayMs = 50
        // Far longer than the refusal's delay, so the refusal arrives before the slow source ends.
        fake.sourceDelayMs = 500
        const ep = endpoint({ pipelineSockets: 1 })
        await ep.connect()
        const slow = await ep.process({ source: { url: 'https://images.example/slow.jpg' } })
        const image = await ep.process({ source: { url: 'https://images.example/a.jpg' } })
        await eventually(() => sources(only()).length === 2)
        image.cancel()
        expect(await all(image)).toEqual([])
        // The refusal arrives after the cancel, before the slow source ends.
        expect(await all(slow)).toEqual([prediction(0), prediction(1)])
        // With none of the endpoint's sources open, the refusal rejects instead of waiting for room.
        fake.refusals.push('queue_full')
        const refused = await all(await ep.process({ source: { url: 'https://images.example/b.jpg' } })).catch(e => e)
        expect(refused).toBeInstanceOf(PipelineCommandError)
        expect(refused.error).toBe('queue_full')
        await ep.disconnect()
    })

    test('a send waiting for room goes once the last source in flight is refused', async () => {
        fake.sourceDelayMs = 200
        const ep = endpoint({ pipelineSockets: 1 })
        await ep.connect()
        const slow = await ep.process({ source: { url: 'https://images.example/slow.jpg' } })
        await eventually(() => sources(only()).length === 1)
        await new Promise(resolve => setTimeout(resolve, 20))
        // a is refused at once while slow plays, and waits for room behind b; b's refusal comes after slow ended.
        fake.refusals.push('queue_full')
        fake.queueFullAt = 1
        fake.queueFullDelayMs = 400
        const jobs = await Promise.all(['a', 'b'].map(name => ep.process({ source: { url: `https://images.example/${name}.jpg` } })))
        const results = await Promise.all([slow, ...jobs].map(all))
        expect(results).toEqual([0, 1, 2].map(() => [prediction(0), prediction(1)]))
        expect(sources(only()).filter(source => source['url'] === 'https://images.example/a.jpg')).toHaveLength(2)
        await ep.disconnect()
    })

    test('sources refused with none taken reject instead of sending each other again', async () => {
        fake.queueFullAt = 0
        const ep = endpoint({ pipelineSockets: 1 })
        await ep.connect()
        const jobs = await Promise.all(['a', 'b'].map(name => ep.process({ source: { url: `https://images.example/${name}.jpg` } })))
        const refused = await Promise.all(jobs.map(job => all(job).catch(e => e)))
        expect(refused.map(e => e.error)).toEqual(['queue_full', 'queue_full'])
        expect(fake.queueFullRefused).toBe(2)
        await ep.disconnect()
    })

    test('a source refused for another reason is not counted as open', async () => {
        fake.refusals.push('invalid_request')
        const ep = endpoint({ pipelineSockets: 1 })
        await ep.connect()
        expect((await all(await ep.process({ source: { url: 'https://images.example/a.jpg' } })).catch(e => e)).error).toBe('invalid_request')
        fake.refusals.push('queue_full')
        expect((await all(await ep.process({ source: { url: 'https://images.example/b.jpg' } })).catch(e => e)).error).toBe('queue_full')
        await ep.disconnect()
    })

    test('an upload from a stream refused queue_full rejects', async () => {
        fake.queueFullAt = 1
        fake.sourceDelayMs = 300
        const ep = endpoint({ pipelineSockets: 1 })
        await ep.connect()
        const slow = await ep.process({ source: { url: 'https://images.example/slow.jpg' } })
        const stream = new ReadableStream<Uint8Array>({
            start(controller) {
                controller.enqueue(new TextEncoder().encode('jpeg bytes'))
                controller.close()
            },
        })
        // Its first bytes were read for the refused send; it cannot be sent again whole.
        const refused = await all(await ep.process({ source: { stream, mimeType: 'image/jpeg' } })).catch(e => e)
        expect(refused).toBeInstanceOf(PipelineCommandError)
        expect(refused.error).toBe('queue_full')
        await all(slow)
        await ep.disconnect()
    })

    test('a batch spreads over pipelineSockets sockets, each with the pop', async () => {
        let release!: () => void
        fake.sourceGate = new Promise(resolve => (release = resolve))
        const urls = Array.from({ length: 12 }, (_, n) => `https://images.example/${n}.jpg`)
        const ep = endpoint({ pop: PERSON })
        await ep.connect()
        const jobs = []
        for (const url of urls) {
            jobs.push(await ep.process({ source: { url } }))
        }
        // No source ends before the fake has every one of them.
        await eventually(() => fake.sockets.flatMap(sources).length === urls.length)
        release()
        const results = await Promise.all(jobs.map(all))
        await ep.disconnect()
        expect(results.every(r => r.length === 2)).toBe(true)
        expect(fake.sockets).toHaveLength(PIPELINE_SOCKETS)
        expect(PIPELINE_SOCKETS).toBe(4)
        expect(fake.sockets.every(socket => JSON.stringify(pops(socket)) === JSON.stringify([PERSON]))).toBe(true)
        // Each job went on the socket with the fewest open sources, and none ended meanwhile.
        expect(fake.sockets.map(socket => sources(socket).length)).toEqual([3, 3, 3, 3])
        expect(fake.sockets.flatMap(socket => sources(socket).map(s => s['url'])).sort()).toEqual([...urls].sort())
    })

    test('jobs one after another stay on one socket', async () => {
        const ep = endpoint()
        await ep.connect()
        for (const n of [0, 1, 2]) {
            expect(await all(await ep.process({ source: { url: `https://images.example/${n}.jpg` } }))).toEqual([prediction(0), prediction(1)])
        }
        await ep.disconnect()
        expect(fake.sockets).toHaveLength(1)
    })

    test('changePop reaches every open socket', async () => {
        fake.sourceDelayMs = 200
        const ep = endpoint({ pop: PERSON })
        await ep.connect()
        const jobs = []
        for (const n of [0, 1, 2, 3]) {
            jobs.push(await ep.process({ source: { url: `https://images.example/${n}.jpg` } }))
        }
        await Promise.all(jobs.map(all))
        await ep.changePop(VEHICLE)
        await ep.disconnect()
        expect(fake.sockets).toHaveLength(4)
        expect(fake.sockets.every(socket => JSON.stringify(pops(socket)) === JSON.stringify([PERSON, VEHICLE]))).toBe(true)
    })

    test('changePop goes on to the other sockets when one closes under it', async () => {
        fake.sourceDelayMs = 200
        const ep = endpoint({ pop: PERSON })
        await ep.connect()
        const batch = async () => {
            const jobs = []
            for (const n of [0, 1, 2, 3]) {
                jobs.push(await ep.process({ source: { url: `https://images.example/${n}.jpg` } }))
            }
            await Promise.all(jobs.map(all))
        }
        await batch()
        fake.closeOnPop = 1
        await ep.changePop(VEHICLE)
        await batch()
        await ep.disconnect()
        expect(fake.sockets).toHaveLength(5)
        expect(ep.pop()).toEqual(VEHICLE)
        // The sockets after the closed one get the new pop, and so does the one opened in its place.
        expect(fake.sockets.map(socket => pops(socket).slice(-1)[0])).toEqual([VEHICLE, VEHICLE, VEHICLE, VEHICLE, VEHICLE])
    })

    test('changePop skips a socket that closed while it set the pop on another', async () => {
        fake.sourceDelayMs = 200
        const ep = endpoint({ pop: PERSON })
        await ep.connect()
        const jobs = []
        for (const n of [0, 1, 2, 3]) {
            jobs.push(await ep.process({ source: { url: `https://images.example/${n}.jpg` } }))
        }
        await Promise.all(jobs.map(all))
        fake.popDelayMs = 200
        const changed = ep.changePop(VEHICLE)
        await new Promise(resolve => setTimeout(resolve, 50))
        fake.closeSocket(3)
        await changed
        await ep.disconnect()
        expect(ep.pop()).toEqual(VEHICLE)
    })

    test('another socket the pipeline API refuses does not hold up the job', async () => {
        fake.sourceDelayMs = 200
        const ep = endpoint()
        await ep.connect()
        fake.upgradeAnswers.push({ status: 503, headers: { 'Retry-After': '5' } })
        const started = Date.now()
        const jobs = []
        for (const n of [0, 1]) {
            jobs.push(await ep.process({ source: { url: `https://images.example/${n}.jpg` } }))
        }
        const results = await Promise.all(jobs.map(all))
        await ep.disconnect()
        expect(results.every(r => r.length === 2)).toBe(true)
        // the second job went on the open socket instead of waiting 5 s
        expect(Date.now() - started).toBeLessThan(2000)
        expect(fake.sockets).toHaveLength(1)
    })

    test('a socket that finishes opening after disconnect started is closed', async () => {
        fake.closes.set(1, [1001, 'shutting_down'])
        const ep = endpoint()
        await ep.connect()
        fake.upgradeDelayMs = 300
        // The close reopens the socket at once; disconnect starts while that upgrade is held.
        const closed = await all(await ep.process({ source: { url: 'https://images.example/0.jpg' } })).catch(e => e)
        expect(closed).toBeInstanceOf(PipelineSocketClosedError)
        await eventually(() => fake.upgrades === 2)
        await ep.disconnect()
        await new Promise(resolve => setTimeout(resolve, 500))
        expect(fake.openSockets).toBe(0)
    })

    test('after the pipeline API refused another socket, the next jobs do not ask again at once', async () => {
        fake.sourceDelayMs = 50
        const ep = endpoint()
        await ep.connect()
        fake.upgradeAnswers.push({ status: 503 }, { status: 503 }, { status: 503 })
        const jobs = []
        for (const n of [0, 1, 2, 3, 4, 5, 6, 7]) {
            jobs.push(await ep.process({ source: { url: `https://images.example/${n}.jpg` } }))
        }
        const results = await Promise.all(jobs.map(all))
        await ep.disconnect()
        expect(results.every(r => r.length === 2)).toBe(true)
        expect(fake.upgradeAnswers).toHaveLength(2)
        expect(fake.sockets).toHaveLength(1)
    })

    test('a camera gets a socket of its own, and no image of a batch queues behind it', async () => {
        fake.sourceDelayMs = 50
        const ep = endpoint()
        await ep.connect()
        const live = await ep.process({ source: { url: 'rtsp://camera.example/stream' } })
        expect((await live[Symbol.asyncIterator]().next()).value).toEqual(prediction(0))
        const jobs = []
        for (const n of [0, 1, 2, 3, 4, 5, 6, 7]) {
            jobs.push(await ep.process({ source: { url: `https://images.example/${n}.jpg` } }))
        }
        const results = await Promise.all(jobs.map(all))
        live.cancel()
        await ep.disconnect()
        expect(results.every(r => r.length === 2)).toBe(true)
        expect(sources(only()).map(s => s['url'])).toEqual(['rtsp://camera.example/stream'])
        expect(fake.sockets).toHaveLength(1 + PIPELINE_SOCKETS)
    })

    // Handing a session to another endpoint

    test('a client built from a pipeline mode session runs in pipeline mode with the session token', async () => {
        const server = endpoint()
        await server.connect()
        const shared = JSON.parse(JSON.stringify(await server.session()))
        expect(shared.isPipelineMode).toBe(true)
        // the token's own expiry: the fake mints tokens for an hour, less the minute the SDK keeps in hand
        expect(shared.validUntil).toBeGreaterThan(Date.now() + 58 * 60 * 1000)
        expect(shared.validUntil).toBeLessThan(Date.now() + 60 * 60 * 1000)

        const client = EyePop.workerEndpoint({ session: shared, logger: pino({ level: 'silent' }) })
        expect(inPipelineMode(client)).toBe(true)
        expect((client as any)._limit.getPermits()).toBe(256)
        await client.connect()
        expect(await all(await client.process({ source: { url: 'https://images.example/a.jpg' } }))).toEqual([prediction(0), prediction(1)])
        await client.disconnect()
        await server.disconnect()
        expect(fake.sockets.map(s => s.authorization)).toEqual(['Bearer minted-1', 'Bearer minted-1'])
        expect(fake.exchanges).toHaveLength(1)
    })

    test('a client built from a worker session stays in session mode', () => {
        const session = { eyepopUrl: fake.url, accessToken: 't', validUntil: Date.now() + 60000, popId: 'transient', baseUrl: fake.url, pipelineId: 'p', isPipelineMode: false }
        expect(EyePop.workerEndpoint({ session: session as any }).backend()).toBeInstanceOf(SessionBackend)
    })

    test('a session that does not say its mode is a worker session', () => {
        const session = { eyepopUrl: fake.url, accessToken: 't', validUntil: Date.now() + 60000, popId: 'transient', baseUrl: fake.url, pipelineId: 'p' }
        expect(EyePop.workerEndpoint({ session: session as any }).backend()).toBeInstanceOf(SessionBackend)
    })

    test('a login token session, which names no worker session, gets the default: pipeline mode', () => {
        const session = { eyepopUrl: fake.url, accessToken: 't', validUntil: Date.now() + 60000 }
        expect(inPipelineMode(EyePop.workerEndpoint({ auth: { session } as any }))).toBe(true)
    })

    test('a login token session follows EYEPOP_PIPELINE_MODE=false', () => {
        process.env['EYEPOP_PIPELINE_MODE'] = 'false'
        const session = { eyepopUrl: fake.url, accessToken: 't', validUntil: Date.now() + 60000 }
        expect(EyePop.workerEndpoint({ auth: { session } as any }).backend()).toBeInstanceOf(SessionBackend)
    })

    test('an explicit isPipelineMode wins over the session it is built from', () => {
        const session = { eyepopUrl: fake.url, accessToken: 't', validUntil: Date.now() + 60000, popId: 'transient', baseUrl: fake.url, pipelineId: undefined, isPipelineMode: true }
        expect(EyePop.workerEndpoint({ session: session as any, isPipelineMode: false }).backend()).toBeInstanceOf(SessionBackend)
    })

    test('a client built from a pipeline mode session refuses a worker session named by the environment', () => {
        process.env['EYEPOP_SESSION_UUID'] = 'a-session'
        const session = { eyepopUrl: fake.url, accessToken: 't', validUntil: Date.now() + 60000, popId: 'transient', baseUrl: fake.url, pipelineId: undefined, isPipelineMode: true }
        expect(refusal(() => EyePop.workerEndpoint({ session: session as any }))).toMatchObject({ problem: 'session_options', options: ['sessionUuid'] })
    })

    test('a worker session says it is not in pipeline mode', async () => {
        const backend = new SessionBackend({
            options: { popId: 'transient' },
            credentialSession: async () => ({ eyepopUrl: fake.url, accessToken: 't', validUntil: 1 }),
        } as any)
        ;(backend as any)._baseUrl = fake.url
        expect((await backend.session()).isPipelineMode).toBe(false)
    })

    // WHIP over the socket

    test('a media stream is a whip source signalled with whipIceServers, whipOffer and whipIce', async () => {
        const stopped: string[] = []
        const track = { stop: () => stopped.push('track') }
        const mediaStream = { getTracks: () => [track] } as unknown as MediaStream
        const peers: any[] = []
        class FakePeerConnection {
            onicecandidate: ((evt: any) => void) | null = null
            remote: any = null
            constructor(readonly config: any) {
                peers.push(this)
            }
            addTrack() {}
            async createOffer() {
                return { type: 'offer', sdp: 'v=0\r\na=ice-ufrag:u\r\na=ice-pwd:p\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n' }
            }
            async setLocalDescription() {
                this.onicecandidate?.({ candidate: { candidate: 'candidate:1 1 udp 1 10.0.0.1 9 typ host', sdpMLineIndex: 0 } })
            }
            async setRemoteDescription(answer: any) {
                this.remote = answer
            }
            close() {}
        }
        ;(globalThis as any).RTCPeerConnection = FakePeerConnection
        try {
            const ep = endpoint()
            await ep.connect()
            const live = await ep.process({ source: { mediaStream } })
            const iterator = live[Symbol.asyncIterator]()
            expect((await iterator.next()).value).toEqual(prediction(0))
            await eventually(() => only().commands.some(c => c['type'] === 'whipIce'))
            live.cancel()
            await ep.disconnect()
        } finally {
            delete (globalThis as any).RTCPeerConnection
        }
        const [source] = sources(only()) as [Record<string, any>]
        const ingressId = source['whip']['ingressId']
        const whip = only().commands.filter(c => String(c['type']).startsWith('whip'))
        expect(whip.map(c => c['type'])).toEqual(['whipIceServers', 'whipOffer', 'whipIce'])
        expect(whip.every(c => c['ingressId'] === ingressId)).toBe(true)
        expect(whip[2]?.['fragment']).toContain('a=candidate:1 1 udp 1 10.0.0.1 9 typ host')
        expect(peers[0].config.iceServers[0].urls).toEqual(['stun:stun.example:3478'])
        expect(peers[0].remote.sdp).toMatch(/^answer to v=0/)
        expect(stopped).toEqual(['track'])
    })

    test('a whip whose WebRTC connection fails ends the job with the failure and stops its source', async () => {
        const mediaStream = { getTracks: () => [{ stop: () => {} }] } as unknown as MediaStream
        class FailingPeerConnection {
            onicecandidate: ((evt: any) => void) | null = null
            oniceconnectionstatechange: (() => void) | null = null
            iceConnectionState = 'new'
            constructor(readonly config: any) {}
            addTrack() {}
            async createOffer() {
                return { type: 'offer', sdp: 'v=0\r\na=ice-ufrag:u\r\na=ice-pwd:p\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n' }
            }
            async setLocalDescription() {}
            async setRemoteDescription() {
                // As a browser does once no candidate pair connects.
                setTimeout(() => {
                    this.iceConnectionState = 'failed'
                    this.oniceconnectionstatechange?.()
                }, 10)
            }
            close() {}
        }
        ;(globalThis as any).RTCPeerConnection = FailingPeerConnection
        let failure: unknown = null
        try {
            const ep = endpoint()
            await ep.connect()
            const live = await ep.process({ source: { mediaStream } })
            try {
                for await (const _ of live) {
                    // the fake's predictions until the failure
                }
            } catch (error) {
                failure = error
            }
            await ep.disconnect()
        } finally {
            delete (globalThis as any).RTCPeerConnection
        }
        expect(String(failure)).toMatch(/WebRTC connection of whip ingress .* failed/)
        expect(only().commands).toContainEqual({ type: 'stopSource', id: sources(only())[0]?.['id'] })
    })

    // Compute units

    test("a job's milliComputeUnits are its source's total", async () => {
        fake.usages = [300, 650]
        fake.milliComputeUnits = 700
        const ep = endpoint()
        await ep.connect()
        const job = await ep.process({ source: { url: 'https://images.example/a.jpg' } })
        expect(await all(job)).toEqual([prediction(0), prediction(1)])
        expect(job.milliComputeUnits).toBe(700)
        await ep.disconnect()
    })

    test('the last usage is the total when the end reports none', async () => {
        fake.usages = [300]
        const ep = endpoint()
        await ep.connect()
        const job = await ep.process({ source: { url: 'https://images.example/a.jpg' } })
        await all(job)
        expect(job.milliComputeUnits).toBe(300)
        await ep.disconnect()
    })

    test('a job without usage has no milliComputeUnits', async () => {
        const ep = endpoint()
        await ep.connect()
        const job = await ep.process({ source: { url: 'https://images.example/a.jpg' } })
        await all(job)
        expect(job.milliComputeUnits).toBeUndefined()
        await ep.disconnect()
    })

    test('a failed job keeps what its calls used', async () => {
        fake.milliComputeUnits = 40
        const ep = endpoint()
        await ep.connect()
        const job = await ep.process({ source: { url: 'https://images.example/bad.jpg' } })
        await expect(all(job)).rejects.toBeInstanceOf(PipelineSourceError)
        expect(job.milliComputeUnits).toBe(40)
        await ep.disconnect()
    })
})

jest.setTimeout(20000)
