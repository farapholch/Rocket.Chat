import { EJSON } from './ejson.ts';
import { ObjectID } from './mongo-id.ts';
import { Tracker } from './tracker.ts';

export class ReactiveDict<DictValue = any> {
	public name?: string;

	readonly #map = new Map<string, DictValue>();

	readonly #allDep = new Tracker.Dependency();

	readonly #keyDeps = new Map<string, Tracker.Dependency>();

	readonly #keyValueDeps = new Map<string, Map<string, Tracker.Dependency>>();

	constructor(dictNameOrData?: string | Record<string, any>, dictData?: Record<string, any>) {
		let initialData: Record<string, any> = {};

		if (typeof dictNameOrData === 'string') {
			this.name = dictNameOrData;
			initialData = dictData || {};
		} else if (typeof dictNameOrData === 'object' && dictNameOrData !== null) {
			initialData = dictNameOrData;
		}

		// Batch load initial data
		for (const [key, val] of Object.entries(initialData)) {
			this.#map.set(key, val);
		}
	}

	set(keyOrObject: string | Record<string, any>, value?: any): void {
		if (typeof keyOrObject === 'object') {
			for (const [k, v] of Object.entries(keyOrObject)) this.set(k, v);
			return;
		}

		const key = keyOrObject;
		const oldValue = this.#map.get(key);

		if (this.#map.has(key) && EJSON.equals(oldValue, value)) return;

		this.#map.set(key, value);
		this.#allDep.changed();
		this.#keyDeps.get(key)?.changed();

		const valDeps = this.#keyValueDeps.get(key);
		if (valDeps) {
			valDeps.get(oldValue !== undefined ? EJSON.stringify(oldValue) : 'undefined')?.changed();
			valDeps.get(value !== undefined ? EJSON.stringify(value) : 'undefined')?.changed();
		}
	}

	setDefault(keyOrObject: string | Record<string, any>, value?: any): void {
		if (typeof keyOrObject === 'object') {
			for (const [k, v] of Object.entries(keyOrObject)) this.setDefault(k, v);
			return;
		}

		if (!this.#map.has(keyOrObject)) {
			this.set(keyOrObject, value);
		}
	}

	get(key: string): any {
		this.#ensureKeyDep(key).depend();
		const val = this.#map.get(key);
		return val === undefined ? undefined : EJSON.clone(val);
	}

	equals(key: string, value: string | number | boolean | null | undefined | Date | ObjectID): boolean {
		if (
			typeof value !== 'string' &&
			typeof value !== 'number' &&
			typeof value !== 'boolean' &&
			typeof value !== 'undefined' &&
			!(value instanceof Date) &&
			!(value instanceof ObjectID) &&
			value !== null
		) {
			throw new Error('ReactiveDict.equals: value must be scalar');
		}

		if (Tracker.active) {
			const serializedValue = value === undefined ? 'undefined' : EJSON.stringify(value);

			let valDeps = this.#keyValueDeps.get(key);
			if (!valDeps) this.#keyValueDeps.set(key, (valDeps = new Map()));

			let dep = valDeps.get(serializedValue);
			if (!dep) valDeps.set(serializedValue, (dep = new Tracker.Dependency()));

			if (dep.depend()) {
				Tracker.onInvalidate(() => {
					if (!dep.hasDependents()) {
						valDeps.delete(serializedValue);
						if (valDeps.size === 0) this.#keyValueDeps.delete(key);
					}
				});
			}
		}

		return EJSON.equals(this.#map.get(key), value);
	}

	all(): Record<string, any> {
		this.#allDep.depend();
		// Creates a new plain object from the map, cloning all values
		return Object.fromEntries(Array.from(this.#map.entries()).map(([k, v]) => [k, EJSON.clone(v)]));
	}

	clear(): void {
		const oldKeys = Array.from(this.#map.keys());
		this.#map.clear();
		this.#allDep.changed();

		for (const key of oldKeys) {
			this.#keyDeps.get(key)?.changed();

			const valDeps = this.#keyValueDeps.get(key);
			if (valDeps) {
				for (const dep of valDeps.values()) dep.changed();
				valDeps.clear();
			}
		}
	}

	delete(key: string): boolean {
		if (!this.#map.has(key)) return false;

		const oldValue = this.#map.get(key);
		this.#map.delete(key);

		this.#allDep.changed();
		this.#keyDeps.get(key)?.changed();

		const valDeps = this.#keyValueDeps.get(key);
		if (valDeps) {
			valDeps.get(oldValue !== undefined ? EJSON.stringify(oldValue) : 'undefined')?.changed();
			valDeps.get('undefined')?.changed();
		}

		return true;
	}

	destroy(): void {
		this.clear();
	}

	#ensureKeyDep(key: string): Tracker.Dependency {
		let dep = this.#keyDeps.get(key);
		if (!dep) this.#keyDeps.set(key, (dep = new Tracker.Dependency()));
		return dep;
	}
}
