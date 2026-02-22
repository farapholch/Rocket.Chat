import type { Computation } from './computation.ts';
import { getInCompute } from './computation.ts'; // Safe to import standard exports

export const pendingComputations: Computation[] = [];
export const afterFlushCallbacks: (() => void)[] = [];

export let willFlush = false;
export let isFlushing = false;

export function setWillFlush(val: boolean) {
	willFlush = val;
}
export function setIsFlushing(val: boolean) {
	isFlushing = val;
}

export function requireFlush() {
	if (!willFlush) {
		setTimeout(_runFlush, 0);
		willFlush = true;
	}
}

export function flush(options: { _throwFirstError?: boolean } = {}) {
	_runFlush({ finishSynchronously: true, throwFirstError: options._throwFirstError });
}

export function _runFlush(options: { finishSynchronously?: boolean; throwFirstError?: boolean } = {}) {
	if (isFlushing) throw new Error("Can't call Tracker.flush while flushing");
	if (getInCompute()) throw new Error("Can't flush inside Tracker.autorun");

	isFlushing = true;
	willFlush = true;

	let recomputedCount = 0;
	let finishedTry = false;

	try {
		while (pendingComputations.length > 0 || afterFlushCallbacks.length > 0) {
			if (pendingComputations.length > 0) {
				const comp = pendingComputations.shift();
				if (!comp) continue;

				comp._recompute();

				if (comp._needsRecompute()) pendingComputations.push(comp);

				if (!options.finishSynchronously && ++recomputedCount > 1000) {
					finishedTry = true;
					return;
				}
			}

			if (afterFlushCallbacks.length > 0) {
				const func = afterFlushCallbacks.shift();
				try {
					if (func) func();
				} catch (e) {
					console.error('Exception in afterFlush callback', e);
				}
			}
		}
		finishedTry = true;
	} finally {
		if (!finishedTry) {
			isFlushing = false;
			_runFlush({ finishSynchronously: options.finishSynchronously, throwFirstError: false });
		}

		willFlush = false;
		isFlushing = false;

		if (pendingComputations.length || afterFlushCallbacks.length) {
			if (options.finishSynchronously) {
				// eslint-disable-next-line no-unsafe-finally
				throw new Error('still have more to do?');
			}
			setTimeout(requireFlush, 10);
		}
	}
}
