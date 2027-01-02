const { proxyActivities, sleep } = require('@temporalio/workflow')
const { perform, estimate, codeStep, codeReviewStep } = proxyActivities({
  startToCloseTimeout: '150 seconds',
  heartbeatTimeout: '35 seconds',
  retry: { maximumAttempts: 3, initialInterval: '2 seconds' },
})
exports.request = async function request(id, generation) {
  while ((await perform(id, generation)) === 'wait') await sleep('2 seconds')
}

exports.coding = async function coding(id, generation) {
  while ((await codeStep(id, generation)) === 'wait') await sleep('2 seconds')
}

exports.codeReview = async function codeReview(id, generation) {
  while ((await codeReviewStep(id, generation)) === 'wait') await sleep('2 seconds')
}

exports.settleEstimate = async function settleEstimate(attempt) {
  await estimate(attempt)
}
