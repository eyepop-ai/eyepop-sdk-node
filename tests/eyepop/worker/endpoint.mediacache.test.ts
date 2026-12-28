import { RecordingQuality, EyePop } from '../../../src/eyepop'

import { MockServer } from 'jest-mock-server'
import { describe, expect, test } from '@jest/globals'
import { v4 as uuidv4 } from 'uuid'
import { pino } from 'pino'

function prepMockServer(server: MockServer, popId: string, pipelineId: string) {
    server.post('/v1/auth/authenticate').mockImplementation(ctx => {
        ctx.status = 200
        ctx.response.headers['content-type'] = 'application/json'
        ctx.body = JSON.stringify({ access_token: uuidv4(), expires_in: 1000 * 1000, token_type: 'Bearer' })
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
}

describe('a worker session records a source to the media cache (spec 024)', () => {
    const server = new MockServer()

    beforeAll(() => server.start())
    afterAll(() => server.stop())
    beforeEach(() => server.reset())

    test('mediaCacheSeconds and mediaCacheReencode go in the body of a url source, and are left out when unset', async () => {
        const popId = uuidv4()
        const pipelineId = uuidv4()
        prepMockServer(server, popId, pipelineId)
        const bodies: Array<Record<string, any>> = []
        server.patch(`/worker/pipelines/${pipelineId}/source`).mockImplementation(async ctx => {
            // @ts-ignore
            bodies.push(ctx.request.body as Record<string, any>)
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify({ timestamp: 0 })
        })
        const endpoint = EyePop.workerEndpoint({ eyepopUrl: server.getURL().toString(), auth: { apiKey: uuidv4() }, popId, stopJobs: false, isPipelineMode: false })
        try {
            await endpoint.connect()
            for await (const _ of await endpoint.process({ source: { url: 'rtsp://camera.example/1' }, mediaCacheSeconds: 3600, mediaCacheReencode: true, recordingQuality: RecordingQuality.HIGH, capture: { width: 1920, height: 1080, fps: '30' } })) {
            }
            for await (const _ of await endpoint.process({ source: { url: 'rtsp://camera.example/2' } })) {
            }
        } finally {
            await endpoint.disconnect()
        }
        expect(bodies).toHaveLength(2)
        expect(bodies[0]?.['mediaCacheSeconds']).toBe(3600)
        expect(bodies[0]?.['mediaCacheReencode']).toBe(true)
        expect(bodies[1]).not.toHaveProperty('mediaCacheSeconds')
        expect(bodies[1]).not.toHaveProperty('mediaCacheReencode')
        expect(bodies[0]?.['recordingQuality']).toBe('high')
        expect(bodies[1]).not.toHaveProperty('recordingQuality')
        expect(bodies[0]?.['capture']).toEqual({ width: 1920, height: 1080, fps: '30' })
        expect(bodies[1]).not.toHaveProperty('capture')
    })

    test('an upload sends its recording options in its query, without a warning', async () => {
        const popId = uuidv4()
        const pipelineId = uuidv4()
        prepMockServer(server, popId, pipelineId)
        const queries: Array<Record<string, any>> = []
        server.post(`/worker/pipelines/${pipelineId}/source`).mockImplementation(async ctx => {
            queries.push({ ...ctx.request.query })
            await ctx.request.req.toArray()
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify({ timestamp: 0 })
        })
        const warnings: string[] = []
        const logger = pino({ level: 'warn' }, { write: (line: string) => warnings.push(JSON.parse(line).msg) })
        const endpoint = EyePop.workerEndpoint({ eyepopUrl: server.getURL().toString(), auth: { apiKey: uuidv4() }, popId, stopJobs: false, isPipelineMode: false, logger })
        try {
            await endpoint.connect()
            for await (const _ of await endpoint.process({ source: { path: './tests/test.jpg' }, mediaCacheSeconds: 60, mediaCacheReencode: true, recordingQuality: RecordingQuality.HIGHEST })) {
            }
            for await (const _ of await endpoint.process({ source: { path: './tests/test.jpg' } })) {
            }
        } finally {
            await endpoint.disconnect()
        }
        expect(queries).toHaveLength(2)
        expect(queries[0]?.['mediaCacheSeconds']).toBe('60')
        expect(queries[0]?.['mediaCacheReencode']).toBe('true')
        expect(queries[0]?.['recordingQuality']).toBe('highest')
        expect(queries[1]).not.toHaveProperty('mediaCacheReencode')
        expect(queries[1]).not.toHaveProperty('recordingQuality')
        expect(warnings).toEqual([])
    })

    test('recordMotionOnly and its rolls go in the body of a url source; an upload ignores them unchecked and the endpoint warns once (eyepop-pipeline#538)', async () => {
        const popId = uuidv4()
        const pipelineId = uuidv4()
        prepMockServer(server, popId, pipelineId)
        const bodies: Array<Record<string, any>> = []
        const queries: Array<Record<string, any>> = []
        server.patch(`/worker/pipelines/${pipelineId}/source`).mockImplementation(async ctx => {
            // @ts-ignore
            bodies.push(ctx.request.body as Record<string, any>)
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify({ timestamp: 0 })
        })
        server.post(`/worker/pipelines/${pipelineId}/source`).mockImplementation(async ctx => {
            queries.push({ ...ctx.request.query })
            await ctx.request.req.toArray()
            ctx.status = 200
            ctx.response.headers['content-type'] = 'application/json'
            ctx.body = JSON.stringify({ timestamp: 0 })
        })
        const warnings: string[] = []
        const logger = pino({ level: 'warn' }, { write: (line: string) => warnings.push(JSON.parse(line).msg) })
        const endpoint = EyePop.workerEndpoint({ eyepopUrl: server.getURL().toString(), auth: { apiKey: uuidv4() }, popId, stopJobs: false, isPipelineMode: false, logger })
        const motion = { motionDetect: true }
        try {
            await endpoint.connect()
            for await (const _ of await endpoint.process({ source: { url: 'rtsp://camera.example/1' }, motionDetect: motion, mediaCacheSeconds: 3600, mediaCacheReencode: true, recordMotionOnly: true, motionPreRoll: 1.5, motionPostRoll: 0 })) {
            }
            for await (const _ of await endpoint.process({ source: { url: 'rtsp://camera.example/2' }, mediaCacheSeconds: 3600 })) {
            }
            for await (const _ of await endpoint.process({ source: { url: 'rtsp://camera.example/3' }, motionDetect: { motionDetect: true, motionPreRoll: 2, motionPostRoll: 4 }, motionPreRoll: 1 })) {
            }
            for await (const _ of await endpoint.process({ source: { path: './tests/test.jpg' }, motionDetect: motion, mediaCacheSeconds: 60, mediaCacheReencode: true, recordMotionOnly: true, motionPreRoll: 1, motionPostRoll: 2 })) {
            }
            // an upload is not checked for members it ignores: no motionDetect, no recording
            for await (const _ of await endpoint.process({ source: { path: './tests/test.jpg' }, recordMotionOnly: true, motionPreRoll: 1, motionPostRoll: 2 })) {
            }
            for await (const _ of await endpoint.process({ source: { url: 'file://./tests/test.jpg' }, motionPreRoll: 1 })) {
            }
        } finally {
            await endpoint.disconnect()
        }
        const motionMembers = ['recordMotionOnly', 'motionPreRoll', 'motionPostRoll']
        expect(bodies).toHaveLength(3)
        expect(bodies[2]).toMatchObject({ motionPreRoll: 1, motionPostRoll: 4 })
        expect(bodies[0]).toMatchObject({ recordMotionOnly: true, motionPreRoll: 1.5, motionPostRoll: 0 })
        for (const member of motionMembers) {
            expect(bodies[1]).not.toHaveProperty(member)
        }
        expect(queries).toHaveLength(3)
        for (const query of queries) {
            for (const member of motionMembers) {
                expect(query).not.toHaveProperty(member)
            }
        }
        expect(warnings.filter(line => line.includes('recordMotionOnly, motionPreRoll'))).toHaveLength(1)
    })
})
