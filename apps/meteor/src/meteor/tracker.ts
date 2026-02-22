import { Computation } from './tracker/computation.ts';
import { getActive, currentComputation, setActive, setCurrentComputation, withComputation, nonreactive } from './tracker/context.ts';
import { Dependency } from './tracker/dependency.ts';
import { isFlushing, flush, _runFlush, requireFlush, afterFlushCallbacks } from './tracker/queue.ts';

function inFlush(): boolean {
	return isFlushing;
}

function autorun(f: (computation: Computation) => void, options: { onError?: (error: unknown) => void } = {}): Computation {
	const c = new Computation(f, currentComputation, options.onError);

	if (getActive()) {
		onInvalidate(() => c.stop());
	}

	return c;
}

function onInvalidate(f: (c: Computation) => void): void {
	if (!getActive() || !currentComputation) {
		throw new Error('Tracker.onInvalidate requires a currentComputation');
	}
	currentComputation.onInvalidate(f);
}

function afterFlush(f: () => void): void {
	afterFlushCallbacks.push(f);
	requireFlush();
}

export const Tracker = {
	get active() {
		return getActive();
	},
	set active(v: boolean) {
		setActive(v);
	},
	get currentComputation() {
		return currentComputation;
	},
	set currentComputation(v: Computation | null) {
		setCurrentComputation(v);
	},
	inFlush,
	Computation,
	Dependency,
	flush,
	_runFlush,
	autorun,
	nonreactive,
	withComputation,
	onInvalidate,
	afterFlush,
};
