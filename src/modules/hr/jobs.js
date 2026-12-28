/** Work that nobody presses a button for. Every step can safely run twice or on two servers. */
const { logger } = require('../../common/logging');
const attendance = require('./attendance/attendance.service');
const campaigns = require('./engagement/campaigns');
const { sendGreetings } = require('./engagement/greetings');
const { pushWaiting } = require('./shared/push');

const EVERY_MS = 60_000;
const JOBS = [
  { name: 'campaigns', every: 1, run: campaigns.sendDue },
  { name: 'push messages', every: 1, run: pushWaiting },
  { name: 'greetings', every: 30, run: () => sendGreetings() },
  { name: 'forgotten punches', every: 15, run: attendance.closeForgotten },
  { name: 'old ways', every: 24 * 60, run: attendance.forgetOldWays },
];

function startHrJobs() {
  let minute = 0;
  let busy = false;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    for (const job of JOBS) {
      if (minute % job.every) continue;
      try {
        await job.run();
      } catch (err) {
        logger.error(`HR job failed: ${job.name}`, { category: 'HR', errorMessage: err.message });
      }
    }
    minute += 1;
    busy = false;
  }, EVERY_MS);
  // The server can still stop while the timer waits.
  timer.unref();
  return () => clearInterval(timer);
}

module.exports = { startHrJobs };
