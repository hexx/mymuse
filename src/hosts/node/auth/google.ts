import { createServer } from "node:http";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export type GoogleCredentials = { clientId: string; clientSecret: string };

export type GoogleTokens = {
	access: string;
	refresh: string;
	expires: number;
	scope: string;
};

/** Everything the Gmail and Calendar MCP servers need from Google's OAuth 2.0 endpoints. */
export const GOOGLE_SCOPES = [
	"https://www.googleapis.com/auth/gmail.readonly",
	"https://www.googleapis.com/auth/gmail.compose",
	"https://www.googleapis.com/auth/gmail.modify",
	"https://www.googleapis.com/auth/calendar.calendarlist.readonly",
	"https://www.googleapis.com/auth/calendar.events.freebusy",
	"https://www.googleapis.com/auth/calendar.events.readonly",
	"https://www.googleapis.com/auth/calendar.events",
];

const AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";

export function credentialsFromEnv(env: NodeJS.ProcessEnv = process.env): GoogleCredentials {
	const clientId = env.GOOGLE_CLIENT_ID ?? env.MYMUSE_GOOGLE_CLIENT_ID;
	const clientSecret = env.GOOGLE_CLIENT_SECRET ?? env.MYMUSE_GOOGLE_CLIENT_SECRET;
	if (!clientId || !clientSecret) {
		throw new Error(
			"GOOGLE_CLIENT_ID と GOOGLE_CLIENT_SECRET を設定してください（`mymuse auth` を参照）。",
		);
	}
	return { clientId, clientSecret };
}

/**
 * Access tokens from a refresh token, refreshed a minute before they expire.
 * The refresh token is the only long-lived secret Muse holds, and it stays on
 * disk with owner-only permissions rather than in a document.
 */
export class GoogleAuth {
	readonly #credentials: GoogleCredentials;
	readonly #path: string;
	#tokens: GoogleTokens | undefined;
	#refreshing: Promise<string> | undefined;

	constructor(credentials: GoogleCredentials, path: string) {
		this.#credentials = credentials;
		this.#path = path;
	}

	async load(): Promise<GoogleTokens | undefined> {
		if (this.#tokens) return this.#tokens;
		try {
			this.#tokens = JSON.parse(await readFile(this.#path, "utf8")) as GoogleTokens;
			return this.#tokens;
		} catch (error) {
			// Only "no file yet" means "never signed in". A broken or unreadable
			// file is a real failure and must not look like a fresh install.
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
			throw new Error(
				`Google のトークンファイルを読めませんでした: ${this.#path}（${String(error)}）`,
			);
		}
	}

	async save(tokens: GoogleTokens): Promise<void> {
		await mkdir(dirname(this.#path), { recursive: true });
		// Write beside the target and rename: a crash mid-write must not leave a
		// truncated token file that looks like a corrupt login.
		const temporary = `${this.#path}.tmp`;
		await writeFile(temporary, JSON.stringify(tokens, null, 2), { mode: 0o600 });
		await chmod(temporary, 0o600).catch(() => undefined);
		await rename(temporary, this.#path);
		this.#tokens = tokens;
	}

	async accessToken(): Promise<string> {
		const tokens = await this.load();
		if (!tokens) throw new Error("Google に未サインインです。`mymuse auth` を実行してください。");
		if (tokens.expires > Date.now() + 60_000) return tokens.access;
		// One refresh at a time: a burst of MCP calls must not race to rotate the
		// same refresh token and overwrite each other's file.
		this.#refreshing ??= (async () => {
			const refreshed = await refresh(this.#credentials, tokens.refresh);
			const merged = { ...tokens, ...refreshed };
			await this.save(merged);
			return merged.access;
		})().finally(() => {
			this.#refreshing = undefined;
		});
		return this.#refreshing;
	}
}

async function tokenRequest(body: Record<string, string>): Promise<GoogleTokens> {
	const response = await fetch(TOKEN_ENDPOINT, {
		method: "POST",
		headers: { "content-type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams(body),
	});
	if (!response.ok) {
		throw new Error(`Google のトークン交換に失敗しました: ${response.status} ${await response.text()}`);
	}
	const json = (await response.json()) as {
		access_token: string;
		refresh_token?: string;
		expires_in: number;
		scope: string;
	};
	return {
		access: json.access_token,
		refresh: json.refresh_token ?? "",
		expires: Date.now() + json.expires_in * 1000,
		scope: json.scope,
	};
}

async function refresh(credentials: GoogleCredentials, refreshToken: string): Promise<GoogleTokens> {
	const tokens = await tokenRequest({
		client_id: credentials.clientId,
		client_secret: credentials.clientSecret,
		grant_type: "refresh_token",
		refresh_token: refreshToken,
	});
	return { ...tokens, refresh: refreshToken };
}

export function authorizeUrl(credentials: GoogleCredentials, redirectUri: string, state: string): string {
	const url = new URL(AUTH_ENDPOINT);
	url.searchParams.set("client_id", credentials.clientId);
	url.searchParams.set("redirect_uri", redirectUri);
	url.searchParams.set("response_type", "code");
	url.searchParams.set("scope", GOOGLE_SCOPES.join(" "));
	url.searchParams.set("access_type", "offline");
	url.searchParams.set("prompt", "consent");
	url.searchParams.set("state", state);
	return url.toString();
}

/**
 * The loopback flow a Desktop OAuth client is meant for: open the URL, catch the
 * code on 127.0.0.1, exchange it, and never let the code touch a log.
 */
export async function login(options: {
	credentials: GoogleCredentials;
	auth: GoogleAuth;
	port?: number;
	onUrl: (url: string) => void;
}): Promise<GoogleTokens> {
	const port = options.port ?? 8765;
	const redirectUri = `http://127.0.0.1:${port}/callback`;
	const state = crypto.randomUUID();
	options.onUrl(authorizeUrl(options.credentials, redirectUri, state));

	const code = await new Promise<string>((resolve, reject) => {
		let settled = false;
		const finish = (act: () => void) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			server.close();
			act();
		};
		const server = createServer((request, response) => {
			const target = new URL(request.url ?? "/", redirectUri);
			if (target.pathname !== "/callback") {
				response.writeHead(404).end();
				return;
			}
			const deny = (status: number, message: string, error: Error) => {
				response.writeHead(status, { "content-type": "text/plain; charset=utf-8" });
				response.end(message);
				finish(() => reject(error));
			};
			if (target.searchParams.get("state") !== state) {
				deny(400, "state が一致しません。", new Error("OAuth state mismatch"));
				return;
			}
			const error = target.searchParams.get("error");
			if (error) {
				deny(400, `Google が認可を拒否しました: ${error}`, new Error(`authorization denied: ${error}`));
				return;
			}
			const value = target.searchParams.get("code");
			if (!value) {
				deny(400, "認可コードがありません。", new Error("no authorization code"));
				return;
			}
			response.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
			response.end("Muse の認可が完了しました。このタブは閉じてかまいません。");
			finish(() => resolve(value));
		});

		// A busy port, or a user who never finishes in the browser, must end the
		// command with an error instead of hanging or crashing on an unhandled event.
		const timer = setTimeout(() => {
			finish(() => reject(new Error("認可がタイムアウトしました（5分）。もう一度 `mymuse auth` を実行してください。")));
		}, 5 * 60 * 1000);
		timer.unref?.();
		server.once("error", (error) => finish(() => reject(error)));
		server.listen(port, "127.0.0.1");
	});

	const tokens = await tokenRequest({
		client_id: options.credentials.clientId,
		client_secret: options.credentials.clientSecret,
		code,
		grant_type: "authorization_code",
		redirect_uri: redirectUri,
	});
	if (!tokens.refresh) {
		throw new Error(
			"refresh_token が返りませんでした。Google アカウントの設定でアプリ連携を削除してから再実行してください。",
		);
	}
	await options.auth.save(tokens);
	return tokens;
}
