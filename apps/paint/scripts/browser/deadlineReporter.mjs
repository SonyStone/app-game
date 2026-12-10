/** Reports deadlines to the parent process, which can still terminate a wedged Playwright runner. */
export default class DeadlineReporter {
  onBegin() {
    process.send?.({ deadlineMs: 120_000, phase: 'startup' });
  }

  onTestBegin(test) {
    process.send?.({ deadlineMs: test.timeout ? test.timeout + 30_000 : 0, phase: test.title });
  }

  onTestEnd() {
    process.send?.({ deadlineMs: 30_000, phase: 'worker teardown' });
  }
}
