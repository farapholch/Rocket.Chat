import { Random } from './random.ts';

export type RetryOptions = {
	baseTimeout?: number;
	exponent?: number;
	maxTimeout?: number;
	minTimeout?: number;
	minCount?: number;
	fuzz?: number;
};

export class Retry {
	readonly #baseTimeout: number;

	readonly #exponent: number;

	readonly #maxTimeout: number;

	readonly #minTimeout: number;

	readonly #minCount: number;

	readonly #fuzz: number;

	#retryTimer?: number;

	constructor({
		baseTimeout = 1000,
		exponent = 2.2,
		// The default is high-ish to ensure a server can recover from a load failure
		maxTimeout = 5 * 60 * 1000,
		minTimeout = 10,
		minCount = 2,
		fuzz = 0.5,
	}: RetryOptions = {}) {
		this.#baseTimeout = baseTimeout;
		this.#exponent = exponent;
		this.#maxTimeout = maxTimeout;
		this.#minTimeout = minTimeout;
		this.#minCount = minCount;
		this.#fuzz = fuzz;
	}

	clear(): void {
		if (this.#retryTimer) window.clearTimeout(this.#retryTimer);
		this.#retryTimer = undefined;
	}

	retryLater(count: number, fn: () => void): number {
		const timeout = this.#timeout(count);
		this.clear(); // Reusing the clear method to stay DRY
		this.#retryTimer = window.setTimeout(fn, timeout);
		return timeout;
	}

	#timeout(count: number): number {
		if (count < this.#minCount) return this.#minTimeout;

		// Calculate the exponential backoff using the modern ** operator
		const rawTimeout = Math.min(this.#maxTimeout, this.#baseTimeout * this.#exponent ** count);

		// Apply the random jitter (fuzz) to prevent thundering herd problems
		const jitter = Random.fraction() * this.#fuzz + (1 - this.#fuzz / 2);

		return rawTimeout * jitter;
	}
}
