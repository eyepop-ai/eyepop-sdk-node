import { EyePop, DataEndpoint } from '../../../src/eyepop'

import { describe, expect, jest, test } from '@jest/globals'

function capture(): { endpoint: DataEndpoint; paths: string[] } {
    const endpoint = EyePop.dataEndpoint({ eyepopUrl: 'http://example.test', apiKey: 'test api key', disableWs: true })
    const paths: string[] = []
    jest.spyOn(endpoint as any, 'request').mockImplementation(async (...args: unknown[]) => {
        paths.push(args[0] as string)
        return []
    })
    return { endpoint, paths }
}

describe('listAssets source filters (AIW-212)', () => {
    test('sends each filter as the Dataset API names it', async () => {
        const { endpoint, paths } = capture()
        await endpoint.listAssets('the-dataset', undefined, false, undefined, undefined, undefined, ['train'], undefined, undefined, {
            include_tags: ['site:berlin', 'cam 2'],
            stream_id: 'the-stream',
            source_id: 'the-source',
            captured_at_from_ns: 1_700_000_000_000_000_000n,
            captured_at_to_ns: 1_700_000_060_000_000_000n,
        })
        const params = new URL(paths[0]!, 'http://example.test').searchParams
        expect(params.get('dataset_uuid')).toBe('the-dataset')
        expect(params.getAll('include_partition')).toEqual(['train'])
        expect(params.getAll('include_tag')).toEqual(['site:berlin', 'cam 2'])
        expect(params.get('stream_id')).toBe('the-stream')
        expect(params.get('source_id')).toBe('the-source')
        // nanoseconds past 2^53 keep every digit
        expect(params.get('captured_at_from_ns')).toBe('1700000000000000000')
        expect(params.get('captured_at_to_ns')).toBe('1700000060000000000')
    })

    test('sends none of them when unset', async () => {
        const { endpoint, paths } = capture()
        await endpoint.listAssets('the-dataset')
        await endpoint.listAssets('the-dataset', undefined, false, undefined, undefined, undefined, undefined, undefined, undefined, {})
        for (const path of paths) {
            const params = new URL(path, 'http://example.test').searchParams
            const keys: string[] = []
            params.forEach((_value, key) => keys.push(key))
            expect(keys).toEqual(['dataset_uuid'])
        }
    })
})
