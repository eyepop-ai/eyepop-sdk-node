import { DataEndpoint, EyePop, SourceGrouping, TimelineClock, TimelineSegmentUrls } from '../../../src/eyepop'

import { describe, expect, jest, test } from '@jest/globals'

type RequestFn = (path: string, options?: RequestInit) => Promise<unknown>

function stubbedEndpoint(answer: unknown = {}): { endpoint: DataEndpoint; request: jest.Mock<RequestFn> } {
    const endpoint = EyePop.dataEndpoint({ eyepopUrl: 'http://example.test', apiKey: 'test api key', accountId: 'acc-1', disableWs: true })
    const request = jest.fn<RequestFn>(async () => answer)
    ;(endpoint as unknown as { request: RequestFn }).request = request
    return { endpoint, request }
}

function urlOf(request: jest.Mock<RequestFn>): URL {
    expect(request).toHaveBeenCalledTimes(1)
    return new URL(request.mock.calls[0][0], 'http://example.test')
}

describe('listing assets by their source', () => {
    test('listAssets sends the source filters it is given', async () => {
        const { endpoint, request } = stubbedEndpoint([])

        await endpoint.listAssets('dataset-1', 2, false, undefined, undefined, undefined, undefined, undefined, undefined, {
            stream_id: 'cam 1',
            source_id: 'run+1',
            captured_at_from_ns: 1766397600000000000,
            captured_at_to_ns: 1766401200000000000,
            tags: ['chunk:1', 'chunk:2'],
        })

        const query = urlOf(request).searchParams
        expect(query.get('stream_id')).toBe('cam 1')
        expect(query.get('source_id')).toBe('run+1')
        expect(query.get('captured_at_from_ns')).toBe('1766397600000000000')
        expect(query.get('captured_at_to_ns')).toBe('1766401200000000000')
        expect(query.getAll('include_tag')).toEqual(['chunk:1', 'chunk:2'])
    })

    test('listAssets without a source filter sends none', async () => {
        const { endpoint, request } = stubbedEndpoint([])

        await endpoint.listAssets('dataset-1')

        expect(urlOf(request).searchParams.toString()).toBe('dataset_uuid=dataset-1')
    })
})

describe('a dataset recorded sources and their timelines', () => {
    test('listDatasetSources sends the grouping and dataset version', async () => {
        const { endpoint, request } = stubbedEndpoint([])

        await endpoint.listDatasetSources('dataset-1', SourceGrouping.source, 3)

        const url = urlOf(request)
        expect(url.pathname).toBe('/datasets/dataset-1/sources')
        expect(Object.fromEntries(url.searchParams)).toEqual({ group_by: 'source', dataset_version: '3' })
    })

    test('listDatasetSources with defaults sends no query', async () => {
        const { endpoint, request } = stubbedEndpoint([])

        await endpoint.listDatasetSources('dataset-1')

        expect(request.mock.calls[0][0]).toBe('/datasets/dataset-1/sources')
    })

    test('getDatasetTimeline sends only the members given', async () => {
        const { endpoint, request } = stubbedEndpoint({ spans: [] })

        await endpoint.getDatasetTimeline('dataset-1', { stream_id: 'cam&1', from_ns: 10, to_ns: 20, clock: TimelineClock.captured_at, source_id: undefined })

        const url = urlOf(request)
        expect(url.pathname).toBe('/datasets/dataset-1/timeline')
        expect(Object.fromEntries(url.searchParams)).toEqual({ stream_id: 'cam&1', from_ns: '10', to_ns: '20', clock: 'captured_at' })
    })

    test('getDatasetTimelinePlaylist reads the playlist as text', async () => {
        const playlist = '#EXTM3U\n#EXT-X-ENDLIST\n'
        const { endpoint, request } = stubbedEndpoint(new Blob([playlist], { type: 'application/vnd.apple.mpegurl' }))

        const text = await endpoint.getDatasetTimelinePlaylist('dataset-1', { source_id: 'run-1' }, TimelineSegmentUrls.signed)

        const url = urlOf(request)
        expect(url.pathname).toBe('/datasets/dataset-1/timeline.m3u8')
        expect(Object.fromEntries(url.searchParams)).toEqual({ source_id: 'run-1', segment_urls: 'signed' })
        expect(text).toBe(playlist)
    })
})
