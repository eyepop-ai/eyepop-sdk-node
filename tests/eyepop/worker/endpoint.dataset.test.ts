import { DATASET_MAX_STREAM_CHARS, EyePop, MediaReadError, PipelineCommandError, Prediction, ResultStream, VideoMode, WorkerEndpoint } from '../../../src/eyepop'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, test } from '@jest/globals'
import { MockServer } from 'jest-mock-server'
import { pino } from 'pino'
import { v4 as uuidv4 } from 'uuid'
import { datasetStatusOf, FakePipelineApi, FakeSocket, sources } from './pipeline_fake'

// Recording a source into a Dataset API dataset (AIW-236; eyepop-instance spec 029).

const ENV = [
    'EYEPOP_URL',
    'EYEPOP_API_KEY',
    'EYEPOP_POP_ID',
    'EYEPOP_SESSION_UUID',
    'EYEPOP_SESSION_NAME',
    'EYEPOP_PIPELINE_IMAGE',
    'EYEPOP_PIPELINE_VERSION',
    'EYEPOP_PIPELINE_MODE',
    'EYEPOP_LOCAL_MODE',
    'EYEPOP_ENV',
]

const DATASET = '06b22d203f8f776b80006951157417ea'

async function all(stream: ResultStream): Promise<Prediction[]> {
    const results: Prediction[] = []
    for await (const result of stream) {
        results.push(result)
    }
    return results
}

async function rejection<E>(work: Promise<unknown>, type: new (...args: any[]) => E): Promise<E> {
    try {
        await work
    } catch (error) {
        expect(error).toBeInstanceOf(type)
        return error as E
    }
    throw new Error('done without a refusal')
}

// the error's code alone: a group is refused for the same bad values as a single source, and the sends are proved by the tests that send
const invalidCode = async (work: Promise<unknown>): Promise<void> => {
    const error = await rejection(work, PipelineCommandError)
    expect(error.error).toBe('invalid_request')
}

const invalid = async (work: Promise<unknown>): Promise<string> => {
    const error = await rejection(work, PipelineCommandError)
    expect(error.error).toBe('invalid_request')
    return error.detail
}

// A mocked route's fixed JSON answer. Koa answers through the request's context, so this fixture is where a test sets it.
function answerJson(status: number, body: unknown): (ctx: { status: number; type: string; body: unknown }) => void {
    return ctx => {
        ctx.status = status
        ctx.type = 'application/json'
        ctx.body = JSON.stringify(body)
    }
}

describe('dataset recording in pipeline mode (AIW-236)', () => {
    let fake: FakePipelineApi
    let saved: Record<string, string | undefined>
    let ep: WorkerEndpoint

    beforeEach(async () => {
        saved = Object.fromEntries(ENV.map(name => [name, process.env[name]]))
        ENV.forEach(name => delete process.env[name])
        fake = new FakePipelineApi()
        await fake.start()
        ep = EyePop.workerEndpoint({ eyepopUrl: fake.url, apiKey: 'the api key', isPipelineMode: true, logger: pino({ level: 'silent' }) })
        await ep.connect()
    })

    afterEach(async () => {
        await ep.disconnect()
        await fake.stop()
        ENV.forEach(name => (saved[name] === undefined ? delete process.env[name] : (process.env[name] = saved[name])))
    })

    const only = (): FakeSocket => fake.sockets[0] as FakeSocket

    test('dataset goes on the setSource with the members given, and the job gets its mediaId without mediaCacheSeconds', async () => {
        const full = await ep.process({ source: { url: 'https://videos.example/a.mp4' }, dataset: { uuid: DATASET, annotate: false, popName: 'sdk-node' } })
        await all(full)
        const bare = await ep.process({ source: { url: 'https://videos.example/b.mp4' }, dataset: { uuid: '1c3e5a7b-0000-4000-8000-00000000abcd' }, mediaCacheSeconds: 600 })
        await all(bare)
        const plain = await ep.process({ source: { url: 'https://videos.example/c.mp4' } })
        await all(plain)
        const [first, second, third] = sources(only()) as [Record<string, any>, Record<string, any>, Record<string, any>]
        expect(first['dataset']).toEqual({ uuid: DATASET, annotate: false, popName: 'sdk-node' })
        // the server records for 3600 s by itself; the SDK sends no retention it was not given
        expect(first).not.toHaveProperty('mediaCacheSeconds')
        expect(second['dataset']).toEqual({ uuid: '1c3e5a7b-0000-4000-8000-00000000abcd' })
        expect(second['mediaCacheSeconds']).toBe(600)
        expect(third).not.toHaveProperty('dataset')
        expect(full.mediaId).toBe(`v1.media-of-${first['id']}`)
        expect(plain.mediaId).toBeUndefined()
    })

    test('an asset source with dataset is refused before anything is sent', async () => {
        await invalidCode(ep.process({ source: { assetUuid: 'an-asset' }, dataset: { uuid: DATASET } }))
        await invalidCode(ep.process({ source: { assetUuid: 'an-asset' }, dataset: { uuid: DATASET }, mediaCacheSeconds: 60 }))
        expect(fake.sockets.length === 0 || sources(only()).length === 0).toBe(true)
    })

    test('an asset source without dataset still runs', async () => {
        await all(await ep.process({ source: { assetUuid: 'an-asset' } }))
        const [command] = sources(only()) as [Record<string, any>]
        expect(command['assetUuid']).toBe('an-asset')
        expect(command).not.toHaveProperty('dataset')
    })

    test('what the pipeline API refuses as invalid_request is refused before anything is sent', async () => {
        const url = { url: 'https://videos.example/a.mp4' }
        expect(await invalid(ep.process({ source: url, dataset: { uuid: 'not-a-uuid' } }))).toContain('is not a uuid')
        expect(await invalid(ep.process({ source: url, dataset: { uuid: DATASET, popName: '-leading-dash' } }))).toContain('popName must start with a letter or digit')
        expect(await invalid(ep.process({ source: url, dataset: { uuid: DATASET, popName: 'has space' } }))).toContain('popName must start with a letter or digit')
        // 43 three-byte characters are 129 bytes, though 43 characters
        expect(await invalid(ep.process({ source: url, dataset: { uuid: DATASET, popName: '€'.repeat(43) } }))).toContain('longer than 128 bytes')
        expect(await invalid(ep.process({ source: url, dataset: { uuid: DATASET, extra: 1 } as any }))).toContain('member "extra"')
        await invalidCode(ep.process({ source: url, dataset: { uuid: DATASET, stream_id: 'cam-7' } as any }))
        expect(await invalid(ep.process({ source: url, dataset: { uuid: DATASET }, mediaCacheSeconds: 599 }))).toContain('below the 600')
        await invalidCode(ep.loadFromGroup(['https://images.example/a.jpg'], { dataset: { uuid: 'not-a-uuid' }, events: ['prediction.made'] }))
        await invalidCode(ep.uploadGroup(['./tests/test.jpg'], { dataset: { uuid: DATASET }, mediaCacheSeconds: 599, events: ['prediction.made'] }))
        expect(sources(only())).toEqual([])
    })

    test('process() with ProcessParams members and no source throws, naming source, instead of dropping them (#316)', async () => {
        await expect(ep.process({ path: './tests/test.jpg', dataset: { uuid: DATASET }, mediaCacheSeconds: 600 } as any)).rejects.toThrow(/"dataset".* with a "source"/)
        expect(sources(only())).toEqual([])
        // a V1 source alone, and the V1 call with its component params, still go
        await all(await ep.process({ url: 'https://images.example/a.jpg' }))
        await all(await ep.process({ url: 'https://images.example/b.jpg' }, []))
        expect(sources(only())).toHaveLength(2)
    })

    test('a group sends dataset and mediaCacheSeconds on its setSource (AIW-231)', async () => {
        const recorded = await ep.loadFromGroup(['https://images.example/a.jpg', 'https://images.example/b.jpg'], {
            dataset: { uuid: DATASET, popName: 'sdk-node' },
            mediaCacheSeconds: 900,
            mediaCacheReencode: true,
            events: ['prediction.made'],
        })
        await all(recorded)
        const uploaded = await ep.uploadStreamGroup([new Blob([new Uint8Array([1, 2, 3])]), new Blob([new Uint8Array([4, 5, 6])])], ['image/jpeg', 'image/jpeg'], {
            dataset: { uuid: DATASET },
            mediaCacheSeconds: 600,
            events: ['prediction.made'],
        })
        await all(uploaded)
        const [first, second] = sources(only()) as [Record<string, any>, Record<string, any>]
        expect(first['group']).toHaveLength(2)
        expect(first['dataset']).toEqual({ uuid: DATASET, popName: 'sdk-node' })
        expect(first['mediaCacheSeconds']).toBe(900)
        expect(first['mediaCacheReencode']).toBe(true)
        expect(second['group']).toHaveLength(2)
        expect(second['dataset']).toEqual({ uuid: DATASET })
        expect(second['mediaCacheSeconds']).toBe(600)
    })

    test("a server before v4.34.22 refuses a group's dataset itself, as a PipelineCommandError", async () => {
        fake.refusals.push('invalid_request')
        const job = await ep.loadFromGroup(['https://images.example/a.jpg'], { dataset: { uuid: DATASET }, events: ['prediction.made'] })
        const error = await rejection(all(job), PipelineCommandError)
        expect(error.error).toBe('invalid_request')
    })

    test('a popName of 128 bytes, and every form of uuid the pipeline API parses, are sent', async () => {
        const uuids = [DATASET, DATASET.toUpperCase(), '{1c3e5a7b-0000-4000-8000-00000000abcd}', 'urn:uuid:1c3e5a7b-0000-4000-8000-00000000abcd']
        for (const uuid of uuids) {
            await all(await ep.process({ source: { url: 'https://videos.example/a.mp4' }, dataset: { uuid, popName: `a${'b'.repeat(127)}` } }))
        }
        expect(sources(only()).map(command => (command['dataset'] as Record<string, unknown>)['uuid'])).toEqual(uuids)
    })

    test('streamId and streamName go on the setSource of a source and of a group, and are left out when unset', async () => {
        const url = { url: 'https://videos.example/a.mp4' }
        await all(await ep.process({ source: url, dataset: { uuid: DATASET, popName: 'sdk-node', streamId: 'cam-7', streamName: 'Loading dock' } }))
        await all(await ep.process({ source: url, dataset: { uuid: DATASET, streamId: 'cam-7' } }))
        // unset: absent, null or empty; an empty streamName beside a streamId is unset too
        await all(await ep.process({ source: url, dataset: { uuid: DATASET } }))
        await all(await ep.process({ source: url, dataset: { uuid: DATASET, streamId: null, streamName: null } }))
        await all(await ep.process({ source: url, dataset: { uuid: DATASET, streamId: '', streamName: '' } }))
        await all(await ep.process({ source: url, dataset: { uuid: DATASET, streamId: 'cam-7', streamName: '' } }))
        await all(await ep.loadFromGroup(['https://images.example/a.jpg'], { dataset: { uuid: DATASET, streamId: 'cam-7', streamName: 'Loading dock' }, events: ['prediction.made'] }))
        await all(
            await ep.uploadStreamGroup([new Blob([new Uint8Array([1, 2, 3])])], ['image/jpeg'], {
                dataset: { uuid: DATASET, streamId: 'cam-8', streamName: 'Gate' },
                events: ['prediction.made'],
            }),
        )
        const datasets = sources(only()).map(command => command['dataset'])
        expect(datasets).toEqual([
            { uuid: DATASET, popName: 'sdk-node', streamId: 'cam-7', streamName: 'Loading dock' },
            { uuid: DATASET, streamId: 'cam-7' },
            { uuid: DATASET },
            { uuid: DATASET },
            { uuid: DATASET },
            { uuid: DATASET, streamId: 'cam-7' },
            { uuid: DATASET, streamId: 'cam-7', streamName: 'Loading dock' },
            { uuid: DATASET, streamId: 'cam-8', streamName: 'Gate' },
        ])
    })

    test('a streamId and streamName of 255 characters are sent, counted as characters and not bytes or UTF-16 units', async () => {
        const ascii = 'a'.repeat(DATASET_MAX_STREAM_CHARS)
        // 255 characters outside the BMP: 510 UTF-16 units, 1020 bytes
        const astral = '\u{1D4B3}'.repeat(DATASET_MAX_STREAM_CHARS)
        await all(await ep.process({ source: { url: 'https://videos.example/a.mp4' }, dataset: { uuid: DATASET, streamId: ascii, streamName: astral } }))
        await all(await ep.process({ source: { url: 'https://videos.example/a.mp4' }, dataset: { uuid: DATASET, streamId: astral, streamName: 'Kamera Süd, Tor 3 — 🚚' } }))
        const [first, second] = sources(only()) as [Record<string, any>, Record<string, any>]
        expect(first['dataset']).toEqual({ uuid: DATASET, streamId: ascii, streamName: astral })
        expect(second['dataset']).toEqual({ uuid: DATASET, streamId: astral, streamName: 'Kamera Süd, Tor 3 — 🚚' })
    })

    test('a bad streamId or streamName, or a streamName without a streamId, is refused before anything is sent', async () => {
        const url = { url: 'https://videos.example/a.mp4' }
        const long = 'a'.repeat(DATASET_MAX_STREAM_CHARS + 1)
        for (const member of ['streamId', 'streamName'] as const) {
            const withId = (value: unknown) => ({ uuid: DATASET, streamId: 'cam-7', [member]: value }) as any
            await invalidCode(ep.process({ source: url, dataset: withId(7) }))
            await invalidCode(ep.process({ source: url, dataset: withId(long) }))
            await invalidCode(ep.process({ source: url, dataset: withId('\u{1D4B3}'.repeat(256)) }))
            for (const control of ['\u0000', '\t', '\n', '\u001f', '\u007f', '\u0085', '\u009f']) {
                await invalidCode(ep.process({ source: url, dataset: withId(`cam${control}7`) }))
            }
        }
        for (const streamId of [undefined, null, '']) {
            await invalidCode(ep.process({ source: url, dataset: { uuid: DATASET, streamId, streamName: 'Loading dock' } }))
        }
        await invalidCode(ep.loadFromGroup(['https://images.example/a.jpg'], { dataset: { uuid: DATASET, streamName: 'Loading dock' }, events: ['prediction.made'] }))
        await invalidCode(ep.uploadStreamGroup([new Blob([new Uint8Array([1])])], ['image/jpeg'], { dataset: { uuid: DATASET, streamId: long }, events: ['prediction.made'] }))
        expect(fake.sockets.length === 0 || sources(only()).length === 0).toBe(true)
    })

    test("the Dataset API's refusal rejects the job with dataset_refused", async () => {
        fake.refusals.push('dataset_refused')
        const job = await ep.process({ source: { url: 'https://videos.example/a.mp4' }, dataset: { uuid: DATASET } })
        const error = await rejection(all(job), PipelineCommandError)
        expect(error.error).toBe('dataset_refused')
    })

    test("datasetStatus reads the recording's status from the pipeline API under the socket token", async () => {
        const status = await ep.datasetStatus('v1.abc')
        expect(status).toEqual(datasetStatusOf('v1.abc'))
        expect(status.chunks.done).toBe(5)
        expect(status.endedAt).toBeNull()
        const [read] = fake.mediaRequests
        expect(read?.path).toBe('/api/v1/media/v1.abc/dataset')
        expect(read?.authorization).toBe('Bearer minted-1')
        expect(read?.accept).toBe('application/json')
    })

    test('a recording without a dataset is a MediaReadError dataset_recording_not_found', async () => {
        fake.mediaAnswers.push({
            status: 404,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ error: 'dataset recording not found', reason: 'dataset_recording_not_found', message: "the caller's account has no dataset recording with this mediaId" }),
        })
        const error = await rejection(ep.datasetStatus('v1.abc'), MediaReadError)
        expect(error.status).toBe(404)
        expect(error.reason).toBe('dataset_recording_not_found')
    })

    test('a 503 overloaded is asked again after its Retry-After; dataset_unavailable is not', async () => {
        fake.mediaAnswers.push({ status: 503, headers: { 'Content-Type': 'application/json', 'Retry-After': '0' }, body: JSON.stringify({ error: 'overloaded', reason: 'overloaded' }) })
        expect((await ep.datasetStatus('v1.abc')).mediaId).toBe('v1.abc')
        fake.mediaAnswers.push({ status: 503, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ error: 'dataset status unavailable', reason: 'dataset_unavailable' }) })
        const error = await rejection(ep.datasetStatus('v1.abc'), MediaReadError)
        expect(error.reason).toBe('dataset_unavailable')
        expect(fake.mediaRequests).toHaveLength(3)
    })

    test('null and undefined members are unset, as the server decodes them, and a urn in any case is a uuid', async () => {
        const dataset = { uuid: `URN:UUID:1c3e5a7b-0000-4000-8000-00000000abcd`, annotate: null, popName: null, extra: undefined } as any
        await all(await ep.process({ source: { url: 'https://videos.example/a.mp4' }, dataset }))
        const [command] = sources(only()) as [Record<string, any>]
        expect(command['dataset']).toEqual({ uuid: 'URN:UUID:1c3e5a7b-0000-4000-8000-00000000abcd' })
    })

    test('a status that is not a JSON object is a MediaReadError, not a SyntaxError', async () => {
        fake.mediaAnswers.push({ status: 200, headers: { 'Content-Type': 'text/html' }, body: '<html>proxy</html>' })
        const html = await rejection(ep.datasetStatus('v1.abc'), MediaReadError)
        expect(html.status).toBe(200)
        expect(html.serverMessage).toContain('not JSON')
        fake.mediaAnswers.push({ status: 200, headers: { 'Content-Type': 'application/json' }, body: '[]' })
        expect((await rejection(ep.datasetStatus('v1.abc'), MediaReadError)).serverMessage).toContain('not a JSON object')
    })

    test('a 401 on the status authenticates again once', async () => {
        fake.mediaAnswers.push({ status: 401 })
        expect((await ep.datasetStatus('v1.abc')).mediaId).toBe('v1.abc')
        expect(fake.mediaRequests.map(r => r.authorization)).toEqual(['Bearer minted-1', 'Bearer minted-2'])
    })

    test('a 503 overloaded past deadlineMs throws MediaReadError with the Retry-After', async () => {
        fake.mediaAnswers.push({ status: 503, headers: { 'Retry-After': '2', 'Content-Type': 'application/json' }, body: JSON.stringify({ error: 'overloaded', message: 'max-reads' }) })
        const error = await rejection(ep.datasetStatus('v1.abc', { deadlineMs: 500 }), MediaReadError)
        expect(error.status).toBe(503)
        expect(error.error).toBe('overloaded')
        expect(error.retryAfterMs).toBe(2000)
        expect(fake.mediaRequests).toHaveLength(1)
    })
})

describe('dataset recording on a worker session (AIW-236, AIW-229)', () => {
    let server: MockServer
    let popId: string
    let pipelineId: string
    let token: string
    let endpoint: WorkerEndpoint

    beforeEach(async () => {
        server = new MockServer()
        await server.start()
        popId = uuidv4()
        pipelineId = uuidv4()
        token = uuidv4()
        server.post('/v1/auth/authenticate').mockImplementation(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify({ access_token: token, expires_in: 1000 * 1000, token_type: 'Bearer' })
        })
        server.get(`/pops/${popId}/config`).mockImplementationOnce(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify({ base_url: `${server.getURL()}worker/`, pipeline_id: pipelineId })
        })
        server.get(`/worker/pipelines/${pipelineId}`).mockImplementationOnce(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify({ id: pipelineId })
        })
        endpoint = EyePop.workerEndpoint({ eyepopUrl: server.getURL().toString(), auth: { apiKey: uuidv4() }, popId, stopJobs: false, isPipelineMode: false, logger: pino({ level: 'silent' }) })
        await endpoint.connect()
    })
    afterEach(async () => {
        await endpoint.disconnect()
        await server.stop()
    })

    function recordingSource(bodies: Array<Record<string, any>>): void {
        server.patch(`/worker/pipelines/${pipelineId}/source`).mockImplementation(async ctx => {
            // @ts-ignore
            bodies.push(ctx.request.body as Record<string, any>)
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/jsonl'
            ctx.body = JSON.stringify({ event: { type: 'recording', mediaId: 'v2.recorded' } }) + '\n'
        })
    }

    test('a session refuses an asset source with dataset before anything is sent', async () => {
        const bodies: Array<Record<string, any>> = []
        recordingSource(bodies)
        const error = await rejection(endpoint.process({ source: { assetUuid: 'an-asset' }, dataset: { uuid: DATASET } }), PipelineCommandError)
        expect(error.error).toBe('invalid_request')
        expect(bodies).toHaveLength(0)
    })

    test('a url or asset source sends dataset in its body, with the shape of pipeline mode', async () => {
        const bodies: Array<Record<string, any>> = []
        recordingSource(bodies)
        const url = await endpoint.process({ source: { url: 'rtsp://camera.example/1' }, dataset: { uuid: DATASET, annotate: true, popName: 'sdk-node' } })
        await all(url)
        await all(await endpoint.process({ source: { assetUuid: 'an-asset' } }))
        await all(await endpoint.process({ source: { url: 'rtsp://camera.example/2' } }))
        expect(bodies).toHaveLength(3)
        expect(bodies[0]?.['dataset']).toEqual({ uuid: DATASET, annotate: true, popName: 'sdk-node' })
        expect(bodies[0]).not.toHaveProperty('mediaCacheSeconds')
        expect(bodies[1]).not.toHaveProperty('dataset')
        expect(bodies[2]).not.toHaveProperty('dataset')
        expect(url.mediaId).toBe('v2.recorded')
    })

    test('an upload sends dataset as a JSON part beside its file', async () => {
        const uploads: string[] = []
        server.post(`/worker/pipelines/${pipelineId}/source`).mockImplementation(async ctx => {
            uploads.push(Buffer.concat(await ctx.request.req.toArray()).toString('latin1'))
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify({ timestamp: 0 })
        })
        await all(await endpoint.process({ source: { path: './tests/test.jpg' }, dataset: { uuid: DATASET, popName: 'sdk-node' } }))
        expect(uploads).toHaveLength(1)
        expect(uploads[0]).toMatch(/name="dataset"\r\nContent-Type: application\/json\r\n\r\n\{"uuid":"06b22d203f8f776b80006951157417ea","popName":"sdk-node"\}/)
        expect(uploads[0]).toContain('name="file"')
    })

    test('a session sends streamId and streamName in a source body, a group body and the dataset part of an upload', async () => {
        const bodies: Array<Record<string, any>> = []
        recordingSource(bodies)
        const uploads: string[] = []
        // capture only, then the route's fixed answer, registered as the next layer of the same route
        server.post(`/worker/pipelines/${pipelineId}/source`).mockImplementation(async (ctx, next) => {
            uploads.push(Buffer.concat(await ctx.request.req.toArray()).toString('latin1'))
            await next()
        })
        server.post(`/worker/pipelines/${pipelineId}/source`).mockImplementation(answerJson(200, { timestamp: 0 }))
        const stream = { uuid: DATASET, streamId: 'cam-7', streamName: 'Loading dock' }
        await all(await endpoint.process({ source: { url: 'rtsp://camera.example/1' }, dataset: stream }))
        await all(await endpoint.process({ source: { url: 'rtsp://camera.example/2' }, dataset: { uuid: DATASET, streamId: 'cam-8' } }))
        await all(await endpoint.loadFromGroup(['https://images.example/a.jpg'], { dataset: stream }))
        await all(await endpoint.process({ source: { path: './tests/test.jpg' }, dataset: stream }))
        await all(await endpoint.uploadStreamGroup([new Blob([new Uint8Array([1, 2])]), new Blob([new Uint8Array([3, 4])])], ['image/jpeg', 'image/jpeg'], { dataset: { uuid: DATASET, streamId: 'cam-9' } }))
        expect(bodies.map(body => body['dataset'])).toEqual([stream, { uuid: DATASET, streamId: 'cam-8' }, stream])
        expect(bodies[2]?.['sourceType']).toBe('GROUP')
        expect(uploads).toHaveLength(2)
        expect(uploads[0]).toMatch(/name="dataset"\r\nContent-Type: application\/json\r\n\r\n\{"uuid":"06b22d203f8f776b80006951157417ea","streamId":"cam-7","streamName":"Loading dock"\}/)
        expect(uploads[1]).toMatch(/name="dataset"\r\nContent-Type: application\/json\r\n\r\n\{"uuid":"06b22d203f8f776b80006951157417ea","streamId":"cam-9"\}/)
    })

    test('a session refuses a streamName without a streamId, and a control character, before any request', async () => {
        const bodies: Array<Record<string, any>> = []
        recordingSource(bodies)
        await invalidCode(endpoint.process({ source: { url: 'rtsp://camera.example/1' }, dataset: { uuid: DATASET, streamName: 'Loading dock' } }))
        await invalidCode(endpoint.process({ source: { url: 'rtsp://camera.example/1' }, dataset: { uuid: DATASET, streamId: 'cam\n7' } }))
        await invalidCode(endpoint.loadFromGroup(['https://images.example/a.jpg'], { dataset: { uuid: DATASET, streamId: 'a'.repeat(256) } }))
        expect(bodies).toEqual([])
    })

    test("the instance's dataset refusal rejects the job with its code, as in pipeline mode", async () => {
        server.patch(`/worker/pipelines/${pipelineId}/source`).mockImplementation(ctx => {
            ctx.status = 503
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify({ error: 'dataset recording not configured', reason: 'dataset_not_configured', message: 'this instance keeps no dataset recording' })
        })
        const job = await endpoint.process({ source: { url: 'rtsp://camera.example/1' }, dataset: { uuid: DATASET } })
        const error = await rejection(all(job), PipelineCommandError)
        expect(error.error).toBe('dataset_not_configured')
        expect(error.detail).toBe('this instance keeps no dataset recording')
    })

    test('a group sends dataset and the media cache members in its body (AIW-231)', async () => {
        const bodies: Array<Record<string, any>> = []
        recordingSource(bodies)
        await all(await endpoint.loadFromGroup(['https://images.example/a.jpg', 'https://images.example/b.jpg'], { dataset: { uuid: DATASET, popName: 'sdk-node' }, mediaCacheSeconds: 900, mediaCacheReencode: true }))
        await all(await endpoint.loadFromGroup(['https://images.example/a.jpg']))
        expect(bodies).toHaveLength(2)
        expect(bodies[0]?.['sourceType']).toBe('GROUP')
        expect(bodies[0]?.['dataset']).toEqual({ uuid: DATASET, popName: 'sdk-node' })
        expect(bodies[0]?.['mediaCacheSeconds']).toBe(900)
        expect(bodies[0]?.['mediaCacheReencode']).toBe(true)
        expect(bodies[1]).not.toHaveProperty('dataset')
        expect(bodies[1]).not.toHaveProperty('mediaCacheSeconds')
    })

    test('a group still refuses a mediaCacheSeconds below 600 with dataset, before any request', async () => {
        const bodies: Array<Record<string, any>> = []
        recordingSource(bodies)
        await invalidCode(endpoint.loadFromGroup(['https://images.example/a.jpg'], { dataset: { uuid: DATASET }, mediaCacheSeconds: 60 }))
        expect(bodies).toEqual([])
    })

    test('an upload group sends dataset as a JSON part and mediaCacheSeconds in its query (AIW-231)', async () => {
        const uploads: Array<{ query: Record<string, any>; body: string }> = []
        server.post(`/worker/pipelines/${pipelineId}/source`).mockImplementation(async ctx => {
            uploads.push({ query: { ...ctx.request.query }, body: Buffer.concat(await ctx.request.req.toArray()).toString('latin1') })
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify({ timestamp: 0 })
        })
        await all(await endpoint.uploadStreamGroup([new Blob([new Uint8Array([1, 2])]), new Blob([new Uint8Array([3, 4])])], ['image/jpeg', 'image/jpeg'], { dataset: { uuid: DATASET }, mediaCacheSeconds: 900 }))
        expect(uploads).toHaveLength(1)
        expect(uploads[0]?.query['mediaCacheSeconds']).toBe('900')
        expect(uploads[0]?.body).toMatch(/name="dataset"\r\nContent-Type: application\/json\r\n\r\n\{"uuid":"06b22d203f8f776b80006951157417ea"\}/)
        expect(uploads[0]?.body.match(/name="file"/g)).toHaveLength(2)
    })

    test("an older instance's invalid_request for a multipart group upload with dataset is a PipelineCommandError", async () => {
        server.post(`/worker/pipelines/${pipelineId}/source`).mockImplementation(async ctx => {
            await ctx.request.req.toArray()
            ctx.status = 400
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify({ error: 'invalid_request', message: 'dataset is not taken on a multipart group upload' })
        })
        const blobs = () => [new Blob([new Uint8Array([1, 2])]), new Blob([new Uint8Array([3, 4])])]
        const stream = await rejection(all(await endpoint.uploadStreamGroup(blobs(), ['image/jpeg', 'image/jpeg'], { dataset: { uuid: DATASET } })), PipelineCommandError)
        expect(stream.error).toBe('invalid_request')
        const file = await rejection(all(await endpoint.uploadGroup(['./tests/test.jpg', './tests/test.jpg'], { dataset: { uuid: DATASET } })), PipelineCommandError)
        expect(file.error).toBe('invalid_request')
    })

    test("the instance's invalid_request for a group's dataset is a PipelineCommandError", async () => {
        server.patch(`/worker/pipelines/${pipelineId}/source`).mockImplementation(ctx => {
            ctx.status = 400
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify({ error: 'invalid_request', message: 'dataset is not taken on a group' })
        })
        const error = await rejection(all(await endpoint.loadFromGroup(['https://images.example/a.jpg'], { dataset: { uuid: DATASET } })), PipelineCommandError)
        expect(error.error).toBe('invalid_request')
    })

    test("datasetStatus reads the instance's /media/{mediaId}/dataset", async () => {
        const reads: Array<{ path: string; authorization: string | undefined }> = []
        server.get('/worker/media/v2.recorded/dataset').mockImplementation(ctx => {
            reads.push({ path: ctx.path, authorization: ctx.request.headers['authorization'] })
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify({ ...datasetStatusOf('v2.recorded'), credential: 'uploader' })
        })
        const status = await endpoint.datasetStatus('v2.recorded')
        expect(status).toEqual({ ...datasetStatusOf('v2.recorded'), credential: 'uploader' })
        expect(reads).toEqual([{ path: '/worker/media/v2.recorded/dataset', authorization: `Bearer ${token}` }])
    })

    function refusingSource(status: number, contentType: string, body: string): void {
        server.patch(`/worker/pipelines/${pipelineId}/source`).mockImplementation(ctx => {
            ctx.status = status
            ctx.response.headers['content-type'] = contentType
            ctx.body = body
        })
    }

    test.each([
        ['an HTML page', 502, 'text/html', '<html>bad gateway</html>'],
        ['a JSON array', 422, 'application/json', '["dataset_refused"]'],
        ['another code', 400, 'application/json', JSON.stringify({ error: 'bad request', reason: 'invalid_roi', message: 'no' })],
    ])('a refusal with %s keeps the string rejection it was before', async (_kind, status, contentType, body) => {
        refusingSource(status, contentType, body)
        const job = await endpoint.process({ source: { url: 'rtsp://camera.example/1' }, dataset: { uuid: DATASET } })
        let thrown: unknown = undefined
        try {
            await all(job)
        } catch (error) {
            thrown = error
        }
        expect(thrown).toBe(`upload error ${status}: ${body}`)
    })

    test('a refusal with only error carries that code', async () => {
        refusingSource(422, 'application/json', JSON.stringify({ error: 'dataset_refused', message: 'no upload access' }))
        const job = await endpoint.process({ source: { url: 'rtsp://camera.example/1' }, dataset: { uuid: DATASET } })
        const error = await rejection(all(job), PipelineCommandError)
        expect(error.error).toBe('dataset_refused')
        expect(error.detail).toBe('no upload access')
    })

    test('invalid_request is a PipelineCommandError for a source with dataset, and a string for one without', async () => {
        const body = JSON.stringify({ error: 'invalid_request', message: 'dataset.uuid is not a uuid' })
        refusingSource(400, 'application/json', body)
        const error = await rejection(all(await endpoint.process({ source: { url: 'rtsp://camera.example/1' }, dataset: { uuid: DATASET } })), PipelineCommandError)
        expect(error.error).toBe('invalid_request')
        expect(error.detail).toBe('dataset.uuid is not a uuid')
        let thrown: unknown = undefined
        try {
            await all(await endpoint.process({ source: { url: 'rtsp://camera.example/2' } }))
        } catch (e) {
            thrown = e
        }
        expect(thrown).toBe(`upload error 400: ${body}`)
    })

    test('a media stream source sends dataset in its body', async () => {
        const bodies: Array<Record<string, any>> = []
        recordingSource(bodies)
        // the WHIP ingress fails after the source went out, which ends the job; only its source body is checked
        server.get(`/worker/pipelines/${pipelineId}/liveIngress/whip/:ingress`).mockImplementation(async ctx => {
            await new Promise(resolve => setTimeout(resolve, 200))
            ctx.status = 500
        })
        const job = await endpoint.process({ source: { mediaStream: {} as MediaStream }, dataset: { uuid: DATASET, popName: 'camera', streamId: 'cam-7', streamName: 'Loading dock' } })
        await all(job).catch(() => undefined)
        expect(bodies).toHaveLength(1)
        expect(bodies[0]?.['sourceType']).toBe('WHIP')
        expect(bodies[0]?.['dataset']).toEqual({ uuid: DATASET, popName: 'camera', streamId: 'cam-7', streamName: 'Loading dock' })
        expect(bodies[0]).not.toHaveProperty('mediaCacheSeconds')
    })

    test("a media stream source sends its media cache retention beside dataset", async () => {
        const bodies: Array<Record<string, any>> = []
        recordingSource(bodies)
        server.get(`/worker/pipelines/${pipelineId}/liveIngress/whip/:ingress`).mockImplementation(async ctx => {
            await new Promise(resolve => setTimeout(resolve, 200))
            ctx.status = 500
        })
        const job = await endpoint.process({ source: { mediaStream: {} as MediaStream }, dataset: { uuid: DATASET }, mediaCacheSeconds: 7200 })
        await all(job).catch(() => undefined)
        expect(bodies).toHaveLength(1)
        expect(bodies[0]?.['mediaCacheSeconds']).toBe(7200)
        expect(bodies[0]?.['dataset']).toEqual({ uuid: DATASET })
    })

    test("a streamed upload's dataset refusal fails its job with the code", async () => {
        const uploads: string[] = []
        server.post(`/worker/pipelines/${pipelineId}/source`).mockImplementation(async ctx => {
            uploads.push(Buffer.concat(await ctx.request.req.toArray()).toString('latin1'))
            ctx.status = 422
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify({ error: 'dataset refused', reason: 'dataset_refused', message: 'no upload access' })
        })
        let resultStream: PassThrough | undefined
        server.post(`/worker/pipelines/${pipelineId}/prepareSource`).mockImplementation(ctx => {
            resultStream = new PassThrough()
            resultStream.write(JSON.stringify({ event: { type: 'prepared', source_id: uuidv4() } }) + '\n')
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/jsonl'
            ctx.body = resultStream
        })
        try {
            const job = await endpoint.process({ source: { stream: new Uint8Array([0, 0, 0, 24]), mimeType: 'video/mp4', videoMode: VideoMode.STREAM }, dataset: { uuid: DATASET } })
            const error = await rejection(all(job), PipelineCommandError)
            expect(error.error).toBe('dataset_refused')
            expect(error.detail).toBe('no upload access')
        } finally {
            resultStream?.end()
        }
        expect(uploads[0]).toContain('name="dataset"')
    })
})
