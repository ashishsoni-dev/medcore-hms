// BullMQ Job instances are snapshots. getState() queries Redis independently,
// and a worker can finish between the initial fetch and the state query.
async function failedJobSnapshot(queue, id) {
  const observed = await queue.getJob(id);
  if (!observed || await observed.getState() !== 'failed') return null;
  // These disposable tests retain failed jobs and never retry them. Read the
  // metadata AFTER observing the terminal state, not from the older snapshot.
  const fresh = await queue.getJob(id);
  if (!fresh || fresh.id !== id) throw new Error('Terminal test job missing');
  return fresh;
}
module.exports = { failedJobSnapshot };
