import { CLOUD_OUTPUT_EVENTS, CLOUD_OUTPUT_TYPES, DATASET_OUTPUT_EVENTS, PREDICTION_EVENTS, SourceOutput, SourceOutputError, validateSourceOutputs } from '../../../src/eyepop'
import { describe, expect, test } from '@jest/globals'

const hook = (extra: Record<string, unknown> = {}): SourceOutput => ({ name: 'hook', type: 'webhook', webhook: { url: 'https://hooks.example.com/eyepop' }, ...extra }) as SourceOutput

function refusedAt(check: () => void): string {
    try {
        check()
    } catch (error) {
        expect(error).toBeInstanceOf(SourceOutputError)
        return (error as SourceOutputError).path
    }
    throw new Error('accepted')
}

const instance = { cloud: false, still: false }
const cloud = { cloud: true, still: false }

describe('validateSourceOutputs (AIW-195)', () => {
    test('the exported event lists cannot be changed', () => {
        expect(Object.isFrozen(PREDICTION_EVENTS)).toBe(true)
        expect(Object.isFrozen(CLOUD_OUTPUT_EVENTS)).toBe(true)
        expect(() => (PREDICTION_EVENTS as string[]).push('track.started')).toThrow()
        expect(refusedAt(() => validateSourceOutputs(undefined, ['track.started'], instance))).toBe('events[0]')
    })

    test('accepts what the server takes', () => {
        validateSourceOutputs([hook({ queue: 0 }), { name: 'big', type: 'webhook', webhook: { url: 'https://x.example' }, queue: 100000 }], undefined, instance)
        validateSourceOutputs(undefined, undefined, cloud)
        validateSourceOutputs([], [], cloud)
        validateSourceOutputs(
            [
                hook({ events: ['prediction.tracked', 'prediction.selected', 'stream.status_changed'], format: 'envelopeOnly', queue: 0, batch: { maxEvents: 1000, maxDelay: '1s' } }),
                { name: 'second', type: 'webhook', webhook: { url: 'http://hooks.example.com', timeout: '5s', headers: { 'X-Key': 'k' } }, retry: { giveUpAfter: '1h' } },
            ],
            ['prediction.tracked', 'prediction.selected'],
            cloud,
        )
        validateSourceOutputs(
            [
                { name: 'broker', type: 'mqtt', mqtt: { brokerUrl: 'tcp://broker:1883' } },
                { name: 'bus', type: 'nats', nats: { url: 'nats://bus:4222' } },
                { name: 'log', type: 'stdout', batch: { maxEvents: 5 } },
            ],
            undefined,
            instance,
        )
        validateSourceOutputs(undefined, ['prediction.made'], { cloud: true, still: true })
    })

    test.each([
        ['an unknown caller event', undefined, ['stream.status_changed'], instance, 'events[0]'],
        ['made with tracked for the caller', undefined, ['prediction.tracked', 'prediction.made'], instance, 'events[1]'],
        ['still images without prediction.made', undefined, ['prediction.selected'], { cloud: false, still: true }, 'events'],
        ['an output without a name', [hook({ name: ' ' })], undefined, instance, 'outputs[0].name'],
        ['two outputs of one name', [hook(), hook()], undefined, instance, 'outputs[1].name'],
        ['an unknown format', [hook({ format: 'xml' })], undefined, instance, 'outputs[0].format'],
        ['a queue too long', [hook({ queue: 100001 })], undefined, instance, 'outputs[0].queue'],
        ['a queue that is not a number', [hook({ queue: Number.NaN })], undefined, instance, 'outputs[0].queue'],
        ['a queue that is not whole', [hook({ queue: 1.5 })], undefined, instance, 'outputs[0].queue'],
        ['an unknown type', [{ name: 'x', type: 'kafka' }], undefined, instance, 'outputs[0].type'],
        ['an mqtt output in the cloud', [{ name: 'x', type: 'mqtt', mqtt: { brokerUrl: 'tcp://b' } }], undefined, cloud, 'outputs[0].type'],
        ['a stdout output in the cloud', [{ name: 'x', type: 'stdout' }], undefined, cloud, 'outputs[0].type'],
        ['a track event in the cloud', [hook({ events: ['track.started'] })], undefined, cloud, 'outputs[0].events[0]'],
        ['made with tracked on an output', [hook({ events: ['prediction.made', 'prediction.tracked'] })], undefined, instance, 'outputs[0].events[1]'],
        ['a webhook without a url', [{ name: 'x', type: 'webhook', webhook: {} }], undefined, instance, 'outputs[0].webhook.url'],
        ['a webhook that is not http', [hook({ webhook: { url: 'ftp://hooks.example.com' } })], undefined, instance, 'outputs[0].webhook.url'],
        ['a webhook that is not a url', [hook({ webhook: { url: 'not a url' } })], undefined, instance, 'outputs[0].webhook.url'],
        ['an mqtt output without a broker', [{ name: 'x', type: 'mqtt', mqtt: {} }], undefined, instance, 'outputs[0].mqtt.brokerUrl'],
        ['an mqtt qos above 2', [{ name: 'x', type: 'mqtt', mqtt: { brokerUrl: 'tcp://b', qos: 3 } }], undefined, instance, 'outputs[0].mqtt.qos'],
        ['a negative mqtt qos', [{ name: 'x', type: 'mqtt', mqtt: { brokerUrl: 'tcp://b', qos: -1 } }], undefined, instance, 'outputs[0].mqtt.qos'],
        ['a fractional mqtt qos', [{ name: 'x', type: 'mqtt', mqtt: { brokerUrl: 'tcp://b', qos: 1.5 } }], undefined, instance, 'outputs[0].mqtt.qos'],
        ['a nats output without a url', [{ name: 'x', type: 'nats', nats: {} }], undefined, instance, 'outputs[0].nats.url'],
        ['a batch on an mqtt output', [{ name: 'x', type: 'mqtt', mqtt: { brokerUrl: 'tcp://b' }, batch: { maxEvents: 2 } }], undefined, instance, 'outputs[0].batch'],
        ['a batch of no events', [hook({ batch: { maxEvents: 0 } })], undefined, instance, 'outputs[0].batch.maxEvents'],
        ['a batch too large', [hook({ batch: { maxEvents: 1001 } })], undefined, instance, 'outputs[0].batch.maxEvents'],
    ])('refuses %s', (_name, outputs, events, rules, path) => {
        expect(refusedAt(() => validateSourceOutputs(outputs as any, events as any, rules))).toBe(path)
    })
})

const dataset = (extra: Record<string, unknown> = {}, members: Record<string, unknown> = {}): SourceOutput =>
    ({ name: 'ds', type: 'dataset', dataset: { datasetUuid: 'the-dataset', ...members }, ...extra }) as SourceOutput
const video = { cloud: true, still: false, video: true }

describe('dataset outputs (AIW-212)', () => {
    test('the cloud delivers webhooks and datasets, and the lists cannot be changed', () => {
        expect(CLOUD_OUTPUT_TYPES).toEqual(['webhook', 'dataset'])
        expect(DATASET_OUTPUT_EVENTS).toEqual(['prediction.tracked', 'prediction.selected', 'stream.status_changed'])
        expect(Object.isFrozen(CLOUD_OUTPUT_TYPES)).toBe(true)
        expect(Object.isFrozen(DATASET_OUTPUT_EVENTS)).toBe(true)
    })

    test('accepts what the server takes', () => {
        validateSourceOutputs(
            [
                dataset(
                    { events: ['prediction.tracked'], queue: 1000, retry: { giveUpAfter: '10m' } },
                    { mode: 'image', partition: 'train', tags: ['site:berlin', 'x'.repeat(128)], maxAssetsPerMinute: 6, annotationSource: 'x'.repeat(128) },
                ),
            ],
            undefined,
            video,
        )
        validateSourceOutputs([dataset({ events: ['prediction.selected', 'stream.status_changed'] }, { maxAssetsPerMinute: 1, tags: Array(32).fill('t') })], undefined, video)
        // a still image writes one asset and needs no events; so does a source the caller cannot tell
        validateSourceOutputs([dataset()], undefined, { cloud: true, still: true })
        validateSourceOutputs([dataset()], undefined, cloud)
        validateSourceOutputs([dataset({ events: ['prediction.tracked'] }), hook()], undefined, instance)
        // counted in code points, as the server counts characters
        validateSourceOutputs([dataset({}, { annotationSource: '\u{1F600}'.repeat(128) })], undefined, cloud)
    })

    test.each([
        ['no dataset member', [{ name: 'ds', type: 'dataset' }], cloud, 'outputs[0].dataset'],
        ['no dataset uuid', [dataset({}, { datasetUuid: ' ' })], cloud, 'outputs[0].dataset.datasetUuid'],
        ['video mode', [dataset({ events: ['prediction.tracked'] }, { mode: 'video' })], video, 'outputs[0].dataset.mode'],
        ['an unknown mode', [dataset({}, { mode: 'clip' })], cloud, 'outputs[0].dataset.mode'],
        ['a partition that is not a string', [dataset({}, { partition: 1 })], cloud, 'outputs[0].dataset.partition'],
        ['too many tags', [dataset({}, { tags: Array(33).fill('t') })], cloud, 'outputs[0].dataset.tags'],
        ['an empty tag', [dataset({}, { tags: ['a', ' '] })], cloud, 'outputs[0].dataset.tags[1]'],
        ['a tag over 128 bytes', [dataset({}, { tags: ['\u00e9'.repeat(65)] })], cloud, 'outputs[0].dataset.tags[0]'],
        ['no assets per minute', [dataset({}, { maxAssetsPerMinute: 0 })], cloud, 'outputs[0].dataset.maxAssetsPerMinute'],
        ['more than 6 assets per minute', [dataset({}, { maxAssetsPerMinute: 7 })], cloud, 'outputs[0].dataset.maxAssetsPerMinute'],
        ['a fractional rate', [dataset({}, { maxAssetsPerMinute: 2.5 })], cloud, 'outputs[0].dataset.maxAssetsPerMinute'],
        ['prediction.made in image mode', [dataset({ events: ['prediction.tracked', 'prediction.made'] })], video, 'outputs[0].events[1]'],
        ['prediction.made on an instance', [dataset({ events: ['prediction.made'] })], instance, 'outputs[0].events[0]'],
        ['an instance-only event', [dataset({ events: ['track.started'] })], instance, 'outputs[0].events[0]'],
        ['a video source without events', [dataset()], video, 'outputs[0].events'],
        ['a video source whose events hold only stream.status_changed', [dataset({ events: ['stream.status_changed'] })], video, 'outputs[0].events'],
        ['a live source without events on an instance', [dataset()], { cloud: false, still: false, video: true }, 'outputs[0].events'],
        ['a group', [dataset({ events: ['prediction.tracked'] })], { cloud: true, still: true, group: true }, 'outputs[0].type'],
        ['a batch', [dataset({ events: ['prediction.tracked'], batch: { maxEvents: 2 } })], video, 'outputs[0].batch'],
        ['an empty annotation source', [dataset({}, { annotationSource: '' })], cloud, 'outputs[0].dataset.annotationSource'],
        ['an annotation source that is not a string', [dataset({}, { annotationSource: 1 })], cloud, 'outputs[0].dataset.annotationSource'],
        ['an annotation source over 128 characters', [dataset({}, { annotationSource: 'x'.repeat(129) })], cloud, 'outputs[0].dataset.annotationSource'],
        ['an annotation source with a slash', [dataset({}, { annotationSource: 'people/counter' })], cloud, 'outputs[0].dataset.annotationSource'],
        ['an annotation source with a newline', [dataset({}, { annotationSource: 'people\ncounter' })], cloud, 'outputs[0].dataset.annotationSource'],
        ['an annotation source with DEL', [dataset({}, { annotationSource: 'people\u007fcounter' })], cloud, 'outputs[0].dataset.annotationSource'],
    ])('refuses %s', (_name, outputs, rules, path) => {
        expect(refusedAt(() => validateSourceOutputs(outputs as any, undefined, rules))).toBe(path)
    })

    test("names the server's messages", () => {
        expect(() => validateSourceOutputs([dataset({}, { mode: 'video' })], undefined, cloud)).toThrow("a dataset output's video mode is not supported yet")
        expect(() => validateSourceOutputs([dataset({ events: ['prediction.made'] })], undefined, cloud)).toThrow(
            'not supported: a dataset output in image mode takes prediction.tracked or prediction.selected',
        )
    })
})
