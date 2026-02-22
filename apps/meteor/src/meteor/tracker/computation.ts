import { nonreactive, withComputation } from './context.ts';
import { pendingComputations, requireFlush } from './queue.ts';

let nextId = 1;

let inCompute = false;

export const getInCompute = () => {
	return inCompute;
};

export class Computation {
	stopped = false;

	invalidated = false;

	firstRun = true;

	firstRunPromise: Promise<unknown> | null = null;

	readonly _id = nextId++;

	readonly _parent: Computation | null;

	readonly #func: (computation: Computation) => void;

	readonly #onError?: (error: unknown) => void;

	#onInvalidateCallbacks: ((c: Computation) => void)[] = [];

	#onStopCallbacks: ((c: Computation) => void)[] = [];

	#recomputing = false;

	constructor(f: (computation: Computation) => void, parent: Computation | null, onError?: (error: unknown) => void) {
		this._parent = parent;
		this.#func = f;
		this.#onError = onError;

		let errored = true;
		try {
			this._compute();
			errored = false;
		} finally {
			this.firstRun = false;
			if (errored) this.stop();
		}
	}

	then<T1 = unknown, T2 = never>(
		onResolved?: ((value: unknown) => T1 | PromiseLike<T1>) | null,
		onRejected?: ((reason: unknown) => T2 | PromiseLike<T2>) | null,
	): Promise<T1 | T2> | undefined {
		return this.firstRunPromise?.then(onResolved, onRejected);
	}

	catch(onRejected: ((reason: unknown) => unknown) | null) {
		return this.firstRunPromise?.catch(onRejected);
	}

	onInvalidate(f: (c: Computation) => void) {
		if (typeof f !== 'function') throw new Error('onInvalidate requires a function');

		if (this.invalidated) {
			nonreactive(() => f(this));
		} else {
			this.#onInvalidateCallbacks.push(f);
		}
	}

	onStop(f: (c: Computation) => void) {
		if (typeof f !== 'function') throw new Error('onStop requires a function');

		if (this.stopped) {
			nonreactive(() => f(this));
		} else {
			this.#onStopCallbacks.push(f);
		}
	}

	invalidate() {
		if (!this.invalidated) {
			if (!this.#recomputing && !this.stopped) {
				requireFlush();
				pendingComputations.push(this);
			}

			this.invalidated = true;

			if (this.#onInvalidateCallbacks.length > 0) {
				nonreactive(() => {
					for (const f of this.#onInvalidateCallbacks) f(this);
				});
				this.#onInvalidateCallbacks = [];
			}
		}
	}

	stop() {
		if (!this.stopped) {
			this.stopped = true;
			this.invalidate();

			if (this.#onStopCallbacks.length > 0) {
				nonreactive(() => {
					for (const f of this.#onStopCallbacks) f(this);
				});
				this.#onStopCallbacks = [];
			}
		}
	}

	_compute() {
		this.invalidated = false;
		const previousInCompute = inCompute;
		inCompute = true;

		try {
			const promise = withComputation(this, () => this.#func(this));
			if (this.firstRun) this.firstRunPromise = Promise.resolve(promise);
		} finally {
			inCompute = previousInCompute;
		}
	}

	_needsRecompute() {
		return this.invalidated && !this.stopped;
	}

	_recompute() {
		this.#recomputing = true;
		try {
			if (this._needsRecompute()) {
				try {
					this._compute();
				} catch (e) {
					if (this.#onError) this.#onError(e);
					else console.error('Exception from Tracker recompute function:', e);
				}
			}
		} finally {
			this.#recomputing = false;
		}
	}

	flush() {
		if (this.#recomputing) return;
		this._recompute();
	}

	run() {
		this.invalidate();
		this.flush();
	}
}
