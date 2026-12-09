// Auto-annotate a dataset with a job: create it, watch it, read what it wrote, and stop it.
//
//   EYEPOP_API_KEY=... EYEPOP_ACCOUNT_UUID=... npx tsx examples/data/auto_annotate_job.ts <dataset-uuid> <model-alias> [--wait]
//
// With --wait the job runs to the end; without, it is stopped after its first annotated asset.
import { AutoAnnotateJob, AutoAnnotateJobItemStatus, DataApiError, EyePop } from '@eyepop.ai/eyepop'

import { pino } from 'pino'
import process from 'process'

const logger = pino({ level: 'info', name: 'eyepop-example' })

const [datasetUuid, modelAlias] = process.argv.slice(2)
const wait = process.argv.includes('--wait')

function progress(job: AutoAnnotateJob): string {
    return (
        `${job.status}: ${job.succeeded_assets} succeeded, ${job.failed_assets} failed, ${job.skipped_assets} skipped, ` +
        `${job.pending_assets} pending of ${job.total_assets}, ${job.consumed_milli_compute_units} mCU`
    )
}

;(async () => {
    const endpoint = await EyePop.dataEndpoint({ logger }).connect()
    try {
        let job: AutoAnnotateJob
        try {
            job = await endpoint.createAutoAnnotateJob(datasetUuid, { auto_annotate: modelAlias, max_assets: 20 })
        } catch (e) {
            if (e instanceof DataApiError) {
                logger.error('the job was refused: %d %s %s', e.status, e.code ?? '', JSON.stringify(e.detail))
                return
            }
            throw e
        }
        logger.info('job %s on version %d: %s', job.uuid, job.dataset_version, progress(job))

        const onChange = async () => logger.info(progress(await endpoint.getAutoAnnotateJob(job.uuid)))
        endpoint.addDatasetEventHandler(datasetUuid, async event => {
            if (event.auto_annotate_job_uuid === job.uuid) await onChange()
        })

        if (!wait) {
            while ((job = await endpoint.getAutoAnnotateJob(job.uuid)).succeeded_assets === 0 && !['completed', 'stopped', 'failed'].includes(job.status)) {
                await new Promise(resolve => setTimeout(resolve, 1000))
            }
            logger.info('stopping')
            await endpoint.stopAutoAnnotateJob(job.uuid)
        }
        job = await endpoint.waitForAutoAnnotateJob(job.uuid, { timeoutMs: 30 * 60 * 1000 })
        logger.info('finished %s, stop reason %s, last error %s', progress(job), job.stop_reason, job.last_error)

        const succeeded = await endpoint.listAutoAnnotateJobItems(job.uuid, { status: AutoAnnotateJobItemStatus.succeeded, limit: 1 })
        for (const item of succeeded.items) {
            const asset = await endpoint.getAsset(item.asset_uuid, datasetUuid, job.dataset_version, true, undefined, [job.annotation_source])
            for (const annotation of asset.annotations) {
                logger.info('asset %s: annotation from %s: %s', asset.uuid, annotation.source, JSON.stringify(annotation.predictions))
            }
        }

        const failed = await endpoint.listAutoAnnotateJobItems(job.uuid, { status: AutoAnnotateJobItemStatus.failed })
        for (const item of failed.items) {
            logger.info('failed asset %s after %d attempts: %s', item.asset_uuid, item.attempts, item.error)
        }
    } finally {
        await endpoint.disconnect()
    }
})()
