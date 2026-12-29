import { describe, expect, test } from '@jest/globals'
import { captureProblem } from '../../../src/eyepop/worker/worker_types'

describe('the mode a camera is opened in', () => {
    test.each([{}, { fps: '30' }, { fps: '30000/1001' }, { width: 1920, height: 1080, fps: '5' }, { exposure: 'auto' }, { exposure: '8.3' }])('%o can be asked for', capture => {
        expect(captureProblem(capture)).toBeNull()
    })

    test.each([{ width: 1920 }, { height: 1080 }, { width: 32, height: 32 }, { width: 640.5, height: 480 }, { fps: '0' }, { fps: 'fast' }, { format: 'MJPG' }, { exposure: '0' }, { exposure: '8.33' }, { exposure: '8ms' }, { exposure: 8.3 }, { fps: 30 }])(
        '%o is refused',
        capture => {
            expect(captureProblem(capture as object)).not.toBeNull()
        },
    )
})
