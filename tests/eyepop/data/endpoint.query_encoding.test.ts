import { DataEndpoint, EyePop, UserReview } from '../../../src/eyepop'

import { describe, expect, jest, test } from '@jest/globals'

type RequestFn = (path: string, options?: RequestInit) => Promise<unknown>

const FILE_NAME = 'tree #2 & leaves+fruit 100%41.jpg'
const AUTO_ANNOTATE = 'ability:1+v2&x=#y'

function stubbedEndpoint(): { endpoint: DataEndpoint; request: jest.Mock<RequestFn> } {
    const endpoint = EyePop.dataEndpoint({ eyepopUrl: 'http://example.test', apiKey: 'test api key', accountId: 'acc-1', disableWs: true })
    const request = jest.fn<RequestFn>(async () => ({}))
    ;(endpoint as unknown as { request: RequestFn }).request = request
    return { endpoint, request }
}

function urlOf(request: jest.Mock<RequestFn>): URL {
    expect(request).toHaveBeenCalledTimes(1)
    return new URL(request.mock.calls[0][0], 'http://example.test')
}

describe('creating an asset with an external id', () => {
    test('uploadAsset sends a file name with reserved characters so the server reads the same name', async () => {
        const { endpoint, request } = stubbedEndpoint()

        await endpoint.uploadAsset('dataset-1', 3, new Blob(['x']), FILE_NAME)

        const url = urlOf(request)
        expect(url.pathname).toBe('/assets')
        expect(url.hash).toBe('')
        expect(Object.fromEntries(url.searchParams)).toEqual({ dataset_uuid: 'dataset-1', dataset_version: '3', external_id: FILE_NAME })
    })

    test('importAsset sends a file name with reserved characters so the server reads the same name', async () => {
        const { endpoint, request } = stubbedEndpoint()

        await endpoint.importAsset('dataset-1', 3, { url: 'https://example.test/a.jpg' }, FILE_NAME)

        const url = urlOf(request)
        expect(url.pathname).toBe('/assets/imports')
        expect(url.hash).toBe('')
        expect(Object.fromEntries(url.searchParams)).toEqual({ dataset_uuid: 'dataset-1', dataset_version: '3', external_id: FILE_NAME })
    })

    test('sends only the parameters it was given', async () => {
        const { endpoint, request } = stubbedEndpoint()

        await endpoint.uploadAsset('dataset-1', undefined, new Blob(['x']))

        expect(urlOf(request).searchParams.toString()).toBe('dataset_uuid=dataset-1')
    })
})

describe('naming an auto annotate with reserved characters', () => {
    test('updateDatasetAutoAnnotate', async () => {
        const { endpoint, request } = stubbedEndpoint()

        await endpoint.updateDatasetAutoAnnotate({}, 'dataset-1', AUTO_ANNOTATE, 'src+1')

        const query = urlOf(request).searchParams
        expect(query.get('auto_annotate')).toBe(AUTO_ANNOTATE)
        expect(query.get('source')).toBe('src+1')
    })

    test('addAssetAnnotation', async () => {
        const { endpoint, request } = stubbedEndpoint()

        await endpoint.addAssetAnnotation('asset-1', 'dataset-1', 3, [], AUTO_ANNOTATE)

        expect(urlOf(request).searchParams.get('auto_annotate')).toBe(AUTO_ANNOTATE)
    })

    test('updateAssetAnnotationApproval', async () => {
        const { endpoint, request } = stubbedEndpoint()

        await endpoint.updateAssetAnnotationApproval('asset-1', 'dataset-1', 3, AUTO_ANNOTATE)

        expect(urlOf(request).searchParams.get('auto_annotate')).toBe(AUTO_ANNOTATE)
    })

    test('previewAutoAnnotateAsset', async () => {
        const { endpoint, request } = stubbedEndpoint()

        await endpoint.previewAutoAnnotateAsset('asset-1', AUTO_ANNOTATE)

        expect(urlOf(request).searchParams.get('auto_annotate')).toBe(AUTO_ANNOTATE)
    })

    test('updateAutoAnnotationStatus keeps the name in one path segment', async () => {
        const { endpoint, request } = stubbedEndpoint()

        await endpoint.updateAutoAnnotationStatus('asset-1', AUTO_ANNOTATE, UserReview.approved)

        const segments = urlOf(request).pathname.split('/').map(decodeURIComponent)
        expect(segments).toEqual(['', 'assets', 'asset-1', 'auto_annotations', AUTO_ANNOTATE, 'user_review', 'approved'])
    })
})
