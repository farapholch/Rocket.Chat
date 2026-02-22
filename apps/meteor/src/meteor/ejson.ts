import { Base64 } from './base64.ts';
import { hasOwn } from './utils/hasOwn.ts';

// --- Types ---
type EJSONOptions = {
	canonical?: boolean;
	indent?: boolean | number | string;
	keyOrderSensitive?: boolean;
};

interface IEJSONConverter {
	matchJSONValue(obj: any): boolean;
	matchObject(obj: any): boolean;
	toJSONValue(obj: any): any;
	fromJSONValue(obj: any): any;
}

type JSONable = {
	[key: string]: number | string | boolean | object | number[] | string[] | object[] | undefined | null;
};

export type EJSONableCustomType = {
	clone?(): EJSONableCustomType;
	equals?(other: object): boolean;
	toJSONValue(): JSONable;
	typeName(): string;
};

export type EJSONableProperty =
	| number
	| string
	| boolean
	| object
	| number[]
	| string[]
	| object[]
	| Date
	| Uint8Array
	| EJSONableCustomType
	| undefined
	| null;

export type EJSONable = {
	[key: string]: EJSONableProperty;
};

// --- Custom Types Registry ---
class CustomTypesMap extends Map<string, (jsonValue: any) => any> {
	override get(name: string): (jsonValue: any) => any {
		const factory = super.get(name);
		if (!factory) throw new Error(`Custom EJSON type ${name} is not defined`);
		return factory;
	}
}

const customTypes = new CustomTypesMap();

// --- Utility Guards ---
const isFunction = (fn: unknown): fn is (...args: unknown[]) => unknown => typeof fn === 'function';
const isObject = (obj: any): obj is Record<string, any> => typeof obj === 'object' && obj !== null;
const isBinary = (obj: unknown): obj is Uint8Array => obj instanceof Uint8Array;
const isInfOrNaN = (obj: any) => Number.isNaN(obj) || obj === Infinity || obj === -Infinity;

// --- Error Handling Wrapper ---
const handleError = <T extends (...args: any[]) => any>(fn: T) =>
	function (this: any, ...args: Parameters<T>): ReturnType<T> {
		try {
			return fn.apply(this, args);
		} catch (error: any) {
			if (error.message.includes('Maximum call stack size exceeded')) {
				throw new Error('Converting circular structure to JSON');
			}
			throw error;
		}
	};

// --- Canonical Stringifier ---
const str = (key: string, holder: any, singleIndent: string | false, outerIndent: string, canonical: boolean): string => {
	const value = holder[key];

	if (typeof value === 'string') return JSON.stringify(value);
	if (typeof value === 'number') return isFinite(value) ? String(value) : 'null';
	if (typeof value === 'boolean') return String(value);
	if (!isObject(value)) return 'null';

	const innerIndent = outerIndent + singleIndent;

	if (Array.isArray(value) || hasOwn(value, 'callee')) {
		const partial = Array.from(value as ArrayLike<any>).map(
			(_, i) => str(String(i), value, singleIndent, innerIndent, canonical) || 'null',
		);
		if (partial.length === 0) return '[]';
		if (innerIndent) return `[\n${innerIndent}${partial.join(`,\n${innerIndent}`)}\n${outerIndent}]`;
		return `[${partial.join(',')}]`;
	}

	const keys = Object.keys(value);
	if (canonical) keys.sort();

	const partial = keys
		.map((k) => {
			const v = str(k, value, singleIndent, innerIndent, canonical);
			if (!v) return '';
			const colon = innerIndent ? ': ' : ':';
			return `${JSON.stringify(k)}${colon}${v}`;
		})
		.filter(Boolean);

	if (partial.length === 0) return '{}';
	if (innerIndent) return `{\n${innerIndent}${partial.join(`,\n${innerIndent}`)}\n${outerIndent}}`;
	return `{${partial.join(',')}}`;
};

const canonicalStringify = (value: any, options: EJSONOptions): string => {
	let indent = options.indent || '';
	if (indent === true) indent = '  ';
	else if (typeof indent === 'number') indent = ' '.repeat(indent);

	return str('', { '': value }, indent, '', !!options.canonical);
};

// --- EJSON Conversion Logic ---
const _isCustomType = (obj: any): boolean =>
	obj && isFunction(obj.toJSONValue) && isFunction(obj.typeName) && customTypes.has(obj.typeName());

const builtinConverters: IEJSONConverter[] = [
	{
		// Date
		matchJSONValue: (obj) => hasOwn(obj, '$date') && Object.keys(obj).length === 1,
		matchObject: (obj) => obj instanceof Date,
		toJSONValue: (obj) => ({ $date: obj.getTime() }),
		fromJSONValue: (obj) => new Date(obj.$date),
	},
	{
		// RegExp
		matchJSONValue: (obj) => hasOwn(obj, '$regexp') && hasOwn(obj, '$flags') && Object.keys(obj).length === 2,
		matchObject: (obj) => obj instanceof RegExp,
		toJSONValue: (obj) => ({ $regexp: obj.source, $flags: obj.flags }),
		fromJSONValue: (obj) =>
			new RegExp(
				obj.$regexp,
				obj.$flags
					.slice(0, 50)
					.replace(/[^gimuy]/g, '')
					.replace(/(.)(?=.*\1)/g, ''),
			),
	},
	{
		// Infinity/NaN
		matchJSONValue: (obj) => hasOwn(obj, '$InfNaN') && Object.keys(obj).length === 1,
		matchObject: isInfOrNaN,
		toJSONValue: (obj) => {
			// Fixed nested ternary here
			let sign = -1;
			if (Number.isNaN(obj)) {
				sign = 0;
			} else if (obj === Infinity) {
				sign = 1;
			}
			return { $InfNaN: sign };
		},
		fromJSONValue: (obj) => obj.$InfNaN / 0,
	},
	{
		// Binary
		matchJSONValue: (obj) => hasOwn(obj, '$binary') && Object.keys(obj).length === 1,
		matchObject: (obj) => isBinary(obj) || (obj && hasOwn(obj, '$Uint8ArrayPolyfill')),
		toJSONValue: (obj) => ({ $binary: Base64.encode(obj) }),
		fromJSONValue: (obj) => Base64.decode(obj.$binary),
	},
	{
		// Escape
		matchJSONValue: (obj) => hasOwn(obj, '$escape') && Object.keys(obj).length === 1,
		matchObject: (obj) => isObject(obj) && [1, 2].includes(Object.keys(obj).length) && builtinConverters.some((c) => c.matchJSONValue(obj)),
		toJSONValue: (obj) => ({ $escape: Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, toJSONValue(v)])) }),
		fromJSONValue: (obj) => Object.fromEntries(Object.entries(obj.$escape).map(([k, v]) => [k, fromJSONValue(v)])),
	},
	{
		// Custom Types
		matchJSONValue: (obj) => hasOwn(obj, '$type') && hasOwn(obj, '$value') && Object.keys(obj).length === 2,
		matchObject: _isCustomType,
		toJSONValue: (obj) => ({ $type: obj.typeName(), $value: obj.toJSONValue() }),
		fromJSONValue: (obj) => customTypes.get(obj.$type)(obj.$value),
	},
];

const toJSONValueHelper = (item: any) => builtinConverters.find((c) => c.matchObject(item))?.toJSONValue(item);

const adjustTypesToJSONValue = (obj: any): any => {
	if (obj === null) return null;
	const changed = toJSONValueHelper(obj);
	if (changed !== undefined) return changed;
	if (!isObject(obj)) return obj;

	for (const [key, value] of Object.entries(obj)) {
		if (!isObject(value) && value !== undefined && !isInfOrNaN(value)) continue;
		const subChanged = toJSONValueHelper(value);
		if (subChanged) obj[key] = subChanged;
		else adjustTypesToJSONValue(value);
	}
	return obj;
};

function toJSONValue(item: any): any {
	const changed = toJSONValueHelper(item);
	if (changed !== undefined) return changed;

	let newItem = item;
	if (isObject(item)) {
		newItem = EJSON.clone(item);
		adjustTypesToJSONValue(newItem);
	}
	return newItem;
}

const fromJSONValueHelper = (value: any) => {
	if (isObject(value) && value !== null) {
		const keys = Object.keys(value);
		if (keys.length <= 2 && keys.every((k) => k.startsWith('$'))) {
			const converter = builtinConverters.find((c) => c.matchJSONValue(value));
			if (converter) return converter.fromJSONValue(value);
		}
	}
	return value;
};

const adjustTypesFromJSONValue = (obj: any): any => {
	if (obj === null) return null;
	const changed = fromJSONValueHelper(obj);
	if (changed !== obj) return changed;
	if (!isObject(obj)) return obj;

	for (const [key, value] of Object.entries(obj)) {
		if (isObject(value)) {
			const subChanged = fromJSONValueHelper(value);
			if (value !== subChanged) obj[key] = subChanged;
			else adjustTypesFromJSONValue(value);
		}
	}
	return obj;
};

function fromJSONValue(item: any): any {
	let changed = fromJSONValueHelper(item);
	if (changed === item && isObject(item)) {
		changed = EJSON.clone(item);
		adjustTypesFromJSONValue(changed);
	}
	return changed;
}

const stringify = handleError((item: any, options?: EJSONOptions): string => {
	const json = toJSONValue(item);
	return options && (options.canonical || options.indent) ? canonicalStringify(json, options) : JSON.stringify(json);
});

const parse = (item: string) => {
	if (typeof item !== 'string') throw new Error('EJSON.parse argument should be a string');
	return fromJSONValue(JSON.parse(item));
};

const equals = (a: any, b: any, options?: { keyOrderSensitive?: boolean }): boolean => {
	if (a === b || (Number.isNaN(a) && Number.isNaN(b))) return true;
	if (!isObject(a) || !isObject(b)) return false;

	if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
	if (isBinary(a) && isBinary(b)) return a.length === b.length && a.every((val, i) => val === b[i]);

	if (isFunction((a as any).equals)) return (a as any).equals(b, options);
	if (isFunction((b as any).equals)) return (b as any).equals(a, options);

	const aIsArray = Array.isArray(a);
	const bIsArray = Array.isArray(b);
	if (aIsArray !== bIsArray) return false;
	if (aIsArray && bIsArray) {
		return a.length === b.length && a.every((val, i) => equals(val, b[i], options));
	}

	if (_isCustomType(a) || _isCustomType(b)) {
		return _isCustomType(a) && _isCustomType(b) && equals(toJSONValue(a), toJSONValue(b));
	}

	const aKeys = Object.keys(a);
	const bKeys = Object.keys(b);
	if (aKeys.length !== bKeys.length) return false;

	if (options?.keyOrderSensitive) {
		return aKeys.every((key, i) => key === bKeys[i] && equals((a as any)[key], (b as any)[bKeys[i]], options));
	}
	return aKeys.every((key) => hasOwn(b, key) && equals((a as any)[key], (b as any)[key], options));
};

const clone = (v: any): any => {
	if (!isObject(v)) return v;
	if (v instanceof Date) return new Date(v.getTime());
	if (v instanceof RegExp) return new RegExp(v.source, v.flags);
	if (isBinary(v)) return new Uint8Array(v);
	if (Array.isArray(v)) return v.map(clone);
	if (hasOwn(v, 'callee')) return Array.from(v as any).map(clone);
	if (isFunction(v.clone)) return v.clone();
	if (_isCustomType(v)) return fromJSONValue(clone(toJSONValue(v)));

	return Object.fromEntries(Object.entries(v).map(([key, val]) => [key, clone(val)]));
};

export const EJSON = {
	addType: (name: string, factory: (jsonValue: any) => any) => {
		if (customTypes.has(name)) throw new Error(`Type ${name} already present`);
		customTypes.set(name, factory);
	},
	_getTypes: (isOriginal = false) => (isOriginal ? customTypes : Object.fromEntries(customTypes)),
	_getConverters: () => builtinConverters,
	_isCustomType,
	_adjustTypesToJSONValue: adjustTypesToJSONValue,
	_adjustTypesFromJSONValue: adjustTypesFromJSONValue,
	toJSONValue,
	fromJSONValue,
	stringify,
	parse,
	isBinary,
	equals,
	clone,
	newBinary: (len: number) => new Uint8Array(len),
};
