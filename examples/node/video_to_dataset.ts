/**
 * Writes frames of a video to a dataset in pipeline mode: a dataset output on the source gets one asset per
 * `prediction.tracked` event (a prediction that starts or ends a track), the frame annotated with its prediction under `pop:people`.
 *
 * Needs a pipeline API with AWSU-316 and a Dataset API with MTC-303, and a dataset the key may write to.
 * Run it with EYEPOP_API_KEY set, and EYEPOP_ENV=staging|production to pick the pipeline API:
 * `npx tsx examples/node/video_to_dataset.ts <dataset uuid> path/to/video.mp4`.
 */
import { EyePop, PopComponentType } from '@eyepop.ai/eyepop'
import { pino } from 'pino'
import process from 'process'

const logger = pino({ level: 'info', name: 'eyepop-example' })

;(async () => {
    const [datasetUuid, path] = process.argv.slice(2)
    if (datasetUuid === undefined || path === undefined) {
        throw new Error('usage: video_to_dataset.ts <dataset uuid> <video path>')
    }
    const endpoint = await EyePop.workerEndpoint({
        logger,
        pop: { components: [{ type: PopComponentType.INFERENCE, ability: 'eyepop.person:latest' }] },
    }).connect()
    try {
        const job = await endpoint.process({
            // naming the content type tells the SDK it is a video, so a dataset output without events is refused here
            source: { path, mimeType: 'video/mp4' },
            outputs: [
                {
                    name: 'frames',
                    type: 'dataset',
                    // a video or live source must name the events a dataset output writes
                    events: ['prediction.tracked'],
                    dataset: { datasetUuid, partition: 'train', tags: ['example:video_to_dataset'], maxAssetsPerMinute: 6, annotationSource: 'people' },
                },
            ],
        })
        let predictions = 0
        for await (const _prediction of job) {
            predictions++
        }
        logger.info('%d predictions; the dataset output writes up to 6 tracked frames per minute', predictions)
    } finally {
        await endpoint.disconnect()
    }
})()
