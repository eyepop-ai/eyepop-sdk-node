import { EyePop, HttpClient, PipelineCommandError, VideoMode } from '../../../src/eyepop'

import { MockServer } from 'jest-mock-server'
import { describe, expect, test } from '@jest/globals'
import { v4 as uuidv4 } from 'uuid'
import * as fs from 'fs'
import { PassThrough } from 'stream'

// these tests cover worker session mode; pipeline mode is the default
process.env['EYEPOP_PIPELINE_MODE'] = 'false'

function prepMockServer(server: MockServer, test_pop_id: string, test_pipeline_id: string) {
    const test_access_token = uuidv4()
    const token_valid_time = 1000 * 1000

    const authenticationRoute = server.post('/v1/auth/authenticate').mockImplementation(ctx => {
        ctx.status = 200
        ctx.response.headers['content-type'] = 'application/json'
        ctx.body = JSON.stringify({
            access_token: test_access_token,
            expires_in: token_valid_time,
            token_type: 'Bearer',
        })
    })

    const popConfigRoute = server.get(`/pops/${test_pop_id}/config`).mockImplementationOnce(ctx => {
        ctx.status = 200
        ctx.response.headers['content-type'] = 'application/json'
        ctx.body = JSON.stringify({ base_url: `${server.getURL()}worker/`, pipeline_id: test_pipeline_id })
    })

    const getPipelineRoute = server.get(`/worker/pipelines/${test_pipeline_id}`).mockImplementationOnce(ctx => {
        ctx.status = 200
        ctx.response.headers['content-type'] = 'application/json'
        ctx.body = JSON.stringify({
            id: test_pipeline_id,
        })
    })

    return { authenticationRoute, popConfigRoute, getPipelineRoute }
}

describe('EyePopSdk endpoint module upload', () => {
    const server = new MockServer()

    const test_api_key = uuidv4()

    beforeAll(() => server.start())
    afterAll(() => server.stop())
    beforeEach(() => server.reset())

    test('EyePopSdk upload', async () => {
        const fake_timestamp = Date.now()
        const test_pop_id = uuidv4()
        const test_pipeline_id = uuidv4()
        const image_path = './tests/test.jpg'
        const { authenticationRoute, popConfigRoute } = prepMockServer(server, test_pop_id, test_pipeline_id)

        const uploadRoute = server.post(`/worker/pipelines/${test_pipeline_id}/source`).mockImplementation(async ctx => {
            expect(ctx.headers['authorization']).toBeDefined()
            expect(ctx.request.query['mode']).toBe('queue')
            expect(ctx.request.query['processing']).toBe('sync')
            let bodyContent = await ctx.request.req.toArray()
            // post is gzip'ed and not sure how to use this KOA api to retrieve the decompressed content
            expect(bodyContent.length).toBeGreaterThan(0)
            expect(bodyContent.length).toBeLessThanOrEqual(fs.statSync(image_path).size)
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify({ timestamp: fake_timestamp })
        })

        const endpoint = EyePop.workerEndpoint({
            eyepopUrl: server.getURL().toString(),
            auth: { apiKey: test_api_key },
            popId: test_pop_id,
            stopJobs: false,
        })
        expect(endpoint).toBeDefined()
        try {
            await endpoint.connect()
            expect(authenticationRoute).toHaveBeenCalledTimes(1)
            expect(popConfigRoute).toHaveBeenCalledTimes(1)
            let job = await endpoint.process({ source: { path: image_path } })
            expect(job).toBeDefined()
            let count = 0
            for await (let prediction of await job) {
                count++
                expect(prediction.timestamp).toBe(fake_timestamp)
            }
            expect(uploadRoute).toHaveBeenCalledTimes(1)
            expect(count).toBe(1)
        } finally {
            await endpoint.disconnect()
        }
    })

    test('EyePopSdk upload file not found', async () => {
        const fake_timestamp = Date.now()
        const test_pop_id = uuidv4()
        const test_pipeline_id = uuidv4()
        const image_path = './tests/does_not_exist.dummy'
        const { authenticationRoute, popConfigRoute } = prepMockServer(server, test_pop_id, test_pipeline_id)

        const endpoint = EyePop.workerEndpoint({
            eyepopUrl: server.getURL().toString(),
            auth: { apiKey: test_api_key },
            popId: test_pop_id,
            stopJobs: false,
        })
        expect(endpoint).toBeDefined()
        try {
            await endpoint.connect()
            expect(authenticationRoute).toHaveBeenCalledTimes(1)
            expect(popConfigRoute).toHaveBeenCalledTimes(1)
            await expect(endpoint.process({ source: { path: image_path } })).rejects.toBeDefined()
        } finally {
            await endpoint.disconnect()
        }
    })

    test('EyePopSdk upload retries path source with a fresh stream', async () => {
        const fake_timestamp = Date.now()
        const test_pop_id = uuidv4()
        const test_pipeline_id = uuidv4()
        const image_path = './tests/test.jpg'
        const imageBytes = new Uint8Array(fs.readFileSync(image_path))
        let resolvePathCalls = 0
        const test_access_token = uuidv4()
        const token_valid_time = 1000 * 1000

        const authenticationRoute = server.post('/v1/auth/authenticate').mockImplementation(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify({
                access_token: test_access_token,
                expires_in: token_valid_time,
                token_type: 'Bearer',
            })
        })

        const popConfigRoute = server.get(`/pops/${test_pop_id}/config`).mockImplementation(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify({ base_url: `${server.getURL()}worker/`, pipeline_id: test_pipeline_id })
        })

        const getPipelineRoute = server.get(`/worker/pipelines/${test_pipeline_id}`).mockImplementation(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify({
                id: test_pipeline_id,
            })
        })

        const uploadRoute = server.post(`/worker/pipelines/${test_pipeline_id}/source`).mockImplementationOnce(async ctx => {
            expect(ctx.headers['authorization']).toBeDefined()
            expect(ctx.request.query['mode']).toBe('queue')
            expect(ctx.request.query['processing']).toBe('sync')
            const bodyContent = await ctx.request.req.toArray()
            expect(bodyContent.length).toBeGreaterThan(0)
            ctx.status = 404
            ctx.body = 'pipeline not found'
        }).mockImplementationOnce(async ctx => {
            expect(ctx.headers['authorization']).toBeDefined()
            expect(ctx.request.query['mode']).toBe('queue')
            expect(ctx.request.query['processing']).toBe('sync')
            const bodyContent = await ctx.request.req.toArray()
            expect(bodyContent.length).toBeGreaterThan(0)
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify({ timestamp: fake_timestamp })
        })

        const endpoint = EyePop.workerEndpoint({
            eyepopUrl: server.getURL().toString(),
            auth: { apiKey: test_api_key },
            popId: test_pop_id,
            stopJobs: false,
            platformSupport: {
                resolvePath: async source => {
                    expect(source.path).toBe(image_path)
                    resolvePathCalls++
                    return {
                        stream: new ReadableStream({
                            start(controller) {
                                controller.enqueue(imageBytes)
                                controller.close()
                            },
                        }),
                        mimeType: 'image/jpeg',
                        size: imageBytes.length,
                    }
                },
            },
        })
        expect(endpoint).toBeDefined()
        try {
            await endpoint.connect()
            const job = await endpoint.process({ source: { path: image_path } })
            let count = 0
            for await (let prediction of await job) {
                count++
                expect(prediction.timestamp).toBe(fake_timestamp)
            }
            expect(authenticationRoute).toHaveBeenCalledTimes(1)
            expect(popConfigRoute).toHaveBeenCalledTimes(2)
            expect(getPipelineRoute).toHaveBeenCalledTimes(2)
            expect(uploadRoute).toHaveBeenCalledTimes(2)
            expect(resolvePathCalls).toBe(2)
            expect(count).toBe(1)
        } finally {
            await endpoint.disconnect()
        }
    })
    test('EyePopSdk splits a streamed video even when the client reports full duplex (AIW-163)', async () => {
        const fake_timestamp = Date.now()
        const test_pop_id = uuidv4()
        const test_pipeline_id = uuidv4()
        const prepared_source_id = uuidv4()
        const { popConfigRoute } = prepMockServer(server, test_pop_id, test_pipeline_id)

        const syncUploadRoute = server.post(`/worker/pipelines/${test_pipeline_id}/source`).mockImplementation(async ctx => {
            await ctx.request.req.toArray()
            if (ctx.request.query['processing'] === 'sync') {
                ctx.status = 200
                ctx.response.headers['content-type'] = 'application/jsonl'
                ctx.body = JSON.stringify({ timestamp: fake_timestamp }) + '\n'
            } else {
                expect(ctx.request.query['processing']).toBe('async')
                expect(ctx.request.query['sourceId']).toBe(prepared_source_id)
                expect(ctx.request.query['videoMode']).toBe('stream')
                ctx.status = 204
            }
        })
        const prepareRoute = server.post(`/worker/pipelines/${test_pipeline_id}/prepareSource`).mockImplementation(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/jsonl'
            ctx.body =
                JSON.stringify({ event: { type: 'prepared', source_id: prepared_source_id } }) +
                '\n' +
                JSON.stringify({ timestamp: fake_timestamp }) +
                '\n'
        })

        const fullDuplexClient: HttpClient = {
            fetch: (input, init) => fetch(input, init),
            async close() {},
            isFullDuplex() {
                return true
            },
        }
        const endpoint = EyePop.workerEndpoint({
            eyepopUrl: server.getURL().toString(),
            auth: { apiKey: test_api_key },
            popId: test_pop_id,
            stopJobs: false,
            platformSupport: {
                createHttpClient: async () => fullDuplexClient,
                resolvePath: async () => {
                    throw new Error('Path resolution is not used by this test')
                },
            },
        })
        try {
            await endpoint.connect()
            expect(popConfigRoute).toHaveBeenCalledTimes(1)
            const job = await endpoint.process({
                source: { stream: new Uint8Array([0, 0, 0, 24]), mimeType: 'video/mp4', videoMode: VideoMode.STREAM },
            })
            let count = 0
            for await (const prediction of await job) {
                count++
                expect(prediction.timestamp).toBe(fake_timestamp)
            }
            expect(count).toBe(1)
            expect(prepareRoute).toHaveBeenCalledTimes(1)
            for (let i = 0; i < 50 && syncUploadRoute.mock.calls.length === 0; i++) {
                await new Promise(resolve => setTimeout(resolve, 10))
            }
            expect(syncUploadRoute).toHaveBeenCalledTimes(1)
        } finally {
            await endpoint.disconnect()
        }
    })
    test('EyePopSdk fails a streamed video job when its async upload fails (AIW-163)', async () => {
        const test_pop_id = uuidv4()
        const test_pipeline_id = uuidv4()
        const prepared_source_id = uuidv4()
        prepMockServer(server, test_pop_id, test_pipeline_id)

        server.post(`/worker/pipelines/${test_pipeline_id}/source`).mockImplementation(async ctx => {
            await ctx.request.req.toArray()
            ctx.status = 500
            ctx.body = 'pipeline gone'
        })
        let resultStream: PassThrough | undefined
        server.post(`/worker/pipelines/${test_pipeline_id}/prepareSource`).mockImplementation(ctx => {
            // stays open as a real prepared result stream does until its source ends
            resultStream = new PassThrough()
            resultStream.write(JSON.stringify({ event: { type: 'prepared', source_id: prepared_source_id } }) + '\n')
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/jsonl'
            ctx.body = resultStream
        })

        const endpoint = EyePop.workerEndpoint({
            eyepopUrl: server.getURL().toString(),
            auth: { apiKey: test_api_key },
            popId: test_pop_id,
            stopJobs: false,
        })
        try {
            await endpoint.connect()
            const job = await endpoint.process({
                source: { stream: new Uint8Array([0, 0, 0, 24]), mimeType: 'video/mp4', videoMode: VideoMode.STREAM },
            })
            const iterate = async () => {
                for await (const _ of await job) {
                }
            }
            await expect(iterate()).rejects.toThrow('upload error 500: pipeline gone')
        } finally {
            resultStream?.end()
            await endpoint.disconnect()
        }
    })

    test('a streamed video job whose result stream ends before its failed upload answers fails (AIW-201)', async () => {
        const test_pop_id = uuidv4()
        const test_pipeline_id = uuidv4()
        const prepared_source_id = uuidv4()
        prepMockServer(server, test_pop_id, test_pipeline_id)
        server.post(`/worker/pipelines/${test_pipeline_id}/source`).mockImplementation(async ctx => {
            await ctx.request.req.toArray()
            // answers after the result stream ended
            await new Promise(resolve => setTimeout(resolve, 200))
            ctx.status = 500
            ctx.body = 'pipeline gone'
        })
        server.post(`/worker/pipelines/${test_pipeline_id}/prepareSource`).mockImplementation(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/jsonl'
            ctx.body = JSON.stringify({ event: { type: 'prepared', source_id: prepared_source_id } }) + '\n'
        })
        const endpoint = EyePop.workerEndpoint({ eyepopUrl: server.getURL().toString(), auth: { apiKey: test_api_key }, popId: test_pop_id, stopJobs: false })
        try {
            await endpoint.connect()
            const job = await endpoint.process({ source: { stream: new Uint8Array([0x47, 0x40]), mimeType: 'video/mp2t', live: true } })
            const iterate = async () => {
                for await (const _ of await job) {
                }
            }
            await expect(iterate()).rejects.toBeInstanceOf(Error)
        } finally {
            await endpoint.disconnect()
        }
    })

    // A worker session's live stream says so with isLive, and paced when the pipeline paces it to its timestamps;
    // a live upload is not paced unless it says so (AIW-201).
    describe('a live stream on a worker session (AIW-201)', () => {
        const fake_timestamp = Date.now()

        async function uploadOnce(source: { stream: Uint8Array; mimeType: string; live?: boolean; paced?: boolean; realTime?: boolean }) {
            const test_pop_id = uuidv4()
            const test_pipeline_id = uuidv4()
            const prepared_source_id = uuidv4()
            prepMockServer(server, test_pop_id, test_pipeline_id)
            const queries: Record<string, unknown>[] = []
            const uploadRoute = server.post(`/worker/pipelines/${test_pipeline_id}/source`).mockImplementation(async ctx => {
                await ctx.request.req.toArray()
                queries.push({ ...ctx.request.query })
                if (ctx.request.query['processing'] === 'sync') {
                    ctx.status = 200
                    ctx.response.headers['content-type'] = 'application/jsonl'
                    ctx.body = JSON.stringify({ timestamp: fake_timestamp }) + '\n'
                } else {
                    ctx.status = 204
                }
            })
            const prepareRoute = server.post(`/worker/pipelines/${test_pipeline_id}/prepareSource`).mockImplementation(ctx => {
                ctx.status = 200
                ctx.response.headers['content-type'] = 'application/jsonl'
                ctx.body = JSON.stringify({ event: { type: 'prepared', source_id: prepared_source_id } }) + '\n' + JSON.stringify({ timestamp: fake_timestamp }) + '\n'
            })
            const fullDuplexClient: HttpClient = {
                fetch: (input, init) => fetch(input, init),
                async close() {},
                isFullDuplex() {
                    return true
                },
            }
            const endpoint = EyePop.workerEndpoint({
                eyepopUrl: server.getURL().toString(),
                auth: { apiKey: test_api_key },
                popId: test_pop_id,
                stopJobs: false,
                platformSupport: {
                    createHttpClient: async () => fullDuplexClient,
                    resolvePath: async () => {
                        throw new Error('Path resolution is not used by this test')
                    },
                },
            })
            try {
                await endpoint.connect()
                const job = await endpoint.process({ source })
                for await (const _ of await job) {
                }
                for (let i = 0; i < 50 && uploadRoute.mock.calls.length === 0; i++) {
                    await new Promise(resolve => setTimeout(resolve, 10))
                }
            } finally {
                await endpoint.disconnect()
            }
            expect(queries).toHaveLength(1)
            return { query: queries[0]!, prepared: prepareRoute.mock.calls.length }
        }

        test('a live stream sends isLive and is not paced', async () => {
            const { query } = await uploadOnce({ stream: new Uint8Array([0xff, 0xd8]), mimeType: 'image/jpeg', live: true })
            expect(query['isLive']).toBe('true')
            expect(query['paced']).toBeUndefined()
            expect(query['realTime']).toBeUndefined()
        })

        test('a live stream marked paced sends isLive and paced', async () => {
            const { query } = await uploadOnce({ stream: new Uint8Array([0xff, 0xd8]), mimeType: 'image/jpeg', live: true, paced: true })
            expect(query['isLive']).toBe('true')
            expect(query['paced']).toBe('true')
            expect(query['realTime']).toBeUndefined()
        })

        test('the deprecated realTime is no query: true leaves the live stream unpaced, false paces it', async () => {
            const unpaced = await uploadOnce({ stream: new Uint8Array([0xff, 0xd8]), mimeType: 'image/jpeg', live: true, realTime: true })
            expect([unpaced.query['isLive'], unpaced.query['paced'], unpaced.query['realTime']]).toEqual(['true', undefined, undefined])
            const paced = await uploadOnce({ stream: new Uint8Array([0xff, 0xd8]), mimeType: 'image/jpeg', live: true, realTime: false })
            expect([paced.query['isLive'], paced.query['paced'], paced.query['realTime']]).toEqual(['true', 'true', undefined])
        })

        test('a live video is streamed beside a prepared source, with isLive and paced', async () => {
            const { query, prepared } = await uploadOnce({ stream: new Uint8Array([0x47, 0x40, 0x00, 0x10]), mimeType: 'video/mp2t', live: true, paced: true })
            expect(prepared).toBe(1)
            expect(query['processing']).toBe('async')
            expect(query['isLive']).toBe('true')
            expect(query['paced']).toBe('true')
        })

        test.each([
            ['paced without live', { paced: true }],
            ['realTime without live', { realTime: true }],
            ['paced with realTime', { live: true, paced: true, realTime: true }],
            ['paced: false with realTime: false', { live: true, paced: false, realTime: false }],
        ])('%s is refused before anything is sent', async (_, options) => {
            const test_pop_id = uuidv4()
            const test_pipeline_id = uuidv4()
            prepMockServer(server, test_pop_id, test_pipeline_id)
            const uploadRoute = server.post(`/worker/pipelines/${test_pipeline_id}/source`).mockImplementation(ctx => {
                ctx.status = 500
            })
            const endpoint = EyePop.workerEndpoint({ eyepopUrl: server.getURL().toString(), auth: { apiKey: test_api_key }, popId: test_pop_id, stopJobs: false })
            try {
                await endpoint.connect()
                const refused = endpoint.process({ source: { stream: new Uint8Array([1]), mimeType: 'video/mp2t', ...options } })
                await expect(refused).rejects.toBeInstanceOf(PipelineCommandError)
                await expect(refused).rejects.toMatchObject({ error: 'invalid_request' })
                expect(uploadRoute).not.toHaveBeenCalled()
            } finally {
                await endpoint.disconnect()
            }
        })
    })
})
