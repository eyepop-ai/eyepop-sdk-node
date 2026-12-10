import { DataEndpoint, EyePop } from '../../../src/eyepop'

import { describe, expect, jest, test } from '@jest/globals'

type RequestFn = (path: string, options?: RequestInit) => Promise<unknown>

function stubbedEndpoint(): { endpoint: DataEndpoint; request: jest.Mock<RequestFn> } {
    const endpoint = EyePop.dataEndpoint({ eyepopUrl: 'http://example.test', apiKey: 'test api key', accountId: 'acc-1', disableWs: true })
    const request = jest.fn<RequestFn>(async () => [])
    ;(endpoint as unknown as { request: RequestFn }).request = request
    return { endpoint, request }
}

function queryOf(request: jest.Mock<RequestFn>): URLSearchParams {
    expect(request).toHaveBeenCalledTimes(1)
    return new URL(request.mock.calls[0][0], 'http://example.test').searchParams
}

describe('listing a dataset\'s auto annotates', () => {
    test('sends a source with a plus sign so the server reads the same source', async () => {
        const { endpoint, request } = stubbedEndpoint()

        await endpoint.listDatasetAutoAnnotates('dataset-1', 'ability:1', 'maverick-api@ability:1+direction.2026-12-03')

        expect(queryOf(request).get('source')).toBe('maverick-api@ability:1+direction.2026-12-03')
    })

    test('sends an auto annotate with reserved characters so the server reads the same name', async () => {
        const { endpoint, request } = stubbedEndpoint()

        await endpoint.listDatasetAutoAnnotates('dataset-1', 'ability:1&x=2')

        expect(queryOf(request).get('auto_annotate')).toBe('ability:1&x=2')
    })

    test('sends only the filters it was given', async () => {
        const { endpoint, request } = stubbedEndpoint()

        await endpoint.listDatasetAutoAnnotates('dataset-1', undefined, undefined, 3)

        expect(queryOf(request).toString()).toBe('dataset_version=3')
    })
})
