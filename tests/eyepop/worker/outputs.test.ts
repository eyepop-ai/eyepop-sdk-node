import { CLOUD_OUTPUT_EVENTS, PREDICTION_EVENTS, SourceOutput, SourceOutputError, validateSourceOutputs } from '../../../src/eyepop'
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
