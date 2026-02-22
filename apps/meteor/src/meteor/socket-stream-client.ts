import { Meteor } from './meteor.ts';
import { Retry } from './retry.ts';
import { Tracker } from './tracker.ts';

const forcedReconnectError = new Error('forced reconnect');

export type ClientStreamOptions = {
	bufferedWritesInterval?: number;
	bufferedWritesMaxAge?: number;
	heartbeatInterval: number;
	heartbeatTimeout: number;
	retry?: boolean;
	connectTimeoutMs?: number;
	ConnectionError?: new (...args: any[]) => any;
	onDDPVersionNegotiationFailure?: (description: string) => void;
};

type StreamStatus = {
	status: 'connected' | 'connecting' | 'failed' | 'offline' | 'waiting';
	connected: boolean;
	retryCount: number;
	retryTime?: number;
	reason?: unknown;
};

type StreamEvents = {
	message: (data: string) => void;
	reset: () => void;
	disconnect: (error?: unknown) => void;
};

export class ClientStream {
	readonly #options: ClientStreamOptions;

	readonly #statusListeners = new Tracker.Dependency();

	readonly #retry = new Retry();

	readonly #callbacks: { [K in keyof StreamEvents]: Set<StreamEvents[K]> } = {
		message: new Set(),
		reset: new Set(),
		disconnect: new Set(),
	};

	#status: StreamStatus = { status: 'connecting', connected: false, retryCount: 0 };

	#socket?: WebSocket | null;

	#connectionTimer?: number;

	#heartbeatTimer?: number;

	#forcedToDisconnect = false;

	rawUrl: string;

	#lastError: unknown = null;

	constructor(
		url: string,
		{
			connectTimeoutMs = 10000,
			retry = true,
			heartbeatInterval = 10000,
			heartbeatTimeout = 100000,
			...rest
		}: Partial<ClientStreamOptions> = {},
	) {
		this.rawUrl = url;
		this.#options = { retry, connectTimeoutMs, heartbeatInterval, heartbeatTimeout, ...rest } as ClientStreamOptions;

		window.addEventListener('online', this.#online);
		this.#launchConnection();
	}

	on<K extends keyof StreamEvents>(name: K, callback: StreamEvents[K]): void {
		if (!this.#callbacks[name]) throw new Error(`unknown event type: ${name}`);
		this.#callbacks[name].add(callback);
	}

	status(): StreamStatus {
		this.#statusListeners.depend();
		return this.#status;
	}

	reconnect(options?: { url?: string; _force?: boolean }): void {
		if (options?.url) this.rawUrl = options.url;

		if (this.#status.connected) {
			if (options?._force || options?.url) this._lostConnection(forcedReconnectError);
			return;
		}

		if (this.#status.status === 'connecting') this._lostConnection();

		this.#retry.clear();
		this.#status.retryCount -= 1;
		this.#retryNow();
	}

	disconnect(options: { _permanent?: boolean; _error?: unknown } = {}): void {
		if (this.#forcedToDisconnect) return;
		if (options._permanent) this.#forcedToDisconnect = true;

		this.#cleanup();
		this.#retry.clear();

		this.#status = {
			status: options._permanent ? 'failed' : 'offline',
			connected: false,
			retryCount: 0,
			...(options._permanent && options._error ? { reason: options._error } : {}),
		};

		this.#statusChanged();
	}

	send(data: string | ArrayBufferLike | Blob | ArrayBufferView<ArrayBufferLike>): void {
		if (this.#status.connected) this.#socket?.send(data);
	}

	// --- Internal Logic ---

	#trigger<K extends keyof StreamEvents>(name: K, ...args: Parameters<StreamEvents[K]>): void {
		for (const callback of this.#callbacks[name]) {
			(callback as any)(...args);
		}
	}

	#statusChanged(): void {
		this.#statusListeners.changed();
	}

	#launchConnection(): void {
		this.#cleanup();

		try {
			this.#socket = new WebSocket(toWebsocketUrl(this.rawUrl));
			this.#socket.addEventListener('open', this.#onOpen);
			this.#socket.addEventListener('message', this.#onMessage);
			this.#socket.addEventListener('close', this._lostConnection);
			this.#socket.addEventListener('error', this.#onError);

			if (this.#connectionTimer) clearTimeout(this.#connectionTimer);
			this.#connectionTimer = window.setTimeout(() => {
				this._lostConnection(new Error('DDP connection timed out'));
			}, this.#options.connectTimeoutMs);
		} catch (e) {
			this.#onError(e);
		}
	}

	#connected(): void {
		if (this.#connectionTimer) {
			clearTimeout(this.#connectionTimer);
			this.#connectionTimer = undefined;
		}

		if (this.#status.connected) return;

		this.#status = { ...this.#status, status: 'connected', connected: true, retryCount: 0 };
		this.#statusChanged();
		this.#trigger('reset');
	}

	#cleanup(maybeError?: unknown): void {
		this.#clearTimers();

		if (this.#socket) {
			this.#socket.removeEventListener('open', this.#onOpen);
			this.#socket.removeEventListener('message', this.#onMessage);
			this.#socket.removeEventListener('close', this._lostConnection);
			this.#socket.removeEventListener('error', this.#onError);
			this.#socket.close();
			this.#socket = null;
		}

		this.#trigger('disconnect', maybeError);
	}

	#retryLater(maybeError?: unknown): void {
		let timeout = 0;

		if (this.#options.retry || maybeError === forcedReconnectError) {
			timeout = this.#retry.retryLater(this.#status.retryCount, this.#retryNow);
			this.#status.status = 'waiting';
			this.#status.retryTime = Date.now() + timeout;
		} else {
			this.#status.status = 'failed';
			delete this.#status.retryTime;
		}

		this.#status.connected = false;
		this.#statusChanged();
	}

	// Arrow functions automatically bind lexical 'this', eliminating constructor boilerplate
	#retryNow = (): void => {
		if (this.#forcedToDisconnect) return;

		this.#status.retryCount += 1;
		this.#status.status = 'connecting';
		this.#status.connected = false;
		delete this.#status.retryTime;

		this.#statusChanged();
		this.#launchConnection();
	};

	#clearTimers(): void {
		if (this.#connectionTimer) clearTimeout(this.#connectionTimer);
		if (this.#heartbeatTimer) clearTimeout(this.#heartbeatTimer);
		this.#connectionTimer = undefined;
		this.#heartbeatTimer = undefined;
	}

	#online = (): void => {
		if (this.#status.status !== 'offline') this.reconnect();
	};

	#heartbeatTimeout = (): void => {
		console.log('Connection timeout. No sockjs heartbeat received.');
		this._lostConnection(new Error('Heartbeat timed out'));
	};

	#heartbeatReceived(): void {
		if (this.#forcedToDisconnect) return;
		if (this.#heartbeatTimer) clearTimeout(this.#heartbeatTimer);

		this.#heartbeatTimer = window.setTimeout(this.#heartbeatTimeout, this.#options.heartbeatTimeout);
	}

	// --- Event Handlers ---

	#onOpen = (): void => {
		this.#lastError = null;
		this.#connected();
	};

	#onMessage = (event: MessageEvent): void => {
		this.#lastError = null;
		this.#heartbeatReceived();

		if (this.#status.connected) {
			this.#trigger('message', event.data);
		}
	};

	#onError = (error: unknown): void => {
		if (this.#lastError) return;
		this.#lastError = error;
		console.error('stream error', error, new Date().toDateString());
	};

	_lostConnection = (eventOrError?: unknown): void => {
		const errorToPass = eventOrError instanceof Event ? undefined : eventOrError;
		this.#cleanup(errorToPass);
		this.#retryLater(errorToPass);
	};
}

// --- Helpers ---

function translateUrl(url: string, newSchemeBase = 'http', subPath: string): string {
	if (subPath !== 'sockjs' && url.startsWith('/')) {
		url = Meteor.absoluteUrl(url.substring(1));
	}

	const ddpUrlMatch = url.match(/^ddp(i?)\+sockjs:\/\//);
	const httpUrlMatch = url.match(/^http(s?):\/\//);
	let newScheme = newSchemeBase;

	if (ddpUrlMatch) {
		newScheme = ddpUrlMatch[1] === 'i' ? newSchemeBase : `${newSchemeBase}s`;
		const urlAfterDDP = url.substring(ddpUrlMatch[0].length);

		const slashPos = urlAfterDDP.indexOf('/');
		let host = slashPos === -1 ? urlAfterDDP : urlAfterDDP.substring(0, slashPos);
		const rest = slashPos === -1 ? '' : urlAfterDDP.substring(slashPos);

		host = host.replace(/\*/g, () => `${Math.floor(Math.random() * 10)}`);
		return `${newScheme}://${host}${rest}`;
	}

	if (httpUrlMatch) {
		newScheme = !httpUrlMatch[1] ? newSchemeBase : `${newSchemeBase}s`;
		const urlAfterHttp = url.substring(httpUrlMatch[0].length);
		url = `${newScheme}://${urlAfterHttp}`;
	}

	if (!url.includes('://') && !url.startsWith('/')) {
		url = `${newSchemeBase}://${url}`;
	}

	url = Meteor._relativeToSiteRootUrl(url);
	return url.endsWith('/') ? url + subPath : `${url}/${subPath}`;
}

function toWebsocketUrl(url: string): string {
	return translateUrl(url, 'ws', 'websocket');
}
