import { describe, expect, test } from '@jest/globals'
import type { Pop } from '../../src/eyepop'
import { PopComponentType, Tracker, validatePop } from '../../src/eyepop'
import type { TrackingComponent } from '../../src/eyepop'

function trackingPop(predictionHorizonSeconds?: number): Pop {
    return {
        components: [
            {
                type: PopComponentType.INFERENCE,
                ability: 'eyepop.common-objects:latest',
                forward: { targets: [{ type: PopComponentType.TRACKING, maxAgeSeconds: 5, predictionHorizonSeconds }] },
            },
        ],
    }
}

describe('tracking component', () => {
    test('a prediction horizon is sent as it is given', () => {
        const pop = trackingPop(1.5)
        expect(() => validatePop(pop)).not.toThrow()
        const sent = JSON.parse(JSON.stringify(pop))
        expect(sent.components[0].forward.targets[0].predictionHorizonSeconds).toBe(1.5)
    })

    test('a tracking component without a prediction horizon sends none', () => {
        const pop = trackingPop()
        expect(() => validatePop(pop)).not.toThrow()
        expect(JSON.stringify(pop)).not.toContain('predictionHorizonSeconds')
    })

    test('a negative or non-finite prediction horizon is rejected', () => {
        for (const horizon of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
            expect(() => validatePop(trackingPop(horizon))).toThrow('predictionHorizonSeconds')
        }
    })
})

function trackerPop(tracking: Partial<TrackingComponent>): Pop {
    return {
        components: [
            {
                type: PopComponentType.INFERENCE,
                ability: 'eyepop.common-objects:latest',
                forward: { targets: [{ type: PopComponentType.TRACKING, ...tracking }] },
            },
        ],
    }
}

describe('tracker', () => {
    test('botsort and its settings are sent as they are given', () => {
        const pop = trackerPop({ tracker: Tracker.BOTSORT, maxAgeSeconds: 5, matchThreshold: 0.8, outputUnconfirmed: false })
        expect(() => validatePop(pop)).not.toThrow()
        const sent = JSON.parse(JSON.stringify(pop))
        expect(sent.components[0].forward.targets[0]).toEqual({
            type: 'tracking',
            tracker: 'botsort',
            maxAgeSeconds: 5,
            matchThreshold: 0.8,
            outputUnconfirmed: false,
        })
    })

    test('a tracker named in another case is accepted, as the worker takes it', () => {
        expect(() => validatePop(trackerPop({ tracker: 'BotSort' as Tracker }))).not.toThrow()
    })

    test('an unknown tracker is rejected', () => {
        for (const tracker of ['sort', '', 'botsort secondary-to-id=9']) {
            expect(() => validatePop(trackerPop({ tracker: tracker as Tracker }))).toThrow('tracker')
        }
    })
})
