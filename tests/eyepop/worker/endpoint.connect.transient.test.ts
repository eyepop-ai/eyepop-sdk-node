import { EyePop } from '../../../src/eyepop'
import { WorkerEndpoint } from '../../../src/eyepop/worker/worker_endpoint'
import { PipelineManagedError } from '../../../src/eyepop/worker/session_backend'
import { TransientPopId, type WorkerOptions } from '../../../src/eyepop/worker/worker_options'
import { PopComponentType, type Pop } from '../../../src/eyepop/worker/worker_types'

import { MockServer } from 'jest-mock-server'
import { describe, expect, test } from '@jest/globals'
import { v4 as uuidv4 } from 'uuid'
import { pino } from 'pino'

/** A logger that keeps what is logged at info and above, to check what the endpoint reports. */
function recordingLogger(): { logger: pino.Logger; lines: string[] } {
    const lines: string[] = []
    const logger = pino({ level: 'info' }, { write: (line: string) => void lines.push(line) })
    return { logger, lines }
}

// these tests cover worker session mode; pipeline mode is the default
process.env['EYEPOP_PIPELINE_MODE'] = 'false'

describe('EyePopSdk endpoint module auth and connect for transient popId', () => {
    const server = new MockServer()

    beforeAll(() => server.start())
    afterAll(() => server.stop())
    beforeEach(() => server.reset())

    const test_pop_id = TransientPopId.Transient
    const test_session_uuid = uuidv4().toString()
    const test_pipeline_id = uuidv4()
    const test_api_key = uuidv4()
    const test_access_token = uuidv4()
    const long_token_valid_time = 1000 * 1000
    const test_transient_pop: Pop = {
        components: [
            {
                type: PopComponentType.INFERENCE,
                ability: 'eyepop.image-contents:latest',
                categoryName: 'answer',
            },
        ],
    }
    const workerEndpoint = (opts: WorkerOptions) =>
        new WorkerEndpoint({
            ...opts,
            autoStart: opts.autoStart ?? true,
            stopJobs: opts.stopJobs ?? true,
            popId: opts.popId === undefined && opts.sessionUuid === undefined ? TransientPopId.Transient : opts.popId,
        })

    test('EyePopSdk connect transient without a pop does not create an empty pipeline', async () => {
        const authenticationRoute = server.post('/v1/auth/authenticate').mockImplementationOnce(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify({
                access_token: test_access_token,
                expires_in: long_token_valid_time,
                token_type: 'Bearer',
            })
        })

        const listSessionsRoute = server.get(`/v1/sessions`).mockImplementationOnce(ctx => {
            ctx.status = 404
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify('no sessions')
        })

        const createSessionRoute = server.post(`/v1/sessions`).mockImplementationOnce(ctx => {
            expect(ctx.headers.authorization).toBe(`Bearer ${test_api_key}`)
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify([
                {
                    session_uuid: test_session_uuid,
                    session_endpoint: `${server.getURL().toString()}${test_session_uuid}`,
                    access_token: test_access_token,
                    access_token_expires_in: long_token_valid_time,
                    pipelines: [],
                    session_status: 'running',
                    session_active: true,
                },
            ])
        })

        const healthRoute = server.get(`/${test_session_uuid}/health`).mockImplementation(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'text/plain'
            ctx.body = "I'm fine"
        })

        const startPipelineRoute = server.post(`/${test_session_uuid}/pipelines`).mockImplementationOnce(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify({
                id: test_pipeline_id,
            })
        })

        const endpoint = workerEndpoint({
            eyepopUrl: server.getURL().toString(),
            popId: test_pop_id,
            apiKey: test_api_key,
        })
        expect(endpoint).toBeDefined()
        try {
            await endpoint.connect()
            expect(authenticationRoute).toHaveBeenCalledTimes(0)
            expect(listSessionsRoute).toHaveBeenCalledTimes(1)
            expect(createSessionRoute).toHaveBeenCalledTimes(1)
            expect(healthRoute).toHaveBeenCalledTimes(1)
            expect(startPipelineRoute).toHaveBeenCalledTimes(0)
        } finally {
            await endpoint.disconnect()
        }
    })

    test('EyePopSdk connect transient accepts accessToken auth as compute bearer', async () => {
        const authenticationRoute = server.post('/v1/auth/authenticate').mockImplementationOnce(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify({
                access_token: test_access_token,
                expires_in: long_token_valid_time,
                token_type: 'Bearer',
            })
        })

        const listSessionsRoute = server.get(`/v1/sessions`).mockImplementationOnce(ctx => {
            expect(ctx.headers.authorization).toBe(`Bearer ${test_access_token}`)
            ctx.status = 404
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify('no sessions')
        })

        const createSessionRoute = server.post(`/v1/sessions`).mockImplementationOnce(ctx => {
            expect(ctx.headers.authorization).toBe(`Bearer ${test_access_token}`)
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify([
                {
                    session_uuid: test_session_uuid,
                    session_endpoint: `${server.getURL().toString()}${test_session_uuid}`,
                    access_token: test_access_token,
                    access_token_expires_in: long_token_valid_time,
                    pipelines: [],
                    session_status: 'running',
                    session_active: true,
                },
            ])
        })

        const healthRoute = server.get(`/${test_session_uuid}/health`).mockImplementation(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'text/plain'
            ctx.body = "I'm fine"
        })

        const endpoint = workerEndpoint({
            eyepopUrl: server.getURL().toString(),
            popId: test_pop_id,
            accessToken: test_access_token,
        })
        expect(endpoint).toBeDefined()
        try {
            await endpoint.connect()
            expect(authenticationRoute).toHaveBeenCalledTimes(0)
            expect(listSessionsRoute).toHaveBeenCalledTimes(1)
            expect(createSessionRoute).toHaveBeenCalledTimes(1)
            expect(healthRoute).toHaveBeenCalledTimes(1)
        } finally {
            await endpoint.disconnect()
        }
    })

    test('EyePopSdk connect transient ignores blank top-level apiKey when accessToken is set', async () => {
        const listSessionsRoute = server.get(`/v1/sessions`).mockImplementationOnce(ctx => {
            expect(ctx.headers.authorization).toBe(`Bearer ${test_access_token}`)
            ctx.status = 404
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify('no sessions')
        })

        const createSessionRoute = server.post(`/v1/sessions`).mockImplementationOnce(ctx => {
            expect(ctx.headers.authorization).toBe(`Bearer ${test_access_token}`)
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify([
                {
                    session_uuid: test_session_uuid,
                    session_endpoint: `${server.getURL().toString()}${test_session_uuid}`,
                    access_token: test_access_token,
                    access_token_expires_in: long_token_valid_time,
                    pipelines: [],
                    session_status: 'running',
                    session_active: true,
                },
            ])
        })

        const healthRoute = server.get(`/${test_session_uuid}/health`).mockImplementation(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'text/plain'
            ctx.body = "I'm fine"
        })

        const endpoint = workerEndpoint({
            eyepopUrl: server.getURL().toString(),
            popId: test_pop_id,
            apiKey: '',
            accessToken: test_access_token,
        })
        expect(endpoint).toBeDefined()
        try {
            await endpoint.connect()
            expect(listSessionsRoute).toHaveBeenCalledTimes(1)
            expect(createSessionRoute).toHaveBeenCalledTimes(1)
            expect(healthRoute).toHaveBeenCalledTimes(1)
        } finally {
            await endpoint.disconnect()
        }
    })

    test('EyePopSdk connect transient preserves deprecated nested apiKey auth', async () => {
        const listSessionsRoute = server.get(`/v1/sessions`).mockImplementationOnce(ctx => {
            expect(ctx.headers.authorization).toBe(`Bearer ${test_api_key}`)
            ctx.status = 404
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify('no sessions')
        })

        const createSessionRoute = server.post(`/v1/sessions`).mockImplementationOnce(ctx => {
            expect(ctx.headers.authorization).toBe(`Bearer ${test_api_key}`)
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify([
                {
                    session_uuid: test_session_uuid,
                    session_endpoint: `${server.getURL().toString()}${test_session_uuid}`,
                    access_token: test_access_token,
                    access_token_expires_in: long_token_valid_time,
                    pipelines: [],
                    session_status: 'running',
                    session_active: true,
                },
            ])
        })

        const healthRoute = server.get(`/${test_session_uuid}/health`).mockImplementation(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'text/plain'
            ctx.body = "I'm fine"
        })

        const endpoint = workerEndpoint({
            eyepopUrl: server.getURL().toString(),
            popId: test_pop_id,
            auth: { apiKey: test_api_key },
        })
        expect(endpoint).toBeDefined()
        try {
            await endpoint.connect()
            expect(listSessionsRoute).toHaveBeenCalledTimes(1)
            expect(createSessionRoute).toHaveBeenCalledTimes(1)
            expect(healthRoute).toHaveBeenCalledTimes(1)
        } finally {
            await endpoint.disconnect()
        }
    })

    test('EyePopSdk connect transient preserves deprecated nested accessToken auth', async () => {
        const authenticationRoute = server.post('/v1/auth/authenticate').mockImplementationOnce(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify({
                access_token: test_access_token,
                expires_in: long_token_valid_time,
                token_type: 'Bearer',
            })
        })

        const listSessionsRoute = server.get(`/v1/sessions`).mockImplementationOnce(ctx => {
            expect(ctx.headers.authorization).toBe(`Bearer ${test_access_token}`)
            ctx.status = 404
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify('no sessions')
        })

        const createSessionRoute = server.post(`/v1/sessions`).mockImplementationOnce(ctx => {
            expect(ctx.headers.authorization).toBe(`Bearer ${test_access_token}`)
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify([
                {
                    session_uuid: test_session_uuid,
                    session_endpoint: `${server.getURL().toString()}${test_session_uuid}`,
                    access_token: test_access_token,
                    access_token_expires_in: long_token_valid_time,
                    pipelines: [],
                    session_status: 'running',
                    session_active: true,
                },
            ])
        })

        const healthRoute = server.get(`/${test_session_uuid}/health`).mockImplementation(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'text/plain'
            ctx.body = "I'm fine"
        })

        const endpoint = workerEndpoint({
            eyepopUrl: server.getURL().toString(),
            popId: test_pop_id,
            auth: { accessToken: test_access_token },
        })
        expect(endpoint).toBeDefined()
        try {
            await endpoint.connect()
            expect(authenticationRoute).toHaveBeenCalledTimes(0)
            expect(listSessionsRoute).toHaveBeenCalledTimes(1)
            expect(createSessionRoute).toHaveBeenCalledTimes(1)
            expect(healthRoute).toHaveBeenCalledTimes(1)
        } finally {
            await endpoint.disconnect()
        }
    })

    test('EyePopSdk connect transient reports compute pipeline errors', async () => {
        server.get(`/v1/sessions`).mockImplementationOnce(ctx => {
            ctx.status = 404
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify('no sessions')
        })

        server.post(`/v1/sessions`).mockImplementationOnce(ctx => {
            ctx.status = 400
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify({
                code: 'SESS_007',
                message: 'Invalid pipeline configuration',
                details: 'no element "Glasses"',
            })
        })

        const endpoint = workerEndpoint({
            eyepopUrl: server.getURL().toString(),
            popId: test_pop_id,
            pop: test_transient_pop,
            auth: { apiKey: test_api_key },
        })

        await expect(endpoint.connect()).rejects.toThrow('SESS_007: Invalid pipeline configuration: no element "Glasses"')
    })

    test('EyePopSdk connect transient reports a missing compute account readably', async () => {
        server.get(`/v1/sessions`).mockImplementationOnce(ctx => {
            ctx.status = 404
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify('no sessions')
        })

        server.post(`/v1/sessions`).mockImplementationOnce(ctx => {
            ctx.status = 400
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify({
                error: {
                    code: 'VAL_001',
                    type: 'validation',
                    message: "account_uuid is required: it could not be derived from the caller's credential",
                },
            })
        })

        const endpoint = workerEndpoint({
            eyepopUrl: server.getURL().toString(),
            popId: test_pop_id,
            auth: { apiKey: test_api_key },
        })

        await expect(endpoint.connect()).rejects.toMatchObject({ name: 'ComputeApiError', status: 400, code: 'VAL_001' })
    })

    test('EyePopSdk connect transient reports string-wrapped compute pipeline errors', async () => {
        server.get(`/v1/sessions`).mockImplementationOnce(ctx => {
            ctx.status = 404
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify('no sessions')
        })

        server.post(`/v1/sessions`).mockImplementationOnce(ctx => {
            ctx.status = 400
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify({
                error: JSON.stringify({
                    code: 'SESS_007',
                    message: 'Invalid pipeline configuration',
                    details: 'no element "Glasses"',
                }),
            })
        })

        const endpoint = workerEndpoint({
            eyepopUrl: server.getURL().toString(),
            popId: test_pop_id,
            pop: test_transient_pop,
            auth: { apiKey: test_api_key },
        })

        await expect(endpoint.connect()).rejects.toThrow('Unexpected status 400 creating a compute session: SESS_007: Invalid pipeline configuration: no element "Glasses"')
    })

    test('EyePopSdk connect transient reports session pipeline errors', async () => {
        server.post(`/v1/sessions`).mockImplementationOnce(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify([
                {
                    session_uuid: test_session_uuid,
                    session_endpoint: `${server.getURL().toString()}${test_session_uuid}`,
                    access_token: test_access_token,
                    access_token_expires_in: long_token_valid_time,
                    pipelines: [],
                    session_status: 'pipeline_error',
                    session_active: true,
                    pipeline_error: {
                        code: 'PIPELINE_001',
                        message: 'Pipeline failed',
                        details: 'no element "Glasses"',
                    },
                },
            ])
        })

        const endpoint = workerEndpoint({
            eyepopUrl: server.getURL().toString(),
            popId: test_pop_id,
            pop: test_transient_pop,
            auth: { apiKey: test_api_key },
        })

        await expect(endpoint.connect()).rejects.toThrow(`Pipeline failed for compute session ${test_session_uuid}: PIPELINE_001: Pipeline failed: no element "Glasses"`)
    })

    test('EyePopSdk changePop transient', async () => {
        const authenticationRoute = server.post('/v1/auth/authenticate').mockImplementationOnce(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify({
                access_token: test_access_token,
                expires_in: long_token_valid_time,
                token_type: 'Bearer',
            })
        })

        const listSessionsRoute = server.get(`/v1/sessions`).mockImplementationOnce(ctx => {
            ctx.status = 404
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify('no sessions')
        })

        let changePopCreateBody: any = null
        const createSessionRoute = server
            .post(`/v1/sessions`)
            .mockImplementationOnce(ctx => {
                ctx.status = 200
                ctx.response.headers['content-type'] = 'application/json'
                ctx.body = JSON.stringify([
                    {
                        session_uuid: test_session_uuid,
                        session_endpoint: `${server.getURL().toString()}${test_session_uuid}`,
                        access_token: test_access_token,
                        access_token_expires_in: long_token_valid_time,
                        pipelines: [],
                        session_status: 'running',
                        session_active: true,
                    },
                ])
            })
            .mockImplementationOnce(ctx => {
                changePopCreateBody = (ctx.request as any).body
                ctx.status = 200
                ctx.response.headers['content-type'] = 'application/json'
                ctx.body = JSON.stringify([
                    {
                        session_uuid: test_session_uuid,
                        session_endpoint: `${server.getURL().toString()}${test_session_uuid}`,
                        access_token: test_access_token,
                        access_token_expires_in: long_token_valid_time,
                        pipelines: [{ pipeline_id: test_pipeline_id }],
                        session_status: 'running',
                        session_active: true,
                    },
                ])
            })

        const healthRoute = server.get(`/${test_session_uuid}/health`).mockImplementation(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'text/plain'
            ctx.body = "I'm fine"
        })

        const startPipelineRoute = server.post(`/${test_session_uuid}/pipelines`).mockImplementationOnce(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify({
                id: uuidv4(),
            })
        })

        const stopInitialPipelineRoute = server.delete(`/${test_session_uuid}/pipelines/${test_pipeline_id}`).mockImplementationOnce(ctx => {
            ctx.status = 204
        })

        const patchPopRoute = server.patch(`/${test_session_uuid}/pipelines/${test_pipeline_id}/pop`).mockImplementationOnce(ctx => {
            ctx.status = 204
        })

        const endpoint = workerEndpoint({
            eyepopUrl: server.getURL().toString(),
            popId: test_pop_id,
            auth: { apiKey: test_api_key },
        })
        expect(endpoint).toBeDefined()
        try {
            await endpoint.connect()
            expect(authenticationRoute).toHaveBeenCalledTimes(0)
            expect(listSessionsRoute).toHaveBeenCalledTimes(1)
            expect(createSessionRoute).toHaveBeenCalledTimes(1)
            expect(healthRoute).toHaveBeenCalledTimes(1)
            expect(startPipelineRoute).toHaveBeenCalledTimes(0)

            let pop = await endpoint.pop()
            expect(pop).toBeNull()

            await endpoint.changePop(test_transient_pop)
            pop = endpoint.pop()
            const session = await endpoint.session()
            expect(pop).toEqual(test_transient_pop)
            expect(session.pipelineId).toEqual(test_pipeline_id)
            expect(changePopCreateBody).toEqual({ pop: test_transient_pop })
            expect(stopInitialPipelineRoute).toHaveBeenCalledTimes(0)
            expect(createSessionRoute).toHaveBeenCalledTimes(2)
            expect(startPipelineRoute).toHaveBeenCalledTimes(0)
            expect(patchPopRoute).toHaveBeenCalledTimes(0)
        } finally {
            await endpoint.disconnect()
        }
    })

    test('EyePopSdk changePop transient continues when stale pipeline delete fails', async () => {
        server.post('/v1/auth/authenticate').mockImplementationOnce(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify({
                access_token: test_access_token,
                expires_in: long_token_valid_time,
                token_type: 'Bearer',
            })
        })

        server.get(`/v1/sessions`).mockImplementationOnce(ctx => {
            ctx.status = 404
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify('no sessions')
        })

        const replacementPipelineId = uuidv4()
        const createSessionRoute = server
            .post(`/v1/sessions`)
            .mockImplementationOnce(ctx => {
                ctx.status = 200
                ctx.response.headers['content-type'] = 'application/json'
                ctx.body = JSON.stringify([
                    {
                        session_uuid: test_session_uuid,
                        session_endpoint: `${server.getURL().toString()}${test_session_uuid}`,
                        access_token: test_access_token,
                        access_token_expires_in: long_token_valid_time,
                        pipeline_uuid: test_pipeline_id,
                        session_status: 'running',
                        session_active: true,
                    },
                ])
            })
            .mockImplementationOnce(ctx => {
                ctx.status = 200
                ctx.response.headers['content-type'] = 'application/json'
                ctx.body = JSON.stringify([
                    {
                        session_uuid: test_session_uuid,
                        session_endpoint: `${server.getURL().toString()}${test_session_uuid}`,
                        access_token: test_access_token,
                        access_token_expires_in: long_token_valid_time,
                        pipeline_uuid: replacementPipelineId,
                        session_status: 'running',
                        session_active: true,
                    },
                ])
            })

        server.get(`/${test_session_uuid}/health`).mockImplementation(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'text/plain'
            ctx.body = "I'm fine"
        })

        const startPipelineRoute = server.post(`/${test_session_uuid}/pipelines`).mockImplementationOnce(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify({
                id: replacementPipelineId,
            })
        })

        const failedDeleteRoute = server.delete(`/${test_session_uuid}/pipelines/${test_pipeline_id}`).mockImplementationOnce(ctx => {
            ctx.status = 500
            ctx.body = 'cleanup failed'
        })

        server.delete(`/${test_session_uuid}/pipelines/${replacementPipelineId}`).mockImplementationOnce(ctx => {
            ctx.status = 204
        })

        const endpoint = workerEndpoint({
            eyepopUrl: server.getURL().toString(),
            popId: test_pop_id,
            auth: { apiKey: test_api_key },
        })

        try {
            await endpoint.connect()
            expect(startPipelineRoute).toHaveBeenCalledTimes(0)
            await endpoint.changePop(test_transient_pop)
            const session = await endpoint.session()
            expect(endpoint.pop()).toEqual(test_transient_pop)
            expect(session.pipelineId).toEqual(replacementPipelineId)
            expect(failedDeleteRoute).toHaveBeenCalledTimes(1)
            expect(createSessionRoute).toHaveBeenCalledTimes(2)
            expect(startPipelineRoute).toHaveBeenCalledTimes(0)
        } finally {
            await endpoint.disconnect()
        }
    })

    test('EyePopSdk changePop transient clears deleted pipeline and restores token when replacement session fails', async () => {
        const initialSessionUuid = uuidv4().toString()
        const replacementSessionUuid = uuidv4().toString()
        const initialPipelineId = uuidv4()
        const replacementPipelineId = uuidv4()
        const recoveryPipelineId = uuidv4()
        const initialAccessToken = uuidv4()
        const replacementAccessToken = uuidv4()
        const replacementPop: Pop = {
            components: [
                {
                    type: PopComponentType.INFERENCE,
                    ability: 'eyepop.person:latest',
                    categoryName: 'person',
                },
            ],
        }

        server.post('/v1/auth/authenticate').mockImplementationOnce(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify({
                access_token: test_access_token,
                expires_in: long_token_valid_time,
                token_type: 'Bearer',
            })
        })

        const createSessionRoute = server
            .post(`/v1/sessions`)
            .mockImplementationOnce(ctx => {
                ctx.status = 200
                ctx.response.headers['content-type'] = 'application/json'
                ctx.body = JSON.stringify([
                    {
                        session_uuid: initialSessionUuid,
                        session_endpoint: `${server.getURL().toString()}${initialSessionUuid}`,
                        access_token: initialAccessToken,
                        access_token_expires_in: long_token_valid_time,
                        pipeline_uuid: initialPipelineId,
                        session_status: 'running',
                        session_active: true,
                    },
                ])
            })
            .mockImplementationOnce(ctx => {
                ctx.status = 200
                ctx.response.headers['content-type'] = 'application/json'
                ctx.body = JSON.stringify([
                    {
                        session_uuid: replacementSessionUuid,
                        session_endpoint: `${server.getURL().toString()}${replacementSessionUuid}`,
                        access_token: replacementAccessToken,
                        access_token_expires_in: long_token_valid_time,
                        pipeline_uuid: replacementPipelineId,
                        session_status: 'pipeline_creating',
                        session_active: true,
                    },
                ])
            })
            .mockImplementationOnce(ctx => {
                ctx.status = 200
                ctx.response.headers['content-type'] = 'application/json'
                ctx.body = JSON.stringify([
                    {
                        session_uuid: initialSessionUuid,
                        session_endpoint: `${server.getURL().toString()}${initialSessionUuid}`,
                        access_token: initialAccessToken,
                        access_token_expires_in: long_token_valid_time,
                        pipeline_uuid: recoveryPipelineId,
                        session_status: 'running',
                        session_active: true,
                    },
                ])
            })

        server.get(`/${initialSessionUuid}/health`).mockImplementation(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'text/plain'
            ctx.body = "I'm fine"
        })

        const replacementHealthRoute = server.get(`/${replacementSessionUuid}/health`).mockImplementation(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify({
                session_status: 'pipeline_creating',
            })
        })

        const deleteInitialPipelineRoute = server.delete(`/${initialSessionUuid}/pipelines/${initialPipelineId}`).mockImplementationOnce(ctx => {
            ctx.status = 204
        })

        const startPipelineRoute = server.post(`/${initialSessionUuid}/pipelines`).mockImplementationOnce(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify({
                id: uuidv4(),
            })
        })

        const sourceRoute = server.patch(`/${initialSessionUuid}/pipelines/${recoveryPipelineId}/source`).mockImplementationOnce(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/jsonl'
            ctx.body = JSON.stringify({ objects: [] }) + '\n'
        })

        server.delete(`/${initialSessionUuid}/pipelines/${recoveryPipelineId}`).mockImplementationOnce(ctx => {
            ctx.status = 204
        })

        const endpoint = workerEndpoint({
            eyepopUrl: server.getURL().toString(),
            popId: test_pop_id,
            pop: test_transient_pop,
            sessionReadyTimeoutSeconds: 0.001,
            auth: { apiKey: test_api_key },
        })

        try {
            await endpoint.connect()
            expect((endpoint.backend() as any)._pipelineId).toEqual(initialPipelineId)
            expect((endpoint.backend() as any)._sessionAccessToken).toEqual(initialAccessToken)

            await expect(endpoint.changePop(replacementPop)).rejects.toThrow(`Created session ${replacementSessionUuid} did not become healthy after 0.001 seconds`)

            expect(endpoint.pop()).toEqual(test_transient_pop)
            expect((endpoint.backend() as any)._baseUrl).toBeNull()
            expect((endpoint.backend() as any)._pipeline).toBeNull()
            expect((endpoint.backend() as any)._pipelineId).toBeNull()
            expect((endpoint.backend() as any)._sessionAccessToken).toEqual(initialAccessToken)
            expect(deleteInitialPipelineRoute).toHaveBeenCalledTimes(1)
            expect(createSessionRoute).toHaveBeenCalledTimes(2)
            expect(replacementHealthRoute).toHaveBeenCalled()

            const stream = await endpoint.process({ source: { url: 'https://example.com/cat.jpg' } })
            const predictions = []
            for await (const prediction of stream) {
                predictions.push(prediction)
            }

            expect(predictions).toHaveLength(1)
            expect((endpoint.backend() as any)._baseUrl).toEqual(`${server.getURL().toString()}${initialSessionUuid}`)
            expect((endpoint.backend() as any)._pipelineId).toEqual(recoveryPipelineId)
            expect(createSessionRoute).toHaveBeenCalledTimes(3)
            expect(startPipelineRoute).toHaveBeenCalledTimes(0)
            expect(sourceRoute).toHaveBeenCalledTimes(1)
        } finally {
            await endpoint.disconnect()
        }
    })

    test('EyePopSdk only reuses a transient session with the configured session name', async () => {
        const existingSessionUuid = uuidv4().toString()
        const createdSessionUuid = uuidv4().toString()
        const createdPipelineId = uuidv4()

        server.post('/v1/auth/authenticate').mockImplementationOnce(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify({
                access_token: test_access_token,
                expires_in: long_token_valid_time,
                token_type: 'Bearer',
            })
        })

        const listSessionsRoute = server.get(`/v1/sessions`).mockImplementationOnce(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify([
                {
                    session_uuid: existingSessionUuid,
                    session_endpoint: `${server.getURL().toString()}${existingSessionUuid}`,
                    access_token: test_access_token,
                    access_token_expires_in: long_token_valid_time,
                    pipeline_uuid: uuidv4(),
                    session_status: 'running',
                    session_active: true,
                    session_name: 'other-smoke-scenario',
                    persistent: false,
                },
            ])
        })

        const createSessionRoute = server.post(`/v1/sessions`).mockImplementationOnce(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify([
                {
                    session_uuid: createdSessionUuid,
                    session_endpoint: `${server.getURL().toString()}${createdSessionUuid}`,
                    access_token: test_access_token,
                    access_token_expires_in: long_token_valid_time,
                    pipeline_uuid: createdPipelineId,
                    session_status: 'running',
                    session_active: true,
                    session_name: 'target-smoke-scenario',
                    persistent: false,
                },
            ])
        })

        server.get(`/${createdSessionUuid}/health`).mockImplementation(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'text/plain'
            ctx.body = "I'm fine"
        })

        server.delete(`/${createdSessionUuid}/pipelines/${createdPipelineId}`).mockImplementationOnce(ctx => {
            ctx.status = 204
        })

        const endpoint = workerEndpoint({
            eyepopUrl: server.getURL().toString(),
            popId: test_pop_id,
            sessionName: 'target-smoke-scenario',
            auth: { apiKey: test_api_key },
        })

        try {
            await endpoint.connect()
            const session = await endpoint.session()
            expect(session.pipelineId).toEqual(createdPipelineId)
            expect(listSessionsRoute).toHaveBeenCalledTimes(1)
            expect(createSessionRoute).toHaveBeenCalledTimes(1)
        } finally {
            await endpoint.disconnect()
        }
    })

    test('EyePopSdk sends the account from EYEPOP_ACCOUNT_UUID when creating a transient session', async () => {
        const savedAccountUuid = process.env['EYEPOP_ACCOUNT_UUID']
        process.env['EYEPOP_ACCOUNT_UUID'] = 'env-account-uuid'
        let createBody: any = undefined

        server.get(`/v1/sessions`).mockImplementationOnce(ctx => {
            ctx.status = 404
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify('no sessions')
        })

        const createSessionRoute = server.post(`/v1/sessions`).mockImplementationOnce(ctx => {
            createBody = ctx.request.body
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify([
                {
                    session_uuid: test_session_uuid,
                    session_endpoint: `${server.getURL().toString()}${test_session_uuid}`,
                    access_token: test_access_token,
                    access_token_expires_in: long_token_valid_time,
                    pipelines: [],
                    session_status: 'running',
                    session_active: true,
                    account_uuid: 'env-account-uuid',
                },
            ])
        })

        server.get(`/${test_session_uuid}/health`).mockImplementation(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'text/plain'
            ctx.body = "I'm fine"
        })

        let endpoint: ReturnType<typeof EyePop.workerEndpoint> | undefined
        try {
            endpoint = EyePop.workerEndpoint({
                eyepopUrl: server.getURL().toString(),
                popId: test_pop_id,
                apiKey: test_api_key,
            })
            const connected = await endpoint.connect()
            expect(createSessionRoute).toHaveBeenCalledTimes(1)
            expect(createBody).toMatchObject({ account_uuid: 'env-account-uuid' })
            expect((await (connected as unknown as WorkerEndpoint).session()).accountId).toEqual('env-account-uuid')
        } finally {
            if (savedAccountUuid === undefined) {
                delete process.env['EYEPOP_ACCOUNT_UUID']
            } else {
                process.env['EYEPOP_ACCOUNT_UUID'] = savedAccountUuid
            }
            await endpoint?.disconnect()
        }
    })

    test('EyePop.workerEndpoint leaves the caller options untouched', () => {
        const savedAccountUuid = process.env['EYEPOP_ACCOUNT_UUID']
        process.env['EYEPOP_ACCOUNT_UUID'] = 'first-account-uuid'
        try {
            const options: WorkerOptions = { eyepopUrl: server.getURL().toString(), auth: { apiKey: test_api_key } }
            EyePop.workerEndpoint(options)
            expect(options.accountId).toBeUndefined()

            process.env['EYEPOP_ACCOUNT_UUID'] = 'second-account-uuid'
            const second = EyePop.workerEndpoint(options) as unknown as { _options: WorkerOptions }
            expect(second._options.accountId).toBe('second-account-uuid')
        } finally {
            if (savedAccountUuid === undefined) {
                delete process.env['EYEPOP_ACCOUNT_UUID']
            } else {
                process.env['EYEPOP_ACCOUNT_UUID'] = savedAccountUuid
            }
        }
    })

    test('EyePopSdk only reuses a transient session of the configured account', async () => {
        const existingSessionUuid = uuidv4().toString()
        const createdSessionUuid = uuidv4().toString()
        const createdPipelineId = uuidv4()
        let createBody: any = undefined

        const listSessionsRoute = server.get(`/v1/sessions`).mockImplementationOnce(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify([
                {
                    session_uuid: existingSessionUuid,
                    session_endpoint: `${server.getURL().toString()}${existingSessionUuid}`,
                    access_token: test_access_token,
                    access_token_expires_in: long_token_valid_time,
                    pipeline_uuid: uuidv4(),
                    session_status: 'running',
                    session_active: true,
                    session_name: 'target-smoke-scenario',
                    account_uuid: 'other-account-uuid',
                    persistent: false,
                },
            ])
        })

        const createSessionRoute = server.post(`/v1/sessions`).mockImplementationOnce(ctx => {
            createBody = ctx.request.body
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify([
                {
                    session_uuid: createdSessionUuid,
                    session_endpoint: `${server.getURL().toString()}${createdSessionUuid}`,
                    access_token: test_access_token,
                    access_token_expires_in: long_token_valid_time,
                    pipeline_uuid: createdPipelineId,
                    session_status: 'running',
                    session_active: true,
                    session_name: 'target-smoke-scenario',
                    account_uuid: 'target-account-uuid',
                    persistent: false,
                },
            ])
        })

        server.get(`/${createdSessionUuid}/health`).mockImplementation(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'text/plain'
            ctx.body = "I'm fine"
        })

        server.delete(`/${createdSessionUuid}/pipelines/${createdPipelineId}`).mockImplementationOnce(ctx => {
            ctx.status = 204
        })

        const endpoint = workerEndpoint({
            eyepopUrl: server.getURL().toString(),
            popId: test_pop_id,
            sessionName: 'target-smoke-scenario',
            accountId: 'target-account-uuid',
            auth: { apiKey: test_api_key },
        })

        try {
            await endpoint.connect()
            const session = await endpoint.session()
            expect(session.pipelineId).toEqual(createdPipelineId)
            expect(listSessionsRoute).toHaveBeenCalledTimes(1)
            expect(createSessionRoute).toHaveBeenCalledTimes(1)
            expect(createBody).toEqual({ account_uuid: 'target-account-uuid', session_name: 'target-smoke-scenario' })
        } finally {
            await endpoint.disconnect()
        }
    })

    test('EyePopSdk sends constructor pop to compute and uses returned transient pipeline', async () => {
        server.post('/v1/auth/authenticate').mockImplementationOnce(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify({
                access_token: test_access_token,
                expires_in: long_token_valid_time,
                token_type: 'Bearer',
            })
        })

        const listSessionsRoute = server.get(`/v1/sessions`).mockImplementationOnce(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify([
                {
                    session_uuid: uuidv4().toString(),
                    session_endpoint: `${server.getURL().toString()}old-session`,
                    access_token: test_access_token,
                    access_token_expires_in: long_token_valid_time,
                    pipelines: [{ pipeline_id: uuidv4().toString() }],
                    session_status: 'running',
                    session_active: true,
                    persistent: false,
                },
            ])
        })

        let createBody: any = null
        const createSessionRoute = server.post(`/v1/sessions`).mockImplementationOnce(ctx => {
            // @ts-ignore
            createBody = ctx.request.body
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify([
                {
                    session_uuid: test_session_uuid,
                    session_endpoint: `${server.getURL().toString()}${test_session_uuid}`,
                    access_token: test_access_token,
                    access_token_expires_in: long_token_valid_time,
                    pipelines: [{ pipeline_id: test_pipeline_id }],
                    session_status: 'running',
                    session_active: true,
                },
            ])
        })

        const healthRoute = server.get(`/${test_session_uuid}/health`).mockImplementationOnce(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'text/plain'
            ctx.body = "I'm fine"
        })

        const startPipelineRoute = server.post(`/${test_session_uuid}/pipelines`).mockImplementationOnce(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify({
                id: uuidv4(),
            })
        })

        const stopRoute = server.delete(`/${test_session_uuid}/pipelines/${test_pipeline_id}`).mockImplementationOnce(ctx => {
            ctx.status = 204
        })

        const endpoint = workerEndpoint({
            eyepopUrl: server.getURL().toString(),
            popId: test_pop_id,
            pop: test_transient_pop,
            sessionName: 'node-cpu-session',
            pipelineImage: 'pipeline-image',
            pipelineVersion: 'pipeline-version',
            auth: { apiKey: test_api_key },
        })

        try {
            await endpoint.connect()
            const session = await endpoint.session()
            expect(session.pipelineId).toEqual(test_pipeline_id)
            expect(endpoint.pop()).toEqual(test_transient_pop)
            expect(listSessionsRoute).toHaveBeenCalledTimes(0)
            expect(createSessionRoute).toHaveBeenCalledTimes(1)
            expect(healthRoute).toHaveBeenCalledTimes(1)
            expect(startPipelineRoute).toHaveBeenCalledTimes(0)
            expect(createBody).toEqual({
                pop: test_transient_pop,
                session_name: 'node-cpu-session',
                pipeline_image: 'pipeline-image',
                pipeline_version: 'pipeline-version',
            })
        } finally {
            await endpoint.disconnect()
            expect(stopRoute).toHaveBeenCalledTimes(1)
        }
    })

    test('EyePopSdk in local mode leaves the instance its own pipeline on disconnect', async () => {
        // An on-premise instance answers the session routes itself, with the pipeline `eyepop instance init` set up.
        const sessionRoute = (ctx: any) => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify([
                {
                    session_uuid: test_session_uuid,
                    session_endpoint: `${server.getURL().toString()}${test_session_uuid}`,
                    pipelines: [{ pipeline_id: test_pipeline_id }],
                    session_status: 'running',
                    session_active: true,
                },
            ])
        }
        server.get(`/v1/sessions`).mockImplementation(sessionRoute)
        server.post(`/v1/sessions`).mockImplementation(sessionRoute)
        server.get(`/${test_session_uuid}/health`).mockImplementation(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'text/plain'
            ctx.body = "I'm fine"
        })
        const stopRoute = server.delete(`/${test_session_uuid}/pipelines/${test_pipeline_id}`).mockImplementation(ctx => {
            ctx.status = 409
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify({ error: 'boot_pipeline' })
        })

        const { logger, lines } = recordingLogger()
        const endpoint = workerEndpoint({
            eyepopUrl: server.getURL().toString(),
            popId: test_pop_id,
            auth: { isLocal: true },
            logger,
        })
        try {
            await endpoint.connect()
            const session = await endpoint.session()
            expect(session.pipelineId).toEqual(test_pipeline_id)
        } finally {
            await endpoint.disconnect()
        }
        // The instance decides: it refuses to stop its own pipeline, and the endpoint takes that quietly.
        expect(stopRoute).toHaveBeenCalledTimes(1)
        expect(lines.filter(line => line.includes('stopping pipeline failed'))).toEqual([])
    })

    test('EyePopSdk in local mode leaves the instance its own pipeline on changePop, and says the pop is fixed', async () => {
        // An instance in single-pipeline mode (`eyepop instance init`) answers a session create with its boot
        // pipeline, whatever the pop: the pop does not change.
        const sessionRoute = (ctx: any) => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify([
                {
                    session_uuid: test_session_uuid,
                    session_endpoint: `${server.getURL().toString()}${test_session_uuid}`,
                    pipelines: [{ pipeline_id: test_pipeline_id }],
                    session_status: 'running',
                    session_active: true,
                },
            ])
        }
        server.get(`/v1/sessions`).mockImplementation(sessionRoute)
        const createRoute = server.post(`/v1/sessions`).mockImplementation(sessionRoute)
        server.get(`/${test_session_uuid}/health`).mockImplementation(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'text/plain'
            ctx.body = "I'm fine"
        })
        const stopRoute = server.delete(`/${test_session_uuid}/pipelines/${test_pipeline_id}`).mockImplementation(ctx => {
            ctx.status = 409
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify({ error: 'boot_pipeline' })
        })

        const { logger, lines } = recordingLogger()
        const endpoint = workerEndpoint({
            eyepopUrl: server.getURL().toString(),
            popId: test_pop_id,
            auth: { isLocal: true },
            logger,
        })
        try {
            await endpoint.connect()
            const refusal = await endpoint.changePop(test_transient_pop).then(
                () => null,
                error => error,
            )
            expect(stopRoute).toHaveBeenCalledTimes(1)
            expect(createRoute).toHaveBeenCalledTimes(1)
            expect(refusal).toBeInstanceOf(PipelineManagedError)
            expect(refusal.error).toEqual('pop_fixed')
            expect(refusal.pipelineId).toEqual(test_pipeline_id)
            const session = await endpoint.session()
            expect(session.pipelineId).toEqual(test_pipeline_id)
            expect(endpoint.pop()).toBeNull()
        } finally {
            await endpoint.disconnect()
        }
        // Asked again on disconnect, refused again: the instance's pipeline stays, and nothing is reported.
        expect(stopRoute).toHaveBeenCalledTimes(2)
        expect(lines.filter(line => line.includes('stopping pipeline failed'))).toEqual([])
    })

    test('EyePopSdk in local mode takes the same pop with its keys in another order as no change', async () => {
        const sessionRoute = (ctx: any) => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify([
                {
                    session_uuid: test_session_uuid,
                    session_endpoint: `${server.getURL().toString()}${test_session_uuid}`,
                    pipelines: [{ pipeline_id: test_pipeline_id }],
                    session_status: 'running',
                    session_active: true,
                },
            ])
        }
        server.get(`/v1/sessions`).mockImplementation(sessionRoute)
        server.post(`/v1/sessions`).mockImplementation(sessionRoute)
        server.get(`/${test_session_uuid}/health`).mockImplementation(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'text/plain'
            ctx.body = "I'm fine"
        })
        server.delete(`/${test_session_uuid}/pipelines/${test_pipeline_id}`).mockImplementation(ctx => {
            ctx.status = 409
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify({ error: 'boot_pipeline' })
        })
        const reordered: Pop = {
            components: [
                {
                    categoryName: 'answer',
                    ability: 'eyepop.image-contents:latest',
                    type: PopComponentType.INFERENCE,
                },
            ],
        }

        const endpoint = workerEndpoint({
            eyepopUrl: server.getURL().toString(),
            popId: test_pop_id,
            pop: test_transient_pop,
            auth: { isLocal: true },
        })
        try {
            await endpoint.connect()
            await endpoint.changePop(reordered)
            expect((await endpoint.session()).pipelineId).toEqual(test_pipeline_id)
        } finally {
            await endpoint.disconnect()
        }
    })

    test('EyePopSdk in local mode changes the pop on an instance that starts a pipeline per session', async () => {
        const test_new_pipeline_id = uuidv4()
        const session = (pipelineId: string) => [
            {
                session_uuid: test_session_uuid,
                session_endpoint: `${server.getURL().toString()}${test_session_uuid}`,
                pipelines: [{ pipeline_id: pipelineId }],
                session_status: 'running',
                session_active: true,
            },
        ]
        server.get(`/v1/sessions`).mockImplementation(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify(session(test_pipeline_id))
        })
        // Without single-pipeline mode an instance starts an ad hoc pipeline with the create's pop.
        const createRoute = server.post(`/v1/sessions`).mockImplementation(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify(session(test_new_pipeline_id))
        })
        server.get(`/${test_session_uuid}/health`).mockImplementation(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'text/plain'
            ctx.body = "I'm fine"
        })
        const stopRoute = server.delete(`/${test_session_uuid}/pipelines/${test_pipeline_id}`).mockImplementation(ctx => {
            ctx.status = 204
        })
        const stopNewRoute = server.delete(`/${test_session_uuid}/pipelines/${test_new_pipeline_id}`).mockImplementation(ctx => {
            ctx.status = 204
        })

        const endpoint = workerEndpoint({
            eyepopUrl: server.getURL().toString(),
            popId: test_pop_id,
            auth: { isLocal: true },
        })
        try {
            await endpoint.connect()
            await endpoint.changePop(test_transient_pop)
            expect(createRoute).toHaveBeenCalledTimes(1)
            expect((await endpoint.session()).pipelineId).toEqual(test_new_pipeline_id)
            expect(endpoint.pop()).toEqual(test_transient_pop)
        } finally {
            await endpoint.disconnect()
        }
        // Both are pipelines the endpoint's session creates started: the pop change stops the first, and
        // disconnect the second.
        expect(stopRoute).toHaveBeenCalledTimes(1)
        expect(stopNewRoute).toHaveBeenCalledTimes(1)
    })

    test('EyePopSdk uses configured session ready timeout for compute health', async () => {
        server.post('/v1/auth/authenticate').mockImplementationOnce(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify({
                access_token: test_access_token,
                expires_in: long_token_valid_time,
                token_type: 'Bearer',
            })
        })

        server.post(`/v1/sessions`).mockImplementationOnce(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify([
                {
                    session_uuid: test_session_uuid,
                    session_endpoint: `${server.getURL().toString()}${test_session_uuid}`,
                    access_token: test_access_token,
                    access_token_expires_in: long_token_valid_time,
                    pipelines: [{ pipeline_id: test_pipeline_id }],
                    session_status: 'pipeline_creating',
                    session_active: true,
                },
            ])
        })

        const healthRoute = server.get(`/${test_session_uuid}/health`).mockImplementation(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify({
                session_status: 'pipeline_creating',
            })
        })

        const endpoint = workerEndpoint({
            eyepopUrl: server.getURL().toString(),
            popId: test_pop_id,
            pop: test_transient_pop,
            sessionReadyTimeoutSeconds: 0.001,
            auth: { apiKey: test_api_key },
        })

        await expect(endpoint.connect()).rejects.toThrow(`Created session ${test_session_uuid} did not become healthy after 0.001 seconds`)
        expect(healthRoute).toHaveBeenCalled()
    })

    test('EyePopSdk rejects constructor pop when compute returns no pipeline', async () => {
        server.post('/v1/auth/authenticate').mockImplementationOnce(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify({
                access_token: test_access_token,
                expires_in: long_token_valid_time,
                token_type: 'Bearer',
            })
        })

        server.post(`/v1/sessions`).mockImplementationOnce(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify([
                {
                    session_uuid: test_session_uuid,
                    session_endpoint: `${server.getURL().toString()}${test_session_uuid}`,
                    access_token: test_access_token,
                    access_token_expires_in: long_token_valid_time,
                    pipelines: [],
                    session_status: 'pipeline_creating',
                    session_active: true,
                },
            ])
        })

        server.get(`/${test_session_uuid}/health`).mockImplementationOnce(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'text/plain'
            ctx.body = "I'm fine"
        })

        const pollSessionRoute = server.get(`/v1/sessions/${test_session_uuid}`).mockImplementationOnce(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify({
                session_uuid: test_session_uuid,
                session_endpoint: `${server.getURL().toString()}${test_session_uuid}`,
                pipelines: [{ pipeline_id: test_pipeline_id }],
                session_status: 'running',
                session_active: true,
            })
        })

        const listPipelinesRoute = server.get(`/${test_session_uuid}/pipelines`).mockImplementationOnce(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify([])
        })

        const startPipelineRoute = server.post(`/${test_session_uuid}/pipelines`).mockImplementationOnce(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify({
                id: test_pipeline_id,
            })
        })

        const endpoint = workerEndpoint({
            eyepopUrl: server.getURL().toString(),
            popId: test_pop_id,
            pop: test_transient_pop,
            auth: { apiKey: test_api_key },
        })

        await expect(endpoint.connect()).rejects.toThrow('Compute session did not provide a pipeline for the requested pop')
        expect(pollSessionRoute).toHaveBeenCalledTimes(0)
        expect(listPipelinesRoute).toHaveBeenCalledTimes(0)
        expect(startPipelineRoute).toHaveBeenCalledTimes(0)
    })

    test('EyePopSdk does not poll compute detail when compute returns no constructor pop pipeline', async () => {
        server.post('/v1/auth/authenticate').mockImplementationOnce(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify({
                access_token: test_access_token,
                expires_in: long_token_valid_time,
                token_type: 'Bearer',
            })
        })

        server.post(`/v1/sessions`).mockImplementationOnce(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify([
                {
                    session_uuid: test_session_uuid,
                    session_endpoint: `${server.getURL().toString()}${test_session_uuid}`,
                    access_token: test_access_token,
                    access_token_expires_in: long_token_valid_time,
                    pipelines: [],
                    session_status: 'pipeline_creating',
                    session_active: true,
                },
            ])
        })

        server.get(`/${test_session_uuid}/health`).mockImplementationOnce(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'text/plain'
            ctx.body = "I'm fine"
        })

        const pollSessionRoute = server.get(`/v1/sessions/${test_session_uuid}`).mockImplementationOnce(ctx => {
            ctx.status = 404
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify({
                error: {
                    code: 'RES_001',
                    type: 'resource',
                    message: `session "${test_session_uuid}" not found`,
                    retryable: false,
                },
            })
        })

        const listPipelinesRoute = server.get(`/${test_session_uuid}/pipelines`).mockImplementationOnce(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify([
                {
                    id: test_pipeline_id,
                },
            ])
        })

        const startPipelineRoute = server.post(`/${test_session_uuid}/pipelines`).mockImplementationOnce(ctx => {
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify({
                id: test_pipeline_id,
            })
        })

        const endpoint = workerEndpoint({
            eyepopUrl: server.getURL().toString(),
            popId: test_pop_id,
            pop: test_transient_pop,
            auth: { apiKey: test_api_key },
        })

        await expect(endpoint.connect()).rejects.toThrow('Compute session did not provide a pipeline for the requested pop')
        expect(endpoint.pop()).toEqual(test_transient_pop)
        expect(pollSessionRoute).toHaveBeenCalledTimes(0)
        expect(listPipelinesRoute).toHaveBeenCalledTimes(0)
        expect(startPipelineRoute).toHaveBeenCalledTimes(0)
    })
})
