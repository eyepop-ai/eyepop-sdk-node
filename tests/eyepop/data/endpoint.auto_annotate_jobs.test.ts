import {
    AutoAnnotateJob,
    AutoAnnotateJobItemStatus,
    AutoAnnotateJobStatus,
    AutoAnnotateJobStopReason,
    AutoAnnotateJobTimeoutError,
    ChangeEvent,
    ChangeType,
    DataApiError,
    DataEndpoint,
    EyePop,
    OnChangeEvent,
} from '../../../src/eyepop'

import { MockServer } from 'jest-mock-server'

import { afterAll, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals'

const ACCOUNT = 'test-account'
const DATASET = 'dataset-uuid'
const JOB = 'job-uuid'
const SOURCE = '{"auto_annotate": "eyepop/person:latest", "auto_annotate_params": null}'

function job(status: AutoAnnotateJobStatus = AutoAnnotateJobStatus.queued, changes: Partial<AutoAnnotateJob> = {}): AutoAnnotateJob {
    return {
        uuid: JOB,
        dataset_uuid: DATASET,
        dataset_version: 1,
        initial_dataset_version: 1,
        auto_annotate: 'eyepop/person:latest',
        auto_annotate_params: null,
        source_model_uuid: null,
        annotation_source: SOURCE,
        filter: { skip_annotated: true, exclude_ground_truth: false, exclude_user_reviewed: false },
        sort: { order: 'desc' },
        max_assets: 10,
        max_milli_compute_units: null,
        status,
        stop_reason: null,
        last_error: null,
        total_assets: 10,
        succeeded_assets: 0,
        failed_assets: 0,
        skipped_assets: 0,
        pending_assets: 10,
        consumed_milli_compute_units: 0,
        created_at: '2026-12-07T00:00:00Z',
        updated_at: '2026-12-07T00:00:00Z',
        started_at: null,
        finished_at: null,
        heartbeat_at: null,
        ...changes,
    }
}

function event(auto_annotate_job_uuid: string): ChangeEvent {
    return { change_type: ChangeType.auto_annotate_job_modified, account_uuid: ACCOUNT, dataset_uuid: DATASET, auto_annotate_job_uuid }
}

function datasetHandlers(endpoint: DataEndpoint): OnChangeEvent[] {
    return (endpoint as unknown as { _dataset_uuid_to_event_handlers: Map<string, OnChangeEvent[]> })._dataset_uuid_to_event_handlers.get(DATASET) ?? []
}

function dispatch(endpoint: DataEndpoint, change: ChangeEvent): Promise<void> {
    return (endpoint as unknown as { dispatchChangeEvent: (e: ChangeEvent) => Promise<void> }).dispatchChangeEvent(change)
}

// The mock server's koa context; its typings do not declare the parsed request body.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Ctx = any

function json(ctx: Ctx, status: number, body: unknown): void {
    ctx.status = status
    ctx.body = body
}

describe('auto-annotate jobs on the data endpoint', () => {
    const server = new MockServer()
    let tokens: string[]

    beforeAll(async () => {
        await server.start()
    })
    afterAll(async () => {
        await server.stop()
    })
    beforeEach(() => {
        server.reset()
        tokens = ['token']
        server.post('/v1/auth/authenticate').mockImplementation((ctx: Ctx) => {
            json(ctx, 200, { access_token: tokens.shift() ?? 'token', expires_in: 3600, token_type: 'Bearer' })
        })
        server.get('/v1/configs').mockImplementation((ctx: Ctx) => json(ctx, 200, { dataset_api_url: `${server.getURL()}data/` }))
    })

    async function connected(): Promise<DataEndpoint> {
        const endpoint = EyePop.dataEndpoint({ eyepopUrl: server.getURL().toString(), accountId: ACCOUNT, apiKey: 'key', disableWs: true })
        await endpoint.connect()
        return endpoint
    }

    async function using<T>(run: (endpoint: DataEndpoint) => Promise<T>): Promise<T> {
        const endpoint = await connected()
        try {
            return await run(endpoint)
        } finally {
            await endpoint.disconnect()
        }
    }

    test('create sends the job and returns it', async () => {
        const route = server.post(`/data/datasets/${DATASET}/auto-annotate-jobs`).mockImplementation((ctx: Ctx) => json(ctx, 201, job()))

        const created = await using(endpoint => endpoint.createAutoAnnotateJob(DATASET, { auto_annotate: 'eyepop/person:latest', filter: { partitions: ['train'] }, max_assets: 10 }, 2))

        expect([created.uuid, created.annotation_source]).toEqual([JOB, SOURCE])
        expect(route).toHaveBeenCalledTimes(1)
        const ctx = route.mock.calls[0][0] as Ctx
        expect(ctx.querystring).toBe('dataset_version=2')
        expect(ctx.request.body).toEqual({ auto_annotate: 'eyepop/person:latest', filter: { partitions: ['train'] }, max_assets: 10 })
    })

    test('list jobs and items send the page and status', async () => {
        const jobsRoute = server
            .get(`/data/datasets/${DATASET}/auto-annotate-jobs`)
            .mockImplementation((ctx: Ctx) => json(ctx, 200, { items: [job(AutoAnnotateJobStatus.running)], total: 11, limit: 5, offset: 10 }))
        const item = { ordinal: 3, asset_uuid: 'asset', status: 'failed', attempts: 2, milli_compute_units: 1, error: 'boom', updated_at: null }
        const itemsRoute = server.get(`/data/auto-annotate-jobs/${JOB}/items`).mockImplementation((ctx: Ctx) => json(ctx, 200, { items: [item], total: 1, limit: 100, offset: 0 }))

        const [jobs, items] = await using(async endpoint => [
            await endpoint.listAutoAnnotateJobs(DATASET, { status: AutoAnnotateJobStatus.running, limit: 5, offset: 10, sort: 'updated_at', order: 'asc' }),
            await endpoint.listAutoAnnotateJobItems(JOB, { status: AutoAnnotateJobItemStatus.failed }),
        ])

        expect([jobs.total, jobs.items[0].status]).toEqual([11, AutoAnnotateJobStatus.running])
        expect((jobsRoute.mock.calls[0][0] as Ctx).querystring).toBe('status=running&limit=5&offset=10&sort=updated_at&order=asc')
        expect(items.items[0].error).toBe('boom')
        expect((itemsRoute.mock.calls[0][0] as Ctx).querystring).toBe('status=failed')
    })

    test('get, stop, resume and delete address the job', async () => {
        server.get(`/data/auto-annotate-jobs/${JOB}`).mockImplementation((ctx: Ctx) => json(ctx, 200, job(AutoAnnotateJobStatus.running)))
        server
            .post(`/data/auto-annotate-jobs/${JOB}/stop`)
            .mockImplementation((ctx: Ctx) => json(ctx, 202, job(AutoAnnotateJobStatus.stopping, { stop_reason: AutoAnnotateJobStopReason.user_requested })))
        server.post(`/data/auto-annotate-jobs/${JOB}/resume`).mockImplementation((ctx: Ctx) => json(ctx, 202, job()))
        const deleteRoute = server.delete(`/data/auto-annotate-jobs/${JOB}`).mockImplementation((ctx: Ctx) => {
            ctx.status = 204
        })

        await using(async endpoint => {
            expect((await endpoint.getAutoAnnotateJob(JOB)).status).toBe(AutoAnnotateJobStatus.running)
            expect((await endpoint.stopAutoAnnotateJob(JOB)).stop_reason).toBe(AutoAnnotateJobStopReason.user_requested)
            expect((await endpoint.resumeAutoAnnotateJob(JOB)).status).toBe(AutoAnnotateJobStatus.queued)
            await endpoint.deleteAutoAnnotateJob(JOB)
        })

        expect(deleteRoute).toHaveBeenCalledTimes(1)
    })

    test('an error answer throws a DataApiError with its code', async () => {
        server.post(`/data/auto-annotate-jobs/${JOB}/resume`).mockImplementation((ctx: Ctx) => json(ctx, 403, { detail: { code: 'job_token_refused' } }))
        server.post(`/data/auto-annotate-jobs/${JOB}/stop`).mockImplementation((ctx: Ctx) => json(ctx, 404, { detail: 'not found' }))

        const [refused, missing] = await using(async endpoint => [await endpoint.resumeAutoAnnotateJob(JOB).catch(e => e), await endpoint.stopAutoAnnotateJob(JOB).catch(e => e)])

        expect(refused).toBeInstanceOf(DataApiError)
        expect(refused).toBeInstanceOf(Error)
        expect([refused.status, refused.code]).toEqual([403, 'job_token_refused'])
        expect([missing.status, missing.code, missing.detail]).toEqual([404, undefined, 'not found'])
    })

    test('a token too short for the job is refreshed once and retried', async () => {
        tokens = ['short', 'fresh']
        const route = server.post(`/data/datasets/${DATASET}/auto-annotate-jobs`).mockImplementation((ctx: Ctx) => {
            if (ctx.headers.authorization === 'Bearer fresh') {
                json(ctx, 201, job())
            } else {
                json(ctx, 401, { detail: { code: 'token_validity_too_short', expires_in_s: 60, required_s: 900 } })
            }
        })

        const created = await using(endpoint => endpoint.createAutoAnnotateJob(DATASET, { auto_annotate: 'eyepop/person:latest' }))

        expect(created.uuid).toBe(JOB)
        expect(route).toHaveBeenCalledTimes(2)
    })

    test('a token still too short after the refresh throws with the validity', async () => {
        tokens = ['short', 'still short']
        const detail = { code: 'token_validity_too_short', expires_in_s: 60, required_s: 900 }
        const route = server.post(`/data/auto-annotate-jobs/${JOB}/resume`).mockImplementation((ctx: Ctx) => json(ctx, 401, { detail }))

        const refused = await using(endpoint => endpoint.resumeAutoAnnotateJob(JOB).catch(e => e))

        expect(refused).toBeInstanceOf(DataApiError)
        expect([refused.status, refused.code, refused.detail]).toEqual([401, 'token_validity_too_short', detail])
        expect(route).toHaveBeenCalledTimes(2)
    })

    test('getAsset sends one encoded include_source per source', async () => {
        const other = '{"auto_annotate": "ep_model"}'
        const route = server.get('/data/assets/asset').mockImplementation((ctx: Ctx) => json(ctx, 200, { uuid: 'asset' }))

        await using(endpoint => endpoint.getAsset('asset', undefined, undefined, true, undefined, [SOURCE, other]))

        const querystring = (route.mock.calls[0][0] as Ctx).querystring
        expect(querystring).toContain(`&include_source=${encodeURIComponent(SOURCE)}&include_source=${encodeURIComponent(other)}`)
        expect(new URLSearchParams(querystring).getAll('include_source')).toEqual([SOURCE, other])
    })

    test('wait polls until the job is finished', async () => {
        const answers = [job(AutoAnnotateJobStatus.running), job(AutoAnnotateJobStatus.running), job(AutoAnnotateJobStatus.completed, { succeeded_assets: 10 })]
        const route = server.get(`/data/auto-annotate-jobs/${JOB}`).mockImplementation((ctx: Ctx) => json(ctx, 200, answers.shift()))

        const finished = await using(endpoint => endpoint.waitForAutoAnnotateJob(JOB, { timeoutMs: 5000, pollIntervalMs: 10 }))

        expect([finished.status, finished.succeeded_assets]).toEqual([AutoAnnotateJobStatus.completed, 10])
        expect(route).toHaveBeenCalledTimes(3)
    })

    test('wait rejects with a timeout error when the job does not finish', async () => {
        server.get(`/data/auto-annotate-jobs/${JOB}`).mockImplementation((ctx: Ctx) => json(ctx, 200, job(AutoAnnotateJobStatus.running)))

        const timedOut = await using(endpoint => endpoint.waitForAutoAnnotateJob(JOB, { timeoutMs: 50, pollIntervalMs: 10 }).catch(e => e))

        expect(timedOut).toBeInstanceOf(AutoAnnotateJobTimeoutError)
        expect(timedOut.job.status).toBe(AutoAnnotateJobStatus.running)
    })

    test('wait fetches the job again on its change event and leaves other handlers registered', async () => {
        const answers = [job(AutoAnnotateJobStatus.running), job(AutoAnnotateJobStatus.stopped, { stop_reason: AutoAnnotateJobStopReason.budget_exhausted })]
        const route = server.get(`/data/auto-annotate-jobs/${JOB}`).mockImplementation((ctx: Ctx) => json(ctx, 200, answers.shift()))
        const other = jest.fn(async (_event: ChangeEvent) => {})

        await using(async endpoint => {
            endpoint.addDatasetEventHandler(DATASET, other)
            const waiting = endpoint.waitForAutoAnnotateJob(JOB, { timeoutMs: 5000, pollIntervalMs: 60_000 })
            while (datasetHandlers(endpoint).length < 2) {
                await new Promise(resolve => setTimeout(resolve, 5))
            }
            await dispatch(endpoint, event('another-job'))
            await dispatch(endpoint, event(JOB))
            const stopped = await waiting

            expect(stopped.stop_reason).toBe(AutoAnnotateJobStopReason.budget_exhausted)
            expect(route).toHaveBeenCalledTimes(2)
            await dispatch(endpoint, event(JOB))
            expect(other).toHaveBeenCalledTimes(3)
        })
    })

    test('job events reach account and dataset handlers', async () => {
        const received: string[] = []

        await using(async endpoint => {
            endpoint.addAccountEventHandler(async e => {
                received.push(`account ${e.auto_annotate_job_uuid}`)
            })
            endpoint.addDatasetEventHandler(DATASET, async e => {
                received.push(`dataset ${e.auto_annotate_job_uuid}`)
            })
            await dispatch(endpoint, event(JOB))
        })

        expect(received).toEqual([`account ${JOB}`, `dataset ${JOB}`])
    })

    test('the legacy auto-annotate call is deprecated', async () => {
        server.post(`/data/datasets/${DATASET}/auto_annotate`).mockImplementation((ctx: Ctx) => {
            ctx.status = 204
        })
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})

        try {
            await using(endpoint => endpoint.autoAnnotateDatasetVersion(DATASET))
            expect(warn).toHaveBeenCalledWith('autoAnnotateDatasetVersion is deprecated, use createAutoAnnotateJob instead')
        } finally {
            warn.mockRestore()
        }
    })

    test('a dataset subscription waits for the socket to open', async () => {
        const sent: string[] = []
        const socket = {
            readyState: 0,
            send: (msg: string) => {
                if (socket.readyState !== 1) throw new Error('still connecting')
                sent.push(msg)
            },
        }

        await using(async endpoint => {
            ;(endpoint as unknown as { _ws: unknown })._ws = socket
            const handler = async () => {}
            expect(() => endpoint.addDatasetEventHandler(DATASET, handler)).not.toThrow()
            endpoint.removeDatasetEventHandler(DATASET, handler)
            socket.readyState = 1
            endpoint.addDatasetEventHandler(DATASET, handler)
            ;(endpoint as unknown as { _ws: unknown })._ws = null
        })

        expect(sent).toEqual([JSON.stringify({ subscribe: { dataset_uuid: DATASET } })])
    })
})
