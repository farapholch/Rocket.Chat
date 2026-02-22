import type { Computation } from './computation.ts';
import { getActive, currentComputation } from './context.ts';

export class Dependency {
	readonly #dependents = new Set<Computation>();

	depend(computation?: Computation): boolean {
		const comp = computation || (getActive() ? currentComputation : null);
		if (!comp) return false;

		if (!this.#dependents.has(comp)) {
			this.#dependents.add(comp);
			comp.onInvalidate(() => this.#dependents.delete(comp));
			return true;
		}
		return false;
	}

	changed() {
		for (const computation of this.#dependents) {
			computation.invalidate();
		}
	}

	hasDependents(): boolean {
		return this.#dependents.size > 0;
	}
}
