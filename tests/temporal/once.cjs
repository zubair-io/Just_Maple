const { proxyActivities } = require('@temporalio/workflow')
const { perform } = proxyActivities({
  startToCloseTimeout: '150 seconds',
  heartbeatTimeout: '35 seconds',
  retry: { maximumAttempts: 3, initialInterval: '2 seconds' },
})
exports.request = async function request(id, generation) {
  await perform(id, generation)
}
