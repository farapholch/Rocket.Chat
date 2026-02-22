type Callback<TArgs extends any[] = unknown[], TResult = unknown> = (...args: TArgs) => TResult;

export class Hook<TArgs extends any[] = [], TResult = void, TCallback extends Callback<TArgs, TResult> = Callback<TArgs, TResult>> {
	readonly #callbacks = new Map<number, TCallback>();

	#nextId = 0;

	register(callback: TCallback): { callback: TCallback; stop: () => void } {
		const id = this.#nextId++;
		this.#callbacks.set(id, callback);

		return {
			callback,
			stop: () => this.#callbacks.delete(id),
		};
	}

	clear(): void {
		this.#callbacks.clear();
	}

	/**
	 * For each registered callback, call the passed iterator function with the callback.
	 * The iteration is stopped if the iterator function returns a falsy value.
	 */
	forEach(iterator: (callback: TCallback) => boolean | void | undefined): void {
		for (const callback of this.#callbacks.values()) {
			if (!iterator(callback)) break;
		}
	}
}
