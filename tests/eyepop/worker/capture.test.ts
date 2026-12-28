import { describe, expect, test } from '@jest/globals'
import { validateCameraCapture } from '../../../src/eyepop/worker/worker_types'

describe('the mode a camera is opened in', () => {
    test.each([{}, { fps: '30' }, { fps: '30000/1001' }, { width: 1920, height: 1080, fps: '5' }])('%o can be asked for', capture => {
        expect(() => validateCameraCapture(capture)).not.toThrow()
    })

    test.each([{ width: 1920 }, { height: 1080 }, { width: 32, height: 32 }, { width: 640.5, height: 480 }, { fps: '0' }, { fps: 'fast' }, { format: 'MJPG' }])(
        '%o is refused',
        capture => {
            expect(() => validateCameraCapture(capture as object)).toThrow()
        },
    )
})
