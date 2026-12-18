import { describe, expect, test } from '@jest/globals'
import type { Pop } from '../../src/eyepop'
import { PopComponentType, Tracker, TrackerMode, validatePop } from '../../src/eyepop'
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

describe('trackerMode', () => {
    test('a mode and a setting are sent as they are given', () => {
        const pop = trackerPop({ trackerMode: TrackerMode.LARGE_AND_SPARSE, maxAgeSeconds: 5 })
        expect(() => validatePop(pop)).not.toThrow()
        const sent = JSON.parse(JSON.stringify(pop))
        expect(sent.components[0].forward.targets[0]).toEqual({
            type: 'tracking',
            trackerMode: 'large_and_sparse',
            maxAgeSeconds: 5,
        })
    })

    test('a mode with botsort, or named in another case, is accepted', () => {
        expect(() => validatePop(trackerPop({ tracker: Tracker.BOTSORT, trackerMode: TrackerMode.SMALL_OR_CROWDED }))).not.toThrow()
        expect(() => validatePop(trackerPop({ trackerMode: 'Small_Or_Crowded' as TrackerMode }))).not.toThrow()
    })

    test('an unknown mode is rejected', () => {
        for (const mode of ['crowded', '']) {
            expect(() => validatePop(trackerPop({ trackerMode: mode as TrackerMode }))).toThrow('trackerMode')
        }
    })

    test('a mode with deepsort is rejected', () => {
        expect(() => validatePop(trackerPop({ tracker: Tracker.DEEPSORT, trackerMode: TrackerMode.LARGE_AND_SPARSE }))).toThrow('trackerMode')
    })
})
