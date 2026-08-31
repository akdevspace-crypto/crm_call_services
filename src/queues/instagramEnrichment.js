const { Queue } = require('bullmq');
const Redis = require('ioredis');

const connection = require('../redisClient');

// Instagram Enrichment Queue Initialization
const instagramEnrichmentQueue = new Queue('instagram-enrichment', { connection });

// Function to add jobs to the Queue
async function enqueueInstagramEnrichment(customerId, platformUserId) {
  console.log(`[Instagram Enrichment] Enqueuing profile enrichment for customer ${customerId} (Platform UID: ${platformUserId})`);
  await instagramEnrichmentQueue.add('enrich-profile', {
    customerId,
    platformUserId
  }, {
    attempts: 3,
    backoff: { type: 'exponential', delay: 2000 }
  });
}

module.exports = {
  instagramEnrichmentQueue,
  enqueueInstagramEnrichment
};
