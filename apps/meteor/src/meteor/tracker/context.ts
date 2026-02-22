import type { Computation } from './computation.ts';

let active = false;
export let currentComputation: Computation | null = null;

export function getActive() {
	return active;
}

export function setActive(val: boolean) {
	active = val;
}
export function setCurrentComputation(comp: Computation | null) {
	currentComputation = comp;
}

export function withComputation<T>(computation: Computation | null, f: () => T): T {
	const previousComputation = currentComputation;
	const previousActive = active;

	currentComputation = computation;
	active = !!computation;

	try {
		return f();
	} finally {
		currentComputation = previousComputation;
		active = previousActive;
	}
}

export function nonreactive<T>(f: () => T): T {
	return withComputation(null, f);
}
